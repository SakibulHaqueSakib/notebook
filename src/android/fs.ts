/**
 * `node:fs` and `node:fs/promises` on the phone: only what src/node uses, over the calls in
 * native.ts. `/` is the app's own folder. When src/node needs another function, the Android build
 * stops and names it; add it here.
 */
import { PhoneBuffer } from './buffer';
import { phone, result, type Phone } from './native';
import { dirname, join } from './path';

type Data = string | Uint8Array;
const content = (data: Data) => (typeof data === 'string' ? PhoneBuffer.from(data) : new PhoneBuffer(data.buffer as ArrayBuffer, data.byteOffset, data.length)).toString('latin1');
const kinds = (kind: string | undefined) => ({
  isFile: () => kind === 'f',
  isDirectory: () => kind === 'd',
  isSymbolicLink: () => kind === 'l',
});

/**
 * What was read stays in memory until this file changes it: nothing else can write in the app's
 * folder, and the service reads the whole desk many times for one screen.
 * ponytail: never emptied, so a desk's text stays in memory; large files (pictures) are left out.
 */
export const known = new Map<string, unknown>();
const KEEP = 512 * 1024;
function remember<T>(call: string, path: string, read: () => T, keep: (value: T) => boolean = () => true): T {
  const key = `${call}:${path}`;
  if (known.has(key)) return known.get(key) as T;
  const value = read();
  if (keep(value)) known.set(key, value);
  return value;
}
/** `path` is about to change, and with it the folder it is in and all that is under it. */
function forget(path: string): void {
  for (const at of [path, dirname(path)]) for (const call of ['stat', 'list', 'read']) known.delete(`${call}:${at}`);
  for (const key of known.keys()) if (key.includes(`:${path}/`)) known.delete(key);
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

export async function readFile(path: string): Promise<PhoneBuffer>;
export async function readFile(path: string, encoding: 'utf8'): Promise<string>;
export async function readFile(path: string, encoding?: 'utf8'): Promise<PhoneBuffer | string> {
  const bytes = remember('read', path, () => PhoneBuffer.fromLatin1(result(phone().read(path), 'open', path)), (b) => b.length <= KEEP);
  return encoding ? bytes.toString(encoding) : bytes;
}
export async function writeFile(path: string, data: Data): Promise<void> {
  change('open', path, (p) => p.write(path, content(data), 'w'));
}
export async function appendFile(path: string, data: Data): Promise<void> {
  change('open', path, (p) => p.write(path, content(data), 'a'));
}
/** Reading (no flags), or `wx`: a new file, filled and flushed through the handle. */
export async function open(path: string, flags: number | 'wx') {
  const bytes = flags === 'wx' ? PhoneBuffer.alloc(0) : await readFile(path);
  if (flags === 'wx') change('open', path, (p) => p.write(path, '', 'x'));
  return {
    stat: () => lstat(path),
    readFile: async () => bytes,
    writeFile: (data: Data) => appendFile(path, data),
    sync: async () => void result(phone().sync(path), 'fsync', path),
    close: async () => { /* The phone keeps no file open between calls. */ },
  };
}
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
    if (!there) change('mkdir', folder, (p) => p.mkdir(folder));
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
