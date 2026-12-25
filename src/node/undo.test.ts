import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Desk, Result } from '../shared/types';
import { createDesk } from './desk';
import { reapply, UNDO_STEPS, UndoList } from './undo';

let temp: string, root: string, desk: Desk;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'undo-test-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  root = join(temp, 'desk');
  desk = createDesk({ who: 'user' });
  must(await desk.createDesk(root));
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(temp, { recursive: true, force: true }); });

function must<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
}
const read = (path: string) => readFile(join(root, path), 'utf8');
const write = (path: string, text: string) => writeFile(join(root, path), text);
const paper = (id: string, more = '') => `---\nid: ${id}\ntitle: Paper ${id}\nstatus: planned\ntags: [methods, "key paper"]\n${more}---\n## My notes\n\n## To do\n\n## To explore\n`;
const REFUSED = { ok: false, problem: { code: 'changed', message: 'This has changed since. See Older versions.' } };
const newest = async () => (await desk.undoState()).undo!.id;

it('puts one changed span back between other changes, or says that it cannot', () => {
  const from = 'a\nx\nb\nc\n', to = 'a\nold\nb\nc\n';
  expect(reapply('new\na\nx\nb\nc\nmore\n', from, to)).toBe('new\na\nold\nb\nc\nmore\n');
  expect(reapply('a\ny\nb\nc\n', from, to)).toBeNull();
  // Twice there: the lines around it tell which one.
  expect(reapply('x\na\nx\nb\nc\n', from, to)).toBe('x\na\nold\nb\nc\n');
  expect(reapply('a\nx\nb\na\nx\nb\n', from, to)).toBeNull();
  // A line that was taken out comes back between its neighbours only.
  expect(reapply('0\na\nb\n', 'a\nb\n', 'a\nx\nb\n')).toBe('0\na\nx\nb\n');
  expect(reapply('a\nnew\nb\n', 'a\nb\n', 'a\nx\nb\n')).toBeNull();
  expect(reapply('b\nc', 'b', 'a\nb')).toBe('a\nb\nc');
  // An empty line says nothing about where it is.
  expect(reapply('p\nq\n\nr', 'p\n\nq\nr', 'p\nx\nq\nr')).toBeNull();
  // It was there twice from the start: the one left may be the other.
  expect(reapply('k\n- x\n', 'k\n- x\nm\n- x\n', 'k\n- x\nm\n')).toBeNull();
  expect(reapply('a\r\nx\r\nb\r\nmore\r\n', 'a\r\nx\r\nb\r\n', 'a\r\nb\r\n')).toBe('a\r\nb\r\nmore\r\n');
  expect(reapply('', 'x', '')).toBeNull();
  expect(reapply('x', 'x', '')).toBe('');
});

it.each(['\n', '\r\n'])('brings a removed tag back and keeps the words typed since (line end %j)', async eol => {
  await write('Papers/P.md', paper('p1').replaceAll('\n', eol));
  const before = await read('Papers/P.md');
  must(await desk.updatePaper({ id: 'p1' }, { tags: ['key paper'], expected: 'methods, key paper' }));
  const page = (await desk.getPaper({ id: 'p1' }))!;
  must(await desk.saveMyNotes({ id: 'p1' }, { text: 'Typed later.' + eol, version: page.myNotesVersion }));
  const typed = await read('Papers/P.md');
  expect(await desk.undo(null)).toEqual({ ok: true, value: { name: 'Paper p1' } });
  expect(await read('Papers/P.md')).toBe(before.replace('## My notes' + eol + eol, '## My notes' + eol + 'Typed later.' + eol));
  expect(await desk.undoState()).toMatchObject({ undo: null, redo: { name: 'Paper p1' } });
  must(await desk.redo());
  expect(await read('Papers/P.md')).toBe(typed);
  // Typed words are not a step of their own.
  must(await desk.undo(null));
  expect(await desk.undo(null)).toMatchObject({ ok: false, problem: { code: 'notFound', message: 'Nothing to undo.' } });
});

