/** Faults of AI summaries and full paper reading. Docling and uv are stand-in Node programs. */
import { execFileSync } from 'node:child_process';
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeZoteroDatabase } from '../fixtures/zotero';
import { createDesk } from '../../src/node/desk';
import { deskStateDir, hashBytes, stateDir } from '../../src/node/files';
import { tools } from '../../src/agent/tools';

const pdf = '%PDF-1.7\ninvented';
const ref = { zotero: { groupId: null, key: 'TEST0001' } };
const words = 'An invented study of imaginary moss that grows three millimetres per week in the shade, measured on twelve invented samples over one long season.';
const win = process.platform === 'win32';
let shimDir = '', shimExe = '';
let temp: string, library: string, root: string;

beforeAll(async () => {
  if (!win) return;
  // Build one tiny .exe launcher with Windows's built-in C# compiler; each stand-in copies it beside a .cjs script.
  shimDir = await mkdtemp(join(tmpdir(), 'desk-ai-shim-'));
  const source = join(shimDir, 'shim.cs');
  shimExe = join(shimDir, 'shim.exe');
  await writeFile(source, `using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
static class Shim {
  static int Main() {
    var script = Path.ChangeExtension(Assembly.GetExecutingAssembly().Location, ".cjs");
    var line = Environment.CommandLine;
    var end = line.StartsWith("\\"") ? line.IndexOf('"', 1) + 1 : line.IndexOfAny(new[] { ' ', '\\t' });
    var rest = end > 0 ? line.Substring(end) : "";
    var start = new ProcessStartInfo(${JSON.stringify(process.execPath)}, "\\"" + script + "\\" " + rest);
    start.UseShellExecute = false;
    using (var p = Process.Start(start)) { p.WaitForExit(); return p.ExitCode; }
  }
}
`);
  execFileSync(join(process.env['WINDIR'] ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    ['/nologo', '/optimize', '/target:exe', `/out:${shimExe}`, source], { stdio: 'pipe' });
});
afterAll(async () => { if (shimDir) await rm(shimDir, { recursive: true, force: true }); });

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'desk-ai-'));
  library = join(temp, 'library');
  root = join(temp, 'desk');
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  vi.stubEnv('HOME', temp);
  vi.stubEnv('USERPROFILE', temp);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(temp, { recursive: true, force: true }); });

async function script(basePath: string, jsBody: string): Promise<string> {
  await mkdir(join(basePath, '..'), { recursive: true });
  if (win) {
    const exe = basePath + '.exe';
    await copyFile(shimExe, exe);
    await writeFile(basePath + '.cjs', jsBody);
    return exe;
  }
  await writeFile(basePath, `#!${process.execPath}\n${jsBody}`);
  await chmod(basePath, 0o755);
  return basePath;
}
/** A desk with the invented library, its first paper on the desk and both boxes ticked. */
async function setup() {
  await mkdir(library);
  const db = makeZoteroDatabase(library);
  db.exec(`ALTER TABLE itemAttachments ADD COLUMN path TEXT;
    ALTER TABLE itemAttachments ADD COLUMN contentType TEXT;
    UPDATE itemAttachments SET path='storage:paper.pdf', contentType='application/pdf' WHERE itemID=6;`);
  db.close();
  await mkdir(join(library, 'storage', 'FILE0001'), { recursive: true });
  await writeFile(join(library, 'storage', 'FILE0001', 'paper.pdf'), pdf);
  const user = createDesk({ who: 'user' });
  await user.createDesk(root);
  await user.updateSettings({ zoteroFolder: library, agentAccess: 'write' });
  await user.checkZotero();
  const ticked = await user.updatePaper(ref, { aiFullText: 'wanted', aiNotes: 'wanted' });
  if (!ticked.ok) throw new Error(ticked.problem.message);
  return { user, agent: createDesk({ who: 'agent' }), paper: { id: ticked.value.id! } };
}
/** A stand-in docling: writes `markdown` (and one picture) to the --output folder. */
async function docling(markdown: string, ocrMarkdown?: string) {
  return script(join(temp, 'bin', 'docling'), `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('Docling version: 9.9.9'); process.exit(0); }
fs.appendFileSync(${JSON.stringify(join(temp, 'args'))}, args.join(' ') + ' kernels=' + (process.env.USE_HUB_KERNELS || '') + '\\n');
const out = args[args.indexOf('--output') + 1];
const ocr = args.includes('--ocr');
const artifacts = path.join(out, 'paper_artifacts');
fs.mkdirSync(artifacts, { recursive: true });
const img = path.join(artifacts, 'image_000000_abc.png');
fs.writeFileSync(img, 'PNG');
const body = ocr && ${JSON.stringify(ocrMarkdown ?? null)} !== null ? ${JSON.stringify(ocrMarkdown ?? '')} : ${JSON.stringify(markdown)};
fs.writeFileSync(path.join(out, 'paper.md'), body + '\\n![Image](' + img + ')\\n');
`);
}
const read = async (agent: ReturnType<typeof createDesk>, paper: { id: string }) => agent.getPaperText(paper, null, 0);

