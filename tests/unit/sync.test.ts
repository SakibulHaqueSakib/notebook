import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import mutableFs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { hashBytes, readBytes, readHistory, replaceFile, removeFile, withLock } from '../../src/node/files';
import type { FileContext } from '../../src/node/files';
import { FolderRemote, listFolder } from '../../src/node/remotes/folder';
import type { Remote, RemoteFile } from '../../src/node/remotes/folder';
import { createDesk } from '../../src/node/desk';
import { saveSettings } from '../../src/node/settings';
import { downloadDesk, SyncService } from '../../src/node/sync';
import type { SyncOptions } from '../../src/node/sync';

let dir: string;
let ctx: FileContext;
let remoteRoot: string;
const marker = Buffer.from(JSON.stringify({ version: 1, id: 'invented-desk' }));
const bytes = (text: string) => Buffer.from(text);
const target = () => ({ kind: 'folder' as const, path: remoteRoot });
const service = (options: Partial<SyncOptions> = {}) => new SyncService(ctx, { deviceName: 'test', ...options });
async function put(context: FileContext, rel: string, text: string): Promise<void> {
  await withLock(context.deskId, async () => {
    const old = await readBytes(context.root, rel);
    expect((await replaceFile(context, rel, bytes(text), old?.version ?? null)).ok).toBe(true);
  });
}
async function del(context: FileContext, rel: string): Promise<void> {
  await withLock(context.deskId, async () => {
    const old = await readBytes(context.root, rel);
    if (old) expect((await removeFile(context, rel, old.version)).ok).toBe(true);
  });
}
async function setup(): Promise<SyncService> {
  const sync = service();
  expect((await sync.connectStorage(target())).ok).toBe(true);
  return sync;
}
async function equalFolders(a: string, b: string): Promise<void> {
  const files = await listFolder(a);
  expect(await listFolder(b)).toEqual(files);
  await Promise.all(files.map(async rel => {
    expect(await readBytes(a, rel)).toEqual(await readBytes(b, rel));
  }));
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'desk-sync-'));
  ctx = { root: path.join(dir, 'local'), deskId: 'invented-desk' };
  remoteRoot = path.join(dir, 'remote');
  await fs.mkdir(ctx.root);
  await fs.mkdir(remoteRoot);
  await fs.writeFile(path.join(ctx.root, 'desk.json'), marker);
  vi.stubEnv('THESIS_DESK_STATE', path.join(dir, 'state'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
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
  const runner = service({ target: target(), remote: () => faulty });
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
  await fs.symlink(ctx.root, path.join(remoteRoot, 'unsafe'));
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
  expect(await fs.readFile(path.join(remoteRoot, '.thesis-desk-trash', hashBytes(bytes('racing'))), 'utf8')).toBe('racing');
});

