/**
 * Make a PDF with latexmk. A `.tex` file is a program. The flags stop it running other programs, but
 * not all file reading (pdfTeX embeds any file it is told to), so on Linux the whole build also runs
 * inside bubblewrap, which shows it only TeX, the linked folder (read only) and the build folder.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { constants, realpath as realpathCb } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { atomicWrite, readBytes, stateDir, withLock } from './files';
import type { BuildProblem, DraftBuild, LatexEngine } from '../shared/types';

const LIMIT = 120_000;
const FLAG: Record<LatexEngine, string> = { pdflatex: '-pdf', xelatex: '-pdfxe', lualatex: '-pdflua' };

/** Like `fs.realpath`, but expands Windows 8.3 short names (e.g. `TESTER~1`) too. */
export const realpath = (file: string): Promise<string> =>
  platform() === 'win32'
    ? new Promise((done, fail) => realpathCb.native(file, (error, resolved) => error ? fail(error) : done(resolved)))
    : fs.realpath(file);

export async function findProgram(name: string): Promise<string | null> {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).map(dir => dir.replace(/^"(.*)"$/, '$1')).filter(dir => path.isAbsolute(dir));
  // An app started from the dock or Start menu may not get the shell's PATH.
  if (platform() === 'darwin') dirs.push('/Library/TeX/texbin');
  if (platform() === 'win32') {
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'TinyTeX', 'bin', 'windows'));
    // TinyTeX installs to ProgramData when APPDATA contains spaces or non-ASCII characters.
    if (process.env.ProgramData) dirs.push(path.join(process.env.ProgramData, 'TinyTeX', 'bin', 'windows'));
    if (process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64'));
    if (process.env.ProgramFiles) dirs.push(path.join(process.env.ProgramFiles, 'MiKTeX', 'miktex', 'bin', 'x64'));
  }
  for (const dir of dirs) {
    const file = path.join(dir, platform() === 'win32' ? name + '.exe' : name);
    if (await fs.access(file, constants.X_OK).then(() => true, () => false)) return file;
  }
  return null;
}

const within = (parent: string, child: string) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
const overlaps = (a: string, b: string) => within(a, b) || within(b, a);

/** TeX Live uses bin/<system>; some installations have bin directly under their root. */
export function texRoot(file: string, home: string): string {
  const bin = path.dirname(file);
  if (path.basename(bin) === 'bin') return path.dirname(bin);
  const local = path.join(home, '.local');
  if (within(local, file)) {
    const [name] = path.relative(local, file).split(path.sep);
    if (name && name !== 'bin') return path.join(local, name);
  }
  return path.resolve(file, '../../..');
}

export function allowedToolFolder(folder: string, home: string, protectedFolders: string[]): boolean {
  return !within(folder, home) && ![...protectedFolders, path.join(home, '.config')].some(other => overlaps(folder, other));
}

/** Folders a build may see, read only. */
async function toolFolders(program: string, desk: string): Promise<string[]> {
  const home = homedir();
  const real = (file: string) => realpath(file).catch(() => path.resolve(file));
  const protectedFolders = await Promise.all([stateDir(), desk, path.join(home, '.config')].flatMap(dir => [Promise.resolve(path.resolve(dir)), real(dir)]));
  const folders = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/opt', '/etc/alternatives', '/etc/fonts', '/etc/texmf',
    '/etc/papersize', '/etc/ld.so.cache', '/etc/perl', '/var/lib/texmf', path.join(home, 'texmf'), path.join(home, '.fonts'), path.join(home, '.local/share/fonts')];
  for (const file of [program, await realpath(program)]) {
    if (!file.startsWith('/usr/')) folders.push(texRoot(file, home));
  }
  const allowed = (folder: string) => allowedToolFolder(folder, home, protectedFolders);
  const checked = await Promise.all(folders.map(async folder => allowed(folder) && allowed(await real(folder))));
  return folders.filter((_, i) => checked[i]);
}

const boxArgs = (folders: string[]) => ['--unshare-all', '--die-with-parent', '--new-session', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
  ...folders.flatMap(dir => ['--ro-bind-try', dir, dir])];

let probe: Promise<string | null> | undefined;
/** The bubblewrap program, if it works here. Some systems have it but forbid what it needs. */
export function sandbox(): Promise<string | null> {
  return probe ??= (async () => {
    if (platform() !== 'linux') return null;
    const bwrap = await findProgram('bwrap');
    if (!bwrap) return null;
    const args = [...boxArgs(['/usr', '/bin', '/lib', '/lib64']), '/usr/bin/true'];
    return new Promise<string | null>(done => execFile(bwrap, args, { timeout: 10_000, env: { PATH: process.env.PATH } }, error => done(error ? null : bwrap)));
  })();
}

