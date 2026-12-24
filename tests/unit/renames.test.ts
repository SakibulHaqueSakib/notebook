/** Notes renamed on one of two computers. Everything goes through the desk service, as in the app. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { bringCopy, saveCopy } from '../../src/node/copies';
import { createDesk } from '../../src/node/desk';
import type { FileContext } from '../../src/node/files';
import { listFolder } from '../../src/node/remotes/folder';
import { saveSettings } from '../../src/node/settings';
import { newWorkspace, openWorkspace } from '../../src/node/workspace';
import type { ConflictChoice, Desk, Result } from '../../src/shared/types';

let dir: string;
const store = () => ({ kind: 'folder' as const, path: path.join(dir, 'store') });
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'desk-renames-'));
  await fs.mkdir(store().path);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});

interface Computer { ctx: FileContext; use: () => Desk; sync: () => Promise<void> }
function must<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
}
function computer(name: string, ctx: FileContext, desk: Desk): Computer {
  const use = () => { vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state-' + name)); return desk; };
  return { ctx, use, sync: async () => { must(await use().syncNow()); } };
}
/** Two computers with one desk that `fill` made; both synced. */
async function pair(fill: (desk: Desk, ctx: FileContext) => Promise<void>): Promise<[Computer, Computer]> {
  vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state-a'));
  const ctx = await newWorkspace(path.join(dir, 'a'));
  // By hand, so that a run only comes when the test asks for one.
  await saveSettings({ folder: ctx.root, deviceName: 'a', syncMode: 'manual' });
  const desk = createDesk({ who: 'user' });
  await fill(desk, ctx);
  must(await desk.connectStorage(store()));
  vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state-b'));
  await saveSettings({ deviceName: 'b', syncMode: 'manual' });
  const other = createDesk({ who: 'user' });
  must(await other.openSyncedDesk(store(), path.join(dir, 'b')));
  return [computer('a', ctx, desk), computer('b', await openWorkspace(path.join(dir, 'b')), other)];
}
const write = (c: { ctx: FileContext }, rel: string, text: string) => fs.writeFile(path.join(c.ctx.root, rel), text);
const read = (c: Computer, rel: string) => fs.readFile(path.join(c.ctx.root, rel), 'utf8');
const files = async (c: Computer, folder: string) => (await listFolder(c.ctx.root)).filter(rel => rel.startsWith(folder + '/'));
const thought = (id: string, body: string, extra = '') => `---\nid: ${id}\ndate: 2030-01-01\n${extra}---\n${body}\n`;
const paper = (body: string, extra = '') => `---\nid: p1\ntitle: Invented paper\n${extra}---\n## My notes\n${body}\n`;
const highlights = JSON.stringify({ paperId: 'p1', importedAt: '2030-01-01T00:00:00Z', tags: [], annotations: [] });
const summary = '---\nid: s1\npaper: p1\nof: notes\nat: "2030-01-01"\nsource: test\n---\nInvented summary';

async function withPaper(_desk: Desk, ctx: FileContext) {
  await write({ ctx }, 'Papers/old.md', paper('first'));
  await write({ ctx }, 'Highlights/old.json', highlights);
  await write({ ctx }, 'Summaries/old (notes).md', summary);
}
const removePaper = async (c: Computer) => {
  const desk = c.use();
  must(await desk.removeNote('p1', (await desk.readNote('p1'))!.version));
};
const byHand = (c: Computer, from: string, to: string) => fs.rename(path.join(c.ctx.root, from), path.join(c.ctx.root, to));
const wholePaper = async (c: Computer) => {
  const page = await c.use().getPaper({ id: 'p1' });
  expect(page?.imported, 'highlights').toBeTruthy();
  expect(page?.summaries?.notes?.text, 'summary').toBe('Invented summary');
};

// ---------- What belongs to a paper ----------

