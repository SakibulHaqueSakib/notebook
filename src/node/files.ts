import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sharedPdf } from '../core/draftPdf.ts';
import { matchesPdf } from '../core/syncPlan.ts';
import type { HistoryReason, Result, Version } from '../shared/types';

export interface FileContext {
  root: string;
  deskId: string;
  /** Why history keeps what this context overwrites or removes; omit for the user's own change or removal. */
  why?: HistoryReason;
  /**
   * A folder outside the desk (a draft's LaTeX folder): the old bytes are kept for undo, but not
   * listed in history, whose paths are all inside the desk.
   */
  unlisted?: boolean;
  /** Told of each file written or removed, with its bytes before and after; `null`: not there. */
  wrote?: (path: string, before: Buffer | null, after: Buffer | null) => void;
}
/** One line of `history.jsonl`, beside the content in `history/<version>`. */
export interface HistoryEntry {
  id: string;
  at: string;
  why: HistoryReason;
  path: string;
  version: Version;
}
const DAY = 86_400_000;
export const HISTORY_DAYS = 90;
export const HISTORY_BYTES = 500 * 1024 * 1024;

export function stateDir(): string {
  return process.env.NOTEBOOK_STATE || (platform() === 'win32'
    ? path.join(process.env.LOCALAPPDATA || homedir(), 'Notebook')
    : platform() === 'darwin'
      ? path.join(homedir(), 'Library', 'Application Support', 'Notebook')
      : path.join(process.env.XDG_STATE_HOME || path.join(homedir(), '.local', 'state'), 'notebook'));
}
export function deskStateDir(deskId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(deskId)) throw new Error('Invalid desk id');
  return path.join(stateDir(), 'desks', deskId);
}
export function hashBytes(bytes: Buffer): Version {
  return createHash('sha256').update(bytes).digest('hex');
}
export function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}
/** True when `root` holds nothing but the file Finder drops into folders, which is then cleared away. */
export async function emptyFolder(root: string): Promise<boolean> {
  if ((await fs.readdir(root)).some(name => name !== '.DS_Store')) return false;
  await fs.rm(path.join(root, '.DS_Store'), { force: true });
  return true;
}
const normPath = (p: string) => process.platform === 'win32' ? p.toLowerCase() : p;
/** `child` is `parent` or below it. */
export function inside(child: string, parent: string): boolean {
  const a = normPath(child), b = normPath(parent);
  return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
}
export function validateRelative(rel: string): void {
  if (rel.split('/').some(part => !part || part === '.' || part === '..' ||
      /[<>:"\\|?*]/.test(part) || [...part].some(char => char.charCodeAt(0) < 32) || /[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error('Invalid file name: ' + rel);
  }
}
export async function safePath(root: string, rel: string): Promise<string> {
  validateRelative(rel);
  let current = path.resolve(root);
  const rootStat = await fs.lstat(current);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Invalid desk folder');
  const parts = rel.split('/');
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || !(stat.isDirectory() || stat.isFile()) ||
        (index < parts.length - 1 && !stat.isDirectory())) throw new Error('Unsafe path: ' + rel);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  return current;
}
export const fileHint = (stat: { size: number; mtimeMs: number }) => stat.size + ':' + stat.mtimeMs;
export async function readBytes(root: string, rel: string, observedHint?: (hint: string) => void): Promise<{ bytes: Buffer; version: Version } | null> {
  const file = await safePath(root, rel);
  try {
    const handle = await fs.open(file, constants.O_RDONLY | (platform() === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error('Not a file: ' + rel);
      const bytes = await handle.readFile();
      observedHint?.(fileHint(stat));
      return { bytes, version: hashBytes(bytes) };
    } finally { await handle.close(); }
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}
/** Hash large files without reading them all into memory. */
export async function readVersion(root: string, rel: string): Promise<Version | null> {
  const file = await safePath(root, rel);
  try {
    const handle = await fs.open(file, constants.O_RDONLY | (platform() === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error('Not a file: ' + rel);
      // A phone's own (src/android/fs.ts).
      const { sha256 } = handle as { sha256?: () => Promise<Version> };
      if (sha256) return await sha256();
      const hash = createHash('sha256');
      const chunk = Buffer.allocUnsafe(Math.min(Math.max(stat.size, 1), 1024 * 1024));
      for (let at = 0; ;) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, at);
        if (!bytesRead) return hash.digest('hex');
        hash.update(chunk.subarray(0, bytesRead));
        at += bytesRead;
      }
    } finally { await handle.close(); }
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** Publish an already flushed upload in its own folder. Call inside withLock. */
export async function publishStagedFile(ctx: FileContext, rel: string, staging: string, version: Version): Promise<void> {
  const file = await safePath(ctx.root, rel);
  const temp = await safePath(ctx.root, staging);
  try { await fs.link(temp, file); }
  catch (error) {
    if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    const free = async () => await safePath(ctx.root, rel) === file && await readVersion(ctx.root, rel) === null;
    if (!await free()) throw new Error('File already exists.');
    await rename(temp, file, free);
  }
  if (await readVersion(ctx.root, rel) !== version) throw new Error('The saved file changed. Try again.');
}

class FileChanged extends Error {}
/** Our bytes were published, but the name holds something else now. Whatever it is stays where it is. */
class Overtaken extends FileChanged {
  constructor(file: string) { super('Published file differs: ' + path.basename(file)); }
}
/** Write a uniquely named staging file once. Its caller publishes and verifies it. */
export async function writeStagingFile(file: string, bytes: Buffer): Promise<void> {
  let handle;
  try { handle = await fs.open(file, 'wx'); }
  catch (error) {
    if (!isMissing(error)) throw error;
    await fs.mkdir(path.dirname(file), { recursive: true });
    handle = await fs.open(file, 'wx');
  }
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
}
/** A file name for a title, on every system. */
export const safeName = (value: string) => [...value.normalize('NFC')].map(c => c.charCodeAt(0) < 32 ? ' ' : c).join('').replace(/[<>:"/\\|?*]/g, ' ').trim().slice(0, 100).replace(/[. ]+$/, '').replace(/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?=\.|$)/i, '$&_') || 'Note';
/** Windows refuses to replace or move a file that another program has open, often only for a moment. */
function isHeld(error: unknown): boolean {
  return platform() === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code || '');
}
/** Rename, trying again for some seconds while the file is held. `guard` must still hold before each new try. */
export async function rename(from: string, to: string, guard?: () => Promise<boolean>): Promise<void> {
  for (let wait = 25; ; wait *= 2) {
    try { return await fs.rename(from, to); }
    catch (error) {
      if (!isHeld(error) || wait > 1600) throw error;
      await delay(wait);
      if (guard && !await guard()) throw new FileChanged();
    }
  }
}
export async function atomicWrite(file: string, bytes: Buffer, guard?: () => Promise<boolean>, createOnly = false,
  temp = path.join(path.dirname(file), '.notebook-tmp-' + randomUUID()), mode = 0o666): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    // `mode` holds from the first byte: a file that is private is never there for others.
    const handle = await fs.open(temp, 'wx', mode);
    try { await handle.writeFile(bytes); await handle.sync(); }
    finally { await handle.close(); }
    if (guard && !await guard()) throw new FileChanged();
    if (createOnly) await publishTemp(temp, file, bytes, guard);
    else {
      try { await rename(temp, file, guard); }
      catch (error) { if (typeof await publishedHint(file, bytes) !== 'string') throw error; }
      if (typeof await publishedHint(file, bytes) !== 'string') throw new Overtaken(file);
    }
  } finally { await fs.rm(temp, { force: true }); }
}
// undefined means the name is free; null means it holds different bytes.
async function publishedHint(file: string, bytes: Buffer): Promise<string | null | undefined> {
  let hint: string | undefined;
  const found = await readBytes(path.dirname(file), path.basename(file), value => { hint = value; });
  return found ? found.version === hashBytes(bytes) ? hint : null : undefined;
}
/** A failed creation can leave its first part behind. Only that is removed: every word of it is in `bytes`. */
async function dropPartial(file: string, bytes: Buffer): Promise<void> {
  const found = (await readBytes(path.dirname(file), path.basename(file)))?.bytes;
  if (found && found.length < bytes.length && bytes.subarray(0, found.length).equals(found)) await fs.rm(file, { force: true });
}
/** Create `file`, and verify the actual result even if the mount reports an error after publication. */
export async function publishTemp(temp: string, file: string, bytes: Buffer, guard?: () => Promise<boolean>): Promise<string> {
  try { await fs.link(temp, file); }
  catch (error) {
    const found = await publishedHint(file, bytes);
    if (typeof found === 'string') return found;
    const code = (error as NodeJS.ErrnoException).code || '';
    if (code === 'EEXIST') throw new FileChanged();
    if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'].includes(code)) {
      await dropPartial(file, bytes);
      throw error;
    }
    if (found === null) throw new FileChanged();
    try { await rename(temp, file, guard); }
    catch (error) {
      const found = await publishedHint(file, bytes);
      if (typeof found === 'string') return found;
      await dropPartial(file, bytes);
      throw error;
    }
  }
  const found = await publishedHint(file, bytes);
  if (typeof found !== 'string') throw new Overtaken(file);
  return found;
}

// Windows gives a start time only through PowerShell, a second for every save. There the owner of a
// lock holds a named pipe instead: it goes with the process, so a reused pid cannot pass for it.
const pipeName = (token: string) => '\\\\.\\pipe\\notebook-lock-' + token;
let ownPipe: Promise<string> | undefined;
function holdPipe(): Promise<string> {
  return ownPipe ??= new Promise((resolve, reject) => {
    const token = randomBytes(12).toString('hex');
    const server = createServer(socket => socket.destroy()).on('error', reject);
    server.listen(pipeName(token), () => { server.unref(); resolve(token); });
  });
}
function pipeHeld(token: string): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(pipeName(token), () => { socket.destroy(); resolve(true); });
    // Anything but "no such pipe" (busy, not allowed) means somebody holds it.
    socket.on('error', (error: NodeJS.ErrnoException) => resolve(error.code !== 'ENOENT'));
  });
}
async function processStart(pid: number): Promise<string> {
  // The phone's app is one process, with a new number at every start (src/android/globals.ts).
  if (platform() === 'android') return 'app';
  if (platform() === 'linux') {
    const [stat, boot] = await Promise.all([
      fs.readFile('/proc/' + pid + '/stat', 'utf8'),
      fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
    ]);
    return hashBytes(Buffer.from(boot + stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])).slice(0, 24);
  }
  // `ps` writes the time in the caller's zone and language. Both are fixed here, or two processes
  // that were started differently disagree and one takes the other's lock.
  const { stdout } = await promisify(execFile)('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { env: { LC_ALL: 'C', TZ: 'UTC0' } });
  if (!stdout.trim()) throw new Error('Process start time is unavailable');
  return hashBytes(Buffer.from(stdout.trim())).slice(0, 24);
}
async function alive(pid: number, start: string): Promise<boolean> {
  if (platform() === 'win32') return pipeHeld(start);
  try {
    process.kill(pid, 0);
    return await processStart(pid) === start;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== 'ESRCH' && code !== 'ENOENT';
  }
}
export async function withLock<T>(deskId: string, fn: () => Promise<T>): Promise<T> {
  const dir = deskStateDir(deskId);
  await fs.mkdir(dir, { recursive: true });
  const lock = path.join(dir, 'lock');
  const owner = process.pid + '-' + await (platform() === 'win32' ? holdPipe() : processStart(process.pid)) + '-' + randomUUID();
  const candidate = path.join(dir, owner);
  await fs.mkdir(candidate);
  await fs.writeFile(path.join(candidate, owner), '');
  try {
    for (;;) {
      try { await fs.rename(candidate, lock); break; }
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
        const owners = await fs.readdir(lock).catch(error => {
          if (isMissing(error)) return [];
          throw error;
        });
        for (const name of owners) {
          const [pid, start] = name.split('-');
          if (pid && start && !await alive(Number(pid), start)) {
            await fs.rm(path.join(lock, name), { force: true });
          }
        }
        // A crashed owner may leave an empty lock directory. Removing an empty
        // directory cannot remove a new owner's non-empty lock.
        await fs.rmdir(lock).catch(error => {
          if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
        });
        await delay(30);
      }
    }
    try { return await fn(); }
    finally {
      await fs.rename(lock, candidate);
    }
  } finally { await fs.rm(candidate, { recursive: true, force: true }); }
}
export async function readHistory(ctx: FileContext, version: Version): Promise<Buffer | null> {
  if (!/^[a-f0-9]{64}$/.test(version)) throw new Error('Invalid version');
  return fs.readFile(path.join(deskStateDir(ctx.deskId), 'history', version)).catch(error => {
    if (isMissing(error)) return null;
    throw error;
  });
}
const historyLog = (deskId: string) => path.join(deskStateDir(deskId), 'history.jsonl');
/** Oldest first. A line cut off by a crash is skipped. */
export async function historyEntries(ctx: FileContext): Promise<HistoryEntry[]> {
  const text = await fs.readFile(historyLog(ctx.deskId), 'utf8').catch(error => {
    if (isMissing(error)) return '';
    throw error;
  });
  return text.split('\n').flatMap(line => {
    try { return line ? [JSON.parse(line) as HistoryEntry] : []; } catch { return []; }
  });
}
/**
 * Drop what is older than 90 days, then the oldest until under the size limit. Removed versions, and the newest
 * version of a file that is gone from the desk, stay for the whole 90 days, whatever the size. Call inside withLock.
 */