export function parseLog(log: string, mainDir: string): BuildProblem[] {
  const problems: BuildProblem[] = [];
  const seen = new Set<string>();
  const add = (file: string | null, line: number | null, message: string) => {
    if (file) {
      const norm = file.replace(/\\/g, '/');
      const relative = path.posix.normalize(path.posix.join(mainDir, norm));
      // Something of TeX's own, or outside the folder: named, not linked.
      if (path.posix.isAbsolute(norm) || /^[A-Za-z]:\//.test(norm) || relative.startsWith('..')) [message, file, line] = [path.posix.basename(norm) + ': ' + message, null, null];
      else file = relative;
    }
    const key = file + ':' + line + ':' + message;
    if (!seen.has(key) && problems.length < 50) problems.push({ file, line, message: message.slice(0, 300) });
    seen.add(key);
  };
  for (const text of log.split(/\r?\n/)) {
    let match = /^((?:[A-Za-z]:)?[^:\n]+\.[A-Za-z]+):(\d+): (.+)$/.exec(text);
    if (match && !match[3]!.startsWith(' ==>')) add(match[1]!, Number(match[2]), match[3]!);
    // bibtex: "I was expecting a `,'---line 3 of file refs.bib"
    else if ((match = /^(.+?)---line (\d+) of file (.+)$/.exec(text))) add(match[3]!, Number(match[2]), match[1]!);
    else if (/^(! |I couldn't open )/.test(text)) add(null, null, text.replace(/^! /, ''));
  }
  return problems;
}

export interface BuildRequest {
  /** The linked folder. */
  folder: string;
  desk: string;
  /** Relative to it. */
  main: string;
  engine: LatexEngine;
  /** Sub-folders of the main file's folder: `\include` writes its `.aux` into the same ones. */
  subfolders: string[];
  /** Build folder in the state folder; the user's own build files are not touched. */
  dir: string;
  /** Where the finished PDF goes; its SyncTeX data goes next to it. */
  pdf: string;
  signal: AbortSignal;
  timeout?: number;
}

export class CannotBuild extends Error {}

export async function makePdf({ folder, desk, main, engine, subfolders, dir, pdf, signal, timeout = LIMIT }: BuildRequest): Promise<DraftBuild> {
  const latexmk = await findProgram('latexmk');
  if (!latexmk) throw new CannotBuild('latexmk is not installed. Install TeX Live (or MiKTeX) to make PDFs.');
  if (!await findProgram(engine)) throw new CannotBuild(engine + ' is not installed.');
  const name = path.posix.basename(main);
  // latexmk hands this name to a shell.
  if (!/^[\p{L}\p{N}_][\p{L}\p{M}\p{N} _.()+,=@-]*\.(tex|ltx)$/u.test(name)) throw new CannotBuild('Rename the main file: use letters, numbers, spaces, dots, - or _.');

  const mainDir = path.posix.dirname(main) === '.' ? '' : path.posix.dirname(main);
  await fs.mkdir(dir, { recursive: true });
  const out = path.join(await realpath(dir), 'out');
  const home = path.join(path.dirname(out), 'home');
  await fs.mkdir(home, { recursive: true });
  for (const sub of ['', ...subfolders]) await fs.mkdir(path.join(out, sub), { recursive: true });
  const cwd = path.join(folder, mainDir);
  const env: Record<string, string> = { openin_any: 'p', openout_any: 'p', TEXMFOUTPUT: out, max_print_line: '10000' };
  const args = ['-norc', '-no-shell-escape', '-interaction=nonstopmode', '-file-line-error', '-synctex=1', '-g', FLAG[engine], '-outdir=' + out, name];

  const bwrap = await sandbox();
  let command = latexmk;
  let commandArgs = args;
  const texBin = path.dirname(latexmk);
  const spawnEnv: NodeJS.ProcessEnv = bwrap ? {} : { ...process.env, ...env };
  if (bwrap) {
    if (!allowedToolFolder(await realpath(folder), homedir(), [await realpath(desk), path.resolve(stateDir()), await realpath(stateDir())])) throw new CannotBuild("Choose a folder outside the desk and the app’s own files.");
    command = bwrap;
    Object.assign(env, { openin_any: 'a', PATH: texBin + ':/usr/bin:/bin', HOME: home, TEXMFHOME: path.join(homedir(), 'texmf'), TEXMFVAR: path.join(home, 'var'), LANG: 'C.UTF-8' });
    spawnEnv.PATH = env.PATH;
    commandArgs = [...boxArgs(await toolFolders(latexmk, desk)), '--ro-bind', folder, folder, '--bind', out, out, '--bind', home, home,
      '--chdir', cwd, '--clearenv', ...Object.entries(env).flatMap(([key, value]) => ['--setenv', key, value]), latexmk, ...args];
  } else {
    // Ensure latexmk finds pdflatex/bibtex when found in a fallback folder outside PATH.
    const pathKey = Object.keys(spawnEnv).find(k => k.toLowerCase() === 'path') ?? 'PATH';
    const current = spawnEnv[pathKey] ?? '';
    if (!current.split(path.delimiter).includes(texBin)) spawnEnv[pathKey] = current ? texBin + path.delimiter + current : texBin;
  }

  const started = Date.now();
  let output = '';
  const ended = await new Promise<{ code: number | null; stopped: string | null }>((done, fail) => {
    let stopped: string | null = null;
    const child = spawn(command, commandArgs, { cwd, env: spawnEnv, detached: platform() !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    const collect = (data: Buffer) => { output = (output + data.toString('utf8')).slice(-100_000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const stop = (why: string) => { stopped ??= why; kill(child); };
    const timer = setTimeout(() => stop('Stopped: it took longer than 2 minutes.'), timeout);
    const cancel = () => stop('Stopped.');
    signal.addEventListener('abort', cancel);
    if (signal.aborted) cancel();
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); running.delete(child); };
    child.on('error', error => { finish(); fail(error); });
    child.on('close', code => { finish(); done({ code, stopped }); });
  });

  const jobName = name.replace(/\.(tex|ltx)$/i, '');
  const read = (file: string) => readBytes(out, file).then(data => data?.bytes ?? null, () => null);
  /** Only what this run made. */
  const made = async (file: string) => {
    const stat = await fs.lstat(path.join(out, file)).catch(() => null);
    return stat?.isFile() && stat.mtimeMs >= started - 1000 ? read(file) : null;
  };
  // After an error there is often still a PDF, and it helps to see it.
  const bytes = ended.stopped ? null : await made(jobName + '.pdf');
  if (bytes) {
    const synctex = await made(jobName + '.synctex.gz');
    const beside = pdf.replace(/\.pdf$/, '.synctex.gz');
    // The app and an agent may finish at once. Rather no data for a moment than that of another PDF.
    try {
      await withLock('__pdf__', async () => {
        await fs.rm(beside, { force: true });
        await atomicWrite(pdf, bytes);
        if (synctex) await atomicWrite(beside, synctex);
      });
    } catch (error) {
      if (platform() === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        throw new CannotBuild('Another program has this PDF open. Close it there and try again.');
      }
      throw error;
    }
  }
  const at = new Date().toISOString();
  if (ended.stopped) return { at, ok: false, problems: [{ file: null, line: null, message: ended.stopped }] };
  if (ended.code === 0) return { at, ok: true, problems: [] };
  const log = [(await read(jobName + '.log'))?.toString('utf8'), (await read(jobName + '.blg'))?.toString('utf8')].join('\n');
  const problems = parseLog(log, mainDir);
  if (!problems.length) problems.push({ file: null, line: null, message: 'LaTeX stopped: ' + output.trim().split(/\r?\n/).slice(-3).join(' ').slice(-300) });
  return { at, ok: false, problems };
}

// ---------- From a spot in the PDF to its LaTeX ----------

export interface SynctexRequest {
  /** The SyncTeX data, and whether it is packed (`.synctex.gz`). */
  data: Buffer;
  packed: boolean;
  desk: string;
  /** The question gets a folder of its own in here, for as long as it takes. */
  dir: string;
  page: number;
  /** Points from the top left. */
  x: number;
  y: number;
}

/** What `synctex` answers, best first and unchecked: the data may come from anyone. */
export async function askSynctex({ data, packed, desk, dir, page, x, y }: SynctexRequest): Promise<{ file: string; line: number }[]> {
  const synctex = await findProgram('synctex');
  if (!synctex) throw new CannotBuild('synctex is not installed. It is a part of TeX Live and MiKTeX.');
  await fs.mkdir(dir, { recursive: true });
  // A copy: synctex may delete data that it takes for old. The PDF only has to be there; it is not read.
  const own = await fs.mkdtemp(path.join(await realpath(dir), 'ask-'));
  try {
    await fs.writeFile(path.join(own, 'page.synctex' + (packed ? '.gz' : '')), data);
    await fs.writeFile(path.join(own, 'page.pdf'), '');
    const args = ['edit', '-o', `${page}:${x.toFixed(2)}:${y.toFixed(2)}:page.pdf`];
    const bwrap = await sandbox();
    const [command, commandArgs] = bwrap
      ? [bwrap, [...boxArgs(await toolFolders(synctex, desk)), '--ro-bind', own, own, '--chdir', own, '--clearenv', '--setenv', 'LC_ALL', 'C', synctex, ...args]]
      : [synctex, args];
    const output = await new Promise<string>((done, fail) => execFile(command, commandArgs,
      { cwd: own, timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, windowsHide: true, env: { ...process.env, LC_ALL: 'C' } },
      (error, stdout) => error?.killed ? fail(new CannotBuild('Stopped: finding the LaTeX took too long.')) : done(stdout)));
    return [...output.matchAll(/^Input:(.+?)\r?\n(?:Output:.*\n)?Line:(\d+)/gm)].map(match => ({ file: match[1]!, line: Number(match[2]) })).filter(answer => answer.line > 0);
  } finally { await fs.rm(own, { recursive: true, force: true }); }
}

// ---------- Stopping. Only what was started here. ----------

const running = new Set<ChildProcess>();
function kill(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  if (platform() === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => undefined);
  else {
    // The whole group: latexmk starts the engine, bibtex and so on.
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* It has just ended. */ }
  }
}
process.on('exit', () => running.forEach(kill));
