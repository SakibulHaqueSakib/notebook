/**
 * The LaTeX the app installs when the user asks for it: TinyTeX, in the app's own state folder. No administrator, no change
 * of PATH or registry. A LaTeX of the user's own is always used first (latex.ts).
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { platform } from 'node:os';
import path from 'node:path';
import { CANCELLED, checkRoom, download, downloadFor, Plain, plainReason, unpack, type Download } from './download';
import { withLock } from './files';
import { findLatex, findProgram, isOwnLatexPlace, latexBin, ownLatex, ownLatexDir, ownLatexEnv, ownLatexInUse, ownLatexMarker, ownLatexPlace, ownLatexTree, plainPath, runProgram, sharedLatexPrefix } from './latex';
import { LATEX_PART } from '../shared/latex';
import type { LatexStatus } from '../shared/types';

const VERSION = 'v2026.12.04';
/** Where the packages of this year stay once TeX Live has moved on to the next. */
const KEPT_PACKAGES = 'https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/tlnet-final';
const tinytex = (system: string, sha256: string, bytes: number, disk: number): Download =>
  ({ url: `https://github.com/rstudio/tinytex-releases/releases/download/${VERSION}/TinyTeX-1-${system.replace(/(\.exe|\.tar\.xz)$/, `-${VERSION}$1`)}`, sha256, bytes, disk });
const WINDOWS = tinytex('windows.exe', '2b2293bfbdf03557b5a680f32a6aaee7f35ec9653a776c4e215522b83155e8c0', 73775585, 290e6);
const MAC = tinytex('darwin.tar.xz', 'e2e921e6f5af4a49ff326c7082f82657228dda3fe6294187ee0177b88824b268', 67276728, 240e6);
/** From github.com/rstudio/tinytex-releases. A new version needs its new hashes. */
export const TINYTEX: Partial<Record<string, Download>> = {
  // There is none for ARM on Windows, which runs this one too.
  'win32-x64': WINDOWS, 'win32-arm64': WINDOWS, 'darwin-x64': MAC, 'darwin-arm64': MAC,
  'linux-x64': tinytex('linux-x86_64.tar.xz', '13d4d59352f1a16c93bc982ac5c6d23f4b6b8f3c9b3f6399d7a75f28c0ead03f', 54004140, 210e6),
  'linux-arm64': tinytex('linux-arm64.tar.xz', 'ab5174fd70b58286c20861129026f9de0943fdc04705b6db9d18018e4e7e313a', 52873548, 210e6),
};
const source = () => downloadFor(TINYTEX);

