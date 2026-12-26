import { vi, test, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pair } from './computers';
import { BOX_NAMES } from '../../src/node/box';
import { SyncService, downloadDesk } from '../../src/node/sync';
import { a, b, phone, start, type, text, storage, place, trouble, quiet, same, must, dir } from './boxDesks';
import { FolderRemote, StorageWait } from '../../src/node/remotes/folder';

const counts = vi.hoisted(() => new Map<string, number>());
/** How often the mount lists a file that it does not have. */
const ghost = vi.hoisted(() => ({ times: 0, name: 'gone.md' }));
const mount = vi.hoisted(() => ({
  listed: undefined as ((folder: string, names: string[]) => Promise<string[]>) | undefined,
  hidden: '', code: 'ENOENT',
}));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const count = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  const operations = ['mkdir', 'lstat', 'stat', 'rename', 'rm', 'readdir'] as const;
  const wrapped = Object.fromEntries(operations.map(name => [name, (...args: unknown[]) => {
    count(name); return Reflect.apply(actual[name], actual, args) as Promise<unknown>;
  }]));
  const readdir = wrapped['readdir']!;
  return {
    ...actual, ...wrapped,
    lstat: async (...args: unknown[]) => {
      if (args[0] === mount.hidden) throw Object.assign(new Error(mount.code), { code: mount.code, path: args[0] });
      return wrapped['lstat']!(...args);
    },
    readdir: async (...args: unknown[]) => {
      const names = await readdir(...args);
      if (mount.listed && !args[1]) return mount.listed(String(args[0]), names as string[]);
      return ghost.times && String(args[0]).endsWith('Work') && ghost.times-- ? [...names as string[], ghost.name] : names;
    },
    link: () => { count('link'); return Promise.reject(Object.assign(new Error('Mock mount refuses hard links'), { code: 'EPERM' })); },
    open: async (...args: Parameters<typeof actual.open>) => {
      count('open');
      const handle = await actual.open(...args);
      for (const name of ['readFile', 'writeFile', 'sync', 'close', 'stat'] as const) {
        const original = handle[name].bind(handle);
        Object.defineProperty(handle, name, { value: (...args: unknown[]) => {
          count('handle.' + name); return Reflect.apply(original, undefined, args) as Promise<unknown>;
        } });
      }
      return handle;
    },
  };
});

test('remote calls per new, changed and removed file on a mount without hard links', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'folder-operations-'));
  try {
    await fs.mkdir(join(root, 'Notes'));
    const remote = new FolderRemote(root);
    const rel = 'Notes/note.md';
    const measure = async (label: string, max: number, operation: () => Promise<boolean>) => {
      counts.clear();
      expect(await operation()).toBe(true);
      const result = Object.fromEntries([...counts].sort());
      const total = [...counts.values()].reduce((a,b) => a+b, 0);
      console.log(label, JSON.stringify(result), 'total', total);
      expect(total).toBeLessThanOrEqual(max);
    };
    await measure('new', 27, () => remote.replace(rel, Buffer.from('first words'), null));
    const first = (await remote.read(rel))!;
    await measure('changed', 78, () => remote.replace(rel, Buffer.from('second words'), first));
    const second = (await remote.read(rel))!;
    await measure('removed', 56, () => remote.remove(rel, second));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('the mount may keep a trash name in its list forever without a wait', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'folder-ghost-'));
  try {
    await fs.mkdir(join(root, 'Work'));
    await fs.writeFile(join(root, 'Work/note.md'), 'x');
    // For as long as the mount is there (user's OneDrive folder, 26 Dec 2026).
    Object.assign(ghost, { times: Infinity, name: '4'.repeat(64) });
    expect(await new FolderRemote(root, undefined, 60_000).list()).toEqual(['Work/note.md']);
  } finally {
    Object.assign(ghost, { times: 0, name: 'gone.md' });
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a name that the mount lists and does not have: it looks again, then goes on without it, and it is no removal', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'folder-ghost-'));
  try {
    await fs.mkdir(join(root, 'Work'));
    await fs.writeFile(join(root, 'Work/note.md'), 'x');
    const remote = new FolderRemote(root, undefined, 1);
    for (const times of [2, Infinity]) {
      Object.assign(ghost, { times, name: 'data' });
      expect(await remote.list()).toEqual(['Work/note.md']);
    }
    // A note of the desk that is listed and cannot be reached: the sync stops, nothing is removed.
    ghost.name = 'other.md';
    expect(await remote.list()).toEqual(['Work/note.md']);
    expect(await remote.confirmMissing('Work/other.md')).toBe(false);
    ghost.times = 0;
    await remote.list();
    expect(await remote.confirmMissing('Work/other.md')).toBe(true);
    // The folder itself is not there: as before, and at once.
    await expect(new FolderRemote(join(root, 'none'), undefined, 60_000).list()).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    Object.assign(ghost, { times: 0, name: 'gone.md' });
    await fs.rm(root, { recursive: true, force: true });
  }
});

