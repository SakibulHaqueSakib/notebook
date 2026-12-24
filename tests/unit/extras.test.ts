/** Installing LaTeX and uv: a made-up archive from a server in this test. With NOTEBOOK_REAL_DOWNLOADS=1 also the real ones (about 200 MB), with =docling all of Docling (4 GB). */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { downloadFor, type Download } from '../../src/node/download';
import { createDesk } from '../../src/node/desk';
import { cancelLatex, installLatex, installLatexPart, latexStatus, packageWith, removeLatex, TINYTEX } from '../../src/node/extras';
import { fetchUv, fullTextStatus, installDocling, removeDocling, UV } from '../../src/node/fulltext';
import { askSynctex, findLatex, makePdf, ownLatex, ownLatexDir, ownLatexMarker, ownLatexPlace, plainPath, sandbox } from '../../src/node/latex';
import { missingPart } from '../../src/shared/latex';

const windows = process.platform === 'win32';
const real = process.env['NOTEBOOK_REAL_DOWNLOADS'] === '1';
const before = { state: process.env['NOTEBOOK_STATE'], path: process.env['PATH'] };
let dir: string, state: string, tools: string, server: Server, answer: 'whole' | 'half' | 'slow' | 'gone' = 'whole';
let archive: Buffer, from: Download;
const exists = (file: string) => fs.access(file).then(() => true, () => false);
const script = async (file: string, text: string) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, '#!/bin/sh\n' + text, { mode: 0o755 });
};

