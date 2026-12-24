import { expect, test } from 'vitest';
import { createFakeDesk } from './fakeDesk';

test('holds the data the screens are designed against', async () => {
  const desk = createFakeDesk();
  const tasks = await desk.listTasks({ includeDone: true });
  expect(tasks).toHaveLength(32);
  expect(new Set(tasks.map((t) => t.source.kind))).toEqual(new Set(['loose', 'thought', 'meeting', 'work', 'paper', 'ai', 'draft']));
  expect((await desk.listPapers({})).filter((p) => p.hasNotes)).toHaveLength(12);
  expect(await desk.listZoteroCollections()).toHaveLength(15);
  expect(await desk.listWork()).toHaveLength(8);
  expect(await desk.listConflicts()).toHaveLength(1);
  const { doNow, comingUp } = await desk.overview();
  expect(doNow.length).toBeGreaterThan(0);
  expect([...new Set(comingUp.map((w) => w.status))]).toEqual(['next', 'later']);
  expect((await desk.listWork()).some((w) => w.doneTasks > 0 && w.openTasks > 0)).toBe(true);
  expect((await desk.getSettings()).agentAccess).toBe('off');
});

test('a line must still be where it was', async () => {
  const desk = createFakeDesk();
  const changed = { ok: false, problem: { code: 'changed' } };
  const note = (await desk.readNote('thought-0'))!;
  const ref = { noteId: note.id, line: 1, text: note.body.split('\n')[0]! };
  expect(await desk.makeTask({ ...ref, line: 2 })).toMatchObject(changed);
  const made = await desk.makeTask(ref);
  expect(made.ok && made.value.ref).toMatchObject({ line: 1, text: `- [ ] ${ref.text}` });
  expect((await desk.readNote(note.id))!.body.startsWith('- [ ] ')).toBe(true);
  expect(await desk.makeTask(ref)).toMatchObject(changed);

  const [reference] = (await desk.overview()).toExplore;
  expect(await desk.removeToExplore({ ...reference!.ref, text: '- other' })).toMatchObject(changed);
});

test('a to-do on a paper without a file makes the file', async () => {
  const desk = createFakeDesk();
  const paper = { zotero: { groupId: null, key: 'ITEM2001' } };
  const added = await desk.addTask({ text: 'Read it', paper });
  expect(added.ok && added.value.source.kind).toBe('paper');
  expect((await desk.getPaper(paper))?.tasks).toHaveLength(1);
});

test('changes stick, and a stale edit is refused', async () => {
  const desk = createFakeDesk();
  const [task] = await desk.listTasks({});
  const done = await desk.setTaskDone(task!.ref, true);
  expect(done.ok && done.value.done).toBe(true);
  expect(await desk.setTaskDone(task!.ref, true)).toMatchObject({ ok: false, problem: { code: 'changed' } });

  const stale = await desk.updateThought('thought-0', { body: { text: 'new', version: 'old' } });
  expect(stale).toMatchObject({ ok: false, problem: { code: 'changed' } });

  // A status on a paper that has no file yet makes one.
  const ref = { zotero: { groupId: null, key: 'ITEM2000' } };
  expect((await desk.getPaper(ref))?.paper.id).toBeNull();
  const set = await desk.updatePaper(ref, { status: 'planned' });
  expect(set.ok && set.value.id).toBeTruthy();
});

test('a synced desk can be previewed and opened from nothing', async () => {
  const desk = createFakeDesk({ empty: true });
  const target = { kind: 'folder', path: '/demo/Cloud/Notebook' } as const;
  expect(await desk.previewStorage(target)).toMatchObject({ ok: true, value: { upload: 0, remoteIsNew: false } });
  expect((await desk.getSettings()).storage).toBeNull();
  expect(await desk.openSyncedDesk(target, '/demo/New')).toMatchObject({ ok: true, value: { folder: '/demo/New', storage: target } });
});

test('an empty desk is empty', async () => {
  const desk = createFakeDesk({ empty: true });
  expect((await desk.getSettings()).folder).toBeNull();
  expect(await desk.listTasks({ includeDone: true })).toEqual([]);
  expect(await desk.listZoteroCollections()).toEqual([]);
  expect(await desk.addTask({ text: 'x' })).toMatchObject({ ok: false, problem: { code: 'noDesk' } });
});

test('work task counts include tasks linked from elsewhere', async () => {
  const desk = createFakeDesk();
  const [work] = await desk.listWork();
  const loose = (await desk.listTasks({})).find((t) => t.source.kind === 'loose')!;
  const before = work!.openTasks;
  expect((await desk.setWorkLink(work!.id, { task: loose.ref }, true)).ok).toBe(true);
  expect((await desk.listWork()).find((w) => w.id === work!.id)!.openTasks).toBe(before + 1);
});
