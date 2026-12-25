import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeZoteroDatabase } from '../fixtures/zotero';
import { summaryInstructions, tools } from '../../src/agent/tools';
import { createDesk } from '../../src/node/desk';
import { deskStateDir, hashBytes, historyEntries, pruneHistory } from '../../src/node/files';
import { LOOSE_TASKS_ID } from '../../src/shared/app';
import type { Result } from '../../src/shared/types';

type FilesMod = typeof import('../../src/node/files');
const fileHooks = vi.hoisted(() => ({
  readBytes: null as ((actual: FilesMod['readBytes'], ...args: Parameters<FilesMod['readBytes']>) => ReturnType<FilesMod['readBytes']>) | null,
  removeFile: null as ((actual: FilesMod['removeFile'], ...args: Parameters<FilesMod['removeFile']>) => ReturnType<FilesMod['removeFile']>) | null,
  replaceFile: null as ((actual: FilesMod['replaceFile'], ...args: Parameters<FilesMod['replaceFile']>) => ReturnType<FilesMod['replaceFile']>) | null,
}));
vi.mock('../../src/node/files', async importOriginal => {
  const actual = await importOriginal<FilesMod>();
  return {
    ...actual,
    readBytes: (...args: Parameters<FilesMod['readBytes']>) => fileHooks.readBytes ? fileHooks.readBytes(actual.readBytes, ...args) : actual.readBytes(...args),
    removeFile: (...args: Parameters<FilesMod['removeFile']>) => fileHooks.removeFile ? fileHooks.removeFile(actual.removeFile, ...args) : actual.removeFile(...args),
    replaceFile: (...args: Parameters<FilesMod['replaceFile']>) => fileHooks.replaceFile ? fileHooks.replaceFile(actual.replaceFile, ...args) : actual.replaceFile(...args),
  };
});

let temp: string;
let root: string;
let library: string;

const must = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(`${r.problem.code}: ${r.problem.message}`);
  return r.value;
};

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'desk-full-'));
  root = join(temp, 'desk');
  library = join(temp, 'zotero');
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  vi.stubEnv('HOME', temp);
  vi.stubEnv('USERPROFILE', temp);
});

afterEach(async () => {
  fileHooks.readBytes = null;
  fileHooks.removeFile = null;
  fileHooks.replaceFile = null;
  vi.unstubAllEnvs();
  await rm(temp, { recursive: true, force: true });
});

async function setupDesk() {
  await mkdir(library, { recursive: true });
  makeZoteroDatabase(library).close();
  const user = createDesk({ who: 'user' });
  const agent = createDesk({ who: 'agent' });
  must(await user.createDesk(root));
  must(await user.updateSettings({ zoteroFolder: library }));
  return { user, agent };
}

