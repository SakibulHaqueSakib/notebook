/** Fetch a file from the internet that the user asked for, and only take it if it is exactly the one we know. */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { platform } from 'node:os';
import path from 'node:path';
import { findProgram, runProgram } from './latex';

/** `disk`: bytes it needs in the end. */
export interface Download { url: string; sha256: string; bytes: number; disk: number }

/** The one for this system and processor; none if its makers have none. */
export const downloadFor = (all: Partial<Record<string, Download>>, system: string = platform(), processor: string = process.arch) => all[system + '-' + processor];

/** Said to the user as it is. */
export class Plain extends Error {}
export const CANCELLED = 'Cancelled. Nothing was installed.';

/** What went wrong, for people. */
export function plainReason(error: unknown): string {
  if (error instanceof Plain) return error.message;
  if (!error || typeof error !== 'object') return String(error);
  const { code, cause, message } = error as NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException };
  if (code === 'ENOSPC') return 'The disk is full. Make room and try again.';
  if (['EPERM', 'EACCES', 'EBUSY', 'ETXTBSY', 'ENOTEMPTY'].includes(code ?? '')) return 'Another program, often the virus scanner, holds a file. Wait a minute and try again.';
  if (cause || /fetch failed|terminated/.test(message ?? '') || /^(ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|UND_ERR_)/.test(code ?? '')) {
    return 'The download did not work. Check the internet connection and try again.';
  }
  return message || (error instanceof Error ? error.name : 'Something went wrong.');
}

/** Before anything is fetched. `folder` has to be there. */
export async function checkRoom(folder: string, need: number): Promise<void> {
  const { bavail, bsize } = await fs.statfs(folder);
  const free = bavail * bsize;
  if (free >= need) return;
  const size = (bytes: number, up: boolean) => bytes < 1e9
    ? (up ? Math.ceil(bytes / 1e6) : Math.floor(bytes / 1e6)) + ' MB'
    : ((up ? Math.ceil(bytes / 1e8) : Math.floor(bytes / 1e8)) / 10).toFixed(1) + ' GB';
  let needText = size(need, true);
  const freeText = size(free, false);
  if (needText === freeText) needText = (Math.ceil(need / 1e6)) + ' MB';
  throw new Plain(`There is not enough room on the disk: ${needText} is needed, ${freeText} is free.`);
}

const STALLED = 60_000;
/** Into a new `file`. The hash is checked before the file may be used for anything. */
export async function download({ url, sha256, bytes }: Download, file: string, signal: AbortSignal, onProgress: (text: string) => void): Promise<void> {
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(), STALLED);
  const mb = (n: number) => Math.round(n / 1e6);
  onProgress(`Downloading: 0 of ${mb(bytes)} MB`);
  try {
    const answer = await fetch(url, { signal: AbortSignal.any([signal, stalled.signal]) });
    if (!answer.ok || !answer.body) throw new Plain(`The download is not to be had now (${answer.status}). Try again later.`);
    const hash = createHash('sha256');
    const handle = await fs.open(file, 'w', 0o700);
    try {
      let got = 0;
      for await (const chunk of answer.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(timer);
        timer = setTimeout(() => stalled.abort(), STALLED);
        got += chunk.length;
        if (got > bytes) {
          void answer.body.cancel().catch(() => undefined);
          break;
        }
        hash.update(chunk);
        await handle.writeFile(chunk);
        onProgress(`Downloading: ${mb(got)} of ${mb(bytes)} MB`);
      }
    } finally { await handle.close(); }
    if (hash.digest('hex') !== sha256) throw new Plain('The download was damaged, or is not the file we know. It was not opened. Try again.');
  } catch (error) {
    await fs.rm(file, { force: true, maxRetries: 5 }).catch(() => undefined);
    if (signal.aborted) throw new Plain(CANCELLED);
    if (stalled.signal.aborted) throw new Plain('The download stopped halfway. Check the internet connection and try again.');
    throw error;
  } finally { clearTimeout(timer); }
}

/** Unpack a .tar.xz, .tar.gz or, on Windows, a .zip. */
export async function unpack(file: string, into: string, signal: AbortSignal): Promise<void> {
  // On Windows the system's own: Git brings another that cannot read a .zip.
  const tar = platform() === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : await findProgram('tar', false);
  if (!tar) throw new Plain('The program tar is missing on this computer.');
  const { code, stopped, output } = await runProgram(tar, ['-xf', file, '-C', into], { cwd: into, env: process.env, timeout: 600_000, signal });
  if (stopped === 'cancelled') throw new Plain(CANCELLED);
  if (code !== 0) {
    if (/No space left on device|ENOSPC/i.test(output)) throw new Plain('The disk is full. Make room and try again.');
    throw new Plain('The download could not be unpacked. ' + output.trim().slice(-200));
  }
}
