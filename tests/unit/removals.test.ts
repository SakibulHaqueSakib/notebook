/** What a sync or a copy by hand takes away, when a note is still using it or was changed meanwhile. */
import { expect, test } from 'vitest';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { bringCopy, saveCopy } from '../../src/node/copies';
import { unusedMedia } from '../../src/node/media';
import { listFolder } from '../../src/node/remotes/folder';
import { SyncService } from '../../src/node/sync';
import { dir, files, must, pair, paper, read, store, thought, withPaper, write, type Computer } from './computers';

const at = (c: Computer, rel: string) => path.join(c.ctx.root, rel);
const type = (c: Computer, rel: string, text: string) => () => { writeFileSync(at(c, rel), text); };
const stored = async (folder: string) => (await listFolder(store().path)).filter(rel => rel.startsWith(folder + '/'));
const PLOT = 'Media/plot 2030-01-01T00-00-00-000Z-0123456789abcdef.png';
const shows = `![plot](../Media/${encodeURIComponent(PLOT.slice(6))})`;
const withPlot = async (_desk: unknown, ctx: Computer['ctx']) => {
  await fs.mkdir(path.join(ctx.root, 'Media'), { recursive: true });
  await write({ ctx }, PLOT, 'invented picture');
};
/** As the button in Settings does, with a bin that is nowhere. */
async function binUnused(c: Computer): Promise<string[]> {
  const unused = await unusedMedia(c.ctx.root);
  for (const { file } of unused) await fs.rm(file);
  return unused.map(u => u.path);
}

// ---------- Pictures and files ----------

test('a file binned as unused on one computer stays where a note not synced yet uses it', async () => {
  const [a, b] = await pair(withPlot);
  await write(a, 'Thoughts/n.md', thought('t1', shows));
  expect(await binUnused(b)).toEqual([PLOT]);
  await b.sync();
  await a.sync();
  await b.sync();
  for (const c of [a, b]) expect(await read(c, PLOT)).toBe('invented picture');
});
test('the same when the note is in the storage already, and the computer that binned it syncs', async () => {
  const [a, b] = await pair(withPlot);
  await write(a, 'Thoughts/n.md', thought('t1', shows));
  await a.sync();
  await binUnused(b);
  await b.sync();
  expect(await files(b, 'Media')).toEqual([PLOT]);
  expect(await stored('Media')).toEqual([PLOT]);
});
test('a note that begins to use a file while the sync runs keeps it', async () => {
  const [a, b] = await pair(async (desk, ctx) => { await withPlot(desk, ctx); await write({ ctx }, 'Thoughts/n.md', thought('t1', 'words')); });
  await binUnused(b);
  await b.sync();
  await a.syncWhile(type(a, 'Thoughts/n.md', thought('t1', shows)));
  await a.sync();
  await b.sync();
  for (const c of [a, b]) expect(await files(c, 'Media')).toEqual([PLOT]);
});
test('a file that no note uses goes everywhere, also with the note that used it', async () => {
  const [a, b] = await pair(async (desk, ctx) => { await withPlot(desk, ctx); await write({ ctx }, 'Thoughts/n.md', thought('t1', shows)); });
  await fs.rm(at(b, 'Thoughts/n.md'));
  await binUnused(b);
  await b.sync();
  await a.sync();
  expect(await files(a, 'Media')).toEqual([]);
  expect(await stored('Media')).toEqual([]);
});
test('a copy by hand brings a binned file back with a note that uses it, and only then', async () => {
  const [a, b] = await pair(withPlot);
  const zip = path.join(dir, 'copy.zip');
  const carry = async () => { a.use(); await saveCopy(a.ctx, zip); b.use(); must(await bringCopy(b.ctx, zip, null)); };
  await carry();
  await binUnused(b);
  await carry();
  expect(await files(b, 'Media')).toEqual([]);
  await write(a, 'Thoughts/n.md', thought('t1', shows));
  await carry();
  expect(await read(b, PLOT)).toBe('invented picture');
});
test('a file that only a task links to is used, whatever the folder of the desk', async () => {
  const [a, b] = await pair(async (_desk, ctx) => {
    await fs.mkdir(path.join(ctx.root, 'Media'), { recursive: true });
    for (const name of ['my data.pdf', 'other.pdf']) await write({ ctx }, 'Media/' + name, '%PDF-');
  });
  must(await a.use().addTask({ text: 'Check', links: [{ file: at(a, 'Media/my data.pdf'), line: null }] }));
  await a.sync();
  await b.sync();
  for (const c of [a, b]) expect((await unusedMedia(c.ctx.root)).map(u => u.path)).toEqual(['Media/other.pdf']);
});

// ---------- Changed while the sync runs ----------