export async function pruneHistory(ctx: FileContext, limit = HISTORY_BYTES, now = Date.now()): Promise<void> {
  const dir = path.join(deskStateDir(ctx.deskId), 'history');
  const names = await fs.readdir(dir).catch(error => {
    if (isMissing(error)) return [];
    throw error;
  });
  const all = await historyEntries(ctx);
  let entries = all.filter(e => now - Date.parse(e.at) < HISTORY_DAYS * DAY);
  const newest = new Map(entries.map(e => [e.path, e.version]));
  const held = new Set<Version>();
  for (const [rel, version] of newest) {
    if (!await readBytes(ctx.root, rel).catch(() => null)) held.add(version);
  }
  // What the user removed stays even when a later file took its name.
  for (const e of entries) if (e.why === 'removed') held.add(e.version);
  const used = new Map(entries.map(e => [e.version, Date.parse(e.at)]));
  const files: { version: string; size: number; at: number }[] = [];
  for (const version of names.filter(name => /^[a-f0-9]{64}$/.test(name))) {
    const stat = await fs.stat(path.join(dir, version));
    const at = used.get(version);
    // Copies without a log line (sync safety copies, older installs) age by file time.
    if (at === undefined && now - stat.mtimeMs >= HISTORY_DAYS * DAY) await fs.rm(path.join(dir, version), { force: true });
    else files.push({ version, size: stat.size, at: at ?? stat.mtimeMs });
  }
  let total = files.reduce((sum, file) => sum + file.size, 0);
  for (const file of files.sort((a, b) => a.at - b.at)) {
    if (total <= limit) break;
    if (held.has(file.version)) continue;
    await fs.rm(path.join(dir, file.version), { force: true });
    total -= file.size;
    entries = entries.filter(e => e.version !== file.version);
  }
  if (entries.length !== all.length) {
    await atomicWrite(historyLog(ctx.deskId), Buffer.from(entries.map(e => JSON.stringify(e) + '\n').join('')));
  }
}
/** Bytes that history can still take without dropping older versions. */
export async function historyRoom(ctx: FileContext): Promise<number> {
  const dir = path.join(deskStateDir(ctx.deskId), 'history');
  const names = await fs.readdir(dir).catch(error => {
    if (isMissing(error)) return [];
    throw error;
  });
  const sizes = await Promise.all(names.map(async name => (await fs.stat(path.join(dir, name)).catch(() => null))?.size ?? 0));
  return HISTORY_BYTES - sizes.reduce((sum, size) => sum + size, 0);
}
const pruned = new Map<string, number>();
/** Keep the old bytes. With `why`, also list them in "Older versions". */
async function preserve(ctx: FileContext, rel: string, old: { bytes: Buffer; version: Version }, why?: HistoryReason): Promise<void> {
  await atomicWrite(path.join(deskStateDir(ctx.deskId), 'history', old.version), old.bytes);
  if (!why || ctx.unlisted) return;
  const entry: HistoryEntry = { id: randomUUID(), at: new Date().toISOString(), why, path: rel, version: old.version };
  // The leading newline ends any line a crash cut off.
  await fs.appendFile(historyLog(ctx.deskId), '\n' + JSON.stringify(entry) + '\n');
  // Once a day is plenty; failing to tidy must never stop a save.
  if (Date.now() - (pruned.get(ctx.deskId) ?? 0) > DAY) {
    pruned.set(ctx.deskId, Date.now());
    await pruneHistory(ctx).catch(() => undefined);
  }
}
function changed(): Result<never> {
  return { ok: false, problem: { code: 'changed', message: 'File changed. Reload and try again.' } };
}
function failed(error: unknown): Result<never> {
  const message = isHeld(error) ? 'Another program has this file open. Close it there and try again.'
    : error instanceof Error ? error.message : 'File write failed';
  return { ok: false, problem: { code: 'storage', message } };
}
export async function replaceFile(ctx: FileContext, rel: string, bytes: Buffer, expected: Version | null): Promise<Result<Version>> {
  try {
    const file = await safePath(ctx.root, rel);
    const old = await readBytes(ctx.root, rel);
    if ((old?.version ?? null) !== expected) return changed();
    const identity = old ? await fs.lstat(file) : null;
    if (old) await preserve(ctx, rel, old, old.version === hashBytes(bytes) ? undefined : ctx.why ?? 'changed');
    await atomicWrite(file, bytes, async () => {
      await safePath(ctx.root, rel);
      if ((await readBytes(ctx.root, rel))?.version !== old?.version) return false;
      if (!identity) return true;
      const current = await fs.lstat(file);
      // An outside editor can still change the file in the instant before rename.
      return identity.dev === current.dev && identity.ino === current.ino && identity.ctimeMs === current.ctimeMs && identity.mtimeMs === current.mtimeMs;
    }, !old);
    if (!ctx.unlisted) ctx.wrote?.(rel, old?.bytes ?? null, bytes);
    return { ok: true, value: hashBytes(bytes) };
  } catch (error) {
    if (error instanceof Overtaken) {
      // Someone wrote this name just after us. Theirs stays on the desk; keep both in history too.
      try {
        const why = ctx.why ?? 'changed';
        await preserve(ctx, rel, { bytes, version: hashBytes(bytes) }, why);
        const live = await readBytes(ctx.root, rel);
        if (live) await preserve(ctx, rel, live, why);
      } catch (cause) { return failed(cause); }
    }
    return error instanceof FileChanged ? changed() : failed(error);
  }
}
/** Remove a shared PDF of a draft: nothing for Older versions. Refuses any other file. */
export async function dropGenerated(ctx: FileContext, rel: string, expected?: Version): Promise<Result> {
  if (!sharedPdf(rel)) throw new Error('Not a shared PDF.');
  const version = expected ?? await readVersion(ctx.root, rel);
  if (!version) return { ok: true, value: null };
  if (!matchesPdf(rel, version)) throw new Error('Shared PDF changed.');
  return removeChecked(ctx, rel, version, true);
}