describe('full access gate, tools and descriptions', () => {
  it('marks descriptions and summaryInstructions as required', () => {
    const fullNames = [
      'remove_note', 'remove_task', 'update_task', 'edit_note',
      'update_meeting', 'update_paper', 'set_similar',
    ] as const;
    for (const name of fullNames) {
      expect(tools[name].description.endsWith('Needs Full access.'), name).toBe(true);
    }
    expect(tools.list_notes.description.endsWith('Needs Full access.')).toBe(false);
    expect(tools.remove_note.description).toMatch(/from read_note\)/);
    expect(tools.remove_note.description).not.toMatch(/or a list/i);
    expect(tools.edit_note.description).toMatch(/from read_note\)/);
    expect(tools.edit_note.description).not.toMatch(/or a list/i);
    expect(tools.remove_note.description).toMatch(/Older versions/);
    expect(tools.remove_note.description).toMatch(/undo/);
    expect(tools.remove_note.description).toMatch(/only what the user asked/i);
    expect(summaryInstructions).toMatch(/notAllowed/);
    expect(summaryInstructions).toMatch(/Full access/);
    expect(summaryInstructions).toMatch(/never work around/i);
  });

  it('refuses every new full tool at write, allows at full, and refuses again when turned back to write', async () => {
    const { user, agent } = await setupDesk();
    const work = must(await user.addWork({ title: 'Calibration study', body: 'Line one.\nLine two.\n' }));
    const meeting = must(await user.addMeeting({ title: 'Lab sync', date: '2030-01-10', with: ['Alex'] }));
    const thought = must(await user.addThought({ title: 'Loose idea', body: 'Initial thought.' }));
    const task = must(await user.addTask({ text: 'Check probe drift' }));
    const taskToRemove = must(await user.addTask({ text: 'Temporary task' }));
    must(await user.checkZotero());
    const p1 = must(await user.updatePaper({ zotero: { groupId: null, key: 'TEST0001' } }, { status: 'reading' }));
    const p2 = must(await user.updatePaper({ zotero: { groupId: null, key: 'TEST0003' } }, { status: 'planned' }));

    must(await user.updateSettings({ agentAccess: 'write' }));

    // list_notes is a read tool: allowed at read/write/full.
    expect(await tools.list_notes.call({ kind: 'meeting' })).toMatchObject({
      ok: true, value: { total: 1, items: [{ id: meeting.id, title: 'Lab sync' }] },
    });
    const listMeetings = must(await tools.list_notes.call({ kind: 'meeting' })) as { items: Record<string, unknown>[] };
    expect(listMeetings.items[0]).not.toHaveProperty('body');

    const refused = { ok: false, problem: { code: 'notAllowed', message: 'Turn on Full access for agents in Settings.' } };

    // Every new full tool is refused at write.
    expect(await tools.remove_note.call({ id: thought.id, version: thought.version })).toMatchObject(refused);
    expect(await tools.remove_task.call({ ref: taskToRemove.ref })).toMatchObject(refused);
    expect(await tools.update_task.call({ ref: task.ref, due: '2030-02-01' })).toMatchObject(refused);
    expect(await tools.edit_note.call({ id: work.id, version: work.version, old_text: 'Line one.', new_text: 'Line 1.' })).toMatchObject(refused);
    expect(await tools.update_meeting.call({ id: meeting.id, with: ['Alex', 'Sam'] })).toMatchObject(refused);
    expect(await tools.update_paper.call({ paper: { id: p1.id! }, tags: ['methods'], why: 'Core paper' })).toMatchObject(refused);
    expect(await tools.set_similar.call({ a: { id: p1.id! }, b: { id: p2.id! }, similar: true })).toMatchObject(refused);

    // Desk proxy also gates draft methods and editNote/removeNote/removeTask at write.
    expect(await agent.removeNote(thought.id, thought.version)).toMatchObject(refused);
    expect(await agent.removeTask(taskToRemove.ref)).toMatchObject(refused);
    expect(await agent.editNote(work.id, { version: work.version, title: 'Renamed' })).toMatchObject(refused);
    expect(await agent.addDraft({ title: 'Chapter' })).toMatchObject(refused);
    expect(await agent.updateDraft('d1', { status: 'review' })).toMatchObject(refused);
    expect(await agent.linkDraftFolder('d1', temp)).toMatchObject(refused);
    expect(await agent.setDraftFiles('d1', { engine: 'xelatex' })).toMatchObject(refused);
    expect(await agent.keepDraftVersion('d1', 'v1')).toMatchObject(refused);

    // Switch to full in the running session: every full tool works.
    must(await user.updateSettings({ agentAccess: 'full' }));

    const edited = must(await tools.edit_note.call({ id: work.id, version: work.version, old_text: 'Line one.', new_text: 'Line 1.' })) as { body: string; version: string };
    expect(edited.body).toContain('Line 1.');
    const updatedMeeting = must(await tools.update_meeting.call({ id: meeting.id, title: 'Weekly sync', date: '2030-01-11', with: ['Alex', 'Sam'] })) as { title: string; date: string; with: string[] };
    expect(updatedMeeting).toMatchObject({ title: 'Weekly sync', date: '2030-01-11', with: ['Alex', 'Sam'] });
    const updatedPaper = must(await tools.update_paper.call({ paper: { id: p1.id! }, tags: ['methods'], why: 'Core paper' })) as { tags: string[]; why: string };
    expect(updatedPaper).toMatchObject({ tags: ['methods'], why: 'Core paper' });
    must(await tools.set_similar.call({ a: { id: p1.id! }, b: { id: p2.id! }, similar: true }));
    expect((await user.getPaper({ id: p1.id! }))!.similar.map(p => p.id)).toEqual([p2.id]);
    must(await tools.set_similar.call({ a: { id: p1.id! }, b: { id: p2.id! }, similar: false }));
    expect((await user.getPaper({ id: p1.id! }))!.similar).toEqual([]);

    // update_task: set due, clear due, complete then reopen.
    const dueSet = must(await tools.update_task.call({ ref: task.ref, due: '2030-02-01' })) as { ref: typeof task.ref; due: string | null };
    expect(dueSet.due).toBe('2030-02-01');
    const dueCleared = must(await tools.update_task.call({ ref: dueSet.ref, due: null })) as { ref: typeof task.ref; due: string | null };
    expect(dueCleared.due).toBeNull();
    const completed = must(await tools.complete_task.call({ ref: dueCleared.ref })) as { ref: typeof task.ref; done: boolean };
    expect(completed.done).toBe(true);
    const reopened = must(await tools.update_task.call({ ref: completed.ref, done: false })) as { ref: typeof task.ref; done: boolean };
    expect(reopened.done).toBe(false);

    // update_task refuses both or neither.
    expect(await tools.update_task.call({ ref: reopened.ref })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
    expect(await tools.update_task.call({ ref: reopened.ref, done: true, due: '2030-03-01' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });

    // remove_task works and is undoable in the AI log.
    must(await tools.remove_task.call({ ref: taskToRemove.ref }));
    expect((await user.listTasks({})).map(t => t.text)).not.toContain('Temporary task');
    const removeTaskAct = (await user.listActivity())[0]!;
    expect(removeTaskAct.canUndo).toBe(true);
    must(await user.undoActivity(removeTaskAct.id));
    expect((await user.listTasks({})).map(t => t.text)).toContain('Temporary task');

    // remove_note works at full.
    must(await tools.remove_note.call({ id: thought.id, version: thought.version }));
    expect(await user.readNote(thought.id)).toBeNull();

    // Draft add/update pass proxy gate at full.
    const draft = must(await agent.addDraft({ title: 'Chapter 1' }));
    must(await agent.updateDraft(draft.id, { status: 'review' }));

    // Turn back to write in the same running session: refused again immediately.
    must(await user.updateSettings({ agentAccess: 'write' }));
    expect(await tools.remove_note.call({ id: work.id, version: edited.version })).toMatchObject(refused);
    expect(await tools.remove_task.call({ ref: reopened.ref })).toMatchObject(refused);
    expect(await tools.update_task.call({ ref: reopened.ref, done: true })).toMatchObject(refused);
    expect(await tools.edit_note.call({ id: work.id, version: edited.version, title: 'Blocked' })).toMatchObject(refused);
    expect(await tools.update_meeting.call({ id: meeting.id, date: '2030-01-12' })).toMatchObject(refused);
    expect(await tools.update_paper.call({ paper: { id: p1.id! }, why: 'Blocked' })).toMatchObject(refused);
    expect(await tools.set_similar.call({ a: { id: p1.id! }, b: { id: p2.id! }, similar: true })).toMatchObject(refused);
  });

  it('keeps all user-only methods refused at full', async () => {
    const { user, agent } = await setupDesk();
    const thought = must(await user.addThought({ title: 'Keep', body: 'Original' }));
    must(await user.updateThought(thought.id, { body: { text: 'Changed', version: thought.version } }));
    const [old] = await user.listHistory(thought.id);
    must(await user.updateSettings({ agentAccess: 'full' }));

    const no = { ok: false, problem: { code: 'notAllowed' } };
    expect(await agent.updateSettings({ agentAccess: 'off' })).toMatchObject(no);
    await expect(agent.getSettings()).rejects.toThrow();
    expect(await agent.createDesk(join(temp, 'other'))).toMatchObject(no);
    expect(await agent.openDesk(root)).toMatchObject(no);
    expect(await agent.checkPlace(join(temp, 'other'), false)).toMatchObject(no);
    expect(await agent.moveDesk(join(temp, 'other'))).toMatchObject(no);
    expect(await agent.previewDesk({ kind: 'folder', path: join(temp, 'remote') })).toMatchObject(no);
    expect(await agent.compareDesk({ kind: 'folder', path: join(temp, 'remote') })).toMatchObject(no);
    expect(await agent.previewStorage({ kind: 'folder', path: join(temp, 'remote') })).toMatchObject(no);
    expect(await agent.connectStorage({ kind: 'folder', path: join(temp, 'remote') })).toMatchObject(no);
    expect(await agent.disconnectStorage()).toMatchObject(no);
    expect(await agent.openSyncedDesk({ kind: 'folder', path: join(temp, 'remote') }, join(temp, 'dl'))).toMatchObject(no);
    expect(await agent.cancelDownload()).toMatchObject(no);
    expect(await agent.approveRemovals('run-1')).toMatchObject(no);
    expect(await agent.resolveConflict('c1', 'original', null, 'v')).toMatchObject(no);
    expect(await agent.checkEveryFile()).toMatchObject(no);
    expect(await agent.setUpPhone()).toMatchObject(no);
    expect(await agent.removePhone()).toMatchObject(no);
    expect(await agent.previewVaultImport(temp)).toMatchObject(no);
    expect(await agent.runVaultImport(temp)).toMatchObject(no);
    expect(await agent.installDocling()).toMatchObject(no);
    expect(await agent.removeDocling()).toMatchObject(no);
    expect(await agent.cancelDocling()).toMatchObject(no);
    expect(await agent.installLatex()).toMatchObject(no);
    expect(await agent.installLatexPart('synctex')).toMatchObject(no);
    expect(await agent.cancelLatex()).toMatchObject(no);
    expect(await agent.removeLatex()).toMatchObject(no);
    expect(await agent.listHistory(null)).toMatchObject(no);
    expect(await agent.readOldVersion(old!.id)).toMatchObject(no);
    expect(await agent.restoreVersion(old!.id)).toMatchObject(no);
    expect(await agent.undoState()).toMatchObject(no);
    expect(await agent.undo(null)).toMatchObject(no);
    expect(await agent.redo()).toMatchObject(no);
    expect(await agent.undoActivity('act-1')).toMatchObject(no);
    expect(await agent.removeDraftVersion('d1', 'v1', true)).toMatchObject(no);
    expect(await agent.removeDraftVersion('d1', 'v1', false)).toMatchObject(no);
  });

  it('runs complete_task, set_paper_status and update_paper with a Zotero ref at full', async () => {
    const { user } = await setupDesk();
    const task = must(await user.addTask({ text: 'Read paper' }));
    must(await user.updateSettings({ agentAccess: 'full' }));
    const zRef = { zotero: { groupId: null, key: 'TEST0001' } };
    const zRef2 = { zotero: { groupId: null, key: 'TEST0003' } };

    expect(await tools.complete_task.call({ ref: task.ref })).toMatchObject({ ok: true, value: { done: true } });
    expect(await tools.set_paper_status.call({ paper: zRef, status: 'reading' })).toMatchObject({ ok: true, value: { status: 'reading' } });
    expect(await tools.update_paper.call({ paper: zRef2, tags: ['zotero-ref'], why: 'From Zotero' })).toMatchObject({
      ok: true, value: { tags: ['zotero-ref'], why: 'From Zotero' },
    });
    expect(await tools.set_similar.call({ a: zRef, b: zRef2, similar: true })).toMatchObject({ ok: true });
    expect((await user.getPaper(zRef))!.similar).toHaveLength(1);
  });

  it('lists meetings, thoughts and aiLog without bodies with paging', async () => {
    const { user } = await setupDesk();
    must(await user.addThought({ title: 'First', body: 'Secret body 1' }));
    must(await user.addThought({ title: 'Second', body: 'Secret body 2' }));
    must(await user.logDone({ done: 'Checked notes', check: 'Verify', project: 'Thesis' }));
    must(await user.updateSettings({ agentAccess: 'read' }));

    const p1 = must(await tools.list_notes.call({ kind: 'thought', limit: 1 })) as { items: Record<string, unknown>[]; total: number; nextOffset: number | null };
    expect(p1.total).toBe(2);
    expect(p1.nextOffset).toBe(1);
    expect(p1.items[0]).not.toHaveProperty('body');
    const p2 = must(await tools.list_notes.call({ kind: 'thought', offset: 1, limit: 1 })) as { items: Record<string, unknown>[]; nextOffset: number | null };
    expect(p2.items).toHaveLength(1);
    expect(p2.nextOffset).toBeNull();

    const logs = must(await tools.list_notes.call({ kind: 'aiLog' })) as { items: { done: string }[]; total: number };
    expect(logs.total).toBe(1);
    expect(logs.items[0]!.done).toBe('Checked notes');
  });
});