beforeAll(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'desk-extras-')));
  tools = path.join(dir, 'tools');
  await fs.mkdir(tools);
  if (windows) return;
  // A computer without LaTeX: every program of the system but those.
  for (const folder of ['/usr/bin', '/bin', '/opt/homebrew/bin']) {
    for (const name of await fs.readdir(folder).catch(() => [])) {
      if (!/tex|tlmgr|kpse/i.test(name)) await fs.symlink(path.join(folder, name), path.join(tools, name)).catch(() => undefined);
    }
  }
  const bin = path.join(dir, 'made', '.TinyTeX', 'bin', 'any');
  // Says what it can see, and "makes" the PDF where makePdf looks for it.
  await script(path.join(bin, 'latexmk'), 'for a; do case "$a" in -outdir=*) out="${a#-outdir=}";; esac; done\nif ls "$(dirname "$0")/../../../../../settings.json" >/dev/null 2>&1; then echo seen >"$out/main.pdf"; else echo walled >"$out/main.pdf"; fi\n');
  await script(path.join(bin, 'pdflatex'), 'exit 0\n');
  await script(path.join(bin, 'tlmgr'), `here="$(dirname "$0")"
if [ -e '${dir}/hang' ]; then sleep 30; fi
case "$*" in
  *search*) printf 'tlmgr: package repository\\nother:\\n\\ttexmf-dist/tex/latex/other/notprobe.sty\\nprobe:\\n\\ttexmf-dist/tex/latex/probe/probe.sty\\n';;
  *install\\ synctex*) if [ -e '${dir}/no-synctex' ]; then exit 1; fi; cp "$here/pdflatex" "$here/synctex";;
  *install\\ probe*) : >"$here/../../probe.sty";;
esac\n`);
  execFileSync('tar', ['-czf', path.join(dir, 'made.tar.gz'), '-C', path.join(dir, 'made'), '.TinyTeX']);
  archive = await fs.readFile(path.join(dir, 'made.tar.gz'));
  server = createServer((_, response) => {
    if (answer === 'gone') return void response.writeHead(404).end();
    response.writeHead(200, { 'content-length': archive.length });
    if (answer === 'whole') return void response.end(archive);
    response.write(archive.subarray(0, 100));
    if (answer === 'half') setTimeout(() => response.destroy(), 30);
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  from = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/made.tar.gz`, sha256: createHash('sha256').update(archive).digest('hex'), bytes: archive.length, disk: 1000 };
});
beforeEach(async () => {
  answer = 'whole';
  // As on a Mac: a space in the path.
  state = await fs.mkdtemp(path.join(dir, 'my state-'));
  process.env['NOTEBOOK_STATE'] = state;
  if (!windows) process.env['PATH'] = tools;
  for (const name of ['hang', 'no-synctex']) await fs.rm(path.join(dir, name), { force: true });
});
afterAll(async () => {
  for (const [key, value] of [['NOTEBOOK_STATE', before.state], ['PATH', before.path]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  server?.closeAllConnections();
  server?.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10 });
});
const nothingLeft = async () => {
  expect(await exists(ownLatexDir())).toBe(false);
  expect(await latexStatus()).toMatchObject({ ready: false, installed: false, installing: false });
};
const until = async (seen: () => Promise<boolean>) => { while (!await seen()) await new Promise(done => setTimeout(done, 20)); };

test('every download is pinned to a version and a hash', () => {
  for (const { url, sha256, bytes } of [...Object.values(TINYTEX), ...Object.values(UV)].map(d => d!)) {
    expect(url).toMatch(/^https:\/\/github\.com\/(rstudio\/tinytex-releases|astral-sh\/uv)\/releases\/download\/(v2026\.12\.04\/TinyTeX-1-[a-z0-9_-]+-v2026\.12\.04\.(exe|tar\.xz)|0\.14\.0\/uv-[a-z0-9_-]+\.(zip|tar\.gz))$/);
    expect(sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(bytes).toBeGreaterThan(1e7);
  }
});

test('the download is for this system and processor', () => {
  const file = (all: typeof UV, system: string, processor: string) => downloadFor(all, system, processor)?.url.split('/').pop();
  const both = (system: string, processor: string) => [file(TINYTEX, system, processor), file(UV, system, processor)];
  expect(both('linux', 'x64')).toEqual(['TinyTeX-1-linux-x86_64-v2026.12.04.tar.xz', 'uv-x86_64-unknown-linux-gnu.tar.gz']);
  expect(both('linux', 'arm64')).toEqual(['TinyTeX-1-linux-arm64-v2026.12.04.tar.xz', 'uv-aarch64-unknown-linux-gnu.tar.gz']);
  expect(both('win32', 'x64')).toEqual(['TinyTeX-1-windows-v2026.12.04.exe', 'uv-x86_64-pc-windows-msvc.zip']);
  expect(both('win32', 'arm64')).toEqual(['TinyTeX-1-windows-v2026.12.04.exe', 'uv-aarch64-pc-windows-msvc.zip']);
  expect(both('darwin', 'x64')).toEqual(['TinyTeX-1-darwin-v2026.12.04.tar.xz', 'uv-x86_64-apple-darwin.tar.gz']);
  expect(both('darwin', 'arm64')).toEqual(['TinyTeX-1-darwin-v2026.12.04.tar.xz', 'uv-aarch64-apple-darwin.tar.gz']);
  expect(both('linux', 'riscv64')).toEqual([undefined, undefined]);
});

test('an unknown processor is told so', async () => {
  const arch = Object.getOwnPropertyDescriptor(process, 'arch')!;
  Object.defineProperty(process, 'arch', { ...arch, value: 'riscv64' });
  try {
    expect((await latexStatus()).canInstall).toBe(false);
    await expect(installLatex()).rejects.toThrow('cannot be installed automatically');
    await expect(fetchUv()).rejects.toThrow('cannot be fetched automatically');
  } finally { Object.defineProperty(process, 'arch', arch); }
});

test('the missing file is named only if it is a plain LaTeX file', () => {
  expect(missingPart("LaTeX Error: File `cleveref.sty' not found.")).toBe('cleveref.sty');
  for (const bad of ['../x.sty', '--help.sty', 'a b.sty', 'x.sh', 'x.sty;ls', '/x.sty']) expect(missingPart(`LaTeX Error: File \`${bad}' not found.`), bad).toBeNull();
  expect(packageWith('note\nzref:\n\ttexmf-dist/tex/latex/zref/my-x.sty\npgf:\n\ttexmf-dist/doc/a.pdf\n\ttexmf-dist/tex/latex/pgf/x.sty\n', 'x.sty')).toBe('pgf');
  expect(packageWith('\ttexmf-dist/tex/latex/pgf/x.sty\n--bad:\n\ttexmf-dist/x.sty\n', 'x.sty')).toBeUndefined();
  expect([plainPath('C:\\Users\\tester\\AppData'), plainPath('C:\\Users\\Ada L'), plainPath('C:\\Users\\Zoë')]).toEqual([true, false, false]);
});

