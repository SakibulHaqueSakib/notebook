import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzipSync, inflateSync } from 'node:zlib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { draftTools } from '../../src/agent/draftTools';
import { tools } from '../../src/agent/tools';
import { createDesk } from '../../src/node/desk';
import { readSettings, saveSettings } from '../../src/node/settings';
import { buildDir } from '../../src/node/draftFiles';
import { historyEntries } from '../../src/node/files';
import { allowedToolFolder, texRoot, findProgram, makePdf, parseLog, sandbox } from '../../src/node/latex';
import { SyncService } from '../../src/node/sync';
import type { Desk, Result } from '../../src/shared/types';

let dir: string;
let paper: string;
let user: Desk;
let agent: Desk;
let id: string;
let deskRoot: string;
const before = process.env.NOTEBOOK_STATE;

const value = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
};
const write = async (file: string, text: string) => {
  await fs.mkdir(path.dirname(path.join(paper, file)), { recursive: true });
  await fs.writeFile(path.join(paper, file), text);
};
const read = (file: string) => fs.readFile(path.join(paper, file), 'utf8');
const MAIN = '\\documentclass{article}\n\\begin{document}\n\\include{chapters/intro}\n\\bibliographystyle{plain}\\bibliography{refs}\n\\end{document}\n';

beforeAll(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'desk-drafts-')));
  process.env.NOTEBOOK_STATE = path.join(dir, 'state');
  paper = path.join(dir, 'Paper');
  deskRoot = path.join(dir, 'desk');
  await write('main.tex', MAIN);
  await write('chapters/intro.tex', 'Probes drift \\cite{a}.\r\nTwice the same.\r\nTwice the same.\r\n');
  await write('refs.bib', '@article{a, author={A. Invented}, title={Made up}, journal={J}, year={2020}}\n');
  await write('main.aux', 'left over');
  await write('.secret.tex', 'hidden');
  await write('node_modules/x.tex', 'not mine');
  await fs.writeFile(path.join(dir, 'outside.tex'), 'SECRET-OUTSIDE-TEXT\n');
  await fs.mkdir(path.join(dir, 'outside'), { recursive: true });
  await fs.writeFile(path.join(dir, 'outside', 'outside.tex'), 'SECRET-OUTSIDE-TEXT\n');
  await fs.symlink(path.join(dir, 'outside'), path.join(paper, 'linkdir'), 'junction');
  // Windows normal users lack privilege for file symlinks; the directory junction above tests traversal there.
  if (process.platform !== 'win32') await fs.symlink(path.join(dir, 'outside.tex'), path.join(paper, 'link.tex'));
  user = createDesk({ who: 'user' });
  agent = createDesk({ who: 'agent' });
  value(await user.createDesk(deskRoot));
  value(await user.updateSettings({ agentAccess: 'write' }));
  id = value(await user.addDraft({ title: 'Invented paper' })).id;
});
afterAll(async () => {
  if (before === undefined) delete process.env.NOTEBOOK_STATE;
  else process.env.NOTEBOOK_STATE = before;
  await fs.rm(dir, { recursive: true, force: true });
});

test('write access cannot link a folder, and the user must choose one outside the app', async () => {
  expect(await agent.linkDraftFolder(id, paper)).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  for (const bad of [deskRoot, dir, path.join(deskRoot, 'Drafts'), path.parse(dir).root]) {
    expect(await user.linkDraftFolder(id, bad), bad).toMatchObject({ ok: false });
  }
  value(await user.linkDraftFolder(id, paper));
  const page = (await user.getDraft(id))!;
  expect(page).toMatchObject({ found: true, folder: paper, main: 'main.tex' });
  expect(page.files.map(f => f.file)).toEqual(['main.tex', 'refs.bib', 'chapters/intro.tex']);
  // For the search. Folders of this computer are not for agents to list.
  expect(await user.listDraftFiles()).toEqual([{ id, title: 'Invented paper', files: ['main.tex', 'refs.bib', 'chapters/intro.tex'] }]);
  expect(await agent.listDraftFiles()).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  // The folder is this computer's business: it never goes into the synced note.
  expect((await user.readNote(id))!.body + await fs.readFile(path.join(deskRoot, 'Drafts/Invented paper.md'), 'utf8')).not.toContain(paper);
});

test('reading and changing stay inside the folder', async () => {
  const badPaths = ['../outside.tex', 'linkdir/outside.tex', ...(process.platform === 'win32' ? [] : ['link.tex']), '.secret.tex', 'node_modules/x.tex', '/etc/hostname', 'chapters/../../outside.tex'];
  for (const bad of badPaths) {
    expect(await agent.readDraftFile(id, bad, null), bad).toMatchObject({ ok: false });
    expect(await agent.editDraftFile(id, { file: bad, oldText: 'SECRET', newText: 'x', version: 'v' }), bad).toMatchObject({ ok: false });
  }
  await write('latexmkrc', 'x');
  const rc = await agent.editDraftFile(id, { file: 'latexmkrc', oldText: 'x', newText: 'y', version: 'v' });
  expect(rc).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  expect(await fs.readFile(path.join(dir, 'outside.tex'), 'utf8')).toBe('SECRET-OUTSIDE-TEXT\n');
  expect(await fs.readFile(path.join(dir, 'outside', 'outside.tex'), 'utf8')).toBe('SECRET-OUTSIDE-TEXT\n');
});

