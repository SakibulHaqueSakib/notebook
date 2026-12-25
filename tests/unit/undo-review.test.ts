import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDesk } from '../../src/node/desk';
import { withLock } from '../../src/node/files';
import type { Desk, Result } from '../../src/shared/types';
import { makeZoteroDatabase } from '../fixtures/zotero';

let temp: string, root: string, desk: Desk;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'undo-review-'));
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
const REFUSED = { ok: false, problem: { code: 'changed', message: 'This has changed since. See Older versions.' } };

it('does not untick a different equal task when the ticked one changed since', async () => {
  const work = must(await desk.addWork({ title: 'Pump', body: '## Week 1\n\n- [ ] Check pump\n\n## Week 2\n\n- [ ] Check pump\n' }));
  const tasks = () => desk.listTasks({ noteId: work.id, includeDone: true });
  // Both tasks end up identical after ticking both on the same day.
  must(await desk.setTaskDone((await tasks())[1]!.ref, true));
  must(await desk.setTaskDone((await tasks())[0]!.ref, true));
  const now = (await desk.readNote(work.id))!;
  const edited = now.body.replace('Check pump', 'Check pump and seal');
  must(await desk.updateWork(work.id, { body: { text: edited, version: now.version } }));

  // Week 1 changed, so undoing its tick must refuse instead of unticking Week 2.
  expect(await desk.undo(null)).toMatchObject(REFUSED);
  expect((await desk.readNote(work.id))!.body).toBe(edited);
});

it('does not put a deleted task back into a different section that has blank lines', async () => {
  const work = must(await desk.addWork({ title: 'Calls', body: '## Morning\n\n- [ ] Call Alice\n\n## Afternoon\n\n- [ ] Call Bob\n' }));
  const alice = (await desk.listTasks({ noteId: work.id })).find(t => t.text === 'Call Alice')!;
  must(await desk.removeTask(alice.ref));
  const now = (await desk.readNote(work.id))!;
  const edited = '## Morning\nSpoke to Bob instead.\n\n## Afternoon\n\n\n- [ ] Call Bob\n';
  must(await desk.updateWork(work.id, { body: { text: edited, version: now.version } }));

  // The spot under Morning changed; blank lines under Afternoon must not catch the restored task.
  expect(await desk.undo(null)).toMatchObject(REFUSED);
  expect((await desk.readNote(work.id))!.body).toBe(edited);
});

it('does not apply a discarded twin file’s undo step to the surviving twin', async () => {
  await write('Work/Alpha.md', '---\nid: w1\nstatus: next\nabout: ""\narea: ""\nstarted: null\nfinished: null\n---\nAlpha words\n');
  await write('Work/Beta.md', '---\nid: w1\nstatus: now\nabout: ""\narea: ""\nstarted: null\nfinished: null\n---\nBeta words\n');
  const betaBefore = await read('Work/Beta.md');

  // Edit Alpha, then resolve the twin conflict by keeping Beta (which removes Alpha).
  must(await desk.updateWork('w1', { status: 'now' }));
  const conflict = (await desk.listConflicts()).find(c => c.id === 'twin:Work/Beta.md')!;
  must(await desk.resolveConflict(conflict.id, 'copy', conflict.version, conflict.copyVersion));

  expect(await desk.undo(null)).toMatchObject(REFUSED);
  expect(await read('Work/Beta.md')).toBe(betaBefore);
});

it('does not resurrect a deleted note after a sync brought it back under a new name', async () => {
  const remote = join(temp, 'remote');
  await mkdir(remote);
  await write('Work/Rig.md', '---\nid: w1\nstatus: next\nabout: ""\narea: ""\nstarted: null\nfinished: null\n---\nOriginal\n');
  const storage = { kind: 'folder' as const, path: remote };
  must(await desk.connectStorage(storage));

  // Locally delete Rig; on the remote, another computer renamed Rig -> Test rig with new words.
  must(await desk.removeNote('w1', (await desk.readNote('w1'))!.version));
  await rm(join(remote, 'Work/Rig.md'));
  await writeFile(
    join(remote, 'Work/Test rig.md'),
    '---\nid: w1\nstatus: now\nabout: ""\narea: ""\nstarted: null\nfinished: null\n---\nRenamed elsewhere\n',
  );
  must(await desk.syncNow());

  // The note is already back as Test rig; undoing the old deletion must not create a twin conflict.
  expect(await desk.undo(null)).toMatchObject(REFUSED);
  expect(await desk.listConflicts()).toEqual([]);
  expect(await readdir(join(root, 'Work'))).toEqual(['Test rig.md']);
});