describe('colour meanings and the source of a summary', () => {
  it('gives the agent the meanings the desk holds', async () => {
    const { user, agent, paper } = await setup();
    const before = (await user.getSettings()).legend;
    await user.updateSettings({ legend: { ...before, yellow: 'MY OWN MEANING' } });
    expect(await agent.getPaperNotes(paper)).toMatchObject({ ok: true, value: { legend: { yellow: 'MY OWN MEANING' } } });
  });

  it('keeps the same source when only the time of the import changes', async () => {
    const { user, agent, paper } = await setup();
    await user.importPaperNotes(paper);
    const first = await agent.getPaperNotes(paper);
    if (!first.ok) throw new Error(first.problem.message);
    await agent.savePaperSummary(paper, 'notes', first.value.source, 'Summary');
    await new Promise(done => setTimeout(done, 5));
    await user.importPaperNotes(paper);
    const second = await agent.getPaperNotes(paper);
    expect(second).toMatchObject({ ok: true, value: { source: first.value.source } });
    expect(await user.getPaper(paper)).toMatchObject({ summaries: { notes: { outOfDate: false } } });
  });
});

describe('full paper reading', () => {
  it('says plainly that Docling is not installed, every time', async () => {
    const { agent, paper } = await setup();
    for (let i = 0; i < 2; i++) {
      expect(await read(agent, paper)).toMatchObject({ ok: false, problem: { message: 'Docling is not installed. Ask the user to press Install Docling in Settings' } });
    }
    expect(await createDesk({ who: 'user' }).doclingStatus()).toMatchObject({ installed: false, version: null });
  });

  it('does not take a scan without words as read', async () => {
    const { user, agent, paper } = await setup();
    await user.updateSettings({ doclingPath: await docling('<!-- image -->') });
    expect(await read(agent, paper)).toMatchObject({ ok: false, problem: { message: expect.stringContaining('This PDF is a scan without text') as string } });
    expect(await read(agent, paper)).toMatchObject({ ok: false, problem: { message: expect.stringContaining('This PDF is a scan without text') as string } });
    expect(await user.getPaper(paper)).toMatchObject({ paper: { aiFullText: 'wanted' } });
  });

  it('shows the version of your own Docling', async () => {
    const { user } = await setup();
    await user.updateSettings({ doclingPath: await docling(words) });
    expect(await user.doclingStatus()).toMatchObject({ installed: true, version: '9.9.9', own: false });
  });

  it('uses OCR only when a page has no text layer', async () => {
    const { user, agent, paper } = await setup();
    await user.updateSettings({ doclingPath: await docling(words) });
    await script(join(temp, 'bin', 'python'), 'console.log(0);');
    await read(agent, paper);
    expect(await readFile(join(temp, 'args'), 'utf8')).toContain('--no-ocr');
    await rm(join(temp, 'args'));
    await rm(join(temp, 'state', 'desks'), { recursive: true });
    await script(join(temp, 'bin', 'python'), 'console.log(1);');
    expect(await read(agent, paper)).toMatchObject({ ok: true, value: { state: 'ready' } });
    expect((await readFile(join(temp, 'args'), 'utf8')).split(' ')).toContain('--ocr');
    // On a graphics card the formula model would otherwise fetch code from the net, and fail offline.
    expect(await readFile(join(temp, 'args'), 'utf8')).toContain('kernels=NO');
  });

  it('tries OCR when it cannot look at the pages and no words came out', async () => {
    const { user, agent, paper } = await setup();
    await user.updateSettings({ doclingPath: await docling('<!-- image -->', words) });
    expect(await read(agent, paper)).toMatchObject({ ok: true, value: { text: expect.stringContaining('imaginary moss') as string } });
  });

  it('names pictures in the text and hands one out as an image', async () => {
    const { user, agent, paper } = await setup();
    await user.updateSettings({ doclingPath: await docling(words) });
    const result = await read(agent, paper);
    if (!result.ok) throw new Error(result.problem.message);
    expect(result.value.text).toContain('![picture 1](picture:1)');
    expect(result.value.text).not.toContain('paper_artifacts');
    const figure = await tools.get_paper_figure.call({ paper, picture: 1 });
    expect(figure).toMatchObject({ ok: true, value: { picture: 1, image: { mimeType: 'image/png', data: Buffer.from('PNG').toString('base64') } } });
    expect(await tools.get_paper_figure.call({ paper, picture: 2 })).toMatchObject({ ok: false });
  });

  it('passes on the Zotero problem instead of saying the paper changed', async () => {
    const { user, agent, paper } = await setup();
    await writeFile(join(library, 'zotero.sqlite'), 'not a database');
    const saved = await agent.savePaperSummary(paper, 'fullText', hashBytes(Buffer.from(pdf)), 'Summary');
    expect(saved).toMatchObject({ ok: false });
    if (saved.ok) return;
    expect(saved.problem.message).toMatch(/Zotero/);
    const text = await read(agent, paper);
    expect(text).toMatchObject({ ok: false, problem: { message: saved.problem.message } });
    expect((await user.getPaper(paper))?.summaries).toEqual({});
  });

  it('refuses the source of the notes for a full paper summary and says which to use', async () => {
    const { agent, paper } = await setup();
    const notes = await agent.getPaperNotes(paper);
    if (!notes.ok) throw new Error(notes.problem.message);
    expect(await agent.savePaperSummary(paper, 'fullText', notes.value.source, 'Summary')).toMatchObject({ ok: false, problem: { message: expect.stringContaining('get_paper_text') as string } });
    const requests = await agent.listAiRequests();
    expect(requests.find(r => r.of === 'fullText')!.steps.join(' ')).toContain('source that get_paper_text returned');
  });
});

