/**
 * `node:fs` and `node:fs/promises` on the phone: only what src/node uses, over the calls in
 * native.ts. `/` is the app's own folder. When src/node needs another function, the Android build
 * stops and names it; add it here.
 */
import { PhoneBuffer } from './buffer';
import { PIECE, phone, result, type Phone } from './native';
import { dirname, join } from './path';

type Data = string | Uint8Array;
const content = (data: Data) => (typeof data === 'string' ? PhoneBuffer.from(data) : new PhoneBuffer(data.buffer as ArrayBuffer, data.byteOffset, data.length)).toString('latin1');
const kinds = (kind: string | undefined) => ({
  isFile: () => kind === 'f',
  isDirectory: () => kind === 'd',
  isSymbolicLink: () => kind === 'l',
});

/**
 * What was read stays in memory until this file changes it: nothing else writes in the app's
 * folder without telling (`forget`), and the service reads the whole desk many times for one screen.
 * ponytail: never emptied, so a desk's text stays in memory; pictures, PDFs and large files are left out.
 */
export const known = new Map<string, unknown>();
const KEEP = 512 * 1024;
const TEXT = /\.(md|jsonl?)$/;
function remember<T>(call: string, path: string, read: () => T, keep: (value: T) => boolean = () => true): T {
  const key = `${call}:${path}`;
  if (known.has(key)) return known.get(key) as T;
  const value = read();
  if (keep(value)) known.set(key, value);
  return value;
}
let revision = 0;
/** `path` is about to change, and with it the folder it is in and all that is under it. Also for what Java writes here (documents.ts). */
export function forget(path: string): void {
  revision++;
  for (const at of [path, dirname(path)]) for (const call of ['stat', 'list', 'read', 'hash']) known.delete(`${call}:${at}`);
  for (const key of known.keys()) if (key.includes(`:${path}/`)) known.delete(key);
}
let rested = 0;
/**
 * The page does this work itself: in a long job it must get time to draw and to take a press. Out of sight it
 * draws nothing, a timer there takes a second, and Android soon stops the app: what is left has to be quick.
 */
async function rest(): Promise<void> {
  if (performance.now() - rested < 50 || (globalThis as { document?: { hidden: boolean } }).document?.hidden) return;
  await new Promise((done) => { setTimeout(done); });
  rested = performance.now();
}
/** Every change goes through here. Forgets also when it failed: part of it may have happened. */
function change(call: string, path: string, act: (phone: Phone) => string): void {
  forget(path);
  result(act(phone()), call, path);
}

// The phone's files take no such flags: a link is never followed when a file is opened.
export const constants = { O_RDONLY: 0, O_NOFOLLOW: 0, O_NONBLOCK: 0 };

/** Nothing outside the app can write here, and every change of its own is told by the service. */
export function watch() {
  return { on() { /* Never fails. */ }, close() { /* Nothing to stop. */ } };
}

// An index in progress can serve another reader until the first change.
watch.revision = () => revision;

export async function lstat(path: string) {
  const [kind, size, ctimeMs, mtimeMs, dev, ino] = result(remember('stat', path, () => phone().stat(path)), 'lstat', path).split(' ');
  return { ...kinds(kind), size: Number(size), ctimeMs: Number(ctimeMs), mtimeMs: Number(mtimeMs), dev: Number(dev), ino: Number(ino) };
}
// The app makes no links.
export const stat = lstat;
export async function realpath(path: string): Promise<string> {
  await lstat(path);
  return path;
}

