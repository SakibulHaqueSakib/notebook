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

export function parseLink(raw: string, http?: boolean): { url: URL; from: LinkedCalendar['from']; problem?: undefined } | { problem: string } {
  let url: URL;
  try { url = new URL(raw.trim().replace(/^webcal:\/\//i, 'https://')); }
  catch { return { problem: 'That is not a link. Copy the private link of the calendar.' }; }
  if (!allowed(url, http)) return { problem: 'The link has to begin with https:// or webcal://.' };
  const from = url.hostname === 'calendar.google.com' ? 'google' : /^outlook\.(live|office|office365)\.com$/.test(url.hostname) ? 'outlook' : 'other';
  // The calendar's page in the browser, not its private link.
  if (from === 'google' && !url.pathname.includes('/ical/')) return { problem: GOOGLE_HINT };
  if (from === 'outlook' && !url.pathname.toLowerCase().endsWith('.ics')) return { problem: OUTLOOK_HINT };
  return { url, from };
}

async function download(start: URL, { http, bytes = 20 * 1024 * 1024, ms = 30_000 }: LinkLimits): Promise<string> {
  const signal = AbortSignal.timeout(ms);
  let url = start;
  for (let hops = 0; ; hops++) {
    const answer = await fetch(url, { redirect: 'manual', signal, headers: { accept: 'text/calendar' } });
    if ([301, 302, 303, 307, 308].includes(answer.status)) {
      await answer.body?.cancel();
      const to = new URL(answer.headers.get('location') ?? '', url);
      if (hops >= 5 || !allowed(to, http)) throw new LinkError('unsafe');
      url = to;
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
    const text = Buffer.concat(parts).toString('utf8');
    if (/^\uFEFF?\s*</.test(text)) throw new LinkError('page');
    return text;
  }
}

/** A repeating event that never ends is left with its first date, and the rest is read again. */
async function inWorker(worker: string, text: string, now: Date, ms: number): Promise<IcsContent> {
  const skip: number[] = [];
  for (;;) {
    const read = await new Promise<IcsContent | number | undefined>((done) => {
      const thread = new Worker(worker, { workerData: { text, now: now.getTime(), skip } });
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
    return await inWorker(worker, await download(url, limits), new Date(), limits.workerMs ?? 20_000);
  } catch (error) {
    // Whatever else `fetch` says may name the link.
    throw error instanceof LinkError ? error : new LinkError('offline');
  }
}
