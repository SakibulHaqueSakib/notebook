import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createDesk } from '../../src/node/desk';
import { readLinks, writeLinks } from '../../src/node/draftFiles';
import { deskStateDir, withLock } from '../../src/node/files';
import { checkLinked, rememberFound } from '../../src/node/linkedFiles';
import { clearUploads } from '../../src/node/media';
import { finishMove, moveDesk, placeWarnings, refuseMove } from '../../src/node/place';
import { readSettings, saveSettings } from '../../src/node/settings';
import { newWorkspace, openWorkspace } from '../../src/node/workspace';

let dir: string;
const at = (...parts: string[]) => path.join(dir, ...parts);
const exists = (file: string) => fs.lstat(file).then(() => true, () => false);
async function write(file: string, text: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}
async function files(root: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    const full = path.join(entry.parentPath, entry.name);
    if (entry.isFile()) found[path.relative(root, full)] = await fs.readFile(full, 'utf8');
  }
  return found;
}
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'desk-place-')));
  vi.stubEnv('NOTEBOOK_STATE', at('state'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** A desk with notes and a draft folder inside it. */
async function desk(name = 'desk') {
  const ctx = await newWorkspace(at(name));
  await write(at(name, 'Thoughts', 'Invented.md'), '---\nid: t1\ndate: 2026-01-01\n---\nInvented words\n');
  await write(at(name, 'latex', 'main.tex'), '\\documentclass{article}');
  await withLock(ctx.deskId, () => writeLinks(ctx.deskId, { d1: { folder: at(name, 'latex') }, d2: { folder: at('elsewhere') } }));
  await saveSettings({ folder: ctx.root });
  return ctx;
}

test.each([['rename', false], ['copy', true]])('a stop after any step of a move by %s leaves one whole desk', async (_how, copy) => {
  async function run(stop: number): Promise<number> {
    for (const name of await fs.readdir(dir)) await fs.rm(at(name), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    const ctx = await desk();
    const before = await files(ctx.root);
    const to = at('new', 'Notebook');
    const url = new URL('../../src/node/place.ts', import.meta.url).href;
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
      const { moveDesk } = await import(${JSON.stringify(url)});
      let steps = 0;
      await moveDesk(${JSON.stringify(ctx)}, ${JSON.stringify(to)}, { copy: ${copy}, afterStep: () => {
        writeFileSync(${JSON.stringify(at('steps'))}, String(++steps));
        if (steps === ${stop}) process.kill(process.pid, 'SIGKILL');
      } });
    `;
    const child = spawn(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', script], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const [code] = await once(child, 'exit') as [number | null];
    if (stop === Infinity) expect(code, stderr).toBe(0);
    const steps = Number(await fs.readFile(at('steps'), 'utf8'));
    if (stop !== Infinity) expect(steps, stderr).toBe(stop);

    await finishMove();
    const folder = (await readSettings()).folder!;
    expect([ctx.root, to]).toContain(folder);
    expect((await openWorkspace(folder)).deskId).toBe(ctx.deskId);
    expect(await files(folder), 'step ' + stop).toEqual(before);
    expect(await exists(folder === to ? ctx.root : to), 'the other one, step ' + stop).toBe(false);
    expect(await exists(at('state', 'move.json'))).toBe(false);
    for (const parent of [at(), at('new')]) expect((await fs.readdir(parent).catch(() => [])).filter(name => name.startsWith('.notebook-tmp-'))).toEqual([]);
    const links = await readLinks(ctx.deskId);
    expect(links.d1!.folder).toBe(path.join(folder, 'latex'));
    expect(links.d2!.folder).toBe(at('elsewhere'));
    return steps;
  }
  const steps = await run(Infinity);
  expect(steps).toBeGreaterThanOrEqual(copy ? 8 : 6);
  for (let step = 1; step <= steps; step++) await run(step);
}, 120_000);

test('the old folder goes to the bin, or stays when it holds something the new one does not', async () => {
  let ctx = await desk();
  const binned: string[] = [];
  const moved = await moveDesk(ctx, at('one'), { copy: true, trash: async folder => { binned.push(folder); await fs.rename(folder, at('bin')); } });
  expect(moved).toEqual({ folder: at('one'), kept: null });
  expect(binned).toEqual([ctx.root]);
  expect(await exists(at('bin', 'desk.json'))).toBe(true);

  ctx = await openWorkspace(at('one'));
  const late = await moveDesk(ctx, at('two'), { copy: true, afterStep: async step => { if (step === 'switch') await write(at('one', 'late.md'), 'written by another program'); } });
  expect(late).toEqual({ folder: at('two'), kept: at('one') });
  expect(await fs.readFile(at('one', 'late.md'), 'utf8')).toBe('written by another program');
});

test('a save that comes during the last comparison is never deleted with the old folder', async () => {
  const ctx = await desk();
  // Large enough that the comparison goes on after the save below.
  for (let i = 0; i < 12; i++) await fs.writeFile(at('desk', 'latex', `clip${i}.mp4`), Buffer.alloc(8 * 1024 * 1024, i));
  let saving: Promise<string> | undefined;
  const moved = await moveDesk(ctx, at('moved'), { copy: true, afterStep: step => {
    // An editor that saves the file it has open: it cannot, or its words stay.
    if (step === 'switch') saving = new Promise(done => { setTimeout(() => {
      void fs.writeFile(at('desk', 'Tasks.md'), 'typed late').then(() => done('saved'), (error: NodeJS.ErrnoException) => done(error.code!));
    }, 40); });
  } });
  const result = await saving;
  if (result === 'saved') {
    expect(moved.kept).toBe(ctx.root);
    expect(await fs.readFile(at('desk', 'Tasks.md'), 'utf8')).toBe('typed late');
  } else {
    expect(result).toBe('ENOENT');
    expect(moved.kept).toBeNull();
  }
});
test('an old folder that cannot go to the bin stays, and that is said', async () => {
  const ctx = await desk();
  const before = await files(ctx.root);
  const moved = await moveDesk(ctx, at('moved'), { copy: true, trash: async () => { throw new Error('no bin here'); } });
  expect(moved).toEqual({ folder: at('moved'), kept: ctx.root });
  expect(await files(ctx.root)).toEqual(before);
});
test('a desk does not go into the folder of a draft, but may go away from one inside it', async () => {
  const ctx = await desk();
  await write(at('elsewhere', 'main.tex'), 'x');
  for (const to of [at('elsewhere', 'Notebook'), at('elsewhere', 'deep', 'Notebook')]) expect(await refuseMove(ctx.root, to), to).toMatch(/LaTeX folder/);
  await expect(moveDesk(ctx, at('elsewhere', 'Notebook'))).rejects.toThrow(/LaTeX folder/);
  expect(await refuseMove(ctx.root, at('latex'))).toBeNull();
});
test('links to files in the desk go on after it moved, also there and back', async () => {
  const ctx = await desk();
  await write(at('desk', 'Media', 'data.pdf'), '%PDF-');
  await write(at('desk', 'Media', 'found.pdf'), '%PDF-');
  const link = at('desk', 'Media', 'data.pdf'), other = at('gone', 'found.pdf');
  await rememberFound(other, at('desk', 'Media', 'found.pdf'));
  let now = ctx;
  for (const name of ['two', 'three', 'desk']) {
    now = { ...now, root: (await moveDesk(now, at(name))).folder };
    expect((await checkLinked(link)).path).toBe(at(name, 'Media', 'data.pdf'));
    expect((await checkLinked(other)).path).toBe(at(name, 'Media', 'found.pdf'));
  }
  // Found again after it was moved by hand.
  const user = createDesk({ who: 'user' });
  await user.getSettings();
  await fs.rename(at('desk'), at('hidden'));
  expect((await user.openDesk(at('hidden'))).ok).toBe(true);
  expect((await checkLinked(link)).path).toBe(at('hidden', 'Media', 'data.pdf'));
});
test('what a stopped upload left goes after a day, when the desk opens', async () => {
  const user = createDesk({ who: 'user' });
  await user.createDesk(at('desk'));
  const old = at('desk', 'Media', '.notebook-tmp-media-old'), fresh = at('desk', 'Media', '.notebook-tmp-media-new'), file = at('desk', 'Media', 'a.png');
  for (const name of [old, fresh, file]) await write(name, 'part');
  const before = new Date(Date.now() - 2 * 86_400_000);
  for (const name of [old, file]) await fs.utimes(name, before, before);
  const stop = user.subscribe(() => undefined);
  try { await vi.waitFor(async () => { expect(await exists(old)).toBe(false); }); } finally { stop(); }
  expect([await exists(fresh), await exists(file)]).toEqual([true, true]);
  await clearUploads(at('nowhere'));
});

test('a move waits for a sync that is running', async () => {
  const ctx = await desk();
  let release!: () => void;
  const running = withLock(ctx.deskId + '-sync', () => new Promise<void>(done => { release = done; }));
  // The sync has begun, also on a slow computer.
  await vi.waitFor(() => { expect(release).toBeTypeOf('function'); });
  let done = false;
  const move = moveDesk(ctx, at('moved')).then(() => { done = true; });
  await new Promise(wait => setTimeout(wait, 200));
  expect(done).toBe(false);
  expect(await exists(ctx.root)).toBe(true);
  release();
  await Promise.all([running, move]);
  expect(await exists(at('moved', 'desk.json'))).toBe(true);
});

test('which places a desk cannot go to', async () => {
  const ctx = await desk('home/desk');
  const storage = { kind: 'folder' as const, path: at('cloud', 'storage') };
  await fs.mkdir(storage.path, { recursive: true });
  await write(at('full', 'a.txt'), 'x');
  const why = (to: string, extra = {}) => refuseMove(ctx.root, to, { storage, ...extra });
  for (const to of [ctx.root, path.join(ctx.root, 'sub'), at('home')]) expect(await why(to), to).toMatch(/outside the desk/);
  for (const to of [storage.path, path.join(storage.path, 'sub'), at('cloud')]) expect(await why(to), to).toMatch(/outside the storage/);
  expect(await why(at('state', 'x'))).toMatch(/own files/);
  expect(await why(at('full'))).toMatch(/empty or new/);
  expect(await why(at('full', 'a.txt'))).toMatch(/empty or new/);
  await fs.symlink(ctx.root, at('door'), 'junction');
  expect(await why(at('door', 'sub'))).toMatch(/outside the desk/);
  expect(await why(at('new'), { copy: true, free: async () => 3 })).toMatch(/not enough room/);
  expect(await why(at('new'), { copy: true })).toBeNull();
  await expect(moveDesk(ctx, at('full'))).rejects.toThrow(/empty or new/);
  expect((await readSettings()).folder).toBe(ctx.root);
});

test('a git repository or a cloud folder is allowed, but said first', async () => {
  await write(at('code', '.git', 'HEAD'), 'ref: refs/heads/main');
  await write(at('tree', '.git'), 'gitdir: elsewhere');
  await fs.mkdir(at('empty', '.git'), { recursive: true });
  expect(await placeWarnings(at('tree', 'notes'))).toHaveLength(1);
  expect(await placeWarnings(at('empty', 'notes'))).toEqual([]);
  expect(await placeWarnings(at('code', 'notes'))).toEqual([expect.stringMatching(/git repository/)]);
  for (const name of ['OneDrive', 'OneDrive - Some University', 'Dropbox', 'Google Drive', 'gvfs']) {
    expect(await placeWarnings(at(name, 'Notebook')), name).toEqual([expect.stringMatching(/cloud program/)]);
  }
  expect(await placeWarnings(at('plain', 'Notebook'))).toEqual([]);
  // A desk that is a repository of its own holds no code.
  await write(at('own', '.git', 'HEAD'), 'ref: refs/heads/main');
  expect(await placeWarnings(at('own'))).toEqual([]);
});

test('history and the sync base hold after a move through the desk service', async () => {
  const user = createDesk({ who: 'user' });
  await user.createDesk(at('a'));
  await user.updateSettings({ syncMode: 'manual' });
  await fs.mkdir(at('storage'));
  expect((await user.connectStorage({ kind: 'folder', path: at('storage') })).ok).toBe(true);
  const thought = await user.addThought({ title: 'Kept', body: 'first words' });
  if (!thought.ok) throw new Error(thought.problem.message);
  expect((await user.updateThought(thought.value.id, { body: { text: 'second words', version: thought.value.version } })).ok).toBe(true);
  expect((await user.syncNow()).ok).toBe(true);
  expect(await user.checkPlace(at('a', 'in'), true)).toMatchObject({ ok: false, problem: { message: expect.stringMatching(/outside the desk/) as string } });

  expect(await user.moveDesk(at('b'))).toEqual({ ok: true, value: { folder: at('b'), kept: null } });
  expect((await user.getSettings()).folder).toBe(at('b'));
  expect(await user.listHistory(thought.value.id)).not.toEqual([]);
  expect(await user.syncNow()).toMatchObject({ ok: true });
  expect(await user.listConflicts()).toEqual([]);
  expect(await fs.readFile(at('storage', 'Thoughts', 'Kept.md'), 'utf8')).toContain('second words');
});

test('a desk that is gone is said to be, and finding it keeps its storage', async () => {
  const user = createDesk({ who: 'user' });
  await user.createDesk(at('a'));
  await fs.mkdir(at('storage'));
  await user.connectStorage({ kind: 'folder', path: at('storage') });
  const id = (await user.getSettings()).deskId!;
  await fs.rename(at('a'), at('hidden'));
  expect(await user.getSettings()).toMatchObject({ folder: at('a'), deskMissing: true });
  expect((await user.openDesk(at('a'))).ok).toBe(false);

  expect((await user.openDesk(at('hidden'))).ok).toBe(true);
  expect(await user.getSettings()).toMatchObject({ folder: at('hidden'), deskMissing: false, storage: { kind: 'folder', path: at('storage') } });
  // It could be an older copy: the next sync is a first connection again, which removes nothing.
  expect(await exists(path.join(deskStateDir(id), 'base.json'))).toBe(false);

  // A second copy does not take over the storage.
  await fs.cp(at('hidden'), at('copy'), { recursive: true });
  expect((await user.openDesk(at('copy'))).ok).toBe(true);
  expect((await user.getSettings()).storage).toBeNull();
});

test('another desk in storage: what this one has that it lacks, without ids', async () => {
  const note = (id: string, body: string) => `---\nid: ${id}\ndate: 2026-01-01\n---\n${body}\n`;
  const user = createDesk({ who: 'user' });
  await user.createDesk(at('theirs'));
  await write(at('theirs', 'Thoughts', 'Same.md'), note('b-1', 'alike'));
  await write(at('theirs', 'Thoughts', 'Edited.md'), note('b-2', 'their words'));
  await fs.mkdir(at('storage'));
  const target = { kind: 'folder' as const, path: at('storage') };
  await user.connectStorage(target);
  await user.createDesk(at('mine'));
  await write(at('mine', 'Thoughts', 'Same.md'), note('a-1', 'alike'));
  await write(at('mine', 'Thoughts', 'Edited.md'), note('a-2', 'my words'));
  await write(at('mine', 'Thoughts', 'Only mine.md'), note('a-3', 'mine'));

  expect(await user.previewStorage(target)).toEqual({ ok: false, problem: { code: 'otherDesk', message: 'This folder belongs to another desk. Two desks cannot share it.' } });
  expect(await user.previewDesk(target)).toMatchObject({ ok: true, value: { remoteIsNew: false } });
  expect(await user.compareDesk(target)).toEqual({ ok: true, value: ['Thoughts/Edited.md', 'Thoughts/Only mine.md'] });
  expect((await user.openSyncedDesk(target, at('theirs here'))).ok).toBe(true);
  expect(await user.getSettings()).toMatchObject({ folder: at('theirs here'), storage: target });
  expect(await fs.readFile(at('mine', 'Thoughts', 'Only mine.md'), 'utf8')).toContain('mine');
});

test('the comparison names files, conflict copies and kept versions too, and no more than differs', async () => {
  const note = '---\nid: b-1\ndate: 2026-01-01\n---\nalike\n';
  const highlights = (when: string) => JSON.stringify({ paperId: 'p', importedAt: when, annotations: [] }, null, 2);
  const clip = 'Media/clip 2030-01-01T00-00-00-000Z-0123456789abcdef.mp4';
  const user = createDesk({ who: 'user' });
  await user.createDesk(at('theirs'));
  await fs.mkdir(at('storage'));
  const target = { kind: 'folder' as const, path: at('storage') };
  for (const root of ['theirs', 'mine']) {
    if (root === 'mine') { await user.connectStorage(target); await user.createDesk(at('mine')); }
    await write(at(root, 'Thoughts/Same.md'), note);
    await write(at(root, 'Highlights/p.json'), highlights(root === 'mine' ? '2026-01-01T00:00:00Z' : '2026-02-02T00:00:00Z'));
    await write(at(root, 'Media/same.png'), 'same');
    await write(at(root, 'Media/edited.png'), root);
  }
  expect(await user.compareDesk(target)).toEqual({ ok: true, value: ['Media/edited.png'] });
  await write(at('mine', clip), 'only here');
  await write(at('mine', 'Thoughts/Same (conflict a 2030-01-01 0000 abcdef).md'), note + 'other words');
  for (const file of ['main.tex', 'refs.bib', 'version.json']) await write(at('mine', 'Drafts/versions/d1/2030-01-01 One', file), 'kept');
  expect(await user.compareDesk(target)).toEqual({ ok: true, value: [
    'Drafts/versions/d1/2030-01-01 One', clip, 'Media/edited.png', 'Thoughts/Same (conflict a 2030-01-01 0000 abcdef).md',
  ] });
});