test.each(['before', 'after'])('a renamed paper that was removed elsewhere keeps its highlights and summary (renamed %s the last sync)', async when => {
  const [a, b] = await pair(withPaper);
  a.use();
  await byHand(a, 'Papers/old.md', 'Papers/new.md');
  if (when === 'before') { await a.sync(); await b.sync(); await write(a, 'Papers/new.md', paper('changed')); }
  await removePaper(b);
  await b.sync();
  await a.sync();
  await wholePaper(a);
  await b.sync();
  await wholePaper(b);
});
test('the same when the removal is here and the renamed paper is in the storage', async () => {
  const [a, b] = await pair(withPaper);
  a.use();
  await byHand(a, 'Papers/old.md', 'Papers/new.md');
  await a.sync();
  await removePaper(b);
  await b.sync();
  await wholePaper(b);
  await a.sync();
  await wholePaper(a);
});
test('a renamed paper that was removed on one side only goes with all that belongs to it', async () => {
  const [a, b] = await pair(withPaper);
  a.use();
  await byHand(a, 'Papers/old.md', 'Papers/new.md');
  await a.sync();
  await b.sync();
  await removePaper(b);
  await b.sync();
  await a.sync();
  expect([...await files(a, 'Papers'), ...await files(a, 'Highlights'), ...await files(a, 'Summaries')]).toEqual([]);
});
test('highlights removed alone stay removed', async () => {
  const [a, b] = await pair(withPaper);
  await fs.unlink(path.join(b.ctx.root, 'Highlights/old.json'));
  await b.sync();
  await a.sync();
  expect(await files(a, 'Highlights')).toEqual([]);
  expect(await files(a, 'Papers')).toEqual(['Papers/old.md']);
});
test('a copy brings a renamed paper back with its highlights and summary', async () => {
  const [a, b] = await pair(async (desk, ctx) => { await withPaper(desk, ctx); await byHand({ ctx } as Computer, 'Papers/old.md', 'Papers/new.md'); });
  const zip = path.join(dir, 'copy.zip');
  a.use();
  await saveCopy(a.ctx, zip);
  b.use();
  must(await bringCopy(b.ctx, zip, null));
  await write(b, 'Papers/new.md', paper('changed'));
  await saveCopy(b.ctx, zip + '2');
  await removePaper(a);
  must(await bringCopy(a.ctx, zip + '2', null));
  await wholePaper(a);
});

// ---------- A plain rename ----------

test('a rename on one side arrives as a rename, without a word', async () => {
  const [a, b] = await pair(async desk => { must(await desk.addThought({ title: 'alpha', body: 'words' })); });
  const [note] = await a.use().listThoughts();
  must(await a.use().updateThought(note!.id, { title: 'beta' }));
  await a.sync();
  await b.sync();
  for (const c of [a, b]) {
    expect(await files(c, 'Thoughts')).toEqual(['Thoughts/beta.md']);
    expect(await c.use().listThoughts()).toMatchObject([{ id: note!.id, title: 'beta' }]);
    expect(await c.use().listConflicts()).toEqual([]);
    expect(await c.use().listBrokenFiles()).toEqual([]);
  }
});
test('many renames are not many removals', async () => {
  const names = Array.from({ length: 9 }, (_, i) => 'note ' + i);
  const [a, b] = await pair(async desk => { for (const title of names) must(await desk.addThought({ title, body: title })); });
  for (const note of await a.use().listThoughts()) must(await a.use().updateThought(note.id, { title: 'new ' + note.title }));
  for (const c of [a, b]) {
    await c.sync();
    expect((await c.use().getSyncState()).removals).toBeNull();
    expect(await files(c, 'Thoughts')).toEqual(names.map(name => `Thoughts/new ${name}.md`));
  }
  // Real ones still ask, and only they are named.
  const [kept, ...rest] = await a.use().listThoughts();
  must(await a.use().updateThought(kept!.id, { title: 'kept' }));
  for (const note of rest) must(await a.use().removeNote(note.id, note.version));
  await a.sync();
  const { removals } = await a.use().getSyncState();
  expect(removals?.paths).toHaveLength(8);
  expect(removals?.paths).not.toContain(`Thoughts/${kept!.title}.md`);
});

// ---------- Renamed here, changed there ----------

/** A renames alpha to beta, B changes the words; both have synced. */
async function twins(): Promise<{ a: Computer; b: Computer; id: string }> {
  const [a, b] = await pair(async desk => {
    must(await desk.addThought({ title: 'alpha', body: '- [ ] Order cable\nfirst' }));
  });
  const [note] = await a.use().listThoughts();
  must(await a.use().updateThought(note!.id, { title: 'beta' }));
  const there = (await b.use().readNote(note!.id))!;
  must(await b.use().updateThought(note!.id, { body: { text: '- [ ] Order cable\nsecond', version: there.version } }));
  await a.sync();
  await b.sync();
  await a.sync();
  return { a, b, id: note!.id };
}
async function choose(c: Computer, choice: ConflictChoice) {
  const [found] = await c.use().listConflicts();
  must(await c.use().resolveConflict(found!.id, choice, found!.version, found!.copyVersion));
}