test('real process kills after each durable sync step converge and retain each version', async () => {
  async function run(stop: number): Promise<number> {
    await fs.rm(ctx.root, { recursive: true, force: true });
    await fs.rm(remoteRoot, { recursive: true, force: true });
    await fs.rm(path.join(dir, 'state'), { recursive: true, force: true });
    await fs.mkdir(ctx.root);
    await fs.mkdir(remoteRoot);
    await fs.writeFile(path.join(ctx.root, 'desk.json'), marker);
    await put(ctx, 'a.md', 'base');
    await put(ctx, 'b.md', 'obsolete');
    await put(ctx, 'c.md', 'original');
    await put(ctx, 'd.md', 'before download');
    await put(ctx, 'e.md', 'before remote removal');
    await put(ctx, 'Highlights/f.json', '{"importedAt":"2026-01-01"}');
    await setup();
    await put(ctx, 'a.md', 'local edit');
    await fs.writeFile(path.join(remoteRoot, 'a.md'), 'remote edit');
    await del(ctx, 'b.md');
    await put(ctx, 'c.md', 'local upload');
    await fs.writeFile(path.join(remoteRoot, 'd.md'), 'remote download');
    await fs.unlink(path.join(remoteRoot, 'e.md'));
    await put(ctx, 'Highlights/f.json', '{"importedAt":"2026-03-01"}');
    await fs.writeFile(path.join(remoteRoot, 'Highlights/f.json'), '{"importedAt":"2026-02-01"}');
    const syncUrl = new URL('../../src/node/sync.ts', import.meta.url).href;
    const folderUrl = new URL('../../src/node/remotes/folder.ts', import.meta.url).href;
    const countFile = path.join(dir, 'steps');
    const script = `
      import { registerHooks } from 'node:module';
      import { writeFileSync } from 'node:fs';
      registerHooks({ resolve(specifier, context, next) {
        try { return next(specifier, context); }
        catch (error) {
          if (specifier.startsWith('.') && error.code === 'ERR_MODULE_NOT_FOUND') return next(specifier + '.ts', context);
          throw error;
        }
      } });
      const { SyncService } = await import(${JSON.stringify(syncUrl)});
      const { FolderRemote } = await import(${JSON.stringify(folderUrl)});
      let steps = 0;
      const afterStep = () => {
        writeFileSync(${JSON.stringify(countFile)}, String(++steps));
        if (steps === ${stop}) process.kill(process.pid, 'SIGKILL');
      };
      const sync = new SyncService(${JSON.stringify(ctx)}, {
        deviceName: 'test', target: ${JSON.stringify(target())}, afterStep,
        remote: () => new FolderRemote(${JSON.stringify(remoteRoot)}, afterStep)
      });
      const result = await sync.syncNow();
      if (!result.ok) { console.error(result); process.exitCode = 1; }
    `;
    const child = spawn(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', script], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const [code, signal] = await once(child, 'exit') as [number | null, NodeJS.Signals | null];
    if (stop === Infinity) expect(code, stderr).toBe(0);
    else expect(signal, stderr).toBe('SIGKILL');
    const steps = Number(await fs.readFile(countFile, 'utf8'));
    const resumed = service({ target: target() });
    expect((await resumed.syncNow()).ok).toBe(true);
    await equalFolders(ctx.root, remoteRoot);
    const conflicts = await resumed.listConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ text: 'remote edit', copyText: 'local edit' });
    for (const [rel, text] of [['c.md', 'local upload'], ['d.md', 'remote download'], ['Highlights/f.json', '{"importedAt":"2026-03-01"}']]) {
      expect((await readBytes(ctx.root, rel!))?.bytes.toString()).toBe(text);
    }
    for (const rel of ['b.md', 'e.md']) expect(await readBytes(ctx.root, rel)).toBeNull();
    const trash = path.join(remoteRoot, '.thesis-desk-trash');
    for (const name of await fs.readdir(trash)) {
      // A kill during a write leaves its temp file; those are ignored everywhere.
      if (name.startsWith('.thesis-desk-tmp-')) continue;
      if (name.startsWith('pending-')) {
        expect(await readBytes(trash, name + '/data')).toBeNull();
      } else expect(hashBytes(await fs.readFile(path.join(trash, name)))).toBe(name);
    }
    for (const text of ['obsolete', 'original', '{"importedAt":"2026-02-01"}']) {
      expect(await fs.readFile(path.join(trash, hashBytes(bytes(text))), 'utf8')).toBe(text);
    }
    expect(await readHistory(ctx, hashBytes(bytes('base')))).toEqual(bytes('base'));
    expect(await readHistory(ctx, hashBytes(bytes('obsolete')))).toEqual(bytes('obsolete'));
    expect(await readHistory(ctx, hashBytes(bytes('original')))).toEqual(bytes('original'));
    expect(await readHistory(ctx, hashBytes(bytes('before download')))).toEqual(bytes('before download'));
    expect(await readHistory(ctx, hashBytes(bytes('before remote removal')))).toEqual(bytes('before remote removal'));
    expect(await readHistory(ctx, hashBytes(bytes('{"importedAt":"2026-02-01"}')))).toEqual(bytes('{"importedAt":"2026-02-01"}'));
    return steps;
  }
  const steps = await run(Infinity);
  expect(steps).toBeGreaterThan(10);
  for (let step = 1; step <= steps; step++) await run(step);
}, 120_000);