describe('installing Docling', () => {
  /** Like uv 0.12: `venv` refuses a folder that is there, unless told to clear it. */
  async function fakeUv(folder: string) {
    await script(join(folder, 'uv'), `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(temp, 'uv-args'))}, args.join(' ') + '\\n');
if (args[0] === 'venv') {
  const last = args[args.length - 1];
  if (fs.existsSync(last) && !args.includes('--clear')) { console.error('already exists'); process.exit(2); }
  fs.rmSync(last, { recursive: true, force: true });
  const bin = path.join(last, ${JSON.stringify(win ? 'Scripts' : 'bin')});
  fs.mkdirSync(bin, { recursive: true });
  for (const name of ['docling-tools', 'docling']) {
    if (${JSON.stringify(win)}) {
      fs.copyFileSync(${JSON.stringify(shimExe)}, path.join(bin, name + '.exe'));
      fs.writeFileSync(path.join(bin, name + '.cjs'), 'process.exit(0);\\n');
    } else {
      const target = path.join(bin, name);
      fs.writeFileSync(target, ${JSON.stringify(`#!${process.execPath}\nprocess.exit(0);\n`)});
      fs.chmodSync(target, 0o755);
    }
  }
}
`);
  }

  it('works again after it was done before, finds uv outside PATH, shows the version and removes', async () => {
    await fakeUv(join(temp, '.local', 'bin'));
    vi.stubEnv('PATH', join(temp, 'nothing') + (win ? '' : ':/bin:/usr/bin'));
    const user = createDesk({ who: 'user' });
    expect(await user.installDocling()).toMatchObject({ ok: true });
    expect(await user.installDocling()).toMatchObject({ ok: true });
    expect(await user.doclingStatus()).toMatchObject({ installed: true, version: '2.159.2', own: true });
    expect(await readFile(join(temp, 'uv-args'), 'utf8')).toContain('onnxruntime==');
    expect(await user.removeDocling()).toMatchObject({ ok: true });
    expect(await user.doclingStatus()).toMatchObject({ installed: false, own: false });
    await expect(access(join(stateDir(), 'docling'))).rejects.toThrow();
  });

  it('does not stay "installing" after the app was closed during an install', async () => {
    await mkdir(join(deskStateDir('__docling__'), 'lock'), { recursive: true });
    const status = join(stateDir(), 'docling-status.json');
    await writeFile(status, JSON.stringify({ installing: true, working: true, progress: '' }));
    const old = new Date(Date.now() - 60_000);
    await utimes(status, old, old);
    expect(await createDesk({ who: 'user' }).doclingStatus()).toMatchObject({ installing: false, working: false });
  });

  it('refuses link_to_work with a Zotero paper when an agent has read access only', async () => {
    const user = createDesk({ who: 'user' });
    expect((await user.createDesk(root)).ok).toBe(true);
    const work = await user.addWork({ title: 'Probe' });
    if (!work.ok) throw new Error(work.problem.message);
    await user.updateSettings({ agentAccess: 'read' });
    expect(await tools.link_to_work.call({ work: work.value.id, item: { paper: ref } })).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  });
});