describe('removal undo in AI log', () => {
  it('undoes removal of a work item and a paper with highlights and both summaries, restoring exact bytes', async () => {
    const { user } = await setupDesk();
    const work = must(await user.addWork({ title: 'Probe rig', body: 'Detailed rig notes.\n' }));
    const workPath = join(root, 'Work', 'Probe rig.md');
    const workBytes = await readFile(workPath);

    // Create a paper with highlights and both summaries.
    const paperPath = join(root, 'Papers', 'okafor2020.md');
    const hiPath = join(root, 'Highlights', 'okafor2020.json');
    const notesSumPath = join(root, 'Summaries', 'okafor2020 (notes).md');
    const fullSumPath = join(root, 'Summaries', 'okafor2020 (full text).md');
    const paperRaw = '---\nid: paper-1\ntitle: Soil Probe Drift\nstatus: reading\n---\n## My notes\nUseful result.\n\n## To do\n\n## To explore\n';
    const hiRaw = JSON.stringify({ paperId: 'paper-1', importedAt: '2030-01-01T00:00:00Z', tags: ['soil'], annotations: [] }, null, 2);
    const notesSumRaw = '---\nid: sum-notes\npaper: paper-1\nof: notes\nat: 2030-01-02T00:00:00Z\nsource: ' + 'a'.repeat(64) + '\n---\nNotes summary.\n';
    const fullSumRaw = '---\nid: sum-full\npaper: paper-1\nof: fullText\nat: 2030-01-02T00:00:00Z\nsource: ' + 'b'.repeat(64) + '\n---\nFull text summary.\n';
    await writeFile(paperPath, paperRaw);
    await writeFile(hiPath, hiRaw);
    await writeFile(notesSumPath, notesSumRaw);
    await writeFile(fullSumPath, fullSumRaw);

    must(await user.updateSettings({ agentAccess: 'full' }));

    // Tasks.md cannot be removed.
    must(await user.addTask({ text: 'Keep Tasks.md' }));
    const tasksNote = (await user.readNote(LOOSE_TASKS_ID))!;
    expect(await tools.remove_note.call({ id: LOOSE_TASKS_ID, version: tasksNote.version })).toMatchObject({
      ok: false, problem: { code: 'invalid' },
    });

    // Wrong version returns changed.
    expect(await tools.remove_note.call({ id: work.id, version: 'wrong-version' })).toMatchObject({
      ok: false, problem: { code: 'changed' },
    });

    // Remove work item.
    must(await tools.remove_note.call({ id: work.id, version: work.version }));
    await expect(readFile(workPath)).rejects.toMatchObject({ code: 'ENOENT' });

    // Remove paper with highlights and both summaries: writes ONE activity record.
    const paperNote = (await user.readNote('paper-1'))!;
    must(await tools.remove_note.call({ id: 'paper-1', version: paperNote.version }));
    for (const p of [paperPath, hiPath, notesSumPath, fullSumPath]) {
      await expect(readFile(p)).rejects.toMatchObject({ code: 'ENOENT' });
    }

    const acts = await user.listActivity();
    expect(acts).toHaveLength(2);
    expect(acts[0]).toMatchObject({ summary: 'Removed Soil Probe Drift', path: 'Papers/okafor2020.md', canUndo: true, undone: false });
    expect(acts[1]).toMatchObject({ summary: 'Removed Probe rig', path: 'Work/Probe rig.md', canUndo: true, undone: false });

    // Undo both and check exact bytes restored.
    must(await user.undoActivity(acts[1]!.id));
    expect(await readFile(workPath)).toEqual(workBytes);

    must(await user.undoActivity(acts[0]!.id));
    expect(await readFile(paperPath, 'utf8')).toBe(paperRaw);
    expect(await readFile(hiPath, 'utf8')).toBe(hiRaw);
    expect(await readFile(notesSumPath, 'utf8')).toBe(notesSumRaw);
    expect(await readFile(fullSumPath, 'utf8')).toBe(fullSumRaw);
    expect((await user.listActivity()).every(a => a.undone && !a.canUndo)).toBe(true);
  });

  it('refuses undo with nothing written when a place is taken (case-insensitive) or one old version is gone', async () => {
    const { user } = await setupDesk();
    const deskId = (await user.getSettings()).deskId!;
    const paperPath = join(root, 'Papers', 'mar2021.md');
    const hiPath = join(root, 'Highlights', 'mar2021.json');
    const sumPath = join(root, 'Summaries', 'mar2021 (notes).md');
    const paperRaw = '---\nid: paper-2\ntitle: Moisture Study\nstatus: planned\n---\n## My notes\n';
    const hiRaw = JSON.stringify({ paperId: 'paper-2', importedAt: '2030-01-01T00:00:00Z', tags: [], annotations: [] });
    const sumRaw = '---\nid: sum-2\npaper: paper-2\nof: notes\nat: 2030-01-02T00:00:00Z\nsource: ' + 'c'.repeat(64) + '\n---\nSummary.\n';
    await writeFile(paperPath, paperRaw);
    await writeFile(hiPath, hiRaw);
    await writeFile(sumPath, sumRaw);

    must(await user.updateSettings({ agentAccess: 'full' }));
    const note = (await user.readNote('paper-2'))!;
    must(await tools.remove_note.call({ id: 'paper-2', version: note.version }));
    const act = (await user.listActivity())[0]!;

    // Case 1: one of the extra places is taken (case-insensitive).
    const clash = join(root, 'Highlights', 'MAR2021.json');
    await writeFile(clash, '{"other":true}');
    expect((await user.listActivity())[0]!.canUndo).toBe(false);
    expect(await user.undoActivity(act.id)).toMatchObject({ ok: false, problem: { code: 'changed' } });
    // Nothing written for paper or summary.
    await expect(readFile(paperPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(sumPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await rm(clash);
    expect((await user.listActivity())[0]!.canUndo).toBe(true);

    // Case 2: one old version is missing from history.
    const sumHash = hashBytes(Buffer.from(sumRaw));
    await rm(join(deskStateDir(deskId), 'history', sumHash));
    expect((await user.listActivity())[0]!.canUndo).toBe(false);
    expect(await user.undoActivity(act.id)).toMatchObject({ ok: false, problem: { code: 'notFound' } });
    // Nothing written for paper or highlights.
    await expect(readFile(paperPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(hiPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('still refuses non-removal records without after and reads old activity.jsonl records', async () => {
    const { user } = await setupDesk();
    const deskId = (await user.getSettings()).deskId!;
    const actPath = join(deskStateDir(deskId), 'activity.jsonl');
    await mkdir(deskStateDir(deskId), { recursive: true });
    // Legacy record with neither before nor after, plus a normal legacy record without `also`.
    const thought = must(await user.addThought({ title: 'Old', body: 'Body' }));
    const afterHash = hashBytes(await readFile(join(root, 'Thoughts', 'Old.md')));
    const badRecord = { id: 'bad-1', at: '2030-01-01T00:00:00Z', summary: 'Broken', path: 'Thoughts/Missing.md', noteId: null, before: null, after: null, undone: false, canUndo: true };
    const oldRecord = { id: 'old-1', at: '2030-01-01T00:00:01Z', summary: 'Changed Thoughts/Old.md', path: 'Thoughts/Old.md', noteId: thought.id, before: null, after: afterHash, undone: false, canUndo: true };
    await appendFile(actPath, JSON.stringify(badRecord) + '\n' + JSON.stringify(oldRecord) + '\n');

    const listed = await user.listActivity();
    expect(listed.find(a => a.id === 'bad-1')?.canUndo).toBe(false);
    expect(listed.find(a => a.id === 'old-1')?.canUndo).toBe(true);
    expect(await user.undoActivity('bad-1')).toMatchObject({ ok: false, problem: { code: 'changed' } });
    must(await user.undoActivity('old-1'));
    expect(await user.readNote(thought.id)).toBeNull();
  });
});

describe('edit_note across all note kinds', () => {
  it('edits bodies and titles, refuses 0/2 matches, wrong version, bad pairs and forbidden renames', async () => {
    const { user } = await setupDesk();
    const thought = must(await user.addThought({ title: 'Draft idea', body: 'Alpha\r\nTwice\r\nTwice\r\n' }));
    must(await user.addTask({ text: 'First loose task' }));
    const log = must(await user.logDone({ done: 'Sorted notes', check: 'Review item' }));
    const paperPath = join(root, 'Papers', 'novak2022.md');
    const sumPath = join(root, 'Summaries', 'novak2022 (notes).md');
    const sourceHash = 'd'.repeat(64);
    await writeFile(paperPath, '---\nid: p-edit\ntitle: Novak Study\nstatus: reading\n---\n## My notes\nDraft note.\n\n## To do\n\n## To explore\n');
    await writeFile(sumPath, `---\nid: s-edit\npaper: p-edit\nof: notes\nat: 2030-01-01T00:00:00Z\nsource: ${sourceHash}\n---\nSummary body line.\n`);

    must(await user.updateSettings({ agentAccess: 'full' }));

    // 0 matches, 2 matches, wrong version, invalid option pairs.
    expect(await tools.edit_note.call({ id: thought.id, version: thought.version, old_text: 'Not present', new_text: 'X' })).toMatchObject({ ok: false, problem: { code: 'changed' } });
    expect(await tools.edit_note.call({ id: thought.id, version: thought.version, old_text: 'Twice', new_text: 'Once' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
    expect(await tools.edit_note.call({ id: thought.id, version: 'stale', old_text: 'Alpha', new_text: 'Beta' })).toMatchObject({ ok: false, problem: { code: 'changed' } });
    expect(await tools.edit_note.call({ id: thought.id, version: thought.version, old_text: 'Alpha' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
    expect(await tools.edit_note.call({ id: thought.id, version: thought.version, new_text: 'Beta' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
    expect(await tools.edit_note.call({ id: thought.id, version: thought.version })).toMatchObject({ ok: false, problem: { code: 'invalid' } });

    // Thought: rename + CRLF-preserving edit, undoable in AI log.
    const editedThought = must(await tools.edit_note.call({ id: thought.id, version: thought.version, title: 'Solid idea', old_text: 'Alpha\nTwice', new_text: 'Beta\nOnce' })) as { title: string; body: string };
    expect(editedThought).toMatchObject({ title: 'Solid idea', body: 'Beta\r\nOnce\r\nTwice\r\n' });

    // Tasks.md: body edit works, title rename refused.
    const tasksNote = (await user.readNote(LOOSE_TASKS_ID))!;
    expect(await tools.edit_note.call({ id: LOOSE_TASKS_ID, version: tasksNote.version, title: 'Other' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
    const editedTasks = must(await tools.edit_note.call({ id: LOOSE_TASKS_ID, version: tasksNote.version, old_text: 'First loose task', new_text: 'Updated loose task' })) as { body: string };
    expect(editedTasks.body).toContain('Updated loose task');

    // AI log: body edit works.
    const logNote = (await user.readNote(log.id))!;
    const editedLog = must(await tools.edit_note.call({ id: log.id, version: logNote.version, old_text: 'Review item', new_text: 'Checked item' })) as { body: string };
    expect(editedLog.body).toContain('Checked item');

    // Paper: My notes edit works, title rename refused (title comes from Zotero).
    const paperNote = (await user.readNote('p-edit'))!;
    expect(await tools.edit_note.call({ id: 'p-edit', version: paperNote.version, title: 'Other title' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
    must(await tools.edit_note.call({ id: 'p-edit', version: paperNote.version, old_text: 'Draft note.', new_text: 'Polished note.' }));
    expect((await user.getPaper({ id: 'p-edit' }))!.myNotes).toContain('Polished note.');

    // Summary: body edit works and leaves source alone; title rename refused.
    const sumNote = (await user.readNote('s-edit'))!;
    expect(await tools.edit_note.call({ id: 's-edit', version: sumNote.version, title: 'Other summary' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
    must(await tools.edit_note.call({ id: 's-edit', version: sumNote.version, old_text: 'Summary body line.', new_text: 'Edited summary line.' }));
    expect((await user.getPaper({ id: 'p-edit' }))!.summaries?.notes).toMatchObject({ text: 'Edited summary line.\n', source: sourceHash });
  });

  it('gives multi-line new_text CRLF when replacing a single line in a CRLF body', async () => {
    const { user } = await setupDesk();
    const thought = must(await user.addThought({ title: 'Windows lines', body: 'A\r\nB\r\n' }));
    must(await user.updateSettings({ agentAccess: 'full' }));
    const edited = must(await tools.edit_note.call({
      id: thought.id, version: thought.version, old_text: 'A', new_text: 'X\nY',
    })) as { body: string };
    expect(edited.body).toBe('X\r\nY\r\nB\r\n');
    expect(await readFile(join(root, 'Thoughts', 'Windows lines.md'), 'utf8')).toContain('X\r\nY\r\nB\r\n');
  });
});

describe('review fixes for removal and undo', () => {
  it('refuses agent removal of either twin id while allowing user removal', async () => {
    const { user, agent } = await setupDesk();
    const raw = '---\nid: twin-1\ndate: 2030-01-01\n---\nSame note.\n';
    await writeFile(join(root, 'Thoughts', 'One.md'), raw);
    await writeFile(join(root, 'Thoughts', 'Two.md'), raw);
    const thoughts = await user.listThoughts();
    expect(thoughts).toHaveLength(2);
    const [first, second] = thoughts as [typeof thoughts[0], typeof thoughts[0]];

    must(await user.updateSettings({ agentAccess: 'full' }));
    const msg = 'This note is in two files. The user chooses which one to keep, in Settings → Sync conflicts.';
    expect(await agent.removeNote(first.id, first.version)).toMatchObject({ ok: false, problem: { code: 'notAllowed', message: msg } });
    expect(await agent.removeNote(second.id, second.version)).toMatchObject({ ok: false, problem: { code: 'notAllowed', message: msg } });
    expect(await user.listActivity()).toEqual([]);
    expect(await user.listThoughts()).toHaveLength(2);

    // User can still remove a twin.
    must(await user.removeNote(second.id, second.version));
    expect(await user.listThoughts()).toHaveLength(1);
  });

  it('stores agent-removed note and companions in history with reason removed so pruneHistory keeps them', async () => {
    const { user } = await setupDesk();
    const deskId = (await user.getSettings()).deskId!;
    const paperRaw = '---\nid: p-hist\ntitle: Protected Paper\nstatus: reading\n---\n## My notes\nKeep.\n';
    const hiRaw = JSON.stringify({ paperId: 'p-hist', importedAt: '2030-01-01T00:00:00Z', tags: [], annotations: [] });
    const sumRaw = '---\nid: s-hist\npaper: p-hist\nof: notes\nat: 2030-01-02T00:00:00Z\nsource: ' + 'e'.repeat(64) + '\n---\nSummary.\n';
    await writeFile(join(root, 'Papers', 'hist.md'), paperRaw);
    await writeFile(join(root, 'Highlights', 'hist.json'), hiRaw);
    await writeFile(join(root, 'Summaries', 'hist (notes).md'), sumRaw);

    must(await user.updateSettings({ agentAccess: 'full' }));
    const note = (await user.readNote('p-hist'))!;
    must(await tools.remove_note.call({ id: 'p-hist', version: note.version }));

    const ctx = { root, deskId };
    const entries = await historyEntries(ctx);
    for (const rel of ['Papers/hist.md', 'Highlights/hist.json', 'Summaries/hist (notes).md']) {
      expect(entries.find(e => e.path === rel)?.why, rel).toBe('removed');
    }

    // Even if another file takes the name and pruneHistory runs with limit 0, removed versions stay.
    await writeFile(join(root, 'Papers', 'hist.md'), '---\nid: other\ntitle: Other\nstatus: planned\n---\n');
    await pruneHistory(ctx, 0);
    for (const raw of [paperRaw, hiRaw, sumRaw]) {
      const h = hashBytes(Buffer.from(raw));
      expect(await readFile(join(deskStateDir(deskId), 'history', h), 'utf8')).toBe(raw);
    }
  });

  it('stops on highlights storage error, writes record before deletion, rolls back or keeps record on failure', async () => {
    const { user } = await setupDesk();
    const deskId = (await user.getSettings()).deskId!;
    const paperPath = join(root, 'Papers', 'fail.md');
    const hiPath = join(root, 'Highlights', 'fail.json');
    const sumPath = join(root, 'Summaries', 'fail (notes).md');
    const paperRaw = '---\nid: p-fail\ntitle: Fail Paper\nstatus: reading\n---\n## My notes\n';
    const hiRaw = JSON.stringify({ paperId: 'p-fail', importedAt: '2030-01-01T00:00:00Z', tags: [], annotations: [] });
    const sumRaw = '---\nid: s-fail\npaper: p-fail\nof: notes\nat: 2030-01-02T00:00:00Z\nsource: ' + 'f'.repeat(64) + '\n---\nSum.\n';
    await writeFile(paperPath, paperRaw);
    await writeFile(hiPath, hiRaw);
    await writeFile(sumPath, sumRaw);
    must(await user.updateSettings({ agentAccess: 'full' }));

    // 3a: storage error reading highlights aborts before any deletion or activity record.
    const note = (await user.readNote('p-fail'))!;
    fileHooks.readBytes = (actual, r, rel, ...rest) =>
      rel.startsWith('Highlights/') ? Promise.reject(new Error('disk error')) : actual(r, rel, ...rest);
    expect(await tools.remove_note.call({ id: 'p-fail', version: note.version })).toMatchObject({ ok: false, problem: { code: 'storage' } });
    fileHooks.readBytes = null;
    expect(await readFile(sumPath, 'utf8')).toBe(sumRaw);
    expect(await readFile(paperPath, 'utf8')).toBe(paperRaw);
    expect(await user.listActivity()).toEqual([]);

    // 3b: activity append fails -> nothing is removed.
    await mkdir(join(deskStateDir(deskId), 'activity.jsonl'), { recursive: true });
    expect(await tools.remove_note.call({ id: 'p-fail', version: note.version })).toMatchObject({ ok: false, problem: { code: 'storage' } });
    await rm(join(deskStateDir(deskId), 'activity.jsonl'), { recursive: true, force: true });
    expect(await readFile(sumPath, 'utf8')).toBe(sumRaw);
    expect(await readFile(hiPath, 'utf8')).toBe(hiRaw);
    expect(await readFile(paperPath, 'utf8')).toBe(paperRaw);

    // 3c (rollback succeeds): removing paper fails after companions were removed -> companions restored AND record removed.
    fileHooks.removeFile = (actual, ctx, rel, expected) =>
      rel === 'Papers/fail.md' ? Promise.resolve({ ok: false, problem: { code: 'storage', message: 'read only' } }) : actual(ctx, rel, expected);
    expect(await tools.remove_note.call({ id: 'p-fail', version: note.version })).toMatchObject({ ok: false, problem: { code: 'storage' } });
    fileHooks.removeFile = null;
    expect(await readFile(sumPath, 'utf8')).toBe(sumRaw);
    expect(await readFile(hiPath, 'utf8')).toBe(hiRaw);
    expect(await readFile(paperPath, 'utf8')).toBe(paperRaw);
    expect(await user.listActivity()).toEqual([]);

    // 3c: the last removal reports a failure after its file is already gone -> that file comes back too.
    fileHooks.removeFile = async (actual, ctx, rel, expected) => {
      const result = await actual(ctx, rel, expected);
      return rel === 'Papers/fail.md' ? { ok: false, problem: { code: 'storage', message: 'late' } } : result;
    };
    expect(await tools.remove_note.call({ id: 'p-fail', version: note.version })).toMatchObject({ ok: false, problem: { code: 'storage' } });
    fileHooks.removeFile = null;
    expect(await readFile(paperPath, 'utf8')).toBe(paperRaw);
    expect(await readFile(sumPath, 'utf8')).toBe(sumRaw);
    expect(await user.listActivity()).toEqual([]);

    // 3c (rollback fails): record stays so the user can press Undo to finish restoring what went.
    fileHooks.removeFile = (actual, ctx, rel, expected) =>
      rel === 'Papers/fail.md' ? Promise.resolve({ ok: false, problem: { code: 'storage', message: 'read only' } }) : actual(ctx, rel, expected);
    fileHooks.replaceFile = () => Promise.resolve({ ok: false, problem: { code: 'storage', message: 'rollback failed' } });
    expect(await tools.remove_note.call({ id: 'p-fail', version: note.version })).toMatchObject({ ok: false, problem: { code: 'storage' } });
    fileHooks.removeFile = null;
    fileHooks.replaceFile = null;

    await expect(readFile(sumPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(hiPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(paperPath, 'utf8')).toBe(paperRaw);

    const [act] = await user.listActivity();
    expect(act).toMatchObject({ summary: 'Removed Fail Paper', canUndo: true, undone: false });
    must(await user.undoActivity(act!.id));
    expect(await readFile(sumPath, 'utf8')).toBe(sumRaw);
    expect(await readFile(hiPath, 'utf8')).toBe(hiRaw);
    expect(await readFile(paperPath, 'utf8')).toBe(paperRaw);
  });

  it('finishes a half-failed undo on retry and refuses undo when nothing is gone', async () => {
    const { user } = await setupDesk();
    const paperPath = join(root, 'Papers', 'retry.md');
    const hiPath = join(root, 'Highlights', 'retry.json');
    const paperRaw = '---\nid: p-retry\ntitle: Retry Paper\nstatus: reading\n---\n## My notes\n';
    const hiRaw = JSON.stringify({ paperId: 'p-retry', importedAt: '2030-01-01T00:00:00Z', tags: [], annotations: [] });
    await writeFile(paperPath, paperRaw);
    await writeFile(hiPath, hiRaw);
    must(await user.updateSettings({ agentAccess: 'full' }));

    const note = (await user.readNote('p-retry'))!;
    must(await tools.remove_note.call({ id: 'p-retry', version: note.version }));
    const [act] = await user.listActivity();

    // First undo writes paper, fails on highlights, and rollback of paper also fails.
    fileHooks.replaceFile = (actual, ctx, rel, bytes, expected) =>
      rel === 'Highlights/retry.json' ? Promise.resolve({ ok: false, problem: { code: 'storage', message: 'disk full' } }) : actual(ctx, rel, bytes, expected);
    fileHooks.removeFile = () => Promise.resolve({ ok: false, problem: { code: 'storage', message: 'cannot rollback' } });
    expect(await user.undoActivity(act!.id)).toMatchObject({ ok: false, problem: { code: 'storage' } });
    fileHooks.replaceFile = null;
    fileHooks.removeFile = null;

    // Paper is already back at exact version `before`, highlights still gone -> Undo works on retry.
    expect(await readFile(paperPath, 'utf8')).toBe(paperRaw);
    await expect(readFile(hiPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await user.listActivity())[0]!.canUndo).toBe(true);
    must(await user.undoActivity(act!.id));
    expect(await readFile(hiPath, 'utf8')).toBe(hiRaw);

    // If every file is already back at version `before`, nothing is gone -> canUndo false & changed.
    const w = must(await user.addWork({ title: 'All back', body: 'Words\n' }));
    const wPath = join(root, 'Work', 'All back.md');
    const wRaw = await readFile(wPath, 'utf8');
    must(await tools.remove_note.call({ id: w.id, version: w.version }));
    const [wAct] = await user.listActivity();
    await writeFile(wPath, wRaw);
    expect((await user.listActivity())[0]!.canUndo).toBe(false);
    expect(await user.undoActivity(wAct!.id)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  });

  it('refuses undo when a note with the same own id exists at another path', async () => {
    const { user } = await setupDesk();
    const w = must(await user.addWork({ title: 'Came back', body: 'Original.\n' }));
    const origPath = join(root, 'Work', 'Came back.md');
    const origRaw = await readFile(origPath, 'utf8');
    must(await user.updateSettings({ agentAccess: 'full' }));
    must(await tools.remove_note.call({ id: w.id, version: w.version }));
    const [act] = await user.listActivity();

    // Same note id comes back at a different path (e.g. via sync or Older versions).
    await writeFile(join(root, 'Work', 'Came back elsewhere.md'), origRaw);
    expect((await user.listActivity())[0]!.canUndo).toBe(false);
    expect(await user.undoActivity(act!.id)).toMatchObject({ ok: false, problem: { code: 'changed' } });
    await expect(readFile(origPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses undo and marks canUndo false when history bytes are damaged', async () => {
    const { user } = await setupDesk();
    const deskId = (await user.getSettings()).deskId!;
    const paperPath = join(root, 'Papers', 'dmg.md');
    const hiPath = join(root, 'Highlights', 'dmg.json');
    const paperRaw = '---\nid: p-dmg\ntitle: Damaged\nstatus: planned\n---\n## My notes\n';
    const hiRaw = JSON.stringify({ paperId: 'p-dmg', importedAt: '2030-01-01T00:00:00Z', tags: [], annotations: [] });
    await writeFile(paperPath, paperRaw);
    await writeFile(hiPath, hiRaw);
    must(await user.updateSettings({ agentAccess: 'full' }));

    const note = (await user.readNote('p-dmg'))!;
    must(await tools.remove_note.call({ id: 'p-dmg', version: note.version }));
    const [act] = await user.listActivity();

    // Corrupt the history blob for highlights without removing the file.
    const hiHash = hashBytes(Buffer.from(hiRaw));
    await writeFile(join(deskStateDir(deskId), 'history', hiHash), 'corrupted bytes');

    expect((await user.listActivity())[0]!.canUndo).toBe(false);
    expect(await user.undoActivity(act!.id)).toMatchObject({ ok: false, problem: { code: 'notFound' } });
    await expect(readFile(paperPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(hiPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
