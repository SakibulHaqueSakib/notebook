/** Fetches a private calendar link. The link is a secret: no error from here holds it. Not in the phone app. */
import { Worker } from 'node:worker_threads';
import type { IcsContent } from '../core/ics';
import type { LinkedCalendar } from '../shared/types';

export interface LinkLimits {
  /** For tests only: `http://127.0.0.1` too. */
  http?: boolean;
  bytes?: number;
  /** For the whole download, and for reading the text. */
  ms?: number;
  workerMs?: number;
}
export type LinkTrouble = 'offline' | 'gone' | 'status' | 'large' | 'page' | 'unsafe' | 'bad';
export class LinkError extends Error {
  constructor(readonly trouble: LinkTrouble, readonly status?: number) { super(trouble); }
}

const GOOGLE_HINT = 'Copy the "Secret address in iCal format" from the calendar’s settings.';
const OUTLOOK_HINT = 'Copy the ICS link, not the HTML link.';
export const pageHint = (from: LinkedCalendar['from']): string => from === 'google' ? GOOGLE_HINT : from === 'outlook' ? OUTLOOK_HINT : 'Copy the calendar’s private link.';

const allowed = (url: URL, http?: boolean) => url.protocol === 'https:' || !!http && url.protocol === 'http:' && url.hostname === '127.0.0.1';

/**
 * What of a link must not come back from the server into the desk, in small letters: the link, and its long
 * parts with a digit in them, which are the secret ones. A part with `@` is an address, not a secret.
 */
export function secretParts(url: URL): string[] {
  const read = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };
  const path = url.pathname + url.search;
  const parts = [...url.pathname.split('/'), ...url.searchParams.values()].map(read).filter((part) => !part.includes('@'))
    .flatMap((part) => [part, ...part.split(/[-_.]/)]).filter((part) => part.length >= 16 && /\d/.test(part));
  const whole = path.length > 1 ? [url.host + path] : [];
  return [...whole, ...(path.length >= 16 ? [path, read(path)] : []), ...parts].map((part) => part.toLowerCase());
}

export function parseLink(raw: string, http?: boolean): { url: URL; from: LinkedCalendar['from']; personal: boolean; problem?: undefined } | { problem: string } {
  let url: URL;
  try { url = new URL(raw.trim().replace(/^webcal:\/\//i, 'https://')); }
  catch { return { problem: 'That is not a link. Copy the private link of the calendar.' }; }
  if (!allowed(url, http)) return { problem: 'The link has to begin with https:// or webcal://.' };
  const from = url.hostname === 'calendar.google.com' ? 'google' : /^outlook\.(live|office|office365)\.com$/.test(url.hostname) ? 'outlook' : 'other';
  // The calendar's page in the browser, not its private link.
  if (from === 'google' && !url.pathname.includes('/ical/')) return { problem: GOOGLE_HINT };
  if (from === 'outlook' && !url.pathname.toLowerCase().endsWith('.ics')) return { problem: OUTLOOK_HINT };
  return { url, from, personal: url.hostname === 'outlook.live.com' };
}

/** The file at the link, and every address that was asked: a server may send any of them back. */
async function download(start: URL, { http, bytes = 20 * 1024 * 1024, ms = 30_000 }: LinkLimits): Promise<{ file: Uint8Array; asked: URL[] }> {
  const signal = AbortSignal.timeout(ms);
  const asked = [start];
  let url = start;
  for (let hops = 0; ; hops++) {
    const answer = await fetch(url, { redirect: 'manual', signal, headers: { accept: 'text/calendar' } });
    if ([301, 302, 303, 307, 308].includes(answer.status)) {
      await answer.body?.cancel();
      const to = new URL(answer.headers.get('location') ?? '', url);
      if (hops >= 5 || !allowed(to, http)) throw new LinkError('unsafe');
      asked.push(url = to);
      continue;
    }
    if (!answer.ok) {
      await answer.body?.cancel();
      throw new LinkError([401, 403, 404, 410].includes(answer.status) ? 'gone' : 'status', answer.status);
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of answer.body ?? []) {
      // Leaving the loop ends the download.
      if ((size += part.length) > bytes) throw new LinkError('large');
      parts.push(part);
    }
    const file = Buffer.concat(parts);
    if (/^\uFEFF?\s*</.test(file.toString('utf8', 0, 200))) throw new LinkError('page');
    return { file, asked };
  }
}

/** A repeating event that never ends is left with its first date, and the rest is read again. */
async function inWorker(worker: string, file: Uint8Array, secrets: string[], now: Date, ms: number): Promise<IcsContent> {
  const skip: number[] = [];
  for (;;) {
    const read = await new Promise<IcsContent | number | undefined>((done) => {
      // A file that would take more than this ends the worker, not the app.
      const thread = new Worker(worker, { workerData: { bytes: file, now: now.getTime(), skip, secrets }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
      let series: number | undefined;
      const end = (value: IcsContent | number | undefined) => { clearTimeout(timer); void thread.terminate(); done(value); };
      const timer = setTimeout(() => end(series), ms);
      thread.on('message', (message: { series?: number; content?: IcsContent }) => {
        if (message.content) end(message.content);
        else series = message.series;
      });
      thread.on('error', () => end(undefined));
      thread.on('exit', () => end(undefined));
    });
    if (typeof read === 'object') return read;
    if (read === undefined || skip.includes(read) || skip.length >= 3) throw new LinkError('bad');
    skip.push(read);
  }
}

export async function readLink(url: URL, worker: string, limits: LinkLimits = {}): Promise<IcsContent> {
  try {
    const { file, asked } = await download(url, limits);
    return await inWorker(worker, file, asked.flatMap(secretParts), new Date(), limits.workerMs ?? 20_000);
  } catch (error) {
    // Whatever else `fetch` says may name the link.
    throw error instanceof LinkError ? error : new LinkError('offline');
  }
}
