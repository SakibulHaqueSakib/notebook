import { expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import mutableFs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { isWholePdf, writeLinks } from '../../src/node/draftFiles';
import { sharedPdfPath } from '../../src/core/draftPdf';
import { dropGenerated, historyEntries, hashBytes, pruneHistory, readBytes, readHistory } from '../../src/node/files';
import { FolderRemote, StorageWait, listFolder } from '../../src/node/remotes/folder';
import type { Remote, RemoteFile } from '../../src/node/remotes/folder';
import { indexWorkspace } from '../../src/node/workspace';
import { createDesk } from '../../src/node/desk';
import { saveSettings } from '../../src/node/settings';
import { lines, parseNote } from '../../src/core/notes';
import { tasksIn } from '../../src/core/tasks';
import { downloadDesk, SyncService } from '../../src/node/sync';
import { bytes, ctx, del, dir, marker, put, remoteRoot, service, setup, target, equalFolders } from './syncDesk';

const pdf = (text: string) => sharedPdfPath('report', new Date('2031-01-01'), 'desk', hashBytes(bytes(text)));

test('automatic sync shows progress before checking the drafts', async () => {
  await setup();
  let during;
  const sync = service({ target: target(), beforeRun: async () => { during = await sync.getSyncState(); } });
  expect((await sync.syncNow()).ok).toBe(true);
  expect(during).toMatchObject({ status: 'syncing', progress: { completed: 0, total: 0 } });
});

test.each(['edited', 'gone'])('a generated PDF %s while sync waits to remove it does not stop the run', async change => {
  const rel = pdf('whole');
  await put(ctx, rel, 'whole');
  await setup();
  await fs.unlink(path.join(remoteRoot, rel));
  const folder = new FolderRemote(remoteRoot);
  const read = folder.read.bind(folder);
  // The remote recheck comes after the local one, before we take the lock.
  folder.confirmMissing = async () => true;
  folder.read = async name => {
    if (name === rel) {
      if (change === 'edited') await fs.writeFile(path.join(ctx.root, rel), 'user edit');
      else await fs.unlink(path.join(ctx.root, rel));
    }
    return read(name);
  };
  const sync = service({ target: target(), remote: () => folder, manual: true });
  expect(await sync.syncNow()).toMatchObject({ ok: true, value: { status: 'idle', waiting: change === 'edited' ? 1 : 0 } });
  expect((await readBytes(ctx.root, rel))?.bytes.toString()).toBe(change === 'edited' ? 'user edit' : undefined);
});

test('a late edit before a large removal is left for the next run with all its bytes', async () => {
  const rel = pdf('whole');
  await put(ctx, rel, 'whole');
  await setup();
  await fs.unlink(path.join(remoteRoot, rel));
  const folder = new FolderRemote(remoteRoot);
  folder.confirmMissing = async () => {
    await fs.writeFile(path.join(ctx.root, rel), 'local edit');
    return true;
  };
  const sync = service({ target: target(), remote: () => folder });
  expect((await sync.syncNow()).ok).toBe(true);
  expect(await readBytes(remoteRoot, rel)).toBeNull();
  expect((await sync.syncNow()).ok).toBe(true);
  expect((await readBytes(remoteRoot, rel))?.bytes.toString()).toBe('local edit');
});

test('prepare PDFs before each scan, even on connection, and continue after a failed build', async () => {
  let runs = 0;
  const sync = service({ beforeRun: async () => {
    if (++runs === 2) throw new Error('no build');
    await put(ctx, pdf('built'), 'built');
  } });
  expect((await sync.connectStorage(target())).ok).toBe(true);
  expect(await readBytes(remoteRoot, pdf('built'))).toBeTruthy();
  await put(ctx, 'Tasks.md', 'next');
  expect((await sync.syncNow()).ok).toBe(true);
  expect(runs).toBe(2);
  await equalFolders(ctx.root, remoteRoot);
});

test('shared PDFs disappear without history on either side, with no removal prompt', async () => {
  const names = Array.from({ length: 30 }, (_, i) => pdf('build ' + i));
  for (const [i, rel] of names.entries()) await put(ctx, rel, 'build ' + i);
  const sync = await setup();
  expect(await indexWorkspace(ctx)).toMatchObject({ notes: [], broken: [] });
  for (const [i, rel] of names.entries()) {
    if (i % 2) await dropGenerated(ctx, rel);
    else await fs.unlink(path.join(remoteRoot, rel));
  }
  expect(await sync.syncNow()).toMatchObject({ ok: true, value: { status: 'idle' } });
  await equalFolders(ctx.root, remoteRoot);
  expect(await listFolder(ctx.root)).toEqual(['desk.json']);
  expect(await historyEntries(ctx)).toEqual([]);
  for (let i = 0; i < names.length; i++) {
    const hash = hashBytes(bytes('build ' + i));
    expect(await readHistory(ctx, hash)).toBeNull();
    expect(await readBytes(remoteRoot, '.notebook-trash/' + hash)).toBeNull();
  }
  for (let i = 0; i < 30; i++) await put(ctx, 'note' + i + '.md', 'note ' + i);
  await sync.syncNow();
  for (let i = 0; i < 30; i++) await fs.unlink(path.join(remoteRoot, 'note' + i + '.md'));
  expect(await sync.syncNow()).toMatchObject({ ok: true, value: { status: 'needsApproval' } });
  expect((await sync.getSyncState()).removals?.paths).toHaveLength(30);
});

test('other files and wrong hashes keep the usual protection', async () => {
  const personal = 'Drafts/pdf/x/notes.pdf', damaged = pdf('expected');
  await put(ctx, personal, 'personal');
  await put(ctx, damaged, 'other bytes');
  const sync = await setup();
  const remote = new FolderRemote(remoteRoot);
  const userFile = (await remote.read(personal))!;
  expect(await remote.discard(personal, userFile)).toBe(true);
  expect(await readBytes(remoteRoot, '.notebook-trash/' + userFile.version)).toEqual(userFile);
  for (const rel of [personal, damaged]) {
    await expect(dropGenerated(ctx, rel)).rejects.toThrow();
    if (rel === damaged) await fs.unlink(path.join(remoteRoot, rel));
  }
  expect((await sync.syncNow()).ok).toBe(true);
  expect((await historyEntries(ctx)).map(entry => entry.path).sort()).toEqual([damaged, personal].sort());
  expect(await readHistory(ctx, hashBytes(bytes('personal')))).toEqual(bytes('personal'));
});

test('the hash in the PDF name repairs either side, even when the damaged side changed last', async () => {
  const rel = pdf('whole');
  await put(ctx, rel, 'whole');
  const sync = await setup();
  for (const root of [ctx.root, remoteRoot]) {
    await fs.writeFile(path.join(root, rel), 'bad');
    expect((await sync.syncNow()).ok).toBe(true);
    expect((await readBytes(root, rel))?.bytes.toString()).toBe('whole');
    await equalFolders(ctx.root, remoteRoot);
    expect(await sync.listConflicts()).toEqual([]);
  }
});

test('a peer that uses ordinary removal converges with shared PDF cleanup', async () => {
  const rel = pdf('older');
  await put(ctx, rel, 'older');
  const sync = await setup();
  const folder = new FolderRemote(remoteRoot);
  expect(await folder.remove(rel, (await folder.read(rel))!)).toBe(true);
  for (let i = 0; i < 3; i++) expect((await sync.syncNow()).ok).toBe(true);
  expect(await readBytes(ctx.root, rel)).toBeNull();
  expect(await readBytes(remoteRoot, rel)).toBeNull();
  expect(await readHistory(ctx, hashBytes(bytes('older')))).toBeNull();
});

test('first preview is read only; first connection keeps both versions; later conflict resolution syncs', async () => {
  await put(ctx, 'a.md', 'local');
  await put(ctx, 'b.md', 'only local');
  await fs.writeFile(path.join(remoteRoot, 'desk.json'), marker);
  await fs.writeFile(path.join(remoteRoot, 'a.md'), 'remote');
  await fs.writeFile(path.join(remoteRoot, 'c.md'), 'only remote');
  const sync = service();
  expect(await sync.previewStorage(target())).toEqual({ ok: true, value: { upload: 1, download: 1, differ: 1, remoteIsNew: false } });
  expect(await listFolder(ctx.root)).toEqual(['a.md', 'b.md', 'desk.json']);
  expect((await sync.connectStorage(target())).ok).toBe(true);
  await equalFolders(ctx.root, remoteRoot);
  const conflicts = await sync.listConflicts();
  expect(conflicts).toHaveLength(1);
  expect(conflicts[0]).toMatchObject({ text: 'remote', copyText: 'local', path: 'a.md' });
  expect((await sync.resolveConflict(conflicts[0]!.id, 'copy', conflicts[0]!.version, conflicts[0]!.copyVersion)).ok).toBe(true);
  expect((await sync.syncNow()).ok).toBe(true);
  await equalFolders(ctx.root, remoteRoot);
  expect(await sync.listConflicts()).toEqual([]);
  expect(await readHistory(ctx, hashBytes(bytes('remote')))).toEqual(bytes('remote'));
});
test('refuse a wrong desk and stop if the marker vanishes', async () => {
  await fs.writeFile(path.join(remoteRoot, 'desk.json'), JSON.stringify({ version: 1, id: 'different' }));
  expect((await service().connectStorage(target())).ok).toBe(false);
  await fs.unlink(path.join(remoteRoot, 'desk.json'));
  await put(ctx, 'a.md', 'important');
  const sync = await setup();
  await fs.unlink(path.join(remoteRoot, 'desk.json'));
  await fs.unlink(path.join(remoteRoot, 'a.md'));
  expect((await sync.syncNow()).ok).toBe(false);
  expect(await readBytes(ctx.root, 'a.md')).not.toBeNull();
});
test('listing error or omitted file cannot cause removal; slow reads retry and use bytes', async () => {
  await put(ctx, 'a.md', 'old');
  const sync = await setup();
  const folder = new FolderRemote(remoteRoot);
  const faulty: Remote = {
    id: folder.id,
    list: async () => { throw new Error('listing failed'); },
    read: rel => folder.read(rel),
    replace: (rel, contents, expected) => folder.replace(rel, contents, expected),
    remove: (rel, expected) => folder.remove(rel, expected),
  };
  const runner = service({ target: target(), remote: () => faulty, settle: 1 });
  expect((await runner.syncNow()).ok).toBe(false);
  faulty.list = async () => ['desk.json'];
  expect((await runner.syncNow()).ok).toBe(false);
  expect(await readBytes(ctx.root, 'a.md')).not.toBeNull();
  faulty.list = () => folder.list();
  let failed = false;
  faulty.read = async rel => {
    await new Promise(resolve => setTimeout(resolve, 2));
    if (rel === 'a.md' && !failed) { failed = true; throw new Error('temporary read failure'); }
    return folder.read(rel);
  };
  const oldStat = await fs.stat(path.join(remoteRoot, 'a.md'));
  await fs.writeFile(path.join(remoteRoot, 'a.md'), 'new');
  await fs.utimes(path.join(remoteRoot, 'a.md'), oldStat.atime, oldStat.mtime);
  expect((await runner.syncNow()).ok).toBe(true);
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('new');
  expect((await sync.syncNow()).ok).toBe(true);
});
test('large removals require approval of the exact list', async () => {
  for (let i = 0; i < 8; i++) await put(ctx, 'a' + i + '.md', 'version ' + i);
  const sync = await setup();
  for (let i = 0; i < 7; i++) await fs.unlink(path.join(remoteRoot, 'a' + i + '.md'));
  expect((await sync.syncNow()).ok).toBe(true);
  const first = await sync.getSyncState();
  expect(first.status).toBe('needsApproval');
  expect(first.removals?.paths).toHaveLength(7);
  await fs.unlink(path.join(remoteRoot, 'a7.md'));
  expect((await sync.approveRemovals(first.removals!.runId)).ok).toBe(true);
  const second = await sync.getSyncState();
  expect(second.status).toBe('needsApproval');
  expect(second.removals?.paths).toHaveLength(8);
  expect((await sync.approveRemovals(second.removals!.runId)).ok).toBe(true);
  expect(await listFolder(ctx.root)).toEqual(['desk.json']);
  for (let i = 0; i < 8; i++) expect(await readHistory(ctx, hashBytes(bytes('version ' + i)))).not.toBeNull();
});
test('case and Unicode collisions and unsafe names stop before writes', async () => {
  await put(ctx, 'a.md', 'one');
  await fs.writeFile(path.join(remoteRoot, 'desk.json'), marker);
  await fs.writeFile(path.join(remoteRoot, 'A.md'), 'two');
  expect((await service().connectStorage(target())).ok).toBe(false);
  await fs.unlink(path.join(remoteRoot, 'A.md'));
  await put(ctx, 'é.md', 'one');
  await fs.writeFile(path.join(remoteRoot, 'e\u0301.md'), 'two');
  expect((await service().connectStorage(target())).ok).toBe(false);
  await fs.unlink(path.join(remoteRoot, 'e\u0301.md'));
  await fs.symlink(ctx.root, path.join(remoteRoot, 'unsafe'), 'junction');
  expect((await service().connectStorage(target())).ok).toBe(false);
});
test('newer highlight import wins with older bytes in history', async () => {
  await put(ctx, 'Highlights/a.json', '{"importedAt":"2026-01-01"}');
  const sync = await setup();
  const local = '{"importedAt":"2026-02-01"}';
  const remote = '{"importedAt":"2026-03-01"}';
  await put(ctx, 'Highlights/a.json', local);
  await fs.writeFile(path.join(remoteRoot, 'Highlights/a.json'), remote);
  expect((await sync.syncNow()).ok).toBe(true);
  expect((await readBytes(ctx.root, 'Highlights/a.json'))?.bytes.toString()).toBe(remote);
  expect(await readHistory(ctx, hashBytes(bytes(local)))).toEqual(bytes(local));
  expect(await sync.listConflicts()).toEqual([]);
});

test('a changed remote version moved during replacement is retained', async () => {
  await fs.writeFile(path.join(remoteRoot, 'a.md'), 'before');
  class RacingRemote extends FolderRemote {
    override async read(rel: string): Promise<RemoteFile | null> {
      const read = await super.read(rel);
      if (rel === 'a.md' && read?.bytes.toString() === 'before') {
        await fs.writeFile(path.join(remoteRoot, rel), 'racing');
      }
      return read;
    }
  }
  const expected = await readBytes(remoteRoot, 'a.md');
  const remote = new RacingRemote(remoteRoot);
  expect(await remote.replace('a.md', bytes('new'), expected)).toBe(false);
  const conflict = (await listFolder(remoteRoot)).find(name => name.includes('(conflict '));
  expect(conflict).toBeDefined();
  expect((await readBytes(remoteRoot, conflict!))?.bytes.toString()).toBe('racing');
  expect(await fs.readFile(path.join(remoteRoot, '.notebook-trash', hashBytes(bytes('racing'))), 'utf8')).toBe('racing');
});

test('slow storage reads leave a file thread available and report scan progress', async () => {
  await fs.writeFile(path.join(remoteRoot, 'desk.json'), marker);
  for (let i = 0; i < 4; i++) await fs.writeFile(path.join(remoteRoot, 'file' + i + '.md'), 'invented ' + i);
  const folder = new FolderRemote(remoteRoot);
  let active = 0;
  let peak = 0;
  const slow: Remote = {
    id: folder.id,
    list: () => folder.list(),
    async read(rel) {
      active++;
      peak = Math.max(peak, active);
      try {
        if (rel !== 'desk.json') await new Promise(resolve => setTimeout(resolve, 2000));
        return await folder.read(rel);
      } finally { active--; }
    },
    replace: (rel, contents, expected) => folder.replace(rel, contents, expected),
    remove: (rel, expected) => folder.remove(rel, expected),
  };
  const progress: number[] = [];
  const sync = service({ remote: () => slow, onProgress: (done, _total, phase) => {
    if (phase === 'scan') progress.push(done);
  } });
  expect((await sync.previewStorage(target())).ok).toBe(true);
  expect(peak).toBe(3);
  expect(progress).toEqual([3, 5]);
}, 15_000);

test('sync shows a storage lookup while listing has no count', async () => {
  await setup();
  const remote = new FolderRemote(remoteRoot);
  const list = remote.list.bind(remote);
  let seen: string | undefined;
  const sync = service({ target: target(), remote: () => remote });
  remote.list = async () => {
    seen = (await sync.getSyncState()).progress?.text;
    return list();
  };
  expect((await sync.syncNow()).ok).toBe(true);
  expect(seen).toBe('Looking at the storage…');
});

test('a save does not wait while remote publication hangs', async () => {
  await put(ctx, 'a.md', 'base');
  await setup();
  await put(ctx, 'a.md', 'first edit');
  const remote = new FolderRemote(remoteRoot);
  const actual = remote.replace.bind(remote);
  let unblock!: () => void;
  let uploading!: () => void;
  const started = new Promise<void>(resolve => { uploading = resolve; });
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  remote.replace = async (...args) => { uploading(); await blocked; return actual(...args); };
  const sync = service({ target: target(), remote: () => remote });
  const running = sync.syncNow();
  await started;
  try {
    const at = performance.now();
    await put(ctx, 'a.md', 'second edit');
    expect(performance.now() - at).toBeLessThan(2000); // Slow computers too: the other side answers only after this.
    const state = await sync.getSyncState();
    expect(state.status).toBe('syncing');
    expect(state.progress?.text).toBe('Sending 1 of 1');
  } finally { unblock(); await running; }
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('second edit');
  expect((await sync.syncNow()).ok).toBe(true);
});

test('Sync reads only three changed paths and the marker on a 265-file desk', async () => {
  for (let i = 0; i < 265; i++) await put(ctx, 'note-' + i + '.md', 'invented');
  await setup();
  const remote = new FolderRemote(remoteRoot);
  const read = vi.spyOn(remote, 'read');
  await put(ctx, 'note-0.md', 'local revision');
  await put(ctx, 'note-1.md', 'local revision');
  const changed = path.join(remoteRoot, 'note-2.md');
  await fs.writeFile(changed, 'remotely'); // Same size, newer date.
  await fs.utimes(changed, new Date(), new Date(Date.now() + 1000));
  const sync = service({ target: target(), remote: () => remote });
  expect((await sync.syncNow()).ok).toBe(true);
  expect([...new Set(read.mock.calls.map(([rel]) => rel).filter(rel => !rel.startsWith('.notebook-trash/')))].sort()).toEqual(['desk.json', 'note-0.md', 'note-1.md', 'note-2.md']);
  expect(await text(ctx.root, 'note-2.md')).toBe('remotely');
}, 60_000);

test('quick runs skip unchanged bytes; explicit and weekly checks hash even unchanged hints', async () => {
  await put(ctx, 'a.md', 'one');
  await setup();
  const remote = new FolderRemote(remoteRoot);
  const read = vi.spyOn(remote, 'read');
  const sync = service({ target: target(), remote: () => remote });
  read.mockClear();
  expect((await sync.syncNow(false)).ok).toBe(true);
  expect(read.mock.calls.map(([rel]) => rel)).toEqual(['desk.json']);
  const file = path.join(remoteRoot, 'a.md');
  const original = await fs.stat(file);
  const hints = await remote.hints(['a.md', 'desk.json']);
  await fs.writeFile(file, 'two');
  await fs.utimes(file, original.atime, original.mtime);
  // Mounts may return exactly the previous hint even after an edit.
  vi.spyOn(remote, 'hints').mockResolvedValue(hints);
  expect((await sync.syncNow(false)).ok).toBe(true);
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('one');
  expect((await sync.syncNow(true)).ok).toBe(true);
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('two');
  await fs.writeFile(file, 'new');
  const now = Date.now;
  vi.spyOn(Date, 'now').mockImplementation(() => now() + 7 * 86_400_000 + 1);
  try {
    expect((await sync.syncNow(false, true)).ok).toBe(true);
    expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('new');
  } finally { vi.restoreAllMocks(); }
});

test('conflict decisions reject stale versions and keep both gives a copy a distinct id', async () => {
  const rel = 'Meetings/a.md';
  const local = '---\nid: invented\ndate: 2030-01-01\n---\nlocal';
  const other = local.replace('local', 'remote');
  await put(ctx, rel, local);
  await fs.mkdir(path.join(remoteRoot, 'Meetings'));
  await fs.writeFile(path.join(remoteRoot, rel), other);
  await fs.writeFile(path.join(remoteRoot, 'desk.json'), marker);
  const sync = await setup();
  const [first] = await sync.listConflicts();
  await put(ctx, rel, other + ' later');
  expect(await sync.resolveConflict(first!.id, 'copy', first!.version, first!.copyVersion)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  const [latest] = await sync.listConflicts();
  await put(ctx, latest!.copyPath, local + ' later');
  expect(await sync.resolveConflict(latest!.id, 'both', latest!.version, latest!.copyVersion)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  const [current] = await sync.listConflicts();
  expect((await sync.resolveConflict(current!.id, 'both', current!.version, current!.copyVersion)).ok).toBe(true);
  const notes = (await listFolder(ctx.root)).filter(name => name.startsWith('Meetings/'));
  expect(notes).toHaveLength(2);
  const copy = (await readBytes(ctx.root, notes.find(name => name !== rel)!))!.bytes.toString();
  expect(copy).not.toContain('id: invented');
  expect(copy).toContain('date: 2030-01-01\n---\nlocal later');
});

test('opening verifies the whole download and seeds the exact base without uploads', async () => {
  await fs.writeFile(path.join(remoteRoot, 'desk.json'), marker);
  await fs.writeFile(path.join(remoteRoot, 'a.md'), 'downloaded');
  const remote = new FolderRemote(remoteRoot);
  const identity = remote.identity.bind(remote);
  let checked = 0;
  remote.identity = async () => (await identity()) + ':' + ++checked;
  const destination = path.join(dir, 'download');
  expect((await downloadDesk(remote, destination)).ok).toBe(false);
  expect(await fs.readdir(destination)).toEqual([]);
  remote.identity = identity;
  const opened = await downloadDesk(remote, destination);
  expect(opened.ok).toBe(true);
  if (!opened.ok) return;
  const read = vi.spyOn(remote, 'read');
  const quick = new SyncService(opened.value, { deviceName: 'test', target: target(), remote: () => remote });
  expect((await quick.syncNow()).ok).toBe(true);
  expect(read.mock.calls.map(([rel]) => rel)).toEqual(['desk.json']);
  await fs.unlink(path.join(remoteRoot, 'a.md'));
  const upload = vi.spyOn(remote, 'replace');
  const sync = new SyncService(opened.value, { deviceName: 'test', target: target(), remote: () => remote });
  expect((await sync.syncNow()).ok).toBe(true);
  expect(upload).not.toHaveBeenCalled();
  expect(await readBytes(destination, 'a.md')).toBeNull();
});

test.each(['supported', 'unsupported', 'partial', 'partial-error', 'ambiguous'] as const)('folder publication: %s link', async kind => {
  const remote = new FolderRemote(remoteRoot);
  const link = fs.link;
  const spy = vi.spyOn(mutableFs, 'link').mockImplementation(async (from, to) => {
    if (kind === 'unsupported') throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' });
    if ((kind === 'partial' || kind === 'partial-error') && to === path.join(remoteRoot, 'file.md')) {
      await fs.writeFile(to, 'compl');
      if (kind === 'partial-error') throw Object.assign(new Error('partial'), { code: 'EIO' });
      return;
    }
    await link(from, to);
    if (kind === 'ambiguous') throw Object.assign(new Error('ambiguous'), { code: 'EIO' });
  });
  syncBuiltinESMExports();
  try {
    await fs.writeFile(path.join(remoteRoot, 'file.md'), 'old');
    const old = (await remote.read('file.md'))!;
    const partial = kind === 'partial' || kind === 'partial-error';
    expect(await remote.replace('file.md', bytes('complete'), old)).toBe(!partial);
    // After a link that reported success nothing is moved away; a failed one leaves no first part behind.
    expect((await remote.read('file.md'))?.bytes.toString() ?? null).toBe(kind === 'partial' ? 'compl' : partial ? null : 'complete');
    expect(await fs.readFile(path.join(remoteRoot, '.notebook-trash', old.version), 'utf8')).toBe('old');
    expect((await fs.readdir(remoteRoot)).sort()).toEqual(kind === 'partial-error' ? ['.notebook-trash'] : ['.notebook-trash', 'file.md']);
  } finally { spy.mockRestore(); syncBuiltinESMExports(); }
});

test('another computer writing right after our publication keeps its file', async () => {
  const remote = new FolderRemote(remoteRoot);
  const file = path.join(remoteRoot, 'a.md');
  const link = fs.link;
  const spy = vi.spyOn(mutableFs, 'link').mockImplementation(async (from, to) => {
    await link(from, to);
    if (to === file) await fs.writeFile(file, 'computer B');
  });
  syncBuiltinESMExports();
  try {
    expect(await remote.replace('a.md', bytes('computer A'), null)).toBe(false);
    expect(await listFolder(remoteRoot)).toEqual(['a.md']);
    expect(await fs.readFile(file, 'utf8')).toBe('computer B');
  } finally { spy.mockRestore(); syncBuiltinESMExports(); }
});

test('an agent with OneDrive storage gets an app-only sync response', async () => {
  await saveSettings({ folder: ctx.root, agentAccess: 'write', storage: { kind: 'onedrive', path: 'invented' } });
  const desk = createDesk({ who: 'agent' });
  expect(await desk.syncNow()).toMatchObject({ ok: false, problem: { message: 'Sync OneDrive in the app.' } });
});

test('recovery clears abandoned files owned by this desk and keeps other writers’ temp files', async () => {
  await put(ctx, 'a.md', 'before');
  await setup();
  await put(ctx, 'a.md', 'after');
  const remote = new FolderRemote(remoteRoot, step => {
    if (step === 'remote trash prepare') throw new Error('stopped');
  });
  expect((await service({ target: target(), remote: () => remote }).syncNow()).ok).toBe(false);
  const trash = path.join(remoteRoot, '.notebook-trash');
  const pending = (await fs.readdir(trash)).find(name => name.startsWith('replace-'));
  expect(pending).toBeDefined();
  const other = '.notebook-tmp-0123456789abcdef0123456789abcdef-invented';
  await fs.writeFile(path.join(trash, other), 'another writer');
  const legacy = path.join(trash, 'pending-legacy');
  await fs.mkdir(legacy);
  await fs.writeFile(path.join(legacy, 'move.json'), JSON.stringify({ rel: 'a.md', expected: hashBytes(bytes('before')) }));
  await fs.utimes(legacy, new Date(0), new Date(0));
  // 0.2.0 left these next to the notes.
  const old = path.join(remoteRoot, '.notebook-tmp-old'), fresh = path.join(remoteRoot, '.notebook-tmp-fresh');
  await fs.writeFile(old, 'after');
  await fs.utimes(old, new Date(0), new Date(0));
  await fs.writeFile(fresh, 'being written');
  expect((await service({ target: target() }).syncNow()).ok).toBe(true);
  expect((await fs.readdir(remoteRoot)).filter(name => name.startsWith('.notebook-tmp-'))).toEqual(['.notebook-tmp-fresh']);
  const remaining = await fs.readdir(trash);
  expect(remaining).toEqual(expect.arrayContaining([other, hashBytes(bytes('before'))]));
  expect(remaining).not.toContain(pending);
  expect(remaining).not.toContain('pending-legacy');
});

test('an old leftover that the storage cannot rename does not stop the sync', async () => {
  await put(ctx, 'a.md', 'before');
  await put(ctx, 'b.md', 'to remove');
  await setup();
  const leftover = path.join(remoteRoot, '.notebook-trash', 'pending-legacy');
  await fs.mkdir(leftover, { recursive: true });
  await fs.writeFile(path.join(leftover, 'move.json'), JSON.stringify({ rel: 'c.md', expected: hashBytes(bytes('old')) }));
  await fs.utimes(leftover, new Date(0), new Date(0));
  await put(ctx, 'a.md', 'after');
  await del(ctx, 'b.md');
  // A OneDrive mount of GNOME renames files, but no folders.
  const real = mutableFs.rename;
  const spy = vi.spyOn(mutableFs, 'rename').mockImplementation(async (from, to) => {
    if (String(from).startsWith(remoteRoot) && (await fs.lstat(from)).isDirectory()) throw Object.assign(new Error('EXDEV: cross-device link not permitted, rename'), { code: 'EXDEV' });
    return real(from, to);
  });
  syncBuiltinESMExports();
  try {
    expect(await service({ target: target() }).syncNow()).toMatchObject({ ok: true });
  } finally { spy.mockRestore(); syncBuiltinESMExports(); }
  expect(await fs.readFile(path.join(remoteRoot, 'a.md'), 'utf8')).toBe('after');
  await expect(fs.lstat(path.join(remoteRoot, 'b.md'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('another computer can sync first after a replacement stops with the original name missing', async () => {
  await put(ctx, 'a.md', 'before');
  await setup();
  const peer = path.join(dir, 'peer');
  await fs.mkdir(peer);
  const opened = await downloadDesk(new FolderRemote(remoteRoot), peer);
  if (!opened.ok) throw new Error(opened.problem.message);
  await put(ctx, 'a.md', 'after');
  const remote = new FolderRemote(remoteRoot, step => {
    if (step === 'remote move to trash') throw new Error('stopped');
  });
  expect((await service({ target: target(), remote: () => remote }).syncNow()).ok).toBe(false);
  const second = new SyncService(opened.value, { deviceName: 'peer', target: target() });
  expect((await second.syncNow()).ok).toBe(true);
  expect(await text(peer, 'a.md')).toBe('before');
  expect(await text(remoteRoot, 'a.md')).toBe('before');
  expect((await service({ target: target() }).syncNow()).ok).toBe(true);
  expect(await text(remoteRoot, 'a.md')).toBe('after');
});

test('a caught interruption after moving remote bytes to trash can be retried', async () => {
  await put(ctx, 'a.md', 'before');
  await setup();
  await put(ctx, 'a.md', 'after');
  const remote = new FolderRemote(remoteRoot, step => {
    if (step === 'remote move to trash') throw new Error('injected interruption');
  });
  const sync = service({ target: target(), remote: () => remote });
  expect((await sync.syncNow()).ok).toBe(false);
  expect((await service({ target: target() }).syncNow()).ok).toBe(true);
  expect((await readBytes(remoteRoot, 'a.md'))?.bytes.toString()).toBe('after');
  expect(await fs.readFile(path.join(remoteRoot, '.notebook-trash', hashBytes(bytes('before'))), 'utf8')).toBe('before');
});

/** A folder remote that runs `during` in the middle of every transfer of `name`. */
function typingRemote(name: string, during: () => Promise<void>, when: 'upload' | 'download' | 'written'): FolderRemote {
  const remote = new FolderRemote(remoteRoot);
  const replace = remote.replace.bind(remote);
  const read = remote.read.bind(remote);
  let reads = 0;
  let done = false;
  const once = async () => { if (!done) { done = true; await during(); } };
  remote.replace = async (rel, contents, expected) => {
    if (when === 'upload' && rel === name) await once();
    return replace(rel, contents, expected);
  };
  remote.read = async rel => {
    // The first read of a changed file is the scan, the second is just before it is applied.
    if (rel === name && ++reads === 2 && when === 'download') await once();
    return read(rel);
  };
  return remote;
}
const text = async (root: string, rel: string) => (await readBytes(root, rel))?.bytes.toString();

test('a save while its upload is in flight is sent next, not turned against itself', async () => {
  await put(ctx, 'm.md', 'paragraph 0');
  await setup();
  await put(ctx, 'm.md', 'paragraph 1');
  const sync = service({ target: target(), remote: () => typingRemote('m.md', () => put(ctx, 'm.md', 'paragraph 1 and 2'), 'upload') });
  expect((await sync.syncNow()).ok).toBe(true);
  expect(await text(remoteRoot, 'm.md')).toBe('paragraph 1');
  expect((await sync.syncNow()).ok).toBe(true);
  expect(await sync.listConflicts()).toEqual([]);
  expect(await text(ctx.root, 'm.md')).toBe('paragraph 1 and 2');
  expect(await text(remoteRoot, 'm.md')).toBe('paragraph 1 and 2');
});

test('a save just before a download lands is left alone and becomes a normal conflict', async () => {
  await put(ctx, 'm.md', 'base');
  await setup();
  await fs.writeFile(path.join(remoteRoot, 'm.md'), 'from the other computer');
  const sync = service({ target: target(), remote: () => typingRemote('m.md', () => put(ctx, 'm.md', 'typed meanwhile'), 'download') });
  expect(await sync.syncNow()).toMatchObject({ ok: true, value: { status: 'idle' } });
  expect(await text(ctx.root, 'm.md')).toBe('typed meanwhile');
  expect((await sync.syncNow()).ok).toBe(true);
  expect(await sync.listConflicts()).toMatchObject([{ text: 'from the other computer', copyText: 'typed meanwhile' }]);
});

test('a save on top of a fresh download is sent, not turned into a conflict', async () => {
  await put(ctx, 'm.md', 'base');
  await setup();
  await fs.writeFile(path.join(remoteRoot, 'm.md'), 'from the other computer');
  let typed = false;
  const sync = service({ target: target(), afterStep: async step => {
    if (step === 'local replace' && !typed) { typed = true; await put(ctx, 'm.md', 'from the other computer, and more'); }
  } });
  expect((await sync.syncNow()).ok).toBe(true);
  expect((await sync.syncNow()).ok).toBe(true);
  expect(await sync.listConflicts()).toEqual([]);
  expect(await text(remoteRoot, 'm.md')).toBe('from the other computer, and more');
});

async function conflictOn(rel: string, mine: string, theirs: string): Promise<SyncService> {
  await put(ctx, rel, mine);
  await fs.mkdir(path.dirname(path.join(remoteRoot, rel)), { recursive: true });
  await fs.writeFile(path.join(remoteRoot, rel), theirs);
  await fs.writeFile(path.join(remoteRoot, 'desk.json'), marker);
  return setup();
}
async function keepBoth(sync: SyncService): Promise<void> {
  const [found] = await sync.listConflicts();
  expect((await sync.resolveConflict(found!.id, 'both', found!.version, found!.copyVersion)).ok).toBe(true);
}

test('keep both on the loose tasks leaves every task in Tasks.md, the unchanged ones once', async () => {
  const sync = await conflictOn('Tasks.md', '- [ ] shared\n- [ ] Laptop task\n', '- [ ] shared\n- [ ] Office task');
  await keepBoth(sync);
  expect(await text(ctx.root, 'Tasks.md')).toBe('- [ ] shared\n- [ ] Office task\n- [ ] Laptop task\n');
  expect(await listFolder(ctx.root)).toEqual(['Tasks.md', 'desk.json']);
});

test('keep both on a paper leaves Zotero pointing at the paper that owns the highlights', async () => {
  const paper = (words: string) => '---\nid: p-orig\ntitle: Invented drift\nyear: 2030\nzoteroKeys:\n  - AAAA1111\n---\n## My notes\n' + words + '\n';
  const sync = await conflictOn('Papers/drift.md', paper('train words'), paper('office words'));
  await keepBoth(sync);
  expect(await text(ctx.root, 'Papers/drift.md')).toBe(paper('office words'));
  const other = (await listFolder(ctx.root)).find(name => name.startsWith('Papers/') && name !== 'Papers/drift.md')!;
  const copy = parseNote(other, (await text(ctx.root, other))!, '')!;
  expect(copy.id).not.toBe('p-orig');
  expect(copy.title).toMatch(/^Invented drift \(copy [a-f0-9]{6}\)$/);
  expect(copy.properties['zoteroKeys']).toEqual([]);
  expect(copy.body).toContain('train words');
});

test('keep both twice over the same words still works', async () => {
  const note = (words: string) => '---\nid: m1\ndate: 2030-01-01\n---\n' + words;
  const sync = await conflictOn('Meetings/a.md', note('mine'), note('theirs'));
  const [found] = await sync.listConflicts();
  await put(ctx, 'Meetings/a (copy ' + found!.copyVersion.slice(0, 6) + ').md', note('an earlier copy').replace('m1', 'm2'));
  await keepBoth(sync);
  expect((await listFolder(ctx.root)).filter(name => name.startsWith('Meetings/'))).toHaveLength(3);
});

test.each(['removed here, edited there', 'edited here, removed there'])('a paper %s is kept with its highlights and summaries', async which => {
  const paper = (words: string) => '---\nid: p1\ntitle: Invented drift\n---\n## My notes\n' + words + '\n';
  const highlights = '{"importedAt":"2030-01-01"}';
  await put(ctx, 'Papers/drift.md', paper('before'));
  await put(ctx, 'Highlights/drift.json', highlights);
  const summary = '---\nid: summary1\npaper: p1\nof: notes\nat: "2030-01-01"\nsource: test\n---\nSummary';
  await put(ctx, 'Summaries/drift (notes).md', summary);
  const sync = await setup();
  if (which === 'removed here, edited there') {
    await del(ctx, 'Papers/drift.md');
    await del(ctx, 'Highlights/drift.json');
    await del(ctx, 'Summaries/drift (notes).md');
    await fs.writeFile(path.join(remoteRoot, 'Papers/drift.md'), paper('after'));
  } else {
    await put(ctx, 'Papers/drift.md', paper('after'));
    await fs.unlink(path.join(remoteRoot, 'Papers/drift.md'));
    await fs.unlink(path.join(remoteRoot, 'Highlights/drift.json'));
    await fs.unlink(path.join(remoteRoot, 'Summaries/drift (notes).md'));
  }
  expect((await sync.syncNow()).ok).toBe(true);
  for (const root of [ctx.root, remoteRoot]) {
    expect(await text(root, 'Papers/drift.md')).toBe(paper('after'));
    expect(await text(root, 'Highlights/drift.json')).toBe(highlights);
    expect(await text(root, 'Summaries/drift (notes).md')).toBe(summary);
  }
});

/** "Keep both" on the loose tasks: `synced` keeps the name, `other` is added. */
async function bothLists(synced: string, other: string): Promise<string> {
  const sync = await conflictOn('Tasks.md', other, synced);
  await keepBoth(sync);
  return (await text(ctx.root, 'Tasks.md'))!;
}
const lineBefore = (list: string, words: string, like: RegExp) =>
  list.slice(0, list.indexOf(words)).split('\n').slice(0, -1).filter(line => like.test(line)).at(-1);

test('keep both on tasks leaves a sub-task under its parent', async () => {
  const list = await bothLists('- [ ] Order parts\n- [ ] Call lab\n- [ ] Book room\n', '- [ ] Order parts\n  - [ ] M3 screws\n- [ ] Call lab\n');
  expect(lineBefore(list, 'M3 screws', /./)).toBe('- [ ] Order parts');
});
test('keep both on tasks leaves a task under its heading', async () => {
  const list = await bothLists('## Lab\n- [ ] a\n## Home\n- [ ] h\n', '## Lab\n- [ ] a\n- [ ] new lab task\n## Home\n- [ ] h\n');
  expect(lineBefore(list, 'new lab task', /^## /)).toBe('## Lab');
});
test.each(['\n', '\r\n'])('keep both on tasks adds nothing inside a code block left open (%j)', async eol => {
  const list = await bothLists(['- [ ] a', '```', 'code', ''].join(eol), ['- [ ] a', '- [ ] extra task', ''].join(eol));
  expect(tasksIn(parseNote('Tasks.md', list, '')!).map(t => t.text)).toEqual(['a', 'extra task']);
  expect(lines(list).filter(line => line.fenced).map(line => line.text)).toEqual(['```', 'code', '```']);
});

test('a write immediately after verification does not get cached as our upload', async () => {
  await put(ctx, 'a.md', 'before');
  await setup();
  await put(ctx, 'a.md', 'during');
  const remote = new FolderRemote(remoteRoot, async step => {
    if (step === 'remote publish') {
      const file = path.join(remoteRoot, 'a.md');
      await fs.writeFile(file, 'latest');
      await fs.utimes(file, new Date(), new Date(Date.now() + 1000));
    }
  });
  const sync = service({ target: target(), remote: () => remote });
  expect((await sync.syncNow()).ok).toBe(true);
  expect((await sync.syncNow()).ok).toBe(true);
  expect(await text(ctx.root, 'a.md')).toBe('latest');
});

test('a change made elsewhere while a slower file still travels is seen by the next automatic run', async () => {
  await put(ctx, 'a.md', 'one');
  await put(ctx, 'b.md', 'one');
  await setup();
  await put(ctx, 'a.md', 'two');
  await put(ctx, 'b.md', 'two');
  const remote = new FolderRemote(remoteRoot);
  const replace = remote.replace.bind(remote);
  remote.replace = async (rel, contents, expected) => {
    if (rel !== 'b.md') return replace(rel, contents, expected);
    // Long after a.md has arrived, the other computer changes it.
    await vi.waitFor(async () => expect(await fs.readFile(path.join(remoteRoot, 'a.md'), 'utf8')).toBe('two'), 20_000);
    await new Promise(resolve => setTimeout(resolve, 100));
    await fs.writeFile(path.join(remoteRoot, 'a.md'), 'from the other computer');
    return replace(rel, contents, expected);
  };
  const sync = service({ target: target(), remote: () => remote });
  expect((await sync.syncNow(false)).ok).toBe(true);
  expect((await sync.syncNow(false)).ok).toBe(true);
  expect(await text(ctx.root, 'a.md')).toBe('from the other computer');
});

test('typing on while a conflict is settled on slow storage makes one copy', async () => {
  await put(ctx, 'm.md', 'base');
  await setup();
  await put(ctx, 'm.md', 'mine');
  await fs.writeFile(path.join(remoteRoot, 'm.md'), 'theirs');
  const remote = new FolderRemote(remoteRoot);
  const replace = remote.replace.bind(remote);
  let saves = 0;
  remote.replace = async (...args) => {
    if (saves < 4) await put(ctx, 'm.md', 'typed ' + ++saves);
    return replace(...args);
  };
  const sync = service({ target: target(), remote: () => remote });
  for (let pass = 0; pass < 6; pass++) expect((await sync.syncNow()).ok).toBe(true);
  expect(await sync.listConflicts()).toMatchObject([{ copyText: 'mine' }]);
  await equalFolders(ctx.root, remoteRoot);
});

test('a removal that arrived by sync stays for 90 days though its name is used again', async () => {
  await put(ctx, 'Weekly.md', 'last week');
  await setup();
  // The desk marks what sync replaces.
  const sync = new SyncService({ ...ctx, why: 'sync' }, { deviceName: 'test', target: target() });
  await fs.unlink(path.join(remoteRoot, 'Weekly.md'));
  expect((await sync.syncNow()).ok).toBe(true);
  await put(ctx, 'Weekly.md', 'next week');
  await put(ctx, 'Weekly.md', 'next week, edited');
  await pruneHistory(ctx, 1);
  expect(await readHistory(ctx, hashBytes(bytes('last week')))).toEqual(bytes('last week'));
});

test('first upload reports completed files and lets a local save finish while the rest travels', async () => {
  for (let i = 0; i < 8; i++) await put(ctx, 'note-' + i + '.md', 'invented ' + i);
  const remote = new FolderRemote(remoteRoot);
  const actual = remote.replace.bind(remote);
  let release!: () => void, arrived!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { arrived = resolve; });
  remote.replace = async (...args) => {
    if (args[0] === 'note-6.md') { arrived(); await blocked; }
    return actual(...args);
  };
  const sync = service({ remote: () => remote });
  const connection = sync.connectStorage(target());
  await started;
  try {
    expect(await sync.getSyncState()).toMatchObject({ status: 'syncing', progress: { completed: 6, total: 8 } });
    const at = performance.now();
    await put(ctx, 'new.md', 'while uploading');
    expect(performance.now() - at).toBeLessThan(2000); // Slow computers too: the other side answers only after this.
    sync.localChanged();
  } finally { release(); }
  expect((await connection).ok).toBe(true);
  const nextRun = vi.spyOn(sync, 'syncNow');
  sync.start(true);
  try { expect(nextRun).not.toHaveBeenCalled(); }
  finally { sync.stop(); }
});

test('manual state reports an invalid local file', async () => {
  await setup();
  const sync = service({ target: target(), manual: true });
  // Windows normal users cannot create file symlinks; a directory junction is also rejected as a symlink.
  if (process.platform === 'win32') await fs.symlink(dir, path.join(ctx.root, 'odd'), 'junction');
  else await fs.symlink('desk.json', path.join(ctx.root, 'odd.md'));
  expect(await sync.getSyncState()).toMatchObject({ status: 'error', problem: { code: 'storage' } });
});

test('valid legend wins over malformed JSON on either side', async () => {
  const rel = 'Highlights/legend.json';
  await put(ctx, rel, JSON.stringify({ importedAt: '2030-01-01T00:00:00Z' }));
  const sync = await setup();
  for (const badLocal of [true, false]) {
    const valid = JSON.stringify({ importedAt: badLocal ? '2031-01-01T00:00:00Z' : '2032-01-01T00:00:00Z' });
    await put(ctx, rel, badLocal ? '{' : valid);
    await fs.writeFile(path.join(remoteRoot, rel), badLocal ? valid : '{');
    expect((await sync.syncNow()).ok).toBe(true);
    expect((await readBytes(ctx.root, rel))?.bytes.toString()).toBe(valid);
    expect(await fs.readFile(path.join(remoteRoot, rel), 'utf8')).toBe(valid);
  }
});

test('a desk that already has a case or Unicode clash still syncs every other file and reports the clash', async () => {
  await put(ctx, 'Thoughts/rig.md', 'old local');
  await put(ctx, 'Thoughts/other.md', 'base other');
  const sync = await setup();

  // Local vs remote clash (as left by a pre-fix Linux case-only rename).
  await del(ctx, 'Thoughts/rig.md');
  await put(ctx, 'Thoughts/Rig.md', 'renamed local');
  await put(ctx, 'Thoughts/other.md', 'edited local');
  await fs.writeFile(path.join(remoteRoot, 'Thoughts/from-remote.md'), 'remote note');

  const first = await sync.syncNow();
  expect(first).toMatchObject({ ok: false, problem: { message: expect.stringContaining('Thoughts/Rig.md') as string } });
  if (!first.ok) expect(first.problem.message).toContain('Thoughts/rig.md');
  // Everything else synced in both directions; neither clashing file was lost.
  expect(await text(remoteRoot, 'Thoughts/other.md')).toBe('edited local');
  expect(await text(ctx.root, 'Thoughts/from-remote.md')).toBe('remote note');
  expect(await text(ctx.root, 'Thoughts/Rig.md')).toBe('renamed local');
  expect(await text(remoteRoot, 'Thoughts/rig.md')).toBe('old local');

  // Both clashing files on the same side (a remote that can hold both names) still lets other edits sync.
  const folder = new FolderRemote(remoteRoot);
  const extra = bytes('remote clash');
  const clashingRemote: Remote = {
    id: folder.id,
    list: async () => [...await folder.list(), 'Thoughts/Rig.md'].sort(),
    read: async rel => rel === 'Thoughts/Rig.md' ? { bytes: extra, version: hashBytes(extra) } : folder.read(rel),
    replace: (rel, contents, expected) => folder.replace(rel, contents, expected),
    remove: (rel, expected) => folder.remove(rel, expected),
  };
  await put(ctx, 'Thoughts/other.md', 'edited with remote clash');
  const remoteSecond = await service({ target: target(), remote: () => clashingRemote }).syncNow();
  expect(remoteSecond).toMatchObject({ ok: false, problem: { message: expect.stringContaining('Thoughts/Rig.md') as string } });
  expect(await text(remoteRoot, 'Thoughts/other.md')).toBe('edited with remote clash');

  // Both clashing files on the same side (local) — skipped on Windows where NTFS cannot hold both rig.md and Rig.md.
  if (process.platform !== 'win32') {
    await put(ctx, 'Thoughts/rig.md', 'both here');
    await put(ctx, 'Thoughts/other.md', 'edited again');
    const second = await sync.syncNow();
    expect(second).toMatchObject({ ok: false, problem: { message: expect.stringContaining('Thoughts/Rig.md') as string } });
    expect(await text(remoteRoot, 'Thoughts/other.md')).toBe('edited again');
  }

  // Once the clash is fixed, sync returns to idle and finishes cleanly.
  await del(ctx, 'Thoughts/Rig.md');
  await put(ctx, 'Thoughts/Rig 2.md', 'renamed local');
  expect((await sync.syncNow()).ok).toBe(true);
  expect((await sync.getSyncState()).status).toBe('idle');
  await equalFolders(ctx.root, remoteRoot);
});

test('renaming capitals only on a connected desk syncs without a name clash', async () => {
  const desk = createDesk({ who: 'user' });
  const localDir = path.join(dir, 'case-desk');
  const storageDir = path.join(dir, 'case-remote');
  await fs.mkdir(storageDir);
  expect((await desk.createDesk(localDir)).ok).toBe(true);
  const made = await desk.addWork({ title: 'rig' });
  if (!made.ok) throw new Error(made.problem.message);
  expect((await desk.connectStorage({ kind: 'folder', path: storageDir })).ok).toBe(true);
  expect((await desk.updateWork(made.value.id, { title: 'Rig' })).ok).toBe(true);
  expect((await desk.syncNow()).ok).toBe(true);
  expect((await desk.listWork())[0]?.title).toBe('Rig');
  await equalFolders(localDir, storageDir);
});

test('removal approval holds the sync guard during its scan', async () => {
  for (let i = 0; i < 8; i++) await put(ctx, 'a' + i + '.md', 'version ' + i);
  await setup();
  for (let i = 0; i < 7; i++) await fs.unlink(path.join(remoteRoot, 'a' + i + '.md'));
  const folder = new FolderRemote(remoteRoot);
  const sync = service({ target: target(), remote: () => folder });
  expect((await sync.syncNow()).ok).toBe(true);
  const first = await sync.getSyncState();
  let entered!: () => void, release!: () => void;
  const scanning = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const list = folder.list.bind(folder);
  vi.spyOn(folder, 'list').mockImplementationOnce(async () => {
    entered();
    await gate;
    return list();
  });
  const approving = sync.approveRemovals(first.removals!.runId);
  await scanning;
  expect(await sync.syncNow()).toMatchObject({ ok: false, problem: { code: 'busy' } });
  expect(await sync.approveRemovals(first.removals!.runId)).toMatchObject({ ok: false });
  release();
  expect((await approving).ok).toBe(true);
  expect(await listFolder(ctx.root)).toEqual(['a7.md', 'desk.json']);
});

test('a slow media upload starts after the note is sent', async () => {
  await setup();
  const clip = 'Media/Example clip.webm';
  const note = 'Thoughts/Example.md';
  await put(ctx, clip, 'invented clip bytes');
  await put(ctx, note, '[Clip](../Media/Example%20clip.webm)');
  // Pause as soon as the folder remote goes to publish the clip.
  let sawClip = false;
  class SlowFolder extends FolderRemote {
    override async replace(...args: Parameters<FolderRemote['replace']>) {
      if (args[0] === clip) {
        sawClip = true;
        expect((await readBytes(remoteRoot, note))?.bytes.toString()).toContain('../Media/Example%20clip.webm');
      }
      return super.replace(...args);
    }
  }
  const sync = service({ target: target(), remote: () => new SlowFolder(remoteRoot) });
  expect(await sync.syncNow()).toMatchObject({ ok: true });
  expect(sawClip).toBe(true);
  expect((await readBytes(remoteRoot, clip))?.bytes.toString()).toBe('invented clip bytes');
});

test('stopped after a file was sent or brought, and typed on: no conflict with one\'s own words', async () => {
  await put(ctx, 'a.md', 'first');
  await put(ctx, 'b.md', 'first');
  await setup();
  for (const [rel, stop] of [['a.md', 'remote replace'], ['b.md', 'local replace']] as const) {
    if (rel === 'a.md') await put(ctx, rel, 'second');
    else await fs.writeFile(path.join(remoteRoot, rel), 'second');
    const stopped = service({ target: target(), manual: true, afterStep: step => { if (step === stop) throw new Error('stopped'); } });
    expect((await stopped.syncNow()).ok).toBe(false);
    await put(ctx, rel, 'second and more');
    const sync = service({ target: target(), manual: true });
    expect(await sync.syncNow()).toMatchObject({ ok: true, value: { conflicts: 0 } });
    expect((await readBytes(remoteRoot, rel))?.bytes.toString()).toBe('second and more');
  }
});

test('two computers that send the same words at once make no conflict', async () => {
  await fs.writeFile(path.join(remoteRoot, 'a.md'), 'before');
  const expected = await readBytes(remoteRoot, 'a.md');
  const remote = new FolderRemote(remoteRoot, async step => { if (step === 'remote trash prepare') await fs.writeFile(path.join(remoteRoot, 'a.md'), 'same'); });
  expect(await remote.replace('a.md', bytes('same'), expected)).toBe(true);
  expect(await listFolder(remoteRoot)).toEqual(['a.md']);
});

test('stopped after a file was sent or brought, and another computer wrote on: no conflict', async () => {
  await put(ctx, 'a.md', 'first');
  await put(ctx, 'b.md', 'first');
  await setup();
  for (const [rel, stop] of [['a.md', 'remote replace'], ['b.md', 'local replace']] as const) {
    if (rel === 'a.md') await put(ctx, rel, 'second');
    else await fs.writeFile(path.join(remoteRoot, rel), 'second');
    const stopped = service({ target: target(), manual: true, afterStep: step => { if (step === stop) throw new Error('stopped'); } });
    expect((await stopped.syncNow()).ok).toBe(false);
    const other = new FolderRemote(remoteRoot);
    expect(await other.replace(rel, bytes('second and more'), await other.read(rel))).toBe(true);
    expect(await service({ target: target(), manual: true }).syncNow()).toMatchObject({ ok: true, value: { conflicts: 0 } });
    expect((await readBytes(ctx.root, rel))?.bytes.toString()).toBe('second and more');
  }
  // Stopped before it was sent, and another computer changed it: both did.
  await put(ctx, 'a.md', 'from here');
  const stopped = service({ target: target(), manual: true, remote: () => {
    const remote = new FolderRemote(remoteRoot);
    remote.replace = async () => { throw new Error('stopped'); };
    return remote;
  } });
  expect((await stopped.syncNow()).ok).toBe(false);
  const other = new FolderRemote(remoteRoot);
  expect(await other.replace('a.md', bytes('from there'), await other.read('a.md'))).toBe(true);
  expect(await service({ target: target(), manual: true }).syncNow()).toMatchObject({ ok: true, value: { conflicts: 1 } });
});

test.each(['listing', 'stat', 'reading'] as const)('a note that another device is just replacing in the storage (%s): sync waits for it by itself', async way => {
  await put(ctx, 'a.md', 'before');
  await setup();
  await fs.writeFile(path.join(remoteRoot, 'a.md'), 'from Windows');
  let busy = 2;
  const folder = () => {
    const remote = new FolderRemote(remoteRoot, undefined, 1);
    const list = remote.list.bind(remote), read = remote.read.bind(remote), hints = remote.hints.bind(remote);
    remote.list = async () => { const names = await list(); return way === 'listing' && busy-- > 0 ? names.filter(rel => rel !== 'a.md') : names; };
    remote.hints = async (...args) => {
      if (way === 'stat' && busy-- > 0) throw Object.assign(new Error('ENOENT: no such file or directory, lstat'), { code: 'ENOENT', path: path.join(remoteRoot, 'a.md') });
      return hints(...args);
    };
    remote.read = async rel => {
      return way === 'reading' && rel === 'a.md' && busy-- > 0 ? null : read(rel);
    };
    return remote;
  };
  const sync = service({ target: target(), remote: folder, settle: 1 });
  expect(await sync.syncNow()).toMatchObject({ ok: true, value: { status: 'idle' } });
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('from Windows');

  // It stays so: said in plain words, and the note is still here.
  busy = Infinity;
  await put(ctx, 'b.md', 'more');
  await fs.writeFile(path.join(remoteRoot, 'a.md'), 'later');
  expect(await sync.syncNow()).toMatchObject({ ok: false, problem: { message: expect.stringMatching(/^The storage is still taking in changes from another device \(a\.md\)\. Nothing was lost\. Sync again in a minute\.$/) as string } });
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('from Windows');
});

test('draft PDF checks also work with the phone’s bytes and file times', async () => {
  const desk = createDesk({ who: 'user' });
  const created = await desk.createDesk(path.join(dir, 'pdf-desk'));
  if (!created.ok) throw new Error(created.problem.message);
  const draft = await desk.addDraft({ title: 'Sample report' });
  if (!draft.ok) throw new Error(draft.problem.message);
  const pdf = new TextEncoder().encode('%PDF-1.4\n%%EOF');
  expect((await desk.keepDraftPdf(draft.value.id, pdf)).ok).toBe(true);
  expect((await desk.keepDraftPdf(draft.value.id, new Uint8Array(10))).ok).toBe(false);
  const file = path.join(ctx.root, 'example.pdf');
  await fs.writeFile(file, pdf);
  expect(isWholePdf((await readBytes(ctx.root, 'example.pdf'))!.bytes)).toBe(true);
  const folder = path.join(dir, 'linked');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'main.tex'), '\\documentclass{article}');
  await fs.writeFile(path.join(folder, 'main.pdf'), pdf);
  // Links are set by the computer. Exercise the reader with the phone's file times.
  const { id } = draft.value;
  await writeLinks(created.value.deskId!, { [id]: { folder, main: 'main.tex', pdf: 'main.pdf' } });
  expect((await desk.getDraft(draft.value.id))?.pdf?.at).toMatch(/^\d{4}-/);
});

test('a batch of missing notes gets one fresh listing after one pause, and the returned names stay', async () => {
  const notes = ['one.md', 'two.md', 'three.md'];
  for (const name of notes) await put(ctx, name, 'before');
  await setup();
  const folder = new FolderRemote(remoteRoot);
  const real = folder.list.bind(folder);
  const list = vi.spyOn(folder, 'list');
  const phases: string[] = [];
  const sync = service({ target: target(), remote: () => folder, manual: true, onChange: state => {
    if (state.progress?.text === 'Waiting for the storage…') phases.push(state.status);
  } });
  const pause = vi.spyOn(StorageWait.prototype, 'pause');
  try {
    expect((await sync.syncNow()).ok).toBe(true);
    expect(pause).not.toHaveBeenCalled();
    list.mockClear();
    await Promise.all(notes.map(name => fs.unlink(path.join(remoteRoot, name))));
    list.mockImplementationOnce(real).mockImplementationOnce(async () => {
      expect(await sync.syncNow()).toMatchObject({ ok: false, problem: { code: 'busy' } });
      expect(await sync.disconnectStorage()).toMatchObject({ ok: false, problem: { code: 'busy' } });
      await fs.writeFile(path.join(remoteRoot, notes[0]!), 'edited');
      await fs.writeFile(path.join(remoteRoot, 'renamed.md'), 'before');
      return real();
    });
    expect((await sync.syncNow()).ok).toBe(true);
    expect(list).toHaveBeenCalledTimes(2);
    expect(pause.mock.calls.map(([ms]) => ms)).toEqual([10_000]);
    expect(phases).toEqual(['syncing']);
    expect((await readBytes(ctx.root, notes[0]!))?.bytes.toString()).toBe('edited');
    expect(await listFolder(ctx.root)).toEqual(['desk.json', 'one.md', 'renamed.md']);
    expect(await historyEntries(ctx)).toContainEqual(expect.objectContaining({ path: 'two.md', why: 'removed' }));
  } finally { pause.mockRestore(); }
});

test.each(['gone', 'other'] as const)('a marker that is %s after the pause stops removal', async what => {
  await put(ctx, 'a.md', 'before');
  await setup();
  await fs.unlink(path.join(remoteRoot, 'a.md'));
  const folder = new FolderRemote(remoteRoot);
  const read = folder.read.bind(folder);
  let markers = 0;
  folder.read = async rel => {
    if (rel === 'desk.json' && ++markers === 2) {
      if (what === 'gone') await fs.unlink(path.join(remoteRoot, rel));
      else await fs.writeFile(path.join(remoteRoot, rel), JSON.stringify({ version: 1, id: 'another' }));
    }
    return read(rel);
  };
  const result = await service({ target: target(), remote: () => folder }).syncNow();
  expect(result.ok).toBe(false);
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('before');
});

test('a fresh trash entry for the last agreed bytes gives a replacement up to half a minute', async () => {
  await put(ctx, 'a.md', 'base');
  await setup();
  await fs.mkdir(path.join(remoteRoot, '.notebook-trash'), { recursive: true });
  await fs.rename(path.join(remoteRoot, 'a.md'), path.join(remoteRoot, '.notebook-trash', hashBytes(bytes('base'))));
  const pause = vi.spyOn(StorageWait.prototype, 'pause');
  try {
    const result = await service({ target: target() }).syncNow();
    expect(result.ok).toBe(true);
    expect(pause.mock.calls[0]![0]).toBeGreaterThan(20_000);
    expect(pause.mock.calls[0]![0]).toBeLessThanOrEqual(30_000);
    expect(await readBytes(ctx.root, 'a.md')).toBeNull();
  } finally { pause.mockRestore(); }
});

test('approval stays with the unchanged removals through an interrupted batch', async () => {
  for (let n = 0; n < 10; n++) await put(ctx, n + '.md', 'file ' + n);
  await setup();
  for (let n = 0; n < 10; n++) await fs.unlink(path.join(remoteRoot, n + '.md'));
  let stopped = false;
  const sync = service({ target: target(), afterStep: step => {
    if (!stopped && step === 'local remove') {
      stopped = true;
      throw Object.assign(new Error('on its way'), { code: 'ENOENT', path: path.join(remoteRoot, '1.md') });
    }
  } });
  await sync.syncNow();
  const first = (await sync.getSyncState()).removals!;
  const answer = await sync.approveRemovals(first.runId);
  expect(stopped).toBe(true);
  expect(answer).toMatchObject({ ok: true, value: { status: 'idle' } });
  expect(await listFolder(ctx.root)).toEqual(['desk.json']);
});

test('no waiting on a hash mismatch from a service', async () => {
  await put(ctx, 'other.md', 'stored');
  await setup();
  const folder = new FolderRemote(remoteRoot), reads: string[] = [];
  const provider: Remote = {
    id: folder.id, list: () => folder.list(),
    read: async name => {
      if (name === 'desk.json') return folder.read(name);
      reads.push(name);
      return { bytes: bytes('different'), version: hashBytes(bytes('stored')) };
    },
    replace: async () => false, remove: async () => false,
  };
  const result = await service({ target: target(), remote: () => provider }).syncNow();
  expect(result).toMatchObject({ ok: false, problem: { message: expect.stringContaining('hash') as string } });
  expect(reads).toEqual(['other.md']);
});

test('a retry never adds a second copy of a conflict, even after a stop in the pause', async () => {
  await put(ctx, 'a.md', 'original');
  await setup();
  await put(ctx, 'a.md', 'ours');
  await fs.writeFile(path.join(remoteRoot, 'a.md'), 'theirs');
  let stop = true;
  const waiting = service({ target: target(), afterStep: step => {
    if (step === 'local replace' && stop) {
      stop = false;
      throw Object.assign(new Error('on the way'), { code: 'ENOENT', path: path.join(remoteRoot, 'a.md') });
    }
  }, onChange: state => { if (state.progress?.text === 'Waiting for the storage…') throw new Error('interrupted'); } });
  expect(await waiting.syncNow()).toMatchObject({ ok: false, problem: { message: 'interrupted' } });
  const fresh = service({ target: target() });
  expect(await fresh.syncNow()).toMatchObject({ ok: true, value: { conflicts: 1 } });
  expect(await fresh.listConflicts()).toHaveLength(1);
  await equalFolders(ctx.root, remoteRoot);
});

test('approval ends even when a case clash is reported, and approved removals do not pause again', async ({ skip }) => {
  for (let n = 0; n < 10; n++) await put(ctx, n + '.md', 'file ' + n);
  await put(ctx, 'Clash.md', 'upper');
  await setup();
  await put(ctx, 'clash.md', 'lower');
  skip((await fs.readdir(ctx.root)).filter(name => /^clash\.md$/i.test(name)).length < 2, 'This disk has one file for both names.');
  for (let n = 0; n < 10; n++) await fs.unlink(path.join(remoteRoot, n + '.md'));
  const sync = service({ target: target() });
  const asked = await sync.syncNow();
  expect(asked).toMatchObject({ ok: true, value: { status: 'needsApproval' } });
  const pause = vi.spyOn(StorageWait.prototype, 'pause');
  try {
    const applied = await sync.approveRemovals(asked.ok ? asked.value.removals!.runId : '');
    expect(applied.ok).toBe(false); // case clash reported
    expect(pause).not.toHaveBeenCalled();
  } finally { pause.mockRestore(); }
  // Restoring those 10 files, syncing them back and deleting them again must ask again.
  for (let n = 0; n < 10; n++) await put(ctx, n + '.md', 'file ' + n);
  await sync.syncNow();
  for (let n = 0; n < 10; n++) await fs.unlink(path.join(remoteRoot, n + '.md'));
  expect(await sync.syncNow()).toMatchObject({ ok: true, value: { status: 'needsApproval' } });
});

test('a cloud listing omission is retried when the file can still be read', async () => {
  await put(ctx, 'a.md', 'base');
  await setup();
  const folder = new FolderRemote(remoteRoot);
  let omit = true, lists = 0;
  const provider: Remote = {
    id: folder.id,
    list: async () => {
      lists++;
      const names = await folder.list();
      if (omit) { omit = false; return names.filter(n => n !== 'a.md'); }
      return names;
    },
    read: rel => folder.read(rel),
    replace: (rel, b, e) => folder.replace(rel, b, e),
    remove: (rel, e) => folder.remove(rel, e),
  };
  const sync = service({ target: { kind: 'onedrive', path: 'folder' }, remote: () => provider });
  expect(await sync.syncNow()).toMatchObject({ ok: true, value: { status: 'idle' } });
  expect(lists).toBe(2);
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('base');
});

test('a locally edited note missing during a folder replacement gap waits so both versions stay', async () => {
  await put(ctx, 'a.md', 'base');
  await setup();
  await put(ctx, 'a.md', 'local edit');
  await fs.mkdir(path.join(remoteRoot, '.notebook-trash'), { recursive: true });
  await fs.rename(path.join(remoteRoot, 'a.md'), path.join(remoteRoot, '.notebook-trash', hashBytes(bytes('base'))));
  const folder = new FolderRemote(remoteRoot);
  const real = folder.list.bind(folder);
  let lists = 0;
  folder.list = async () => {
    if (++lists === 2) await fs.writeFile(path.join(remoteRoot, 'a.md'), 'remote edit');
    return real();
  };
  const texts: string[] = [];
  const sync = service({ target: target(), remote: () => folder, onChange: state => {
    if (state.progress?.text) texts.push(state.progress.text);
  } });
  expect(await sync.syncNow()).toMatchObject({ ok: true, value: { conflicts: 1 } });
  expect(lists).toBe(2);
  // Waiting ends before the second scan starts.
  const waited = texts.indexOf('Waiting for the storage…');
  expect(waited).toBeGreaterThan(-1);
  expect(texts[waited + 1]).toBe('Looking at the storage…');
  const [conflict] = await sync.listConflicts();
  expect(conflict).toMatchObject({ text: 'remote edit', copyText: 'local edit' });
});