const whole = ['Highlights/old.json', 'Papers/old.md', 'Summaries/old (notes).md'];
const ofPaper = async (c: Computer) => (await listFolder(c.ctx.root)).filter(rel => /^(Highlights|Papers|Summaries)\//.test(rel));
test('a paper removed elsewhere, typed in while the sync runs, stays with its highlights and summary', async () => {
  const [a, b] = await pair(withPaper);
  await fs.rm(at(b, 'Papers/old.md'));
  await fs.rm(at(b, 'Highlights/old.json'));
  await fs.rm(at(b, 'Summaries/old (notes).md'));
  await b.sync();
  await a.syncWhile(type(a, 'Papers/old.md', paper('new words')));
  expect(await ofPaper(a)).toEqual(whole);
  for (const c of [a, b]) {
    await c.sync();
    expect(await ofPaper(c)).toEqual(whole);
    expect(await read(c, 'Papers/old.md')).toContain('new words');
  }
});
test('the same when it was removed here and changed in the storage meanwhile', async () => {
  const [a] = await pair(withPaper);
  for (const rel of whole) await fs.rm(at(a, rel));
  await a.syncWhile(() => { writeFileSync(path.join(store().path, 'Papers/old.md'), paper('from another')); });
  expect((await listFolder(store().path)).filter(rel => whole.includes(rel))).toEqual(whole);
  await a.sync();
  expect(await ofPaper(a)).toEqual(whole);
});
test('a renamed note typed in while the sync runs is in the storage with its newest words', async () => {
  const [a, b] = await pair((_desk, ctx) => write({ ctx }, 'Thoughts/old.md', thought('t1', 'words')));
  renameSync(at(a, 'Thoughts/old.md'), at(a, 'Thoughts/new.md'));
  await a.syncWhile(type(a, 'Thoughts/new.md', thought('t1', 'words and more')));
  expect(await stored('Thoughts')).toEqual(['Thoughts/new.md']);
  await b.sync();
  expect(await files(b, 'Thoughts')).toEqual(['Thoughts/new.md']);
  expect(await read(b, 'Thoughts/new.md')).toContain('words and more');
});
test('renamed once more while the sync runs: the old name waits for the next run', async () => {
  const [a, b] = await pair((_desk, ctx) => write({ ctx }, 'Thoughts/old.md', thought('t1', 'words')));
  renameSync(at(a, 'Thoughts/old.md'), at(a, 'Thoughts/new.md'));
  await a.syncWhile(() => { renameSync(at(a, 'Thoughts/new.md'), at(a, 'Thoughts/newer.md')); });
  expect(await stored('Thoughts')).toEqual(['Thoughts/old.md']);
  await a.sync();
  await b.sync();
  for (const c of [a, b]) expect(await files(c, 'Thoughts')).toEqual(['Thoughts/newer.md']);
});
test('a new name that changes in the storage meanwhile: the old one stays until the next run', async () => {
  const [a, b] = await pair((_desk, ctx) => write({ ctx }, 'Thoughts/old.md', thought('t1', 'words')));
  renameSync(at(a, 'Thoughts/old.md'), at(a, 'Thoughts/new.md'));
  await a.sync();
  await b.syncWhile(() => { writeFileSync(path.join(store().path, 'Thoughts/new.md'), thought('t1', 'words and more')); });
  expect(await files(b, 'Thoughts')).toEqual(['Thoughts/old.md']);
  expect((await b.use().getSyncState()).waiting).toBe(2);
  await b.sync();
  expect(await files(b, 'Thoughts')).toEqual(['Thoughts/new.md']);
  expect((await b.use().getSyncState()).waiting).toBe(0);
});
test('an old name that waits is no conflict, and goes with the next run', async () => {
  const words = '- [ ] Order cable';
  const [a, b] = await pair(async (_desk, ctx) => {
    await write({ ctx }, 'Thoughts/a.md', thought('t1', words));
    await write({ ctx }, 'Thoughts/c.md', thought('t2', 'other'));
  });
  renameSync(at(a, 'Thoughts/a.md'), at(a, 'Thoughts/b.md'));
  await write(a, 'Thoughts/c.md', thought('t2', 'other, changed'));
  await a.sync();
  await b.syncWhile(() => { writeFileSync(path.join(store().path, 'Thoughts/c.md'), thought('t2', 'and again')); });
  const desk = b.use();
  expect(await files(b, 'Thoughts')).toEqual(['Thoughts/a.md', 'Thoughts/b.md', 'Thoughts/c.md']);
  expect(await desk.listConflicts()).toEqual([]);
  expect(await desk.getSyncState()).toMatchObject({ conflicts: 0, waiting: 2 });
  const list = await desk.listThoughts();
  expect(list.filter(t => t.twin)).toEqual([]);
  expect(await desk.listTasks({})).toHaveLength(1);
  expect(await desk.updateThought(list.find(t => t.title === 'b')!.id, { title: 'd' })).toMatchObject({ ok: false, problem: { message: expect.stringMatching(/Sync once more/) as string } });
  // Other words in one of them are something to choose again.
  await write(b, 'Thoughts/a.md', thought('t1', 'mine'));
  expect(await desk.listConflicts()).toHaveLength(1);
  await write(b, 'Thoughts/a.md', thought('t1', words));
  await b.sync();
  expect(await files(b, 'Thoughts')).toEqual(['Thoughts/b.md', 'Thoughts/c.md']);
  // Two names that nothing waits for are still a choice, also with the same words.
  await write(b, 'Thoughts/copy.md', thought('t1', words));
  expect(await desk.listConflicts()).toHaveLength(1);
});
test('without a storage no removal waits any more: two files are a choice', async () => {
  const [a, b] = await pair(async (_desk, ctx) => {
    await write({ ctx }, 'Thoughts/a.md', thought('t1', 'words'));
    await write({ ctx }, 'Thoughts/c.md', thought('t2', 'other'));
  });
  renameSync(at(a, 'Thoughts/a.md'), at(a, 'Thoughts/b.md'));
  await write(a, 'Thoughts/c.md', thought('t2', 'changed'));
  await a.sync();
  await b.syncWhile(() => { writeFileSync(path.join(store().path, 'Thoughts/c.md'), thought('t2', 'and again')); });
  expect(await b.use().listConflicts()).toEqual([]);
  must(await b.use().disconnectStorage());
  expect(await b.use().listConflicts()).toHaveLength(1);
});
test('removals that were agreed to and had to wait are not asked again', async () => {
  const names = Array.from({ length: 9 }, (_, i) => `Thoughts/n${i}.md`);
  const [a] = await pair(async (_desk, ctx) => { for (const [i, rel] of names.entries()) await write({ ctx }, rel, thought('t' + i, 'words')); });
  for (const rel of names) await fs.rm(at(a, rel));
  await write(a, 'Thoughts/new.md', thought('x', 'new'));
  a.use();
  const sync = new SyncService(a.ctx, { deviceName: 'a', manual: true, target: store(), onProgress: (done, _total, phase) => {
    if (phase === 'apply' && done === 0) rmSync(at(a, 'Thoughts/new.md'), { force: true });
  } });
  const asked = must(await sync.syncNow());
  expect(asked.removals?.paths).toHaveLength(9);
  must(await sync.approveRemovals(asked.removals!.runId));
  expect((await stored('Thoughts')).filter(rel => names.includes(rel))).toHaveLength(9);
  expect(must(await sync.syncNow()).removals).toBeNull();
  expect((await stored('Thoughts')).filter(rel => names.includes(rel))).toEqual([]);
});

// ---------- Ids ----------

test('a link or citation made to the second file of a note holds after the choice', async () => {
  const [a] = await pair(async (_desk, ctx) => {
    for (const name of ['a', 'b']) {
      await write({ ctx }, `Thoughts/${name}.md`, thought('t1', 'words ' + name));
      await write({ ctx }, `Papers/${name}.md`, paper('words ' + name));
    }
  });
  const desk = a.use();
  const second = (list: { id: string | null }[]) => list.map(n => n.id!).find(id => id.includes('?file='))!;
  must(await desk.addTask({ text: 'Check', links: [{ note: second(await desk.listThoughts()) }] }));
  const ids = (await Promise.all(['Papers/a.md', 'Papers/b.md'].map(async rel => (await desk.listConflicts()).find(c => c.copyPath === rel)?.id))).filter(Boolean);
  expect(ids).toEqual(['twin:Papers/b.md']);
  const draft = must(await desk.addDraft({ title: 'Invented' }));
  must(await desk.addTask({ noteId: draft.id, text: 'Cite', at: { kind: 'paper', id: 'p1?file=Papers/b.md' }, citation: 'Invented 2030' }));
  for (const c of await desk.listConflicts()) must(await desk.resolveConflict(c.id, 'copy', c.version, c.copyVersion));
  const tasks = await desk.listTasks({});
  expect(tasks.find(t => t.text === 'Check')!.links).toEqual([{ note: 't1' }]);
  expect(tasks.find(t => t.text === 'Cite')!.at).toEqual({ kind: 'paper', id: 'p1' });
  expect(await desk.readNote('t1')).toMatchObject({ title: 'b' });
});
test('a note with the id of the task list is unreadable, and the task list stays itself', async () => {
  const [a] = await pair(async (_desk, ctx) => { await write({ ctx }, 'Meetings/m.md', '---\nid: tasks\ndate: 2030-01-01\n---\nhello\n'); });
  const desk = a.use();
  must(await desk.addTask({ text: 'Loose' }));
  expect(await read(a, 'Tasks.md')).toContain('Loose');
  expect(await desk.listConflicts()).toEqual([]);
  expect((await desk.listBrokenFiles()).map(b => b.path)).toEqual(['Meetings/m.md']);
});
