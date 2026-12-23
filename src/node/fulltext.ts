import { spawn } from 'node:child_process';
import { access, mkdir, stat, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { deskStateDir, hashBytes, stateDir, withLock } from './files';

const cancelPath = () => join(stateDir(), 'docling-cancel');
const statusPath = () => join(stateDir(), 'docling-status.json');
const modelDir = () => join(stateDir(), 'docling-models');
const env = () => join(stateDir(), 'docling');
const executable = (name: string) => join(env(), process.platform === 'win32' ? 'Scripts' : 'bin', name + (process.platform === 'win32' ? '.exe' : ''));
let child: ReturnType<typeof spawn> | undefined;
let installing = false;
let progress = '';
let conversion: { key: string; error?: string } | undefined;
process.once('exit', () => child?.kill());

async function run(command: string, args: string[], timeout: number, offline = false) {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(command, args, { windowsHide: true, env: { ...process.env, HF_HUB_DISABLE_TELEMETRY: '1', ...(offline ? { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
    child = proc;
    const timer = setTimeout(() => proc.kill(), timeout);
    const poll = setInterval(() => {
      void access(cancelPath()).then(() => proc.kill(), () => undefined);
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
      else reject(new Error('Full paper reading failed or was cancelled. ' + progress.slice(-500)));
    });
  });
}

export async function fullTextStatus() {
  if (child || installing) return { installing, working: !!child, progress };
  try {
    await access(join(deskStateDir('__docling__'), 'lock'));
    return JSON.parse(await readFile(statusPath(), 'utf8')) as { installing: boolean; working: boolean; progress: string };
  } catch { return { installing: false, working: false, progress: '' }; }
}
export async function cancelFullText() {
  await mkdir(stateDir(), { recursive: true });
  await writeFile(cancelPath(), '');
  child?.kill();
}
export async function installDocling() {
  if (child || installing) throw new Error('Full paper reading is busy.');
  installing = true;
  progress = '';
  try {
    await mkdir(stateDir(), { recursive: true });
    await withLock('__docling__', async () => {
      await rm(cancelPath(), { force: true });
      await run('uv', ['venv', '--python', '3.12', env()], 600_000);
      await run('uv', ['pip', 'install', '--python', executable('python'), 'docling==2.159.2'], 3_600_000);
      await run(executable('docling-tools'), ['models', 'download', 'layout', 'tableformer', 'code_formula', '--output-dir', modelDir()], 3_600_000);
    });
  } catch (error) {
    throw new Error('Could not install Docling. Install uv from https://docs.astral.sh/uv/getting-started/installation/ and try again. ' + String(error));
  } finally { installing = false; }
}

export const pdfSource = (bytes: Buffer) => hashBytes(bytes);
export async function paperText(deskId: string, attachment: string, bytes: Buffer, custom: string | null | undefined, offset: number) {
  const source = pdfSource(bytes);
  const root = join(deskStateDir(deskId), 'fulltext');
  const key = attachment.replace('/', '-') + '-' + source;
  const directory = join(root, key);
  const markdown = join(directory, 'paper.md');
  let text: string;
  try { text = await readFile(markdown, 'utf8'); }
  catch {
    const error = await readFile(directory + '.error', 'utf8').catch(() => null);
    if (error || (conversion?.key === key && conversion.error)) {
      const message = error || conversion?.error;
      if (conversion?.key === key) conversion = undefined;
      await rm(directory + '.error', { force: true });
      throw new Error(message);
    }
    if (conversion?.error) conversion = undefined;
    // The CLI must exit after reporting working. The same bundled command in
    // a detached process does the job, rechecking agent access before reading.
    if (process.env['NOTEBOOK_DOC_CLI'] === '1' && process.env['NOTEBOOK_DOC_WORKER'] !== '1') {
      const status = await stat(statusPath()).catch(() => null);
      const locked = await access(join(deskStateDir('__docling__'), 'lock')).then(() => true, () => false);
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
      return { state: 'working' as const, retryAfter: 10, source };
    }

    if (child || conversion || installing) return { state: 'working' as const, retryAfter: 10, source };
    conversion = { key };
    void withLock('__docling__', async () => {
      let temp: string | undefined;
      try {
        if (await readFile(markdown).catch(() => null)) { conversion = undefined; return; }
        await rm(cancelPath(), { force: true });
        await mkdir(root, { recursive: true });
        temp = await mkdtemp(join(root, '.reading-'));
        await writeFile(join(temp, 'paper.pdf'), bytes);
        progress = '';
        await run(custom || executable('docling'), ['convert', '--to', 'md', '--enrich-formula', '--no-ocr', '--image-export-mode', 'referenced', '--device', 'auto', '--num-threads', '4', '--fail-on', 'partial', '--output', temp, ...(!custom ? ['--artifacts-path', modelDir()] : []), join(temp, 'paper.pdf')], 1_800_000, true);
        const output = await readFile(join(temp, 'paper.md'), 'utf8');
        // Docling emits absolute picture paths. They must follow the atomic directory rename.
        await writeFile(join(temp, 'paper.md'), output.replaceAll(temp.split('\\').join('/'), directory.split('\\').join('/')).replaceAll(temp, directory));
        await rm(join(temp, 'paper.pdf'));
        await rename(temp, directory);
        conversion = undefined;
      } catch (error) {
        conversion = { key, error: String(error) };
        await writeFile(directory + '.error', String(error)).catch(() => undefined);
      }
      finally { if (temp) await rm(temp, { recursive: true, force: true }); }
    }).catch(error => { conversion = { key, error: String(error) }; });
    return { state: 'working' as const, retryAfter: 10, source };
  }
  const figures: string[] = [];
  async function collect(folder: string) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = resolve(folder, entry.name);
      if (entry.isDirectory()) await collect(path);
      else if (entry.isFile() && /\.(png|jpe?g|webp)$/i.test(path)) figures.push(path);
    }
  }
  await collect(directory);
  const end = Math.min(text.length, offset + 20000);
  return { state: 'ready' as const, source, text: text.slice(offset, end), nextOffset: end < text.length ? end : null, figures };
}
