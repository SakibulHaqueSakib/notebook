/** Faults of AI summaries and full paper reading. Docling and uv are stand-in shell scripts. */
import { access, chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeZoteroDatabase } from '../fixtures/zotero';
import { createDesk } from '../../src/node/desk';
import { deskStateDir, hashBytes, stateDir } from '../../src/node/files';
import { tools } from '../../src/agent/tools';

const pdf = '%PDF-1.7\ninvented';
const ref = { zotero: { groupId: null, key: 'TEST0001' } };
const words = 'An invented study of imaginary moss that grows three millimetres per week in the shade, measured on twelve invented samples over one long season.';
let temp: string, library: string, root: string;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'desk-ai-'));
  library = join(temp, 'library');
  root = join(temp, 'desk');
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  vi.stubEnv('HOME', temp);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(temp, { recursive: true, force: true }); });

async function script(path: string, body: string) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, '#!/bin/sh\n' + body);
  await chmod(path, 0o755);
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
async function docling(markdown: string, extra = '') {
  const path = join(temp, 'bin', 'docling');
  await script(path, `[ "$1" = --version ] && { echo "Docling version: 9.9.9"; exit 0; }
echo "$@" kernels=$USE_HUB_KERNELS >> '${join(temp, 'args')}'
while [ $# -gt 1 ]; do [ "$1" = --output ] && out="$2"; [ "$1" = --ocr ] && ocr=1; shift; done
mkdir -p "$out/paper_artifacts"
printf 'PNG' > "$out/paper_artifacts/image_000000_abc.png"
${extra}
cat > "$out/paper.md" <<END
${markdown}
![Image]($out/paper_artifacts/image_000000_abc.png)
END
`);
  return path;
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
    await script(join(temp, 'bin', 'python'), 'echo 0');
    await read(agent, paper);
    expect(await readFile(join(temp, 'args'), 'utf8')).toContain('--no-ocr');
    await rm(join(temp, 'args'));
    await rm(join(temp, 'state', 'desks'), { recursive: true });
    await script(join(temp, 'bin', 'python'), 'echo 1');
    expect(await read(agent, paper)).toMatchObject({ ok: true, value: { state: 'ready' } });
    expect((await readFile(join(temp, 'args'), 'utf8')).split(' ')).toContain('--ocr');
    // On a graphics card the formula model would otherwise fetch code from the net, and fail offline.
    expect(await readFile(join(temp, 'args'), 'utf8')).toContain('kernels=NO');
  });

  it('tries OCR when it cannot look at the pages and no words came out', async () => {
    const { user, agent, paper } = await setup();
    await user.updateSettings({ doclingPath: await docling('$text', `text='<!-- image -->'; [ -n "$ocr" ] && text='${words}'`) });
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
    await script(join(folder, 'uv'), `echo "$@" >> '${join(temp, 'uv-args')}'
if [ "$1" = venv ]; then
  for last; do :; done
  [ -d "$last" ] && ! echo "$@" | grep -q -- --clear && { echo 'already exists'; exit 2; }
  /bin/rm -rf "$last"; /bin/mkdir -p "$last/bin"
  printf '#!/bin/sh\\nexit 0\\n' > "$last/bin/docling-tools"
  printf '#!/bin/sh\\nexit 0\\n' > "$last/bin/docling"
  /bin/chmod +x "$last/bin/docling-tools" "$last/bin/docling"
fi`);
  }

  it('works again after it was done before, finds uv outside PATH, shows the version and removes', async () => {
    await fakeUv(join(temp, '.local', 'bin'));
    vi.stubEnv('PATH', join(temp, 'nothing') + ':/bin:/usr/bin');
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
});
