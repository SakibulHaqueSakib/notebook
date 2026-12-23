import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Result, Version } from '../shared/types';

export interface FileContext {
  root: string;
  deskId: string;
}

export function stateDir(): string {
  return process.env.THESIS_DESK_STATE || (platform() === 'win32'
    ? path.join(process.env.LOCALAPPDATA || homedir(), 'Thesis Desk')
    : platform() === 'darwin'
      ? path.join(homedir(), 'Library', 'Application Support', 'Thesis Desk')
      : path.join(process.env.XDG_STATE_HOME || path.join(homedir(), '.local', 'state'), 'thesis-desk'));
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
export async function readBytes(root: string, rel: string): Promise<{ bytes: Buffer; version: Version } | null> {
  const file = await safePath(root, rel);
  try {
    const handle = await fs.open(file, constants.O_RDONLY | (platform() === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
    try {
      if (!(await handle.stat()).isFile()) throw new Error('Not a file: ' + rel);
      const bytes = await handle.readFile();
      return { bytes, version: hashBytes(bytes) };
    } finally { await handle.close(); }
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}
class FileChanged extends Error {}
export async function atomicWrite(file: string, bytes: Buffer, guard?: () => Promise<boolean>, createOnly = false): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), '.thesis-desk-tmp-' + randomUUID());
  try {
    const handle = await fs.open(temp, 'wx');
    try { await handle.writeFile(bytes); await handle.sync(); }
    finally { await handle.close(); }
    if (guard && !await guard()) throw new FileChanged();
    if (createOnly) {
      try { await fs.link(temp, file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new FileChanged();
        if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
        if (guard && !await guard()) throw new FileChanged();
        await fs.rename(temp, file);
      }
    } else await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}
async function processStart(pid: number): Promise<string> {
  if (platform() === 'linux') {
    const [stat, boot] = await Promise.all([
      fs.readFile('/proc/' + pid + '/stat', 'utf8'),
      fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
    ]);
    return hashBytes(Buffer.from(boot + stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])).slice(0, 24);
  }
  const run = promisify(execFile);
  const { stdout } = platform() === 'win32'
    ? await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id ' + pid + ').StartTime.ToFileTimeUtc()'])
    : await run('ps', ['-p', String(pid), '-o', 'lstart=']);
  if (!stdout.trim()) throw new Error('Process start time is unavailable');
  return hashBytes(Buffer.from(stdout.trim())).slice(0, 24);
}
async function alive(pid: number, start: string): Promise<boolean> {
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
  const owner = process.pid + '-' + await processStart(process.pid) + '-' + randomUUID();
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
async function preserve(ctx: FileContext, old: { bytes: Buffer; version: Version }): Promise<void> {
  await atomicWrite(path.join(deskStateDir(ctx.deskId), 'history', old.version), old.bytes);
}
function changed(): Result<never> {
  return { ok: false, problem: { code: 'changed', message: 'File changed. Reload and try again.' } };
}
function failed(error: unknown): Result<never> {
  return { ok: false, problem: { code: 'storage', message: error instanceof Error ? error.message : 'File write failed' } };
}
export async function replaceFile(ctx: FileContext, rel: string, bytes: Buffer, expected: Version | null): Promise<Result<Version>> {
  try {
    const old = await readBytes(ctx.root, rel);
    if ((old?.version ?? null) !== expected) return changed();
    if (old) await preserve(ctx, old);
    const file = await safePath(ctx.root, rel);
    await atomicWrite(file, bytes, async () => (await readBytes(ctx.root, rel))?.version === old?.version, !old);
    return { ok: true, value: hashBytes(bytes) };
  } catch (error) { return error instanceof FileChanged ? changed() : failed(error); }
}
export async function removeFile(ctx: FileContext, rel: string, expected: Version): Promise<Result> {
  try {
    const old = await readBytes(ctx.root, rel);
    if (!old || old.version !== expected) return changed();
    await preserve(ctx, old);
    const file = await safePath(ctx.root, rel);
    if ((await readBytes(ctx.root, rel))?.version !== expected) return changed();
    await fs.unlink(file);
    return { ok: true, value: null };
  } catch (error) { return failed(error); }
}