export function removeFile(ctx: FileContext, rel: string, expected: Version): Promise<Result> {
  return removeChecked(ctx, rel, expected, false);
}

async function removeChecked(ctx: FileContext, rel: string, expected: Version, generated: boolean): Promise<Result> {
  try {
    const old = generated ? null : await readBytes(ctx.root, rel);
    if (generated) {
      const current = await readVersion(ctx.root, rel);
      if (!current) return { ok: true, value: null };
      if (current !== expected) return changed();
    } else {
      if (!old || old.version !== expected) return changed();
      await preserve(ctx, rel, old, ctx.why ?? 'removed');
    }
    const file = await safePath(ctx.root, rel);
    const staged = path.join(path.dirname(file), '.notebook-tmp-remove-' + expected + '-' + randomUUID());
    try { await rename(file, staged); }
    catch (error) {
      if (generated && isMissing(error)) return { ok: true, value: null };
      throw error;
    }
    // Only an outside edit needs its bytes back for history and recovery.
    if (await readVersion(path.dirname(staged), path.basename(staged)) !== expected) {
      const moved = await readBytes(path.dirname(staged), path.basename(staged));
      if (!moved) throw new Error('Removed file is missing');
      await preserve(ctx, rel, moved, ctx.why ?? 'changed');
      if (!await readBytes(ctx.root, rel)) await atomicWrite(file, moved.bytes, async () => !await readBytes(ctx.root, rel), true);
      await fs.rm(staged);
      return changed();
    }
    await fs.rm(staged);
    if (old && !ctx.unlisted) ctx.wrote?.(rel, old.bytes, null);
    return { ok: true, value: null };
  } catch (error) { return error instanceof FileChanged ? changed() : failed(error); }
}