test('two computers, 500 seeded rounds of edits, removals and renames retain every version', async () => {
  const other: FileContext = { deskId: ctx.deskId, root: path.join(dir, 'other') };
  await fs.mkdir(other.root);
  await fs.writeFile(path.join(other.root, 'desk.json'), marker);
  const contexts = [ctx, other];
  const states = [path.join(dir, 'state'), path.join(dir, 'other-state')];
  const syncs: SyncService[] = [];
  for (const [index, context] of contexts.entries()) {
    vi.stubEnv('THESIS_DESK_STATE', states[index]);
    const sync = new SyncService(context, { deviceName: 'computer-' + index });
    expect((await sync.connectStorage(target())).ok).toBe(true);
    syncs.push(sync);
  }
  let seed = 712367;
  const random = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % max;
  };
  const allVersions = new Set<string>();
  const names = ['a.md', 'b.md', 'c.md', 'd.md'];
  async function checkVersions(): Promise<void> {
    const found = new Set<string>();
    for (const root of [...contexts.map(c => c.root), remoteRoot]) {
      const files = await listFolder(root);
      await Promise.all(files.map(async rel => {
        const file = await readBytes(root, rel);
        if (file) found.add(file.version);
      }));
    }
    const archives = [
      ...states.map(state => path.join(state, 'desks', ctx.deskId, 'history')),
      path.join(remoteRoot, '.thesis-desk-trash'),
    ];
    for (const archive of archives) {
      const entries = await fs.readdir(archive).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === 'ENOENT') return [];
        throw cause;
      });
      for (const name of entries) found.add(name);
    }
    for (const hash of allVersions) expect(found.has(hash), 'lost version ' + hash).toBe(true);
  }
  async function syncComputer(index: number): Promise<void> {
    vi.stubEnv('THESIS_DESK_STATE', states[index]);
    const result = await syncs[index]!.syncNow();
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (result.ok && result.value.removals) {
      expect((await syncs[index]!.approveRemovals(result.value.removals.runId)).ok).toBe(true);
    }
  }
  for (let round = 0; round < 500; round++) {
    for (const index of [0, 1]) {
      vi.stubEnv('THESIS_DESK_STATE', states[index]);
      const context = contexts[index]!;
      const rel = names[random(names.length)]!;
      const choice = random(13);
      if (choice < 7) {
        const text = 'invented version ' + round + ' ' + index;
        await put(context, rel, text);
        allVersions.add(hashBytes(bytes(text)));
      } else if (choice < 10) {
        await del(context, rel);
      } else {
        const old = await readBytes(context.root, rel);
        const destination = names[random(names.length)]!;
        if (old && destination !== rel && !await readBytes(context.root, destination)) {
          await withLock(context.deskId, async () => {
            expect((await replaceFile(context, destination, old.bytes, null)).ok).toBe(true);
            expect((await removeFile(context, rel, old.version)).ok).toBe(true);
          });
        }
      }
    }
    const first = random(7) % 2;
    await syncComputer(first);
    if (random(3) !== 0) await syncComputer(1 - first);
    await checkVersions();
  }
  await syncComputer(0);
  await syncComputer(1);
  await syncComputer(0);
  await equalFolders(ctx.root, remoteRoot);
  await equalFolders(other.root, remoteRoot);
  await checkVersions();
  // Verify archive names actually identify the contents.
  for (const archive of [...states.map(state => path.join(state, 'desks', ctx.deskId, 'history')), path.join(remoteRoot, '.thesis-desk-trash')]) {
    for (const name of await fs.readdir(archive)) {
      expect(hashBytes(await fs.readFile(path.join(archive, name)))).toBe(name);
    }
  }
}, 180_000);

test('slow listing reads run six at a time and report scan progress', async () => {
  await fs.writeFile(path.join(remoteRoot, 'desk.json'), marker);
  for (let i = 0; i < 12; i++) await fs.writeFile(path.join(remoteRoot, 'file' + i + '.md'), 'invented ' + i);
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
        await new Promise(resolve => setTimeout(resolve, 2));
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
  expect(peak).toBe(6);
  expect(progress).toEqual([6, 12, 13]);
});