test('an agent installs and removes nothing', async () => {
  const agent = createDesk({ who: 'agent' });
  for (const result of [await agent.installLatex(), await agent.installLatexPart('synctex'), await agent.cancelLatex(), await agent.removeLatex(), await agent.installDocling(), await agent.removeDocling()]) {
    expect(result).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  }
});

describe.skipIf(windows)('with a made-up LaTeX', () => {
  test('is installed, used, added to and removed', async () => {
    expect(await latexStatus()).toMatchObject({ ready: false, folder: null, missing: ['latexmk', 'pdflatex', 'synctex'] });
    await installLatex(from);
    const own = (await ownLatex())!;
    expect(own.root).toBe(path.join(state, 'latex', 'tree', '.TinyTeX'));
    expect(await latexStatus()).toMatchObject({ ready: true, own: true, installed: true, missing: [], folder: own.root, problem: null });
    expect(await fs.readdir(path.join(state, 'latex', 'tree'))).toEqual(['.TinyTeX']);
    await installLatexPart('probe.sty');
    expect(await exists(path.join(own.root, 'probe.sty'))).toBe(true);
    await expect(installLatexPart('nowhere.sty')).rejects.toThrow('No LaTeX package has nowhere.sty');
    await expect(installLatexPart('--help')).rejects.toThrow('not the name');
    // A LaTeX of the user's own is always first, also one that comes later.
    const theirs = path.join(dir, 'theirs');
    for (const name of ['latexmk', 'pdflatex']) await script(path.join(theirs, name), 'exit 0\n');
    process.env['PATH'] = theirs + ':' + tools;
    expect(await findLatex()).toMatchObject({ own: false, latexmk: path.join(theirs, 'latexmk') });
    // One that cannot make a PDF does not stand in the way.
    await fs.rm(path.join(theirs, 'latexmk'));
    expect(await findLatex()).toMatchObject({ own: true, latexmk: path.join(own.bin, 'latexmk') });
    await removeLatex();
    await nothingLeftOf(theirs);
  });
  const nothingLeftOf = async (theirs: string) => {
    expect(await exists(ownLatexDir())).toBe(false);
    expect(await latexStatus()).toMatchObject({ ready: false, folder: theirs, missing: ['latexmk', 'synctex'], installed: false });
  };

  test('the walls let a build see it, and nothing else of the app', async () => {
    if (!await sandbox()) return;
    await installLatex(from);
    await fs.writeFile(path.join(state, 'settings.json'), '{}');
    const folder = path.join(dir, 'Paper');
    for (const made of [folder, path.join(dir, 'desk')]) await fs.mkdir(made, { recursive: true });
    await fs.writeFile(path.join(folder, 'main.tex'), 'x');
    const pdf = path.join(state, 'build', 'draft.pdf');
    const build = await makePdf({ folder, desk: path.join(dir, 'desk'), main: 'main.tex', engine: 'pdflatex', subfolders: [], dir: path.join(state, 'build', 'user'), pdf, signal: new AbortController().signal });
    expect(build).toMatchObject({ ok: true });
    expect(await fs.readFile(pdf, 'utf8')).toBe('walled\n');
  });

  test('a download that is not the one we know is never opened', async () => {
    await expect(installLatex({ ...from, sha256: '0'.repeat(64) })).rejects.toThrow('not the file we know');
    await nothingLeft();
    await expect(installLatex({ ...from, bytes: 50 })).rejects.toThrow('not the file we know');
    expect((await latexStatus()).problem).toMatch('not the file we know');
    await expect(fetchUv({ ...from, sha256: '0'.repeat(64) })).rejects.toThrow('not the file we know');
    expect(await fs.readdir(path.join(state, 'uv'))).toEqual([]);
  });

  test('no internet, half a download, no room: said plainly, and the next press works', async () => {
    await expect(installLatex({ ...from, url: 'http://127.0.0.1:9/x.tar.gz' })).rejects.toThrow('Check the internet connection');
    answer = 'half';
    await expect(installLatex(from)).rejects.toThrow('Check the internet connection');
    answer = 'gone';
    await expect(installLatex(from)).rejects.toThrow('(404)');
    await expect(installLatex({ ...from, disk: 1e18 })).rejects.toThrow('not enough room');
    await nothingLeft();
    answer = 'whole';
    await installLatex(from);
    expect(await latexStatus()).toMatchObject({ ready: true, problem: null });
  });

  test('cancelled while downloading and while setting up', async () => {
    answer = 'slow';
    let ended = expect(installLatex(from)).rejects.toThrow('Cancelled. Nothing was installed.');
    await until(async () => (await latexStatus()).progress.startsWith('Downloading'));
    await expect(installLatex(from)).rejects.toThrow('already');
    await expect(removeLatex()).rejects.toThrow('Cancel that first');
    cancelLatex();
    await ended;
    await nothingLeft();
    answer = 'whole';
    await fs.writeFile(path.join(dir, 'hang'), '');
    ended = expect(installLatex(from)).rejects.toThrow('Cancelled. Nothing was installed.');
    await until(async () => (await latexStatus()).progress === 'Setting up…');
    cancelLatex();
    await ended;
    await nothingLeft();
    expect((await latexStatus()).problem).toBeNull();
  });

  test('what a closed app left does not count, and goes with the next press', async () => {
    const tree = path.join(ownLatexDir(), 'tree');
    await script(path.join(tree, '.TinyTeX', 'bin', 'any', 'latexmk'), 'exit 0\n');
    await fs.writeFile(ownLatexPlace(), tree);
    await fs.writeFile(path.join(tree, 'half'), '');
    expect(await latexStatus()).toMatchObject({ ready: false, installed: true, problem: 'The last installation was not finished.' });
    await installLatex(from);
    expect(await exists(path.join(tree, 'half'))).toBe(false);
    // Only a folder the app made itself is ever removed.
    const mine = path.join(dir, 'precious');
    await fs.mkdir(mine);
    await fs.writeFile(ownLatexPlace(), mine);
    await removeLatex();
    expect([await exists(mine), await exists(ownLatexMarker())]).toEqual([true, false]);
  });

  test('without the part for Ctrl+click it still makes PDFs, and the part can be added later', async () => {
    await fs.writeFile(path.join(dir, 'no-synctex'), '');
    await installLatex(from);
    expect(await latexStatus()).toMatchObject({ ready: true, missing: ['synctex'] });
    await fs.rm(path.join(dir, 'no-synctex'));
    await installLatexPart('synctex');
    expect(await latexStatus()).toMatchObject({ ready: true, missing: [] });
  });
});