it('takes back the step of a message, not the later one; a new change ends redo', async () => {
  await write('Papers/P.md', paper('p1'));
  must(await desk.updatePaper({ id: 'p1' }, { tags: ['key paper'] }));
  const tag = await newest();
  must(await desk.updatePaper({ id: 'p1' }, { status: 'read' }));
  must(await desk.undo(tag));
  const card = async () => (await desk.getPaper({ id: 'p1' }))!.paper;
  expect(await card()).toMatchObject({ status: 'read', tags: ['methods', 'key paper'] });
  expect(await desk.undo(tag)).toMatchObject({ ok: false, problem: { code: 'notFound' } });
  must(await desk.undo(null));
  expect(await card()).toMatchObject({ status: 'planned', tags: ['methods', 'key paper'] });
  // The same value again changes nothing, so it is no step.
  must(await desk.updatePaper({ id: 'p1' }, { status: 'planned' }));
  expect(await desk.undoState()).toMatchObject({ undo: null, redo: {} });
  must(await desk.updatePaper({ id: 'p1' }, { status: 'reading' }));
  expect(await desk.undoState()).toMatchObject({ undo: {}, redo: null });
});

it('returns a removed paper with its highlights and summaries, but never over another file', async () => {
  const files = {
    'Papers/P.md': paper('p1'),
    'Highlights/P.json': JSON.stringify({ paperId: 'p1', importedAt: '2030-01-01T00:00:00Z', tags: [], annotations: [] }),
    'Summaries/P (notes).md': '---\nid: s1\npaper: p1\nof: notes\nat: 2030-01-01T00:00:00.000Z\nsource: ' + 'a'.repeat(64) + '\n---\nShort.\n',
  };
  for (const [path, text] of Object.entries(files)) await write(path, text);
  const remove = async () => must(await desk.removeNote('p1', (await desk.readNote('p1'))!.version));
  const left = async () => (await Promise.all(['Papers', 'Highlights', 'Summaries'].map(dir => readdir(join(root, dir))))).flat().filter(name => name !== 'pictures');
  await remove();
  expect(await left()).toEqual([]);
  expect(await desk.undo(null)).toEqual({ ok: true, value: { name: 'Paper p1' } });
  for (const [path, text] of Object.entries(files)) expect(await read(path)).toBe(text);
  must(await desk.redo());
  expect(await left()).toEqual([]);
  // One taken place, in any spelling, and nothing at all comes back.
  await write('Highlights/p.json', '{}');
  expect(await desk.undo(null)).toMatchObject(REFUSED);
  expect(await left()).toEqual(['p.json']);
});

it('unlinks two papers as one step, checked in both files first', async () => {
  await write('Papers/A.md', paper('a', 'similar: [b]\n'));
  await write('Papers/B.md', paper('b', 'similar: [a]\n'));
  const both = async () => [await read('Papers/A.md'), await read('Papers/B.md')];
  const before = await both();
  must(await desk.setSimilar({ id: 'a' }, { id: 'b' }, false));
  const after = await both();
  expect(after.join()).not.toMatch(/similar: \[[ab]\]/);
  must(await desk.undo(null));
  expect(await both()).toEqual(before);
  must(await desk.redo());
  expect(await both()).toEqual(after);
  await write('Papers/B.md', after[1]!.replace(/similar: .*/, 'similar: [c]'));
  const now = await both();
  expect(await desk.undo(null)).toMatchObject(REFUSED);
  expect(await both()).toEqual(now);
});

it('unticks a task after lines were added above, also when its note got another name', async () => {
  const meeting = must(await desk.addMeeting({ title: 'Lab', body: '## To do\n- [ ] Order seals\n' }));
  const task = async () => (await desk.listTasks({ includeDone: true })).find(t => t.text === 'Order seals')!;
  must(await desk.setTaskDone((await task()).ref, true));
  const now = (await desk.readNote(meeting.id))!;
  must(await desk.updateMeeting(meeting.id, { title: 'Workshop', body: { text: 'First words.\n\n' + now.body, version: now.version } }));
  expect(await task()).toMatchObject({ done: true, ref: { line: 4 } });
  must(await desk.undo(null));
  expect(await task()).toMatchObject({ done: false, ref: { line: 4 } });
  expect((await desk.readNote(meeting.id))!.body).toBe('First words.\n\n## To do\n- [ ] Order seals\n');
});

it('keeps what a sync brought, and goes on to the step before when the same place changed', async () => {
  await write('Papers/P.md', paper('p1'));
  must(await desk.updatePaper({ id: 'p1' }, { status: 'reading' }));
  must(await desk.updatePaper({ id: 'p1' }, { tags: [] }));
  const synced = (await read('Papers/P.md')).replace(/tags: .*/, 'tags: [from-elsewhere]').replace('## My notes\n', '## My notes\nFrom elsewhere.\n');
  await write('Papers/P.md', synced);
  expect(await desk.undo(null)).toMatchObject(REFUSED);
  expect(await read('Papers/P.md')).toBe(synced);
  must(await desk.undo(null));
  expect(await read('Papers/P.md')).toBe(synced.replace('status: reading', 'status: planned'));
});