const piece = (path: string, from: number, length: number) => PhoneBuffer.fromLatin1(result(phone().read(path, from, length), 'open', path));
function readAll(path: string): PhoneBuffer {
  const parts = [piece(path, 0, PIECE)];
  while (parts.at(-1)!.length === PIECE) parts.push(piece(path, parts.length * PIECE, PIECE));
  return parts.length === 1 ? parts[0]! : PhoneBuffer.concat(parts);
}
export async function readFile(path: string): Promise<PhoneBuffer>;
export async function readFile(path: string, encoding: 'utf8'): Promise<string>;
export async function readFile(path: string, encoding?: 'utf8'): Promise<PhoneBuffer | string> {
  await rest();
  const bytes = remember('read', path, () => readAll(path), (b) => b.length <= KEEP && TEXT.test(path));
  return encoding ? bytes.toString(encoding) : bytes;
}
export async function writeFile(path: string, data: Data): Promise<void> {
  change('open', path, (p) => p.write(path, '', 'w'));
  await appendFile(path, data);
}
export async function appendFile(path: string, data: Data): Promise<void> {
  const bytes = typeof data === 'string' ? PhoneBuffer.from(data) : data;
  for (let at = 0; at < bytes.length; at += PIECE) {
    await rest();
    change('open', path, (p) => p.write(path, content(bytes.subarray(at, at + PIECE)), 'a'));
  }
}
/** Reading, or `wx` (a new file) or `w` (in its place, from nothing), filled and flushed through the handle. */
export async function open(path: string, flags: number | 'r' | 'wx' | 'w') {
  if (flags === 'wx' || flags === 'w') change('open', path, (p) => p.write(path, '', flags === 'w' ? 'w' : 'x'));
  else await lstat(path);
  return {
    stat: () => lstat(path),
    readFile: () => readFile(path),
    /** Not in Node: readVersion (files.ts) takes it instead of reading the file. */
    async sha256() {
      await rest();
      return remember('hash', path, () => result(phone().hash(path), 'open', path));
    },
    async read(into: Uint8Array, offset: number, length: number, position: number) {
      await rest();
      const bytes = piece(path, position, Math.min(length, PIECE));
      into.set(bytes, offset);
      return { bytesRead: bytes.length };
    },
    writeFile: (data: Data) => appendFile(path, data),
    sync: async () => void result(phone().sync(path), 'fsync', path),
    close: async () => { /* The phone keeps no file open between calls. */ },
  };
}
/** Only for files of a linked LaTeX folder, which a phone does not have. */
export async function chmod(): Promise<void> { /* Nothing to do. */ }
export async function copyFile(from: string, to: string): Promise<void> {
  await writeFile(to, await readFile(from));
}

export async function rename(from: string, to: string): Promise<void> {
  forget(to);
  change('rename', from, (p) => p.rename(from, to));
}
/** Android lets no app make a second name for a file. files.ts knows this answer and renames instead. */
export async function link(from: string): Promise<void> {
  result('!ENOTSUP', 'link', from);
}

export async function mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
  if (!options?.recursive) return change('mkdir', path, (p) => p.mkdir(path));
  const parts = path.split('/').filter(Boolean);
  for (let i = 1; i <= parts.length; i++) {
    const folder = '/' + parts.slice(0, i).join('/');
    const there = await lstat(folder).catch(() => null);
    if (!there) {
      try { change('mkdir', folder, (p) => p.mkdir(folder)); }
      // Someone else in the page made it since the question.
      catch (error) { if ((error as { code?: string }).code !== 'EEXIST') throw error; }
    }
    else if (!there.isDirectory()) result('!ENOTDIR', 'mkdir', folder);
  }
}
export async function mkdtemp(prefix: string): Promise<string> {
  const path = prefix + crypto.randomUUID();
  await mkdir(path);
  return path;
}

export async function readdir(path: string): Promise<string[]>;
export async function readdir(path: string, options: { withFileTypes: true }): Promise<({ name: string } & ReturnType<typeof kinds>)[]>;
export async function readdir(path: string, options?: { withFileTypes: true }) {
  const entries = result(remember('list', path, () => phone().list(path)), 'scandir', path).split('/').slice(0, -1);
  return entries.map((entry) => (options ? { name: entry.slice(1), ...kinds(entry[0]) } : entry.slice(1)));
}

export async function rmdir(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory()) result('!ENOTDIR', 'rmdir', path);
  change('rmdir', path, (p) => p.remove(path));
}
export async function rm(path: string, options: { recursive?: boolean; force?: boolean } = {}): Promise<void> {
  try {
    if ((await lstat(path)).isDirectory()) {
      if (!options.recursive) result('!EISDIR', 'rm', path);
      for (const name of await readdir(path)) await rm(join(path, name), options);
    }
    change('rm', path, (p) => p.remove(path));
  } catch (error) {
    if (!options.force || (error as { code?: string }).code !== 'ENOENT') throw error;
  }
}