describe.runIf(real)('the real ones', { timeout: 600_000 }, () => {
  const names = ['plain', 'my state', 'Zoë 研究'];
  test.each(names)('TinyTeX under “%s” makes a PDF, finds a line, adds a package and goes', async name => {
    // As in a user's folder.
    state = path.join(dir, name, 'state');
    await fs.mkdir(state, { recursive: true });
    process.env['NOTEBOOK_STATE'] = state;
    const home = async () => (await fs.readdir(homedir())).filter(entry => /tex/i.test(entry));
    const atHome = await home();
    const time = Date.now();
    await installLatex();
    console.log(name, 'installed in', Math.round((Date.now() - time) / 1000), 's:', (await ownLatex())!.root);
    expect(await latexStatus()).toMatchObject({ ready: true, own: true, missing: [] });
    const folder = path.join(dir, name, 'My paper');
    for (const made of [folder, path.join(dir, 'desk')]) await fs.mkdir(made, { recursive: true });
    const main = path.join(folder, 'main.tex');
    const build = (engine: 'pdflatex' | 'xelatex' | 'lualatex') => makePdf({ folder, desk: path.join(dir, 'desk'), main: 'main.tex', engine, subfolders: [], dir: path.join(state, 'build', 'user'), pdf: path.join(state, 'build', 'draft.pdf'), signal: new AbortController().signal });
    await fs.writeFile(main, '\\documentclass{article}\n\\begin{document}\n\nWords.\n\\end{document}\n');
    for (const engine of ['pdflatex', 'xelatex', 'lualatex'] as const) expect(await build(engine), engine).toMatchObject({ ok: true, problems: [] });
    expect((await build('pdflatex')).ok).toBe(true);
    const data = await fs.readFile(path.join(state, 'build', 'draft.synctex.gz'));
    expect((await askSynctex({ data, packed: true, desk: path.join(dir, 'desk'), dir: path.join(state, 'ask'), page: 1, x: 150, y: 130 }))[0]).toMatchObject({ line: 4 });
    await fs.writeFile(main, '\\documentclass{article}\n\\usepackage{cleveref}\n\\begin{document}\nWords.\n\\end{document}\n');
    const missing = await build('pdflatex');
    expect(missing.problems.map(p => missingPart(p.message))).toContain('cleveref.sty');
    await installLatexPart('cleveref.sty');
    expect(await build('pdflatex')).toMatchObject({ ok: true });
    const { root } = (await ownLatex())!;
    await removeLatex();
    expect([await exists(root), await exists(ownLatexDir())]).toEqual([false, false]);
    expect(await home()).toEqual(atHome);
  });

  test('uv', async () => {
    expect(execFileSync(await fetchUv(), ['--version'], { encoding: 'utf8' })).toMatch(/^uv 0\.14\.0/);
    expect((await fs.readdir(path.join(state, 'uv'))).length).toBe(1);
  });
});