let job: { stop: AbortController; progress: string } | undefined;
let problem: string | null = null;
const exists = (file: string) => fs.access(file).then(() => true, () => false);
/** Windows: a virus scanner looks into every new file, and nobody can remove it meanwhile. */
const remove = (file: string) => fs.rm(file, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

/** Linux needs two programs of the system for it; every other system has them or TinyTeX brings them. */
const canInstall = async () => !!source() && (platform() !== 'linux' || !!await findProgram('perl', false) && !!await findProgram('xz', false));

export async function latexStatus(): Promise<LatexStatus> {
  const [{ latexmk, own, missing, near }, synctex, installed, can] = await Promise.all([findLatex(), findProgram('synctex'), exists(ownLatexPlace()), canInstall()]);
  const from = source();
  const lacks = [...missing, ...(synctex ? [] : ['synctex'])];
  if (latexmk && !lacks.length && !installed) problem = null;
  return {
    ready: !!latexmk, folder: near && (own ? near : path.dirname(near)), own, installed, missing: lacks,
    canInstall: can, download: from?.bytes ?? 0, disk: from?.disk ?? 0,
    installing: !!job, progress: job?.progress ?? '',
    problem: job ? null : problem ?? (installed && !await ownLatex() ? 'The last installation was not finished.' : null),
  };
}

/** All of an installation, whole or half. The marker goes first, so that what is left does not count. */
async function clear(): Promise<void> {
  await remove(ownLatexMarker());
  const place = await fs.readFile(ownLatexPlace(), 'utf8').catch(() => '');
  if (isOwnLatexPlace(place)) await remove(place);
  await remove(ownLatexDir());
}
async function newPlace(signal: AbortSignal): Promise<string> {
  const apart = platform() === 'win32' && !plainPath(ownLatexTree());
  const place = apart ? sharedLatexPrefix() + randomBytes(6).toString('hex') : ownLatexTree();
  await fs.mkdir(ownLatexDir(), { recursive: true });
  await fs.writeFile(ownLatexPlace(), place);
  await fs.mkdir(place);
  // There, other users of the computer could add files. Its owner, the system and administrators only.
  if (apart) {
    const { code, stopped } = await runProgram(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'), [place, '/inheritance:r', '/grant:r', '*S-1-3-4:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'],
      { cwd: place, env: process.env, timeout: 60_000, signal });
    if (stopped === 'cancelled') throw new Plain(CANCELLED);
    if (code !== 0) throw new Plain('No safe place for LaTeX was found on this computer.');
  }
  return place;
}

/** TeX Live's own package program. It checks what it fetches itself. */
async function tlmgr({ root, bin }: { root: string; bin: string }, args: string[], signal: AbortSignal) {
  const windows = platform() === 'win32';
  const env: NodeJS.ProcessEnv = { ...process.env, ...ownLatexEnv() };
  const key = Object.keys(env).find(k => k.toLowerCase() === 'path') ?? 'PATH';
  env[key] = bin + path.delimiter + (env[key] ?? '');
  const run = (more: string[]) => runProgram(windows ? path.join(root, 'tlpkg', 'tlperl', 'bin', 'perl.exe') : path.join(bin, 'tlmgr'),
    [...(windows ? [path.join(root, 'texmf-dist', 'scripts', 'texlive', 'tlmgr.pl')] : []), ...more, ...args], { cwd: root, env, timeout: 600_000, signal });
  let result = await run([]);
  if (/older than remote repository/.test(result.output)) result = await run(['--repository', KEPT_PACKAGES]);
  if (result.stopped === 'cancelled') throw new Plain(CANCELLED);
  return result;
}
/** `--force`: else it wants to bring itself up to date first. */
const addPackage = async (own: { root: string; bin: string }, name: string, signal: AbortSignal) =>
  (await tlmgr(own, ['--force', 'install', name], signal)).code === 0;

async function working(first: string, act: (stop: AbortSignal, progress: (text: string) => void) => Promise<void>): Promise<void> {
  if (job) throw new Error('LaTeX is being installed already.');
  const mine = job = { stop: new AbortController(), progress: first };
  problem = null;
  try {
    await withLock('__latex__', () => act(mine.stop.signal, text => { mine.progress = text; }));
  } catch (error) {
    const words = plainReason(error);
    if (words !== CANCELLED) problem = words;
    throw new Error(words);
  } finally { job = undefined; }
}

export async function installLatex(from = source()): Promise<void> {
  await working('Starting…', async (signal, progress) => {
    if (await ownLatex()) return;
    if (!from || !await canInstall()) throw new Plain('LaTeX cannot be installed automatically on this computer. Install it yourself, and Notebook finds it.');
    try {
      await clear();
      const place = await newPlace(signal);
      await checkRoom(place, from.disk + from.bytes + 100e6);
      const file = path.join(place, 'TinyTeX-download' + path.extname(from.url));
      await download(from, file, signal, progress);
      progress('Unpacking…');
      if (path.extname(file) === '.exe') {
        const { code, stopped } = await runProgram(file, ['-y'], { cwd: place, env: process.env, timeout: 600_000, signal });
        if (stopped === 'cancelled') throw new Plain(CANCELLED);
        if (code !== 0) throw new Plain('The download could not be unpacked.');
      } else await unpack(file, place, signal);
      await remove(file);
      const folder = (await fs.readdir(place)).find(name => /^\.?TinyTeX$/.test(name));
      if (!folder) throw new Plain('The download could not be unpacked.');
      const root = path.join(place, folder);
      const own = { root, bin: await latexBin(root) };
      progress('Setting up…');
      // Fonts for xelatex, as TinyTeX's own installer does. Then Ctrl+click in the PDF. Without either, PDFs can be made.
      await tlmgr(own, ['postaction', 'install', 'script', 'xetex'], signal);
      await addPackage(own, 'synctex', signal);
      const works = await runProgram(path.join(own.bin, platform() === 'win32' ? 'pdflatex.exe' : 'pdflatex'), ['--version'], { cwd: root, env: { ...process.env, ...ownLatexEnv() }, timeout: 60_000, signal });
      if (signal.aborted) throw new Plain(CANCELLED);
      if (works.code !== 0) throw new Plain('LaTeX was unpacked but does not start on this computer.');
      await fs.writeFile(ownLatexMarker(), root);
    } catch (error) {
      await clear().catch(() => undefined);
      throw error;
    }
  });
}

/** Add the file LaTeX asked for, or `synctex`, to the LaTeX that the app installed. */
export async function installLatexPart(part: string): Promise<void> {
  if (!LATEX_PART.test(part)) throw new Error('That is not the name of a LaTeX file.');
  await working('Looking for ' + part + '…', async (signal, progress) => {
    const own = await ownLatex();
    if (!own) throw new Plain('This works with the LaTeX installed here only. Add ' + part + ' with your own LaTeX.');
    let name: string | undefined = part;
    if (part !== 'synctex') {
      const { code, output } = await tlmgr(own, ['search', '--global', '--file', '/' + part], signal);
      if (code !== 0) throw new Plain('The list of LaTeX packages could not be read. Check the internet connection and try again.');
      name = packageWith(output, part);
      if (!name) throw new Plain(`No LaTeX package has ${part}. If it belongs to a template, put it in the folder of your draft.`);
    }
    progress('Installing ' + name + '…');
    if (!await addPackage(own, name, signal)) throw new Plain(`${name} could not be installed. Check the internet connection and try again.`);
  });
}
/** From tlmgr's answer: a line with the package and a colon, then its files, each after a tab. */
export function packageWith(output: string, file: string): string | undefined {
  let name: string | undefined;
  for (const line of output.split(/\r?\n/)) {
    const head = /^([A-Za-z0-9][A-Za-z0-9_+-]*):$/.exec(line);
    if (head) name = head[1];
    else if (!line.startsWith('\t')) name = undefined;
    else if (name && line.trim().startsWith('texmf-dist/') && line.trim().endsWith('/' + file)) return name;
  }
  return undefined;
}

export function cancelLatex(): void { job?.stop.abort(); }

export async function removeLatex(): Promise<void> {
  if (job) throw new Error('LaTeX is being installed. Cancel that first.');
  if (ownLatexInUse()) throw new Error('A PDF is being made right now. Wait for it to finish, or cancel it, then remove LaTeX.');
  problem = null;
  try {
    await withLock('__latex__', async () => {
      if (ownLatexInUse()) throw new Plain('A PDF is being made right now. Wait for it to finish, or cancel it, then remove LaTeX.');
      await clear();
    });
  } catch (error) { throw new Error(plainReason(error)); }
}