const hashName = 'f'.repeat(64);
const note = 'Work/x.md';
const storageFolder = () => new FolderRemote(storage(), undefined, 1);
const oneNote = () => start(() => type(a, note, 'first'));

test('a real hash name, a listed but unreadable note and a folder, on a new and an open desk', async () => {
  await oneNote();
  const root = storage(), folder = storageFolder();
  await fs.writeFile(join(root, hashName), 'a file');
  await fs.mkdir(join(root, 'Work', hashName));
  await fs.writeFile(join(root, 'Work', hashName, 'real.md'), 'in a folder');
  await fs.writeFile(join(root, 'other.md'), 'ready');
  try {
    mount.hidden = join(root, note);
    const service = new SyncService(b.use(), { deviceName: 'b', manual: true, target: { kind: 'folder', path: root }, remote: () => folder });
    const first = must(await service.syncNow());
    expect(first.problem?.message).toBe('1 file is not here yet: Work/x.md. It comes with the next sync.');
    expect(await text(b, note)).toBe('first');
    expect(await text(b, 'other.md')).toBe('ready');
    expect(await text(b, hashName)).toBe('a file');
    expect(await text(b, 'Work/' + hashName + '/real.md')).toBe('in a folder');
    const reads: string[] = [];
    const read = folder.read.bind(folder);
    folder.read = async rel => { reads.push(rel); return read(rel); };
    const to = join(dir, 'unpacked');
    const failed = await downloadDesk(folder, to);
    expect(failed).toMatchObject({ ok: false, problem: { message: 'Not everything could be read yet: Work/x.md. Try again in a minute.' } });
    expect(reads).toEqual(['desk.json']);
    folder.read = read;
    expect(await fs.readdir(to)).toEqual([]);
    mount.hidden = join(root, 'Work');
    await type(b, note, 'my edit');
    expect(must(await service.syncNow()).problem?.message).toContain('Work');
    expect(await fs.readFile(join(root, note), 'utf8')).toBe('first');
    mount.hidden = '';
    must(await downloadDesk(folder, to));
    expect(await fs.readFile(join(to, note), 'utf8')).toBe('first');
    expect(must(await service.syncNow()).problem).toBeNull();
    expect(await fs.readFile(join(root, note), 'utf8')).toBe('my edit');
  } finally { mount.hidden = ''; }
});

test.each(['ENOENT', 'EACCES', 'EIO'])('a listed phone file cannot be reached (%s): leave the three files alone', async code => {
  await oneNote();
  await type(phone, note, 'from the phone');
  await phone.sync();
  const folder = storageFolder(), beside = folder.beside()!;
  const before = await fs.readFile(place('phone'));
  try {
    mount.hidden = place('phone');
    mount.code = code;
    a.use();
    await expect(beside.stamps()).rejects.toThrow('cannot be reached');
    await expect(a.box.setUp(beside)).rejects.toThrow('cannot be reached');
    await expect(a.box.remove(beside)).rejects.toThrow('cannot be reached');
    await type(a, 'other.md', 'local');
    trouble.log = [];
    const synced = await a.sync();
    expect(synced).toMatchObject({ status: 'idle', lastSyncAt: expect.any(String) as string, problem: { message: expect.stringContaining('cannot be reached') as string } });
    expect(trouble.log).toEqual([]);
    expect(await fs.readFile(join(storage(), 'other.md'), 'utf8')).toBe('local');
    expect(await fs.readFile(place('phone'))).toEqual(before);
  } finally { mount.hidden = ''; mount.code = 'ENOENT'; }
  expect((await a.sync()).problem).toBeNull();
  expect(await text(a, note)).toBe('from the phone');
});