test('renamed here and changed there: both are in the lists, marked, and shown as one conflict', async () => {
  const { a, b, id } = await twins();
  for (const c of [a, b]) {
    const desk = c.use();
    const list = await desk.listThoughts();
    expect(list.map(t => [t.title, t.twin]).sort()).toEqual([['alpha', 'alpha.md'], ['beta', 'beta.md']]);
    // Each can be opened by itself, and one of them by the id that links use.
    expect(new Set(list.map(t => t.id)).size).toBe(2);
    expect(list.map(t => t.id)).toContain(id);
    for (const t of list) expect(await desk.readNote(t.id)).toMatchObject({ title: t.title, body: t.body });
    expect(await desk.listBrokenFiles()).toEqual([]);
    expect((await desk.getSyncState()).conflicts).toBe(1);
    expect(await desk.listConflicts()).toMatchObject([{ path: 'Thoughts/alpha.md', copyPath: 'Thoughts/beta.md', twin: { at: expect.any(String) as string } }]);
    // The same task in both files is one task.
    expect((await desk.listTasks({})).map(t => t.text)).toEqual(['Order cable']);
    for (const t of list) expect(await desk.listTasks({ noteId: t.id })).toHaveLength(1);
  }
});
test('each of the two can be changed, but not renamed, before the choice', async () => {
  const { a, id } = await twins();
  const desk = a.use();
  const beta = (await desk.listThoughts()).find(t => t.title === 'beta')!;
  expect(beta.id).not.toBe(id);
  const saved = must(await desk.updateThought(beta.id, { body: { text: 'typed', version: beta.version } }));
  expect(saved).toMatchObject({ id: beta.id, twin: 'beta.md' });
  expect(await read(a, 'Thoughts/beta.md')).toContain(`id: ${id}\n`);
  expect(await read(a, 'Thoughts/beta.md')).toContain('typed');
  expect(await read(a, 'Thoughts/alpha.md')).toContain('second');
  expect(await desk.updateThought(beta.id, { title: 'gamma' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
});
test.each([['original', 'alpha', 'second'], ['copy', 'beta', 'first']] as const)('keep only one of them (%s)', async (choice, title, words) => {
  const { a, b, id } = await twins();
  await choose(a, choice);
  await a.sync();
  await b.sync();
  for (const c of [a, b]) {
    expect(await c.use().listThoughts()).toMatchObject([{ id, title, body: expect.stringContaining(words) as string }]);
    expect((await c.use().getSyncState()).conflicts).toBe(0);
  }
  // The other one is in Older versions, and comes back into the note that is there.
  const other = choice === 'original' ? 'first' : 'second';
  const desk = a.use();
  const old = await Promise.all((await desk.listHistory(id)).map(v => desk.readOldVersion(v.id)));
  const wanted = old.find(v => v?.text.includes(other))!;
  must(await desk.restoreVersion(wanted.id));
  expect(await desk.listThoughts()).toMatchObject([{ id, title, body: expect.stringContaining(other) as string }]);
});
test('keep both, chosen on both computers before they sync: two notes, nothing more', async () => {
  const { a, b, id } = await twins();
  await choose(a, 'both');
  await choose(b, 'both');
  for (const c of [a, b, a]) await c.sync();
  for (const c of [a, b]) {
    const list = await c.use().listThoughts();
    expect(list.map(t => t.title).sort()).toEqual(['alpha', 'beta']);
    expect(list.find(t => t.title === 'alpha')!.id).toBe(id);
    expect(list.every(t => !t.twin)).toBe(true);
    expect(await c.use().listConflicts()).toEqual([]);
  }
});
test('each computer keeps the other one: the note does not go from both', async () => {
  const { a, b } = await twins();
  await choose(a, 'original');
  await choose(b, 'copy');
  for (const c of [a, b, a]) await c.sync();
  for (const c of [a, b]) {
    expect((await c.use().listThoughts()).map(t => t.title).sort()).toEqual(['alpha', 'beta']);
    expect(await c.use().listConflicts()).toHaveLength(1);
  }
});
test('two new names for one note', async () => {
  const [a, b] = await pair(async desk => { must(await desk.addThought({ title: 'alpha', body: 'words' })); });
  const id = (await a.use().listThoughts())[0]!.id;
  must(await a.use().updateThought(id, { title: 'beta' }));
  must(await b.use().updateThought(id, { title: 'gamma' }));
  for (const c of [a, b, a]) await c.sync();
  for (const c of [a, b]) {
    expect((await c.use().listThoughts()).map(t => t.title).sort()).toEqual(['beta', 'gamma']);
    expect(await c.use().listConflicts()).toHaveLength(1);
  }
});
test('keep both of a paper: highlights and links stay with the file whose name they carry', async () => {
  const [a, b] = await pair(async (desk, ctx) => {
    await withPaper(desk, ctx);
    await write({ ctx }, 'Papers/other.md', '---\nid: p2\ntitle: Another\nsimilar: [p1]\n---\n## My notes\n');
  });
  await byHand(a, 'Papers/old.md', 'Papers/a new name.md');
  await write(b, 'Papers/old.md', paper('changed'));
  for (const c of [a, b, a]) await c.sync();
  const desk = a.use();
  const before = (await desk.listPapers({})).filter(p => p.title === 'Invented paper');
  expect(before.map(p => [p.twin, p.hasNotes])).toEqual(expect.arrayContaining([['a new name.md', true], ['old.md', true]]));
  await choose(a, 'both');
  await a.sync();
  await b.sync();
  for (const c of [a, b]) {
    await wholePaper(c);
    expect(await c.use().readNote('p1')).toMatchObject({ path: 'Papers/old.md' });
    expect((await c.use().getPaper({ id: 'p1' }))?.similar.map(p => p.id)).toEqual(['p2']);
    expect(new Set((await c.use().getPaperGraph()).papers.map(p => p.title)).size).toBe(3);
  }
});
test('removing one of two files of a paper leaves its highlights and summary', async () => {
  const [a] = await pair(withPaper);
  await write(a, 'Papers/second.md', paper('again'));
  await removePaper(a);
  await wholePaper(a);
});

test('a copy with a renamed note and a new one under the old name: both files of the first are shown', async () => {
  const [a, b] = await pair(async (_desk, ctx) => { await write({ ctx }, 'Thoughts/alpha.md', thought('t1', 'first')); });
  await byHand(b, 'Thoughts/alpha.md', 'Thoughts/beta.md');
  await write(b, 'Thoughts/alpha.md', thought('t2', 'brand new'));
  const zip = path.join(dir, 'copy.zip');
  b.use();
  await saveCopy(b.ctx, zip);
  await write(a, 'Thoughts/alpha.md', thought('t1', 'changed'));
  a.use();
  must(await bringCopy(a.ctx, zip, null));
  const list = await a.use().listThoughts();
  expect(list.map(t => [t.title, t.twin]).sort()).toEqual([['alpha', 'alpha.md'], ['beta', 'beta.md']]);
  // One conflict for the name used twice, one for the note in two files.
  expect((await a.use().listConflicts()).map(c => !!c.twin)).toEqual([false, true]);
});
test('keep both gives two titles where the title is not the file name', async () => {
  const [a] = await pair(async (_desk, ctx) => {
    await write({ ctx }, 'Thoughts/one.md', thought('t1', 'x', 'title: My idea\n'));
    await write({ ctx }, 'Thoughts/two.md', thought('t1', 'y', 'title: My idea\n'));
  });
  await choose(a, 'both');
  expect((await a.use().listThoughts()).map(t => t.title).sort()).toEqual(['My idea', 'My idea (copy)']);
});

// ---------- The time of the last sync ----------

test('the time of the last sync stays when the sync mode changes', async () => {
  const [a] = await pair(async () => undefined);
  const desk = a.use();
  const { lastSyncAt } = await desk.getSyncState();
  expect(lastSyncAt).toBeTruthy();
  must(await desk.updateSettings({ deviceName: 'renamed computer' }));
  expect((await desk.getSyncState()).lastSyncAt).toBe(lastSyncAt);
  must(await desk.disconnectStorage());
  expect((await desk.getSyncState()).lastSyncAt).toBeNull();
});
