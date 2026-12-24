import { execFile, spawn } from 'node:child_process';
import { access, mkdir, stat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { CANCELLED, checkRoom, download, downloadFor, Plain, plainReason, unpack, type Download } from './download';
import { deskStateDir, hashBytes, rename, stateDir, withLock } from './files';

const cancelPath = () => join(stateDir(), 'docling-cancel');
const statusPath = () => join(stateDir(), 'docling-status.json');
const modelDir = () => join(stateDir(), 'docling-models');
const env = () => join(stateDir(), 'docling');
const marker = () => join(env(), 'notebook-installed');
const VERSION = '2.159.2';
/** uv, which installs docling, when the user has none. All it fetches stays in here, and goes with Remove. */
const uvDir = () => join(stateDir(), 'uv');
const ownUv = () => join(uvDir(), process.platform === 'win32' ? 'uv.exe' : 'uv');
const uv = (system: string, sha256: string, bytes: number): Download =>
  ({ url: 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-' + system, sha256, bytes, disk: 60e6 });
/** From github.com/astral-sh/uv. A new version needs its new hashes. */
export const UV: Partial<Record<string, Download>> = {
  'win32-x64': uv('x86_64-pc-windows-msvc.zip', '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f', 15809813),
  'win32-arm64': uv('aarch64-pc-windows-msvc.zip', '8499027486706f43a068b484e8ff22cc2eafe84d9207da46de848832544ff404', 16033577),
  'darwin-x64': uv('x86_64-apple-darwin.tar.gz', '07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45', 17705571),
  'darwin-arm64': uv('aarch64-apple-darwin.tar.gz', '9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1', 14761448),
  'linux-x64': uv('x86_64-unknown-linux-gnu.tar.gz', '5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9', 17300110),
  'linux-arm64': uv('aarch64-unknown-linux-gnu.tar.gz', '8c02faed8eca1fba99194a9ee56c4795ff78d894bb28559cc2898257d7a88fef', 16372297),
};
/** Docling with its Python, packages and models. */
const DISK = 9e9;
export const NOT_INSTALLED = 'Docling is not installed. Ask the user to press Install Docling in Settings';
const SCAN = 'This PDF is a scan without text, so there is nothing to read. Tell the user and save no summary of it.';
const exists = (path: string) => access(path).then(() => true, () => false);
/** The Python that sits beside a docling in its own environment, where pypdfium2 and Pillow are. */
const beside = (program: string) => join(dirname(program), process.platform === 'win32' ? 'python.exe' : 'python');
const executable = (name: string) => join(env(), process.platform === 'win32' ? 'Scripts' : 'bin', name + (process.platform === 'win32' ? '.exe' : ''));
let child: ReturnType<typeof spawn> | undefined;
let installing = false;
let fetching: AbortController | undefined;
let progress = '';
let conversion: { key: string; done: Promise<unknown> } | undefined;
function stop(proc: ReturnType<typeof spawn> | undefined) {
  if (!proc?.pid || proc.exitCode !== null) return;
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { windowsHide: true }, () => proc.kill());
  else {
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { proc.kill(); }
  }
}
process.once('exit', () => stop(child));

async function run(command: string, args: string[], timeout: number, offline = false) {
  if (await exists(cancelPath())) throw new Plain(CANCELLED);
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(command, args, {
      detached: process.platform !== 'win32',
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', HF_HUB_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_SYMLINKS_WARNING: '1', ...(command === ownUv() ? { UV_CACHE_DIR: join(uvDir(), 'cache'), UV_PYTHON_INSTALL_DIR: join(uvDir(), 'python'), UV_PYTHON_INSTALL_REGISTRY: '0', UV_PYTHON_INSTALL_BIN: '0' } : {}), ...(offline ? { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', USE_HUB_KERNELS: 'NO' } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child = proc;
    const timer = setTimeout(() => stop(proc), timeout);
    const poll = setInterval(() => {
      void access(cancelPath()).then(() => stop(proc), () => undefined);
      void writeFile(statusPath(), JSON.stringify({ installing, working: true, progress })).catch(() => undefined);
    }, 1000);
    const output = (bytes: Buffer) => { progress = (progress + bytes.toString()).slice(-2000); };
    proc.stdout?.on('data', output);
    proc.stderr?.on('data', output);
    proc.on('error', reject);
    proc.on('close', code => {
      clearTimeout(timer);
      clearInterval(poll);
      child = undefined;
      if (code === 0) resolve();
      else void exists(cancelPath()).then(cancelled => reject(cancelled ? new Plain(CANCELLED) : new Error('Full paper reading failed or was cancelled. ' + progress.slice(-500))));
    });
  });
}

const versions = new Map<string, Promise<string | null>>();
/** Asked once: docling takes seconds to say its version, and Settings asks every second. */
function ownVersion(program: string) {
  let version = versions.get(program);
  if (!version) {
    version = promisify(execFile)(program, ['--version'], { timeout: 60_000, windowsHide: true })
      .then(r => /Docling version: (\S+)/.exec(String(r.stdout))?.[1] ?? null, () => null);
    versions.set(program, version);
  }
  return version;
}
export async function fullTextStatus(custom?: string | null) {
  const own = await exists(env()) || await exists(uvDir());
  const mine = custom ? null : await readFile(marker(), 'utf8').catch(() => null);
  const installed = custom ? await exists(custom) : mine !== null;
  const version = custom && installed ? await ownVersion(custom) : mine;
  let running = { installing, working: !!child, progress };
  if (!child && !installing) {
    running = { installing: false, working: false, progress: '' };
    try {
      await access(join(deskStateDir('__docling__'), 'lock'));
      // Written every second while something runs: an old one is left from a closed app.
      if (Date.now() - (await stat(statusPath())).mtimeMs < 5000) running = JSON.parse(await readFile(statusPath(), 'utf8')) as typeof running;
    } catch { /* Nothing runs. */ }
  }
  return { ...running, installed, version, own };
}
export async function cancelFullText() {
  await mkdir(stateDir(), { recursive: true });
  await writeFile(cancelPath(), '');
  fetching?.abort();
  stop(child);
}
/** uv is often not on the PATH of an app started from the Dock or a menu. */
async function findUv() {
  const name = process.platform === 'win32' ? 'uv.exe' : 'uv';
  const home = homedir();
  const extra = process.platform === 'win32'
    ? [join(home, '.local', 'bin'), join(home, '.cargo', 'bin'), ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')] : []), join(home, 'scoop', 'shims')]
    : [join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.cargo', 'bin')];
  for (const folder of [...(process.env.PATH ?? '').split(delimiter).map(d => d.replace(/^"(.*)"$/, '$1')), ...extra]) {
    if (folder && await exists(join(folder, name))) return join(folder, name);
  }
  return await exists(ownUv()) ? ownUv() : null;
}
/** Its name appears only when all of it is there. */
export async function fetchUv(from = downloadFor(UV)): Promise<string> {
  if (!from) throw new Error('uv, which installs it, cannot be fetched automatically for this computer. Install it from https://docs.astral.sh/uv/getting-started/installation/ and try again.');
  const mine = fetching = new AbortController();
  const temp = join(uvDir(), 'new');
  try {
    await rm(temp, { recursive: true, force: true });
    await mkdir(temp, { recursive: true });
    const packed = join(temp, 'download' + (from.url.endsWith('.zip') ? '.zip' : '.tar.gz'));
    await download(from, packed, mine.signal, text => { progress = 'uv. ' + text; });
    await unpack(packed, temp, mine.signal);
    const found = (await readdir(temp, { recursive: true })).find(name => basename(name) === basename(ownUv()));
    if (!found) throw new Error('uv could not be unpacked.');
    await rename(join(temp, found), ownUv());
    return ownUv();
  } finally {
    fetching = undefined;
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
    if (!await exists(ownUv())) await rm(uvDir(), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  }
}
export async function installDocling() {
  if (child || installing) throw new Error('Full paper reading is busy.');
  installing = true;
  progress = '';
  try {
    await mkdir(stateDir(), { recursive: true });
    await withLock('__docling__', async () => {
      await rm(cancelPath(), { force: true });
      await checkRoom(stateDir(), DISK);
      const uv = await findUv() ?? await fetchUv();
      await run(uv, ['venv', '--clear', '--python', '3.12', env()], 600_000);
      // onnxruntime: the model files of docling's other OCR engine no longer load in torch.
      await run(uv, ['pip', 'install', '--python', executable('python'), 'docling==' + VERSION, 'onnxruntime==1.32.0'], 3_600_000);
      await run(executable('docling-tools'), ['models', 'download', 'layout', 'tableformer', 'code_formula', 'rapidocr', '--rapidocr-backend-lang', 'onnxruntime:ch', '--output-dir', modelDir()], 3_600_000);
      await writeFile(marker(), VERSION);
      // Several GB, and of no more use.
      if (uv === ownUv()) await rm(join(uvDir(), 'cache'), { recursive: true, force: true }).catch(() => undefined);
    });
  } catch (error) {
    const why = plainReason(error);
    throw new Error(why === CANCELLED ? CANCELLED : 'Could not install Docling. ' + why);
  } finally { installing = false; }
}
export async function removeDocling() {
  if (child || installing) throw new Error('Full paper reading is busy.');
  await mkdir(stateDir(), { recursive: true });
  await withLock('__docling__', async () => {
    for (const path of [marker(), env(), modelDir(), uvDir(), statusPath()]) await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
}

/** True or false when docling's own Python can say whether a page has no text; null when it cannot be asked. */
async function textlessPage(program: string, pdf: string): Promise<boolean | null> {
  const python = beside(program);
  if (!await exists(python)) return null;
  const code = 'import sys, pypdfium2; print(int(any(len(p.get_textpage().get_text_range().strip()) < 20 for p in pypdfium2.PdfDocument(sys.argv[1]))))';
  return promisify(execFile)(python, ['-I', '-c', code, pdf], { timeout: 120_000, windowsHide: true })
    .then(r => ({ '0': false, '1': true })[String(r.stdout).trim()] ?? null, () => null);
}
/** A scan comes out as picture marks and nothing else. Letters, not words: some scripts have no spaces. */
const empty = (markdown: string) => (markdown.replace(/!\[[^\]]*\]\([^\n]*\)|<!--[\s\S]*?-->/g, '').match(/\p{L}/gu)?.length ?? 0) < 80;

async function convert(custom: string | null | undefined, temp: string) {
  const program = custom || executable('docling');
  const pdf = join(temp, 'paper.pdf');
  async function attempt(ocr: boolean) {
    await rm(join(temp, 'paper_artifacts'), { recursive: true, force: true });
    const engine = ocr ? ['--ocr', ...(custom ? [] : ['--ocr-engine', 'rapidocr', '--ocr-option', 'backend=onnxruntime'])] : ['--no-ocr'];
    await run(program, ['convert', '--to', 'md', '--enrich-formula', ...engine, '--image-export-mode', 'referenced', '--device', 'auto', '--num-threads', '4', '--fail-on', 'partial', '--output', temp, ...(custom ? [] : ['--artifacts-path', modelDir()]), pdf], 1_800_000, true);
    return readFile(join(temp, 'paper.md'), 'utf8');
  }
  const textless = await textlessPage(program, pdf);
  let ocrFailed = false;
  let output: string;
  try { output = await attempt(textless === true); }
  catch (error) {
    if (textless !== true || await exists(cancelPath())) throw error;
    ocrFailed = true;
    output = await attempt(false);
  }
  if (textless === null && empty(output)) {
    try { output = await attempt(true); }
    catch (error) {
      if (await exists(cancelPath())) throw error;
      ocrFailed = true;
      output = await attempt(false);
    }
  }
  if (ocrFailed) {
    // Kept nowhere, so it is tried again once OCR works.
    if (empty(output)) throw new Error(SCAN);
    await writeFile(join(temp, 'paper.md'), 'Some pages of this PDF are scans and could not be read.\n\n' + output);
  }
}

export const pdfSource = (bytes: Buffer) => hashBytes(bytes);
/** The Markdown of a paper that was read before: the newest from one of these attachments, or from the PDF with this source. */
export async function textFile(deskId: string, attachments: string[], source: string): Promise<string | null> {
  const root = join(deskStateDir(deskId), 'fulltext');
  const own = (await readdir(root).catch(() => [])).filter(name => (source && name.endsWith('-' + source)) || attachments.some(a => name.startsWith(a.replace('/', '-') + '-')));
  const files = await Promise.all(own.map(async name => {
    const path = join(root, name, 'paper.md');
    return { path, at: (await stat(path).catch(() => null))?.mtimeMs ?? 0 };
  }));
  return files.filter(f => f.at).sort((a, b) => b.at - a.at)[0]?.path ?? null;
}
export async function paperText(deskId: string, attachment: string, bytes: Buffer, custom: string | null | undefined, offset: number) {
  const source = pdfSource(bytes);
  const root = join(deskStateDir(deskId), 'fulltext');
  const key = attachment.replace('/', '-') + '-' + source;
  const directory = join(root, key);
  const markdown = join(directory, 'paper.md');
  const cached = () => readFile(markdown, 'utf8').catch(() => null);
  const failed = async () => {
    const error = await readFile(directory + '.error', 'utf8').catch(() => null);
    if (error === null) return;
    await rm(directory + '.error', { force: true });
    throw new Error(error);
  };
  const working = { state: 'working' as const, retryAfter: 10, source };
  let text = await cached();
  if (text === null) {
    await failed();
    const program = custom || executable('docling');
    if (!await exists(program) || (!custom && !await exists(marker()))) throw new Error(NOT_INSTALLED);
    // The CLI must exit after reporting working. The same bundled command in
    // a detached process does the job, rechecking agent access before reading.
    if (process.env['NOTEBOOK_DOC_CLI'] === '1' && process.env['NOTEBOOK_DOC_WORKER'] !== '1') {
      const status = await stat(statusPath()).catch(() => null);
      const locked = await exists(join(deskStateDir('__docling__'), 'lock'));
      if (!locked || !status || Date.now() - status.mtimeMs > 5000) {
        const worker = spawn(process.execPath, process.argv.slice(1), {
          detached: true, windowsHide: true, stdio: 'ignore',
          env: { ...process.env, NOTEBOOK_DOC_WORKER: '1' },
        });
        await new Promise<void>((resolve, reject) => {
          worker.once('spawn', resolve);
          worker.once('error', reject);
        });
        worker.unref();
      }
      return working;
    }

    if (!conversion && !child && !installing) {
      const done = withLock('__docling__', async () => {
        let temp: string | undefined;
        try {
          if (await cached() !== null) return;
          await rm(cancelPath(), { force: true });
          await mkdir(root, { recursive: true });
          temp = await mkdtemp(join(root, '.reading-'));
          await writeFile(join(temp, 'paper.pdf'), bytes);
          progress = '';
          await convert(custom, temp);
          await rm(join(temp, 'paper.pdf'));
          await rename(temp, directory);
        } finally { if (temp) await rm(temp, { recursive: true, force: true }); }
      }).catch(async error => {
        await writeFile(directory + '.error', error instanceof Error ? error.message : String(error)).catch(() => undefined);
      }).finally(() => { conversion = undefined; });
      conversion = { key, done };
    }
    // An agent with nothing but these tools cannot sleep, so the waiting is done here,
    // for less than the minute an MCP client gives a call.
    await Promise.race([conversion?.key === key ? conversion.done : wait(10_000, undefined, { ref: false }), wait(45_000, undefined, { ref: false })]);
    text = await cached();
    if (text === null) { await failed(); return working; }
  }
  if (empty(text)) throw new Error(SCAN);
  const figures: string[] = [];
  async function collect(folder: string) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = resolve(folder, entry.name);
      if (entry.isDirectory()) await collect(path);
      else if (entry.isFile() && /\.(png|jpe?g|webp)$/i.test(path)) figures.push(path);
    }
  }
  await collect(directory);
  figures.sort();
  // The agent asks for a picture by its number; where it lies on disk tells nothing.
  figures.forEach((path, i) => {
    const name = basename(path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text!.replace(new RegExp(`!\\[[^\\]]*\\]\\([^\\n]*?${name}\\)`, 'g'), `![picture ${i + 1}](picture:${i + 1})`);
  });
  const end = Math.min(text.length, offset + 20000);
  return { state: 'ready' as const, source, text: text.slice(offset, end), nextOffset: end < text.length ? end : null, figures };
}

const RESIZE = 'import sys; from PIL import Image; i = Image.open(sys.argv[1]); i.thumbnail((1568, 1568)); i.save(sys.stdout.buffer, "PNG")';
/** One picture for an agent that cannot open files, made smaller when docling's Python can. */
export async function pictureImage(path: string, custom?: string | null) {
  const python = beside(custom || executable('docling'));
  const smaller = await exists(python)
    ? await promisify(execFile)(python, ['-I', '-c', RESIZE, path], { encoding: 'buffer', maxBuffer: 32_000_000, timeout: 60_000, windowsHide: true }).then(r => r.stdout, () => null)
    : null;
  if (smaller?.length) return { data: smaller.toString('base64'), mimeType: 'image/png' };
  const bytes = await readFile(path);
  if (bytes.length > 3_000_000) throw new Error('This picture is too large to send.');
  const type = /\.jpe?g$/i.test(path) ? 'jpeg' : /\.webp$/i.test(path) ? 'webp' : 'png';
  return { data: bytes.toString('base64'), mimeType: 'image/' + type };
}
