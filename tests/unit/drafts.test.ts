import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createDesk } from '../../src/node/desk';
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

test('only the user links a folder, and only one that holds nothing of the app', async () => {
  expect(await agent.linkDraftFolder(id, paper)).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  for (const bad of [deskRoot, dir, path.join(deskRoot, 'Drafts'), path.parse(dir).root]) {
    expect(await user.linkDraftFolder(id, bad), bad).toMatchObject({ ok: false });
  }
  value(await user.linkDraftFolder(id, paper));
  const page = (await user.getDraft(id))!;
  expect(page).toMatchObject({ found: true, folder: paper, main: 'main.tex' });
  expect(page.files.map(f => f.file)).toEqual(['main.tex', 'refs.bib', 'chapters/intro.tex']);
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
    const build = value(await agent.makeDraftPdf(id));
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
    // Without the walls, the flags still refuse these.
    const reads = [
      `\\openin1=${outside} \\ifeof1 blocked\\else\\read1 to\\x \\x\\fi`,
      '\\openin2=../outside.tex \\ifeof2 blocked\\else\\read2 to\\y \\y\\fi',
      `\\immediate\\write18{touch ${ran('write18')}}`,
      `\\openout3=${ran('openout')} \\immediate\\write3{x}`,
      // pdfTeX reads any file it is told to embed: only the walls stop this.
      ...boxed ? [`\\pdfobj stream file {${outside}}\\pdfrefobj\\pdflastobj`, `\\input{|"touch ${ran('pipe')}"}`, '\\input{link}'] : [],
    ];
    const said: string[] = [];
    for (const line of reads) {
      await write('main.tex', `\\documentclass{article}\n\\begin{document}\nHello.\n${line}\n\\end{document}\n`);
      const build = value(await user.makeDraftPdf(id));
      const pdf = await user.getDraftPdf(id, null, null);
      expect(contents(pdf ?? new Uint8Array()) + JSON.stringify(build), line).not.toContain('SECRET-OUTSIDE');
      said.push(...build.problems.map(p => p.message));
      if (line === reads[0]) expect(build.ok).toBe(true);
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