test.runIf(process.env['NOTEBOOK_REAL_DOWNLOADS'] === 'docling')('Docling on a computer without uv', { timeout: 1_800_000 }, async () => {
  const kept = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'], PATH: process.env['PATH'] };
  Object.assign(process.env, { HOME: dir, USERPROFILE: dir, PATH: windows ? path.join(process.env['SystemRoot']!, 'System32') : tools });
  if (!windows) for (const name of ['uv', 'python3.12']) await fs.rm(path.join(tools, name), { force: true });
  try {
    await installDocling();
    expect(await fullTextStatus()).toMatchObject({ installed: true, own: true });
    // The cache is gone. A Python is there only if the computer had no fitting one.
    expect((await fs.readdir(path.join(state, 'uv'))).filter(name => name !== 'python')).toEqual([windows ? 'uv.exe' : 'uv']);
    const program = path.join(state, 'docling', windows ? 'Scripts/docling.exe' : 'bin/docling');
    expect(execFileSync(program, ['--version'], { encoding: 'utf8' })).toContain('Docling version');
    await removeDocling();
    expect((await fs.readdir(state)).filter(name => /uv|docling/.test(name) && name !== 'docling-cancel')).toEqual([]);
  } finally {
    for (const [key, value] of Object.entries(kept)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