test('setup and removal explain an unreachable phone file, while disconnecting still works', async () => {
  const [client] = await pair(async () => undefined);
  const desk = client.use();
  const { folder } = must(await desk.setUpPhone());
  const phoneFile = join(folder, BOX_NAMES.phone);
  const before = await fs.readFile(phoneFile);
  try {
    mount.hidden = phoneFile;
    const unreachable = { ok: false, problem: { message: expect.stringContaining('cannot be reached') as string } };
    expect(await desk.removePhone()).toMatchObject(unreachable);
    expect(await desk.setUpPhone()).toMatchObject(unreachable);
    expect((await desk.getSettings()).storage).toMatchObject({ kind: 'folder' });
    expect((await desk.phoneStatus()).on).toBe(true);
    expect(await fs.readFile(phoneFile)).toEqual(before);
    // Disconnecting a storage never asks for the phone files, even when the mount is away.
    expect(await desk.disconnectStorage()).toMatchObject({ ok: true, value: { status: 'off' } });
    expect((await desk.getSettings()).storage).toBeNull();
  } finally { mount.hidden = ''; }
});

test('broken phone files allow setup and removal without opening pictures, while untaken phone changes still block removal', async () => {
  await oneNote();
  a.use();
  const beside = storageFolder().beside()!;
  const opened: string[] = [];
  const fetch = beside.fetch.bind(beside);
  beside.fetch = (name, to) => { opened.push(name); return fetch(name, to); };
  await fs.writeFile(place('notes'), 'truncated');
  await fs.writeFile(place('pictures'), 'truncated');
  await a.box.setUp(beside);
  expect(opened).not.toContain(BOX_NAMES.pictures);
  await a.sync();
  // Whole phone changes still stop removal.
  await type(phone, note, 'from phone');
  await phone.sync();
  opened.length = 0;
  expect(await a.box.remove(beside)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  expect(opened).not.toContain(BOX_NAMES.pictures);
  // A reached but broken phone file can be removed (and setup succeeds without throwing).
  await fs.writeFile(place('phone'), 'broken');
  await a.box.setUp(beside);
  expect(await a.box.remove(beside)).toEqual({ ok: true, value: null });
});

test('phone stamp wait stays separate from the sync minute and never fails a good write', async () => {
  await oneNote();
  a.use();
  const folder = storageFolder();
  await folder.wait.pause(60_000, note);
  const beside = folder.beside()!;
  const realStamps = beside.stamps.bind(beside);
  const before = (await realStamps())!;
  // Stale stat for every check after the write.
  beside.stamps = async () => new Map(before);
  const tmp = join(dir, 'fresh.zip');
  await fs.writeFile(tmp, 'new whole content');
  expect(await beside.store(BOX_NAMES.notes, tmp)).toBeNull();
  expect(await fs.readFile(place('notes'), 'utf8')).toBe('new whole content');
});

test('unreadable listed note still runs phone sync unless that note was changed here', async () => {
  await oneNote();
  const root = storage();
  await fs.writeFile(join(root, 'Work/new.md'), 'coming');
  a.use();
  let afterRuns = 0;
  const runSync = () => new SyncService(a.ctx, {
    deviceName: 'a', manual: true, target: { kind: 'folder', path: root }, box: a.box,
    afterRun: async () => { afterRuns++; return false; },
    remote: () => storageFolder(),
  });
  try {
    // Unknown unreadable file: lastSyncAt, afterRun and phone sync all run.
    mount.hidden = join(root, 'Work/new.md');
    await type(a, 'other.md', 'for phone');
    const s1 = must(await runSync().syncNow());
    expect(s1).toMatchObject({ status: 'idle', lastSyncAt: expect.any(String) as string, problem: { message: expect.stringContaining('Work/new.md') as string } });
    expect(afterRuns).toBe(1);
    await phone.sync();
    expect(await text(phone, 'other.md')).toBe('for phone');
    // Known unreadable file, unchanged here: phone sync still runs.
    mount.hidden = join(root, note);
    await type(a, 'other.md', 'for phone 2');
    const s2 = must(await runSync().syncNow());
    expect(s2).toMatchObject({ status: 'idle', lastSyncAt: expect.any(String) as string, problem: { message: expect.stringContaining(note) as string } });
    await phone.sync();
    expect(await text(phone, 'other.md')).toBe('for phone 2');
    // Known unreadable file, changed here: phone sync waits without failing or looping.
    await type(a, note, 'edited while hidden');
    await type(a, 'other.md', 'waits for phone');
    const s3 = must(await runSync().syncNow());
    expect(s3).toMatchObject({ status: 'idle', lastSyncAt: expect.any(String) as string, problem: { message: expect.stringContaining(note) as string } });
    await phone.sync();
    expect(await text(phone, 'other.md')).toBe('for phone 2');
  } finally { mount.hidden = ''; }
});

test('automatic sync over a pretended hour stays calm with a subfolder, a ghost name or away phone files', async () => {
  await oneNote();
  const root = storage();
  const hour = async (prepare: () => Promise<void>, cleanup: () => Promise<void>) => {
    await prepare();
    const realTimer = globalThis.setTimeout;
    vi.useFakeTimers();
    try {
      a.use();
      const t0 = Date.now();
      let runs = 0, busy = false;
      const seen: string[] = [];
      const sync = new SyncService(a.ctx, {
        deviceName: 'a', target: { kind: 'folder', path: root }, box: a.box, settle: 1,
        remote: () => { runs++; return storageFolder(); },
        onChange: state => { if (state.status === 'idle') seen.push(state.problem?.message ?? ''); },
      });
      const realSync = sync.syncNow.bind(sync);
      sync.syncNow = (...args) => {
        busy = true;
        return realSync(...args).finally(() => { busy = false; });
      };
      const settle = async () => {
        for (let n = 0; n < 200 && busy; n++) {
          await vi.advanceTimersByTimeAsync(1);
          await new Promise(resolve => realTimer(resolve, 1));
        }
        expect(busy).toBe(false);
      };
      sync.start();
      await settle();
      // Check 2 s after each run (would fire any 1.5 s self-retrigger), then jump to each 10-minute mark.
      for (let i = 1; i <= 6; i++) {
        await vi.advanceTimersByTimeAsync(2000);
        await settle();
        await vi.advanceTimersByTimeAsync(Math.max(0, t0 + i * 600_000 - Date.now()));
        await settle();
      }
      sync.stop();
      return { runs, state: await sync.getSyncState(), seen };
    } finally {
      vi.useRealTimers();
      await cleanup();
    }
  };
  // (a) Subfolder beside the zips: ignored, no problem, 7 runs (start + 6 every 10 min).
  const sub = join(root + ' phone', 'extra');
  const withSub = await hour(() => fs.mkdir(sub, { recursive: true }).then(() => undefined), () => fs.rm(sub, { recursive: true, force: true }));
  expect(withSub.runs).toBe(7);
  expect(withSub.state).toMatchObject({ status: 'idle', problem: null, lastSyncAt: expect.any(String) as string });
  // (b) One name listed forever: 7 runs, says it once per state, never stuck on Waiting.
  const forever = join(root, 'Work/forever.md');
  const withGhost = await hour(
    async () => { await fs.writeFile(forever, 'waiting'); mount.hidden = forever; },
    async () => { mount.hidden = ''; await fs.rm(forever, { force: true }); },
  );
  expect(withGhost.runs).toBe(7);
  expect(withGhost.state).toMatchObject({ status: 'idle', progress: undefined, lastSyncAt: expect.any(String) as string, problem: { message: '1 file is not here yet: Work/forever.md. It comes with the next sync.' } });
  // (c) Phone files away: 7 runs (no 1.5 s loop), says so, desk itself stays idle with lastSyncAt.
  const withAway = await hour(async () => { mount.hidden = place('phone'); }, async () => { mount.hidden = ''; });
  expect(withAway.runs).toBe(7);
  expect(withAway.state).toMatchObject({ status: 'idle', progress: undefined, lastSyncAt: expect.any(String) as string, problem: { message: 'The phone files cannot be reached now. Try again in a minute.' } });
});

test('ordinary removal and rename from another device finish in one press (no pause on rename)', async () => {
  await start(async () => {
    await type(a, 'Work/keep.md', '---\nid: keep-1\ndate: 2026-01-01\n---\nhello\n');
    await type(a, 'Work/drop.md', '---\nid: drop-1\ndate: 2026-01-01\n---\nbye\n');
  });
  const pause = vi.spyOn(StorageWait.prototype, 'pause');
  try {
    // Rename on a (same agreed bytes under a new name): b syncs in one press with 0 pause.
    const body = (await text(a, 'Work/keep.md'))!;
    await type(a, 'Work/renamed.md', body);
    await fs.rm(join(a.ctx.root, 'Work/keep.md'));
    await a.sync();
    pause.mockClear();
    expect((await b.sync()).status).toBe('idle');
    expect(pause).not.toHaveBeenCalled();
    expect(await text(b, 'Work/keep.md')).toBeNull();
    expect(await text(b, 'Work/renamed.md')).toBe(body);
    // Removal on a: b syncs in one press with one pause (up to 30 s for fresh trash).
    await fs.rm(join(a.ctx.root, 'Work/drop.md'));
    await a.sync();
    pause.mockClear();
    expect((await b.sync()).status).toBe('idle');
    expect(pause).toHaveBeenCalledTimes(1);
    expect(pause.mock.calls[0]![0]).toBeLessThanOrEqual(30_000);
    expect(await text(b, 'Work/drop.md')).toBeNull();
  } finally { pause.mockRestore(); }
});

test('one minute covers all the rounds, scans and phone stamps together', async () => {
  const wait = new StorageWait(undefined, 1);
  await wait.pause(59_000, note);
  await wait.pause(1000, note);
  await expect(wait.pause(1, note)).rejects.toThrow('Sync again in a minute.');
});

test('two computers and a phone agree through a replacement, stale names, a shorter ZIP and one removal on Windows', async () => {
  await start(async () => {
    await type(a, note, 'first');
    await type(a, 'Work/remove.md', 'obsolete');
  });
  const file = join(storage(), note), work = join(storage(), 'Work');
  const old = join(dir, 'held.md');
  try {
    let pending = '';
    mount.listed = async (folder, names) => {
      if (folder !== work) return names;
      if (pending && !names.includes('x.md')) {
        const next = pending;
        pending = '';
        await fs.writeFile(file, next);
      }
      return [...names, '0'.repeat(64)];
    };
    for (const step of ['published', 'between names', 'replacement arrives during confirmation']) {
      const words = 'edit ' + step;
      if (step === 'published') await fs.writeFile(file, words);
      else {
        await fs.rename(file, old);
        if (step === 'between names') pending = words;
        else {
          let seen = 0;
          mount.listed = async (folder, names) => {
            if (folder !== work) return names;
            if (++seen === 2) await fs.writeFile(file, words);
            return [...names, '0'.repeat(64)];
          };
        }
      }
      await b.sync();
      await a.sync();
      await phone.sync();
      expect(await text(b, note)).toBe(words);
    }
    trouble.uncut = true;
    await type(phone, note, 'a long note from the phone'.repeat(1000));
    await phone.sync();
    const size = (await fs.stat(place('phone'))).size;
    await type(phone, note, 'short');
    await phone.sync();
    expect((await fs.stat(place('phone'))).size).toBe(size);
    await fs.unlink(join(work, 'remove.md'));
    expect((await b.sync(true)).removals).toBeNull();
    expect(await text(b, 'Work/remove.md')).toBeNull();
    await quiet();
    expect(await same()).toEqual({ 'desk.json': expect.any(String) as string, [note]: 'short' });
  } finally { mount.listed = undefined; }
});

test('the same minute covers repeated scans, the computer’s cleanup and phone sync', async () => {
  await oneNote();
  a.use();
  const root = storage(), folder = storageFolder();
  let scans = 0, rounds = 0, waiting = 0;
  const list = folder.list.bind(folder);
  folder.list = async () => {
    const names = await list();
    return ++scans % 4 === 0 ? names : names.filter(name => name !== note);
  };
  const box = a.box;
  const step = vi.spyOn(box, 'run').mockImplementation(async () => { rounds++; return 'again' as const; });
  try {
    const sync = new SyncService(a.ctx, { target: { kind: 'folder', path: root }, deviceName: 'a', box,
      remote: () => folder, afterRun: async () => true, onChange: state => {
        if (state.progress?.text === 'Waiting for the storage…') waiting++;
      } });
    expect(await sync.syncNow()).toMatchObject({ ok: false, problem: { message: expect.stringContaining('Sync again in a minute.') as string } });
    expect(waiting).toBe(12);
    expect(rounds).toBe(3);
    expect(await text(a, note)).toBe('first');
  } finally { step.mockRestore(); }
});