it('forgets undo steps when switching to another folder copy of the same desk', async () => {
  await write('Papers/P.md', '---\nid: p1\ntitle: Paper 1\nstatus: planned\ntags: [methods, "key paper"]\n---\n## My notes\n\n## To do\n\n## To explore\n');
  const copy2 = join(temp, 'desk-copy');
  await cp(root, copy2, { recursive: true });
  const copy2Before = await readFile(join(copy2, 'Papers/P.md'), 'utf8');

  // Remove a tag in copy 1, then switch to copy 2 (same deskId, different folder).
  must(await desk.updatePaper({ id: 'p1' }, { tags: ['key paper'] }));
  must(await desk.openDesk(copy2));

  expect(await desk.undoState()).toEqual({ undo: null, redo: null });
  expect((await desk.undo(null)).ok).toBe(false);
  expect(await readFile(join(copy2, 'Papers/P.md'), 'utf8')).toBe(copy2Before);
});

it('unticks the last task of a CRLF note without a final newline after lines are added below', async () => {
  await write('Meetings/Lab.md', '---\r\nid: m1\r\ndate: 2026-12-25\r\n---\r\n## To do\r\n- [ ] Order seals');
  const task = (await desk.listTasks({ noteId: 'm1' }))[0]!;
  must(await desk.setTaskDone(task.ref, true));
  const now = (await desk.readNote('m1'))!;
  must(await desk.updateMeeting('m1', { body: { text: now.body + '\r\nFollow up next week', version: now.version } }));

  expect((await desk.undo(null)).ok).toBe(true);
  expect((await desk.readNote('m1'))!.body).toBe('## To do\r\n- [ ] Order seals\r\nFollow up next week');
});

it('does not delete a newly created paper and orphan its highlights after highlights were imported', async () => {
  const zotero = join(temp, 'zotero');
  await mkdir(zotero);
  const db = makeZoteroDatabase(zotero);
  db.close();
  must(await desk.updateSettings({ zoteroFolder: zotero }));
  must(await desk.checkZotero());
  const ref = { zotero: { groupId: null, key: 'TEST0001' } };

  // First click creates the paper note; importing notes writes Highlights/*.json without editing the paper file.
  must(await desk.updatePaper(ref, { status: 'reading' }));
  must(await desk.importPaperNotes(ref));
  expect((await desk.listPapers({})).length).toBe(1);

  // Undoing after importing notes must not delete the paper file and leave its highlights orphaned.
  await desk.undo(null);
  const papers = await readdir(join(root, 'Papers'));
  const highlights = (await readdir(join(root, 'Highlights'))).filter(f => f.endsWith('.json'));
  expect(papers).toHaveLength(highlights.length);
  expect(await desk.listPapers({})).toHaveLength(1);
});

it('does not let a fast redo overtake a preceding undo', async () => {
  await write('Papers/P.md', '---\nid: p1\ntitle: Paper 1\nstatus: planned\ntags: [methods, "key paper"]\n---\n## My notes\n\n## To do\n\n## To explore\n');
  const deskId = (await desk.getSettings()).deskId!;
  let overtaken = 0;
  for (let i = 0; i < 20; i++) {
    must(await desk.updatePaper({ id: 'p1' }, { status: i % 2 === 0 ? 'reading' : 'read' }));
    // Hold the desk lock briefly while undo then redo arrive, as during an editor save or fast Ctrl+Z then Ctrl+Y.
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const blocker = withLock(deskId, async () => { await held; });
    await new Promise(resolve => setTimeout(resolve, 5));
    const u = desk.undo(null);
    const r = desk.redo();
    await new Promise(resolve => setTimeout(resolve, 35));
    release();
    const [, ur, rr] = await Promise.all([blocker, u, r]);
    if (!ur.ok || !rr.ok) overtaken++;
  }
  expect(overtaken).toBe(0);
});