test('a save finishes in under 100 ms while remote publication hangs', async () => {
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
    expect(performance.now() - at).toBeLessThan(100);
    const state = await sync.getSyncState();
    expect(state.status).toBe('syncing');
    expect(state.progress?.text).toMatch(/^Syncing \d+ of \d+$/);
  } finally { unblock(); await running; }
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('second edit');
  expect((await sync.syncNow()).ok).toBe(true);
});

test('automatic runs skip unchanged bytes; manual and daily runs hash even unchanged hints', async () => {
  await put(ctx, 'a.md', 'one');
  await setup();
  const remote = new FolderRemote(remoteRoot);
  const read = vi.spyOn(remote, 'read');
  const sync = service({ target: target(), remote: () => remote });
  read.mockClear();
  expect((await sync.syncNow(false)).ok).toBe(true);
  expect(read.mock.calls.map(([rel]) => rel)).toEqual(['desk.json', 'desk.json']);
  const file = path.join(remoteRoot, 'a.md');
  const original = await fs.stat(file);
  const hints = await remote.hints(['a.md', 'desk.json']);
  await fs.writeFile(file, 'two');
  await fs.utimes(file, original.atime, original.mtime);
  // Mounts may return exactly the previous hint even after an edit.
  vi.spyOn(remote, 'hints').mockResolvedValue(hints);
  expect((await sync.syncNow(false)).ok).toBe(true);
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('one');
  expect((await sync.syncNow()).ok).toBe(true);
  expect((await readBytes(ctx.root, 'a.md'))?.bytes.toString()).toBe('two');
  await fs.writeFile(file, 'new');
  const now = Date.now;
  vi.spyOn(Date, 'now').mockImplementation(() => now() + 86_400_001);
  try {
    expect((await sync.syncNow(false)).ok).toBe(true);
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
    if (kind === 'partial' || kind === 'partial-error') {
      await fs.writeFile(to, 'truncated');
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
    expect((await remote.read('file.md'))?.bytes.toString() ?? null).toBe(partial ? null : 'complete');
    expect(await fs.readFile(path.join(remoteRoot, '.thesis-desk-trash', old.version), 'utf8')).toBe('old');
    if (partial) {
      const pending = path.join(dir, 'state', 'sync-pending');
      const [record] = await fs.readdir(pending);
      expect(JSON.parse(await fs.readFile(path.join(pending, record!), 'utf8'))).toMatchObject({ rel: 'file.md', bytes: bytes('complete').toString('base64') });
      spy.mockRestore(); syncBuiltinESMExports();
      expect(await remote.replace('file.md', bytes('complete'), null)).toBe(true);
      expect(await fs.readdir(pending)).toEqual([]);
    }
  } finally { spy.mockRestore(); syncBuiltinESMExports(); }
});

test('an agent with OneDrive storage gets an app-only sync response', async () => {
  await saveSettings({ folder: ctx.root, agentAccess: 'write', storage: { kind: 'onedrive', path: 'invented' } });
  const desk = createDesk({ who: 'agent' });
  expect(await desk.syncNow()).toMatchObject({ ok: false, problem: { message: 'Sync OneDrive in the app.' } });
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
  expect(await fs.readFile(path.join(remoteRoot, '.thesis-desk-trash', hashBytes(bytes('before'))), 'utf8')).toBe('before');
});

test('recovery clears a retry record only after reading back its published bytes', async () => {
  const remote = new FolderRemote(remoteRoot, step => {
    if (step === 'remote publish') throw new Error('interrupted after publish');
  });
  await expect(remote.replace('a.md', bytes('complete'), null)).rejects.toThrow('interrupted after publish');
  const pending = path.join(dir, 'state', 'sync-pending');
  expect(await fs.readdir(pending)).toHaveLength(1);
  await new FolderRemote(remoteRoot).recover();
  expect(await fs.readdir(pending)).toEqual([]);
  expect((await remote.read('a.md'))?.bytes.toString()).toBe('complete');
});