it('never makes a note that cannot be read', async () => {
  await write('Papers/P.md', paper('p1'));
  must(await desk.updatePaper({ id: 'p1' }, { why: 'Because.' }));
  must(await desk.undo(null));
  // Written elsewhere meanwhile: doing it again would give the note the property twice.
  const now = (await read('Papers/P.md')).replace('id: p1\n', 'id: p1\nwhy: Another reason.\n');
  await write('Papers/P.md', now);
  expect(await desk.redo()).toMatchObject(REFUSED);
  expect(await read('Papers/P.md')).toBe(now);
});

it('removes a file that the step made only while it is as it was made', async () => {
  await rm(join(root, 'Tasks.md'));
  must(await desk.addTask({ text: 'First' }));
  must(await desk.undo(null));
  expect(await readdir(root)).not.toContain('Tasks.md');
  must(await desk.redo());
  await write('Tasks.md', '- [ ] First\nMore words\n');
  expect(await desk.undo(null)).toMatchObject(REFUSED);
  expect(await read('Tasks.md')).toBe('- [ ] First\nMore words\n');
});

it('puts nothing down for typed words or new notes, and forgets the steps with another desk', async () => {
  const work = must(await desk.addWork({ title: 'Rig' }));
  must(await desk.updateWork(work.id, { title: 'Test rig' }));
  must(await desk.updateWork(work.id, { body: { text: 'Words\n', version: (await desk.readNote(work.id))!.version } }));
  expect(await desk.undoState()).toEqual({ undo: null, redo: null });
  must(await desk.updateWork(work.id, { status: 'now' }));
  expect(await desk.undoState()).toMatchObject({ undo: { name: 'Test rig' } });
  must(await desk.createDesk(join(temp, 'other')));
  must(await desk.openDesk(root));
  expect(await desk.undoState()).toEqual({ undo: null, redo: null });
});

it('takes a draft edit and a file of a work item back; agents have no undo', async () => {
  const draft = must(await desk.addDraft({ title: 'Report' })), work = must(await desk.addWork({ title: 'Rig' }));
  must(await desk.addTask({ noteId: draft.id, text: 'Check this', quote: 'Some words', at: { kind: 'pdf', page: 3 } }));
  must(await desk.setWorkLink(work.id, { note: draft.id }, true));
  must(await desk.updateDraft(draft.id, { status: 'review' }));
  must(await desk.setWorkLink(work.id, { note: draft.id }, false));
  must(await desk.undo(null));
  expect((await desk.listWork())[0]!.links).toEqual([{ note: draft.id }]);
  for (let i = 0; i < 3; i++) must(await desk.undo(null));
  expect((await desk.listWork())[0]!.links).toEqual([]);
  expect(await desk.getDraft(draft.id)).toMatchObject({ draft: { status: 'writing' }, edits: [] });

  must(await desk.updateSettings({ agentAccess: 'write' }));
  const agent = createDesk({ who: 'agent' });
  must(await agent.addTask({ text: 'By an agent' }));
  const no = { ok: false, problem: { code: 'notAllowed' } };
  expect(await agent.undo(null)).toMatchObject(no);
  expect(await agent.redo()).toMatchObject(no);
  expect(await agent.undoState()).toMatchObject(no);
  expect(await desk.undoState()).toMatchObject({ undo: null });
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('takes back what it wrote when a later file of the step fails, and can be tried again', async () => {
  await write('Papers/P.md', paper('p1'));
  await write('Highlights/P.json', JSON.stringify({ paperId: 'p1', importedAt: '2030-01-01T00:00:00Z', tags: [], annotations: [] }));
  must(await desk.removeNote('p1', (await desk.readNote('p1'))!.version));
  await chmod(join(root, 'Highlights'), 0o555);
  expect(await desk.undo(null)).toMatchObject({ ok: false, problem: { code: 'storage' } });
  expect(await readdir(join(root, 'Papers'))).toEqual([]);
  await chmod(join(root, 'Highlights'), 0o755);
  must(await desk.undo(null));
  expect(await read('Papers/P.md')).toBe(paper('p1'));
});

it('keeps the newest steps', () => {
  const list = new UndoList();
  for (let i = 0; i <= UNDO_STEPS; i++) list.add('d', { notes: [], broken: [] }, [{ path: 'Tasks.md', before: Buffer.from(String(i)), after: Buffer.from('x') }]);
  expect(list.of('d').undo).toHaveLength(UNDO_STEPS);
  expect(list.of('d').undo[0]!.files[0]!.before!.toString()).toBe('1');
});