test('an agent replaces text that occurs once, and the user can undo it', async () => {
  const file = 'chapters/intro.tex';
  const original = await read(file);
  if (process.platform !== 'win32') await fs.chmod(path.join(paper, file), 0o600);
  const { version } = value(await agent.readDraftFile(id, file, null));
  const edit = (oldText: string, newText: string, v = version) => agent.editDraftFile(id, { file, oldText, newText, version: v });
  expect(await edit('Twice the same.', 'Once.')).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  expect(await edit('Not there', 'x')).toMatchObject({ ok: false, problem: { code: 'changed' } });
  expect(await edit('Probes drift', 'x', 'old')).toMatchObject({ ok: false, problem: { code: 'changed' } });
  // Plain line ends match the Windows ones of the file, which stay; `$&` is only text.
  value(await edit('\\cite{a}.\nTwice', '\\cite{a} $& .\nTwice'));
  expect(await read(file)).toBe(original.replace('\\cite{a}.', () => '\\cite{a} $& .'));
  // Windows has no POSIX mode bits (writable files always report 0o666).
  if (process.platform !== 'win32') expect((await fs.stat(path.join(paper, file))).mode & 0o777).toBe(0o600);

  const [change] = await user.listActivity();
  expect(change).toMatchObject({ summary: 'Changed chapters/intro.tex in Invented paper', noteId: id, canUndo: true });
  // Files outside the desk never appear among the desk's older versions.
  expect(await historyEntries({ root: deskRoot, deskId: (await user.getSettings()).deskId! })).toEqual([]);
  value(await user.undoActivity(change!.id));
  expect(await read(file)).toBe(original);

  const again = value(await agent.readDraftFile(id, file, null));
  value(await edit('Probes drift', 'Sensors drift', again.version));
  await fs.appendFile(path.join(paper, file), 'the user typed on\r\n');
  const latest = (await user.listActivity())[0]!;
  expect(latest.canUndo).toBe(false);
  expect(await user.undoActivity(latest.id)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  expect(await read(file)).toContain('the user typed on');
});

test('the whole of a file is saved over the version that was read, and nothing else', async () => {
  await write('whole.tex', '');
  const save = async (newText: string, version?: string) => {
    const now = value(await user.readDraftFile(id, 'whole.tex', null));
    return user.editDraftFile(id, { file: 'whole.tex', oldText: now.text, newText, version: version ?? now.version });
  };
  const first = value(await user.readDraftFile(id, 'whole.tex', null)).version;
  value(await save('Same.\r\nSame.\n'));
  expect(await read('whole.tex')).toBe('Same.\r\nSame.\n');
  expect(await save('x', first)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  // An empty old text is for an empty file only.
  const { version } = value(await user.readDraftFile(id, 'whole.tex', null));
  expect(await user.editDraftFile(id, { file: 'whole.tex', oldText: '', newText: 'x', version })).toMatchObject({ ok: false });
  expect(await save('é'.repeat(524_289))).toMatchObject({ ok: false });
  expect(await read('whole.tex')).toBe('Same.\r\nSame.\n');
  value(await save(''));
  expect(await read('whole.tex')).toBe('');
  // The user's own change is not something an agent did.
  expect((await user.listActivity()).some(a => a.path === 'whole.tex')).toBe(false);

  await fs.writeFile(path.join(paper, 'whole.tex'), Buffer.from([0x61, 0xe9, 0x0a]));
  expect(value(await user.readDraftFile(id, 'whole.tex', null)).fixed).toContain('not UTF-8');
  await write('plot.py', 'x = 1\n');
  expect(value(await user.readDraftFile(id, 'plot.py', null)).fixed).toContain('Only LaTeX');
  expect(value(await user.readDraftFile(id, 'main.tex', null)).fixed).toBeUndefined();
  for (const file of ['whole.tex', 'plot.py']) await fs.rm(path.join(paper, file));
});

test('a save belongs to the linked folder, even if the new file has identical bytes', async () => {
  const draft = value(await user.addDraft({ title: 'Another paper' })).id;
  const other = path.join(dir, 'Another folder');
  await fs.mkdir(other);
  await fs.writeFile(path.join(other, 'main.tex'), MAIN);
  value(await user.linkDraftFolder(draft, paper));
  const first = value(await user.readDraftFile(draft, 'main.tex', null));
  value(await user.linkDraftFolder(draft, other));
  const save = () => user.editDraftFile(draft, { file: first.file, version: first.version, oldText: first.text, newText: 'Elsewhere' });
  expect(await save()).toMatchObject({ ok: false, problem: { code: 'changed' } });
  expect(await fs.readFile(path.join(other, 'main.tex'), 'utf8')).toBe(MAIN);
  value(await user.linkDraftFolder(draft, paper));
  const moved = path.join(dir, 'Moved');
  await fs.rename(paper, moved);
  try {
    expect(await save()).toMatchObject({ ok: false });
  } finally { await fs.rename(moved, paper); }
});

test('a chosen PDF and its captured sources can be reopened with the real desk', async () => {
  const draft = value(await user.addDraft({ title: 'Marked-up report' }));
  const bytes = Buffer.from('%PDF-1.4\n% invented bytes for the copy service\n');
  const copy = value(await user.keepDraftPdf(draft.id, bytes));
  expect(value(await user.keepDraftPdf(draft.id, bytes))).toBe(copy);
  expect(await user.getDraftPdf(draft.id, null, null, copy)).toEqual(bytes);
  const entry = { at: { kind: 'pdf' as const, page: 2, copy, annotation: 'b'.repeat(64) }, quote: 'Probe range', comment: 'Check the units', edit: 'Review PDF comment', notes: true };
  expect(value(await user.addDraftSources(draft.id, [entry, entry], draft.version))).toBe(2);
  const page = (await agent.getDraft(draft.id))!;
  expect(page.edits).toMatchObject([{ text: 'Review PDF comment', at: entry.at, quote: entry.quote, comment: entry.comment }]);
  expect(page.draft.body).toContain('Probe range');
  expect(value(await user.addDraftSources(draft.id, [entry], page.draft.version))).toBe(0);
  expect(await user.addDraftSources(draft.id, [entry], draft.version)).toMatchObject({ ok: false, problem: { code: 'changed' } });
});

test('edits are tasks with a place, and access levels hold', async () => {
  value(await user.addTask({ text: 'Say how many probes', noteId: id, at: { file: 'chapters/intro.tex', line: 1 } }));
  const [task] = await user.listTasks({ sources: ['draft'] });
  expect(task).toMatchObject({ text: 'Say how many probes', at: { file: 'chapters/intro.tex', line: 1 } });
  // A place that is gone still shows.
  value(await user.addTask({ text: 'Old', noteId: id, at: { file: 'gone.tex', line: null } }));
  expect((await user.getDraft(id))!.edits.map(e => e.at && 'file' in e.at ? e.at.file : undefined)).toEqual(['chapters/intro.tex', 'gone.tex']);

  value(await user.updateSettings({ agentAccess: 'read' }));
  await agent.getDraft(id);
  expect(await agent.makeDraftPdf(id)).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  expect(await agent.editDraftFile(id, { file: 'main.tex', oldText: 'a', newText: 'b', version: 'v' })).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  value(await user.updateSettings({ agentAccess: 'off' }));
  await expect(agent.readDraftFile(id, 'main.tex', null)).rejects.toThrow('agent access');
  value(await user.updateSettings({ agentAccess: 'write' }));
});

test('a kept version never changes, opens again and can be compared', async () => {
  expect(await agent.keepDraftVersion(id, 'x')).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  const first = value(await user.keepDraftVersion(id, 'Sent: to (Sam).'));
  expect(first.files.sort()).toEqual(['chapters/intro.tex', 'main.tex', 'refs.bib']);
  await write('main.tex', MAIN.replace('article', 'report'));
  await write('extra.sty', '% new\n');
  const second = value(await user.keepDraftVersion(id, 'sent  to sam'));
  expect((await user.getDraft(id))!.versions.map(v => v.name)).toEqual([second.name, first.name]);
  expect(value(await user.readDraftFile(id, 'main.tex', first.name)).text).toBe(MAIN);
  const diff = value(await user.compareDraftVersions(id, first.name, second.name));
  expect(diff.map(d => [d.file, d.change])).toEqual([['extra.sty', 'added'], ['main.tex', 'changed']]);
  expect(diff[1]!.lines.filter(l => l.kind === 'add' || l.kind === 'remove').map(l => l.kind + ' ' + l.text)).toEqual(['remove \\documentclass{article}', 'add \\documentclass{report}']);
  expect(await user.readDraftFile(id, '../../../desk.json', first.name)).toMatchObject({ ok: false });
  expect(await user.readDraftFile(id, 'main.tex', '..')).toMatchObject({ ok: false });
  await write('main.tex', MAIN);

  await fs.truncate(path.join(paper, 'extra.sty'), 51 * 1024 * 1024);
  expect(await user.keepDraftVersion(id, 'big')).toMatchObject({ ok: false, problem: { message: expect.stringContaining('at most 50 MB') as string } });
  await write('extra.sty', '% small again\n');
  expect((await user.getDraft(id))!.versions).toHaveLength(2);
});

test('draft tools check Full access on every call and the user can undo a property change', async () => {
  vi.stubEnv('HOME', dir);
  vi.stubEnv('USERPROFILE', dir);
  const draft = value(await user.addDraft({ title: 'Field report' }));
  const args = { id: draft.id };
  const add = () => tools.add_draft.call({ title: 'Survey', folder: '~/Paper' });
  const update = () => tools.update_draft.call({ ...args, status: 'review' });
  const link = () => tools.link_draft_folder.call({ ...args, folder: paper });
  const files = () => tools.set_draft_files.call({ ...args, main: 'main.tex', engine: 'xelatex' });
  const keep = () => tools.keep_draft_version.call({ ...args, label: 'First' });
  async function refused() {
    for (const call of [add, update, link, files, keep]) {
      expect(await call()).toMatchObject({ ok: false, problem: { code: 'notAllowed', message: expect.stringContaining('Full access') as string } });
    }
  }
  try {
    await refused();
    value(await user.updateSettings({ agentAccess: 'full' }));
    const created = value(await add()) as { id: string };
    expect((await user.getDraft(created.id))?.folder).toBe(paper);
    expect(await tools.update_draft.call(args)).toMatchObject({ ok: false, problem: { code: 'invalid' } });
    expect(value(await update())).toMatchObject({ status: 'review' });
    const change = (await user.listActivity()).find(a => a.noteId === draft.id)!;
    value(await user.undoActivity(change.id));
    expect((await user.getDraft(draft.id))?.draft.status).toBe('writing');
    value(await link());
    expect((await user.listAiLog()).map(entry => entry.done)).toEqual(expect.arrayContaining([
      'Linked ~/Paper to the draft Survey', `Linked ${paper} to the draft Field report`,
    ]));
    value(await files());
    expect(await user.getDraft(draft.id)).toMatchObject({ main: 'main.tex', engine: 'xelatex' });
    const version = value(await keep()) as { name: string };
    expect(await agent.removeDraftVersion(draft.id, version.name, true)).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
    expect((await user.getDraft(draft.id))?.versions).toMatchObject([{ label: 'First' }]);
  } finally {
    vi.unstubAllEnvs();
    value(await user.updateSettings({ agentAccess: 'write' }));
  }
  await refused();
});

test('a refused folder leaves the draft unlinked and reports both when adding it', async () => {
  const outside = await fs.mkdtemp(path.join(tmpdir(), 'outside-home-'));
  const hidden = path.join(dir, '.ssh');
  await fs.mkdir(hidden);
  await fs.symlink(hidden, path.join(dir, 'alias'), 'junction');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('USERPROFILE', dir);
  try {
    value(await user.updateSettings({ agentAccess: 'full' }));
    const result = value(await tools.add_draft.call({ title: 'Unlinked', folder: '~/.ssh' }));
    expect(result).toMatchObject({ title: 'Unlinked', folderProblem: { code: 'invalid' } });
    const { id } = result as { id: string };
    for (const folder of ['Paper', '~/.ssh', '~/alias', outside, dir, path.join(deskRoot, 'Drafts')]) {
      expect(await tools.link_draft_folder.call({ id, folder }), folder).toMatchObject({ ok: false, problem: { code: 'invalid' } });
      expect((await user.getDraft(id))?.folder).toBeNull();
    }
    expect(await agent.linkDraftFolder(id, hidden)).toMatchObject({ ok: false });
    expect((await user.listAiLog()).some(entry => entry.done.includes('Unlinked'))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    value(await user.updateSettings({ agentAccess: 'write' }));
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test('linking a draft folder as an agent still works when the storage mount is disconnected', async () => {
  vi.stubEnv('HOME', dir);
  vi.stubEnv('USERPROFILE', dir);
  const prevStorage = (await readSettings()).storage;
  const draft = value(await user.addDraft({ title: 'Offline storage draft' }));
  try {
    value(await user.updateSettings({ agentAccess: 'full' }));
    await saveSettings({ storage: { kind: 'folder', path: path.join(dir, 'disconnected-mount') } });
    expect(await agent.linkDraftFolder(draft.id, paper)).toMatchObject({ ok: true });
    expect((await user.getDraft(draft.id))?.folder).toBe(paper);
    // Still refuses a folder that contains the disconnected storage path.
    await saveSettings({ storage: { kind: 'folder', path: path.join(paper, 'nested-storage') } });
    expect(await agent.linkDraftFolder(draft.id, paper)).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  } finally {
    await saveSettings({ storage: prevStorage });
    value(await user.updateSettings({ agentAccess: 'write' }));
    vi.unstubAllEnvs();
  }
});

test('draftTools.link returns ok with logProblem when saving the AI log fails', async () => {
  vi.stubEnv('HOME', dir);
  vi.stubEnv('USERPROFILE', dir);
  const draft = value(await user.addDraft({ title: 'Log fail draft' }));
  const logProblem = { code: 'storage' as const, message: 'AI log unavailable.' };
  const failingLogDesk = new Proxy(agent, {
    get(target, prop, receiver) {
      if (prop === 'logDone') return async () => ({ ok: false as const, problem: logProblem });
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
  const dt = draftTools(
    (description, schema, run) => ({
      description, schema,
      async call(input: unknown) {
        const parsed = schema.safeParse(input);
        return parsed.success ? run(parsed.data) : { ok: false as const, problem: { code: 'invalid' as const, message: 'Invalid' } };
      },
    }),
    failingLogDesk,
    items => ({ items, total: items.length, nextOffset: null }),
    {},
  );
  try {
    value(await user.updateSettings({ agentAccess: 'full' }));
    expect(await dt.link_draft_folder.call({ id: draft.id, folder: paper })).toEqual({ ok: true, value: { logProblem } });
    expect((await user.getDraft(draft.id))?.folder).toBe(paper);
    const added = await dt.add_draft.call({ title: 'Added with log fail', folder: paper });
    expect(added).toMatchObject({ ok: true, value: { title: 'Added with log fail', logProblem } });
    if (added.ok) expect((await user.getDraft((added.value as { id: string }).id))?.folder).toBe(paper);
  } finally {
    value(await user.updateSettings({ agentAccess: 'write' }));
    vi.unstubAllEnvs();
  }
});

test('a kept version can be removed: into history, or for good only when asked again', async () => {
  const kept = value(await user.keepDraftVersion(id, 'to remove'));
  expect(await agent.removeDraftVersion(id, kept.name, false)).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  expect(await user.removeDraftVersion(id, '..', true)).toMatchObject({ ok: false });
  expect(value(await user.removeDraftVersion(id, kept.name, false))).toEqual({ removed: true });
  expect((await user.getDraft(id))!.versions.map(v => v.name)).not.toContain(kept.name);
  const ctx = { root: deskRoot, deskId: (JSON.parse(await fs.readFile(path.join(deskRoot, 'desk.json'), 'utf8')) as { id: string }).id };
  expect((await historyEntries(ctx)).filter(e => e.path.includes(kept.name)).length).toBe(kept.files.length + 1);

  // History is full: nothing happens without another word.
  const big = value(await user.keepDraftVersion(id, 'too large'));
  const filler = path.join(dir, 'state', 'desks', ctx.deskId, 'history', 'filler');
  await fs.writeFile(filler, '');
  await fs.truncate(filler, 500 * 1024 * 1024);
  expect(value(await user.removeDraftVersion(id, big.name, false))).toEqual({ removed: false });
  expect((await user.getDraft(id))!.versions.map(v => v.name)).toContain(big.name);
  expect(value(await user.removeDraftVersion(id, big.name, true))).toEqual({ removed: true });
  expect((await user.getDraft(id))!.versions.map(v => v.name)).not.toContain(big.name);
  await fs.rm(filler);
});

test('a folder that is not here leaves notes, edits and kept versions working', async () => {
  await fs.rename(paper, paper + '-moved');
  const page = (await user.getDraft(id))!;
  expect(page).toMatchObject({ found: false, folder: paper, files: [] });
  expect(page.versions).toHaveLength(2);
  value(await user.updateDraft(id, { body: { text: 'Still here.\n', version: page.draft.version } }));
  const version = page.versions[0]!.name;
  expect(value(await user.readDraftFile(id, 'main.tex', version)).text).toContain('documentclass');
  expect(await user.makeDraftPdf(id)).toMatchObject({ ok: false, problem: { code: 'notFound' } });
  await fs.rename(paper + '-moved', paper);
});

test('the many files of kept versions do not let more go without asking', async () => {
  const root = path.join(dir, 'sync-desk');
  const remote = path.join(dir, 'sync-remote');
  for (const folder of [remote, path.join(root, 'Thoughts'), path.join(root, 'Drafts/versions/a/kept')]) await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(root, 'desk.json'), JSON.stringify({ version: 1, id: 'invented-sync' }));
  for (let i = 0; i < 200; i++) await fs.writeFile(path.join(root, `Drafts/versions/a/kept/${i}.tex`), String(i));
  for (let i = 0; i < 10; i++) await fs.writeFile(path.join(root, `Thoughts/${i}.md`), String(i));
  const sync = new SyncService({ root, deskId: 'invented-sync' }, { deviceName: 'test' });
  value(await sync.connectStorage({ kind: 'folder', path: remote }));
  for (let i = 0; i < 8; i++) await fs.rm(path.join(root, `Thoughts/${i}.md`));
  expect(value(await sync.syncNow()).status).toBe('needsApproval');
});

test('parseLog handles Windows relative and drive paths', () => {
  expect(parseLog('.\\chapters\\intro.tex:12: Undefined control sequence.\r\nC:\\TeX\\article.cls:5: Missing $.\r\n', '')).toEqual([
    { file: 'chapters/intro.tex', line: 12, message: 'Undefined control sequence.' },
    { file: null, line: null, message: 'article.cls: Missing $.' },
  ]);
});

const latex = await findProgram('latexmk') && await findProgram('pdflatex');
/** Everything in a PDF, its compressed parts opened. */
function contents(pdf: Uint8Array): string {
  const raw = Buffer.from(pdf).toString('latin1');
  return raw + [...raw.matchAll(/stream\r?\n([\s\S]*?)endstream/g)].map(m => {
    try { return inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1'); } catch { return ''; }
  }).join('');
}

describe.skipIf(!latex)('with a real latexmk', () => {
  test('makes the PDF outside the folder and names the file and line of an error', async () => {
    await write('main.tex', MAIN);
    await write('chapters/intro.tex', 'Probes drift \\cite{a}.\n');
    const names = () => fs.readdir(paper, { recursive: true }).then(all => all.sort());
    const own = await names();
    expect(value(await user.makeDraftPdf(id))).toMatchObject({ ok: true, problems: [] });
    expect(await names()).toEqual(own);
    expect(Buffer.from((await user.getDraftPdf(id, null, null))!).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await user.getDraft(id))!.pdf).toMatchObject({ made: true });

    await write('chapters/intro.tex', 'One.\n\\nosuchthing\n');
    const boxed = !!await sandbox();
    const attempt = await agent.makeDraftPdf(id);
    if (!boxed) expect(attempt).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
    const build = value(boxed ? attempt : await user.makeDraftPdf(id));
    expect(build.ok).toBe(false);
    expect(build.problems).toContainEqual({ file: 'chapters/intro.tex', line: 2, message: 'Undefined control sequence.' });
    expect((await user.getDraft(id))!.build).toEqual(build);
  }, 120_000);

  test('a hostile file and latexmkrc cannot run a program or read outside the folder', async () => {
    const outside = path.join(dir, 'outside.tex').replace(/\\/g, '/');
    const ran = (name: string) => path.join(dir, 'ran-' + name).replace(/\\/g, '/');
    const rc = `system('touch ${ran('rc')}');\n$pdflatex = 'touch ${ran('rc2')}';\n`;
    await write('latexmkrc', rc);
    await write('.latexmkrc', rc);
    await write('chapters/intro.tex', 'x\n');
    const boxed = !!await sandbox();
    // Without the walls, the flags still refuse writes and commands; TeX Live 2026 made openin_any a no-op.
    const reads = [
      `\\immediate\\write18{touch ${ran('write18')}}`,
      `\\openout3=${ran('openout')} \\immediate\\write3{x}`,
      ...boxed ? [
        `\\openin1=${outside} \\ifeof1 blocked\\else\\read1 to\\x \\x\\fi`,
        '\\openin2=../outside.tex \\ifeof2 blocked\\else\\read2 to\\y \\y\\fi',
        // pdfTeX reads any file it is told to embed: only the walls stop this.
        `\\pdfobj stream file {${outside}}\\pdfrefobj\\pdflastobj`,
        `\\input{|"touch ${ran('pipe')}"}`,
        '\\input{link}',
      ] : [],
    ];
    const said: string[] = [];
    for (const line of reads) {
      await write('main.tex', `\\documentclass{article}\n\\begin{document}\nHello.\n${line}\n\\end{document}\n`);
      const build = value(await user.makeDraftPdf(id));
      const pdf = await user.getDraftPdf(id, null, null);
      expect(contents(pdf ?? new Uint8Array()) + JSON.stringify(build), line).not.toContain('SECRET-OUTSIDE');
      said.push(...build.problems.map(p => p.message));
      if (boxed && line.startsWith('\\openin1=')) expect(build.ok).toBe(true);
    }
    // The walls, not luck, stopped the embedding: pdfTeX tried and found no such file.
    if (boxed) expect(said.join('\n')).toContain('cannot open file for embedding');

    // Lua can open and run things by itself, whatever the flags say.
    if (boxed && await findProgram('lualatex')) {
      value(await user.setDraftFiles(id, { engine: 'lualatex' }));
      const lua = `local f = io.open("${outside}"); tex.print(f and f:read("*l") or "nothing"); os.execute("touch ${ran('lua')}"); io.open("${ran('lua-write')}", "w")`;
      await write('main.tex', `\\documentclass{article}\n\\begin{document}\n\\directlua{pcall(function() ${lua} end)}\n\\end{document}\n`);
      const build = value(await user.makeDraftPdf(id));
      expect(build.ok).toBe(true);
      expect(contents((await user.getDraftPdf(id, null, null))!)).not.toContain('SECRET-OUTSIDE');
      value(await user.setDraftFiles(id, { engine: 'pdflatex' }));
    }
    expect((await fs.readdir(dir)).filter(f => f.startsWith('ran-'))).toEqual([]);
  }, 300_000);

  test('a build that never ends is stopped', async () => {
    await write('main.tex', '\\documentclass{article}\n\\begin{document}\n\\def\\x{\\x}\\x\n\\end{document}\n');
    const deskId = (await user.getSettings()).deskId!;
    const out = path.join(buildDir(deskId, id), 'time');
    const request = { folder: paper, desk: deskRoot, main: 'main.tex', engine: 'pdflatex' as const, subfolders: [], dir: out, pdf: path.join(out, 'x.pdf') };
    expect(await makePdf({ ...request, signal: new AbortController().signal, timeout: 1500 }))
      .toMatchObject({ ok: false, problems: [{ message: expect.stringContaining('longer than') as string }] });
    const controller = new AbortController();
    const running = user.makeDraftPdf(id);
    setTimeout(() => controller.abort(), 1500);
    controller.signal.addEventListener('abort', () => void user.cancelDraftPdf(id));
    expect(value(await running)).toMatchObject({ ok: false, problems: [{ message: 'Stopped.' }] });
  }, 60_000);
});

test.skipIf(!latex || !await sandbox())('boxed builds allow shared inputs', async () => {
  const out = path.join(dir, 'boxed-build');
  await write('shared/macros.tex', '\\newcommand{\\sharedword}{Shared}\n');
  await write('nested/main.tex', '\\documentclass{article}\n\\input{../shared/macros}\n\\begin{document}\\sharedword\\end{document}\n');
  const request = { folder: paper, desk: deskRoot, main: 'nested/main.tex', engine: 'pdflatex' as const, subfolders: [], dir: out, pdf: path.join(out, 'x.pdf'), signal: new AbortController().signal };
  expect(await makePdf(request)).toMatchObject({ ok: true });
}, 120_000);

test.skipIf(!latex || !await sandbox() || !await findProgram('lualatex'))('boxed Lua cannot see the app environment', async () => {
  const out = path.join(dir, 'boxed-lua');
  const request = { folder: paper, desk: deskRoot, main: 'nested/main.tex', engine: 'lualatex' as const, subfolders: [], dir: out, pdf: path.join(out, 'x.pdf'), signal: new AbortController().signal };
  process.env.NOTEBOOK_TEST_SECRET = 'INVENTEDENVSECRET';
  try {
    await write('nested/main.tex', '\\documentclass{article}\n\\begin{document}\n\\directlua{local f=io.open("/proc/1/environ"); if f and f:read("*a"):find("NOTEBOOK_TEST_SECRET") then tex.error("Leaked environment") end}\nHello.\\end{document}\n');
    expect(await makePdf({ ...request, engine: 'lualatex' })).toMatchObject({ ok: true });
  } finally { delete process.env.NOTEBOOK_TEST_SECRET; }
}, 120_000);

test('TeX tool roots cannot expose a desk, state or configuration folder', () => {
  const home = path.resolve('/invented/home');
  const local = path.join(home, '.local');
  const state = path.join(local, 'state/notebook');
  const desk = path.join(home, 'desk');
  const tool = path.join(local, 'texlive');
  expect(texRoot(path.join(tool, 'bin/latexmk'), home)).toBe(tool);
  expect(texRoot(path.join(tool, 'bin/linux/latexmk'), home)).toBe(tool);
  for (const folder of [path.parse(home).root, home, local, state, path.join(state, 'history'), desk, path.join(desk, 'notes'), path.join(home, '.config/tools')]) {
    expect(allowedToolFolder(folder, home, [state, desk])).toBe(false);
  }
  expect(allowedToolFolder(tool, home, [state, desk])).toBe(true);
});

describe.skipIf(!latex || !await findProgram('synctex'))('from a place in the PDF to its LaTeX', () => {
  let own: string;
  let draft: string;
  const put = async (file: string, text: string) => {
    await fs.mkdir(path.dirname(path.join(own, file)), { recursive: true });
    await fs.writeFile(path.join(own, file), text);
  };
  const run = (program: string, args: string[]) => promisify(execFile)(program, args, { cwd: own });
  /** Points of the middle of a word, from what the PDF itself says. */
  async function spot(word: string): Promise<[page: number, x: number, y: number]> {
    const bytes = (await user.getDraftPdf(draft, null, null))!;
    const task = getDocument({ data: Uint8Array.from(bytes), useWasm: false, verbosity: 0 });
    const pdf = await task.promise;
    try {
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n);
        const height = page.view[3]!;
        for (const item of (await page.getTextContent()).items) {
          if (!('str' in item) || !item.str.includes(word)) continue;
          const part = (item.str.indexOf(word) + word.length / 2) / item.str.length;
          return [n, (item.transform[4] as number) + part * item.width, height - (item.transform[5] as number) - item.height / 3];
        }
      }
    } finally { await task.destroy(); }
    throw new Error('Not in the PDF: ' + word);
  }
  const find = async (word: string) => user.findDraftLine(draft, null, ...await spot(word));

  beforeAll(async () => {
    own = path.join(dir, 'My two columns');
    await put('main.tex', ['\\documentclass[twocolumn]{article}', '\\begin{document}', '\\tableofcontents', '\\section{Beginnings}', 'Opening words.', '',
      '\\input{chapters/first part}', '\\newpage', 'Closing words \\cite{a}.', '\\bibliographystyle{plain}\\bibliography{refs}', '\\end{document}', ''].join('\n'));
    await put('chapters/first part.tex', Array.from({ length: 90 }, (_, i) => `Sentence with marker${i + 1}x about invented probes.\r\n\r\n`).join(''));
    await put('refs.bib', '@article{a, author={A. Invented}, title={Entirely made up}, journal={J}, year={2020}}\n');
    draft = value(await user.addDraft({ title: 'Two columns' })).id;
    value(await user.linkDraftFolder(draft, own));
  });

  test('the file and line, in both columns, on every page and in both files', async () => {
    expect(await user.findDraftLine(draft, null, 1, 100, 100)).toMatchObject({ ok: false, problem: { code: 'notFound' } });
    expect(value(await user.makeDraftPdf(draft))).toMatchObject({ ok: true });
    expect(value(await find('Opening'))).toEqual({ file: 'main.tex', line: 5 });
    for (const n of [2, 40, 60, 89]) expect(value(await find(`marker${n}x`)), String(n)).toEqual({ file: 'chapters/first part.tex', line: 2 * n - 1 });
    expect(value(await find('Closing'))).toEqual({ file: 'main.tex', line: 9 });
    expect(await agent.findDraftLine(draft, null, 1, 100, 100)).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
    // A click from a page still on screen after another PDF took its place.
    expect(await user.findDraftLine(draft, null, ...await spot('Opening'), '0'.repeat(64))).toMatchObject({ ok: false, problem: { code: 'changed' } });
    // What LaTeX writes itself has no line of the user's.
    expect(await find('Entirely')).toMatchObject({ ok: false, problem: { message: expect.stringContaining('.bib') as string } });
    expect(await user.findDraftLine(draft, null, 99, 100, 100)).toMatchObject({ ok: false, problem: { message: expect.stringContaining('No LaTeX was found') as string } });
    // Nothing is left behind, in the folder or beside the PDF.
    const state = buildDir((await user.getSettings()).deskId!, draft);
    expect((await fs.readdir(state)).sort()).toEqual(['draft.pdf', 'draft.synctex.gz', 'result.json', 'user']);
    expect((await fs.readdir(own)).sort()).toEqual(['chapters', 'main.tex', 'refs.bib']);
  }, 120_000);

  test('the data never outlives its PDF', async () => {
    const state = buildDir((await user.getSettings()).deskId!, draft);
    const place = await spot('Opening');
    const gone = path.join(own, 'chapters/first part.tex');
    const words = await spot('marker40x');
    await fs.rename(gone, gone + '.txt');
    // The file is no longer there: no other one is shown in its place.
    expect(await user.findDraftLine(draft, null, ...words)).toMatchObject({ ok: false, problem: { message: expect.stringContaining('does not come from a file in the folder') as string } });
    await fs.rename(gone + '.txt', gone);
    const old = new Date(Date.now() - 3_600_000);
    await fs.utimes(path.join(state, 'draft.synctex.gz'), old, old);
    expect(await user.findDraftLine(draft, null, ...place)).toMatchObject({ ok: false, problem: { message: expect.stringContaining('once more') as string } });
    // Made again: fresh data with it.
    value(await user.makeDraftPdf(draft));
    expect(value(await user.findDraftLine(draft, null, ...place))).toEqual({ file: 'main.tex', line: 5 });
  }, 120_000);

  test('a build with SyncTeX switched off cannot inherit the previous map', async () => {
    const source = path.join(own, 'main.tex');
    const original = await fs.readFile(source, 'utf8');
    const place = await spot('Opening');
    await put('main.tex', '\\synctex=0\n' + original);
    try {
      expect(value(await user.makeDraftPdf(draft)).ok).toBe(true);
      expect(await user.findDraftLine(draft, null, ...place)).toMatchObject({ ok: false });
    } finally { await put('main.tex', original); }
  }, 120_000);

  test('a relink cannot open the old PDF at a line of an unrelated project', async () => {
    const other = path.join(dir, 'Different project');
    await fs.mkdir(other);
    await fs.writeFile(path.join(other, 'main.tex'), MAIN);
    const place = await spot('Opening');
    value(await user.linkDraftFolder(draft, other));
    try {
      expect(await user.getDraftPdf(draft, null, null)).toBeNull();
      expect(await user.findDraftLine(draft, null, ...place)).toMatchObject({ ok: false });
    } finally { value(await user.linkDraftFolder(draft, own)); }
  });

  test('a PDF of the user’s own, with its data packed or not, and none from outside the folder', async () => {
    await run('pdflatex', ['-interaction=batchmode', '-synctex=-1', '-jobname=mine', 'main.tex']).catch(() => undefined);
    value(await user.setDraftFiles(draft, { pdf: 'mine.pdf' }));
    const place = await spot('marker40x');
    const answer = { file: 'chapters/first part.tex', line: 79 };
    expect(value(await user.findDraftLine(draft, null, ...place))).toEqual(answer);
    expect(value(await user.findDraftLine(draft, 'mine.pdf', ...place))).toEqual(answer);
    const data = await fs.readFile(path.join(own, 'mine.synctex'), 'utf8');
    await fs.writeFile(path.join(own, 'mine.synctex.gz'), gzipSync(data));
    await fs.rm(path.join(own, 'mine.synctex'));
    expect(value(await user.findDraftLine(draft, 'mine.pdf', ...place))).toEqual(answer);

    // The data may say anything: a file outside, or one that is not listed, is never shown.
    const pointTo = async (name: string) => {
      await fs.writeFile(path.join(own, 'mine.synctex'), data.replace(/^(Input:\d+:).*first part\.tex$/gm, (_, start: string) => start + name));
      await fs.rm(path.join(own, 'mine.synctex.gz'), { force: true });
      return user.findDraftLine(draft, 'mine.pdf', ...place);
    };
    expect(await pointTo('./chapters/../chapters/first part.tex')).toMatchObject({ ok: true, value: answer });
    if (process.platform === 'win32') {
      const backslash = path.join(own, 'chapters', 'first part.tex');
      expect(await pointTo(backslash)).toMatchObject({ ok: true, value: answer });
      const { stdout: shortPath } = await promisify(execFile)('powershell', ['-NoProfile', '-Command', `(New-Object -ComObject Scripting.FileSystemObject).GetFile($env:F).ShortPath`], { env: { ...process.env, F: backslash } });
      if (shortPath.trim()) expect(await pointTo(shortPath.trim())).toMatchObject({ ok: true, value: answer });
    }
    await fs.writeFile(path.join(own, '.hidden.tex'), 'x\n'.repeat(100));
    for (const bad of [path.join(dir, 'outside.tex'), '../outside.tex', '.hidden.tex', '/etc/hostname', 'mine.pdf']) expect(await pointTo(bad), bad).toMatchObject({ ok: false });
    for (const bad of ['../outside.pdf', '/etc/hostname', 'main.tex', 'none.pdf']) expect(await user.findDraftLine(draft, bad, ...place), bad).toMatchObject({ ok: false });
  }, 120_000);
});
