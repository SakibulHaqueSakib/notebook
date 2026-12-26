/**
 * Calendars brought in by their private link. The link stays on the computer it was pasted on, in
 * `calendars.json` in the state folder; what was found there goes to `Calendar/<id>.json` in the desk.
 * On a phone there are only those files.
 */
import { randomUUID } from 'node:crypto';
import { readFile, readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { calendarIdOf, calendarPath, parseCalendarFile, type CalendarFile } from '../core/calendarFile';
import { holds, MAX_TEXT, windowOf, type IcsContent } from '../core/ics';
import type { LinkedCalendar, ProblemCode, Result } from '../shared/types';
import { LinkError, pageHint, parseLink, readLink, secretParts, type LinkLimits, type LinkTrouble } from './calendarLink';
import { atomicWrite, deskStateDir, hashBytes, isMissing, readBytes, safePath, withLock, type FileContext } from './files';
import type { TokenStorage } from './tokenStorage';
import { openWorkspace } from './workspace';

interface Kept extends Pick<LinkedCalendar, 'id' | 'name' | 'color' | 'from' | 'personal'> {
  /** `sealed`: encrypted, base64. `plain` where the system has no safe store. */
  link: { sealed: string } | { plain: string };
  /** Of the link, to know it again. */
  hash: string;
  /** The desk folder it was last written in: a copy of the desk, with the same desk id, does not use the link. */
  root: string;
  lastLook: string | null;
  problem: string | null;
  /** The file was in the desk: when it is gone, the calendar was removed on another device. */
  written: boolean;
  missingSince?: number;
}

const EVERY = 30 * 60_000;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (code: ProblemCode, message: string): Result<never> => ({ ok: false, problem: { code, message } });
const gone = () => fail('notFound', 'That calendar is no longer there.');
const there = () => fail('exists', 'That calendar is there already.');
const defaultName = (from: LinkedCalendar['from']) => from === 'google' ? 'Google calendar' : from === 'outlook' ? 'Outlook calendar' : 'Calendar';
const secretsOf = (url: string | null) => url === null ? [] : secretParts(new URL(url));
/** A name the user typed, or '' when it is a link: it would go into the desk. */
const typed = (name: string | undefined, secrets: string[]) => {
  const said = name?.trim().slice(0, MAX_TEXT) ?? '';
  return holds(said, secrets) || /(https?|webcal):\/\//i.test(said) ? '' : said;
};
const realOf = (folder: string) => realpath(folder).catch(() => folder);

const BEFORE = ' Showing what was read before.';
function problemOf(error: unknown): string {
  if (!(error instanceof LinkError)) return 'Could not save.' + BEFORE;
  const said: Record<LinkTrouble, string> = {
    offline: 'Offline.' + BEFORE,
    gone: 'This link no longer works. Paste a new one.',
    status: `The calendar did not answer (error ${error.status}).` + BEFORE,
    large: 'This calendar is larger than 20 MB.' + BEFORE,
    page: 'The link now gives a web page, not a calendar.' + BEFORE,
    unsafe: 'The link sends the app on to an address that is not safe.' + BEFORE,
    bad: 'This calendar could not be read.' + BEFORE,
  };
  return said[error.trouble];
}
function refusal(error: unknown, from: LinkedCalendar['from']): Result<never> {
  if (!(error instanceof LinkError)) return fail('storage', 'Could not add the calendar.');
  const said: Record<LinkTrouble, string> = {
    offline: 'The link did not answer. Check that you are online, then try again.',
    gone: 'This link does not work. Copy the private link again.',
    status: `The calendar did not answer (error ${error.status}). Try again later.`,
    large: 'This calendar is larger than 20 MB.',
    page: 'This is a web page, not a calendar. ' + pageHint(from),
    unsafe: 'This link sends the app on to an address that is not safe.',
    bad: 'This link does not give a calendar that can be read.',
  };
  return fail('invalid', said[error.trouble]);
}

const stateFile = (ctx: FileContext) => join(deskStateDir(ctx.deskId), 'calendars.json');
async function load(ctx: FileContext): Promise<Kept[]> {
  try { return (JSON.parse(await readFile(stateFile(ctx), 'utf8')) as { calendars: Kept[] }).calendars; }
  catch (error) { if (isMissing(error)) return []; throw error; }
}
async function save(ctx: FileContext, calendars: Kept[]): Promise<void> {
  await atomicWrite(stateFile(ctx), Buffer.from(JSON.stringify({ version: 1, calendars })), undefined, false, undefined, 0o600);
}
/** The links of this folder, out of `all`. A desk that was moved takes its links with it. */
async function ownOf(ctx: FileContext, all: Kept[]): Promise<Kept[]> {
  const own: Kept[] = [];
  for (const one of all) {
    if (one.root !== ctx.root) {
      // The folder it was written in is still this desk, and is not this one: the link stays with it.
      if (await realOf(one.root) !== await realOf(ctx.root) && await openWorkspace(one.root).then((desk) => desk.deskId === ctx.deskId, () => false)) continue;
      one.root = ctx.root;
    }
    own.push(one);
  }
  return own;
}
/** Under the desk lock, after sync confirmed the removal and saved the old version. */
export async function forgetCalendar(ctx: FileContext, id: string): Promise<void> {
  const all = await load(ctx), own = new Set(await ownOf(ctx, all));
  const kept = all.filter(one => one.id !== id || !own.has(one));
  if (kept.length !== all.length) await save(ctx, kept);
}

export function calendarService({ context, device, changed, secrets, worker, limits }: {
  context: () => Promise<FileContext | null>;
  device: () => Promise<string>;
  /** `wrote`: a file of the desk changed. */
  changed: (wrote: boolean) => void;
  secrets?: TokenStorage;
  worker: string;
  limits?: LinkLimits;
}) {
  // What follows with `ctx` is called inside `withLock(ctx.deskId)` when it writes.
  async function fileOf(ctx: FileContext, id: string): Promise<{ file: CalendarFile | null; raw: Buffer } | null> {
    const data = await readBytes(ctx.root, calendarPath(id));
    return data && { file: parseCalendarFile(calendarPath(id), data.bytes.toString('utf8')), raw: data.bytes };
  }
  async function files(ctx: FileContext): Promise<CalendarFile[]> {
    const names = await readdir(await safePath(ctx.root, 'Calendar')).catch((error) => { if (isMissing(error)) return []; throw error; });
    const read = await Promise.all(names.map(async (name) => {
      const id = calendarIdOf('Calendar/' + name);
      return id ? (await fileOf(ctx, id).catch(() => null))?.file : null;
    }));
    return read.filter((file): file is CalendarFile => !!file);
  }
  /** A missing file may be on its way. Keep the link but never write the file back during the gap. */
  async function prune(ctx: FileContext): Promise<{ all: Kept[]; own: Kept[] }> {
    let all = await load(ctx);
    const before = JSON.stringify(all);
    const own: Kept[] = [];
    for (const one of await ownOf(ctx, all)) {
      if (!one.written || await readBytes(ctx.root, calendarPath(one.id))) delete one.missingSince;
      else {
        const now = Date.now();
        if (one.missingSince === undefined || one.missingSince > now) one.missingSince = now;
        else if (now - one.missingSince >= 60_000) {
          all = all.filter(c => c !== one);
          continue;
        }
      }
      own.push(one);
    }
    if (JSON.stringify(all) !== before) await save(ctx, all);
    return { all, own };
  }

  async function listed(ctx: FileContext): Promise<LinkedCalendar[]> {
    const [inDesk, all, name] = await Promise.all([files(ctx), load(ctx), device()]);
    const kept = await ownOf(ctx, all);
    const list = inDesk.map(({ id, name, color, from, personal, device }): LinkedCalendar => {
      const own = kept.find((one) => one.id === id);
      return { id, name, color, from, ...(personal && { personal }), device, here: !!own, ...(own && { lastLook: own.lastLook, problem: own.problem }) };
    });
    for (const { id, name: title, color, from, personal, lastLook, problem, written } of kept) {
      if (!written && !list.some((one) => one.id === id)) list.push({ id, name: title, color, from, ...(personal && { personal }), device: name, here: true, lastLook, problem });
    }
    return list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async function seal(url: string): Promise<Kept['link']> {
    return secrets && await secrets.available() ? { sealed: (await secrets.encrypt(url)).toString('base64') } : { plain: url };
  }
  async function unseal(link: Kept['link']): Promise<string | null> {
    if ('plain' in link) return link.plain;
    try { return await secrets?.decrypt(Buffer.from(link.sealed, 'base64')) ?? null; }
    catch { return null; }
  }

  /**
   * What was found, into the desk. Name and colour are the file's: another device may have set them. `given`:
   * the name the user typed just now.
   */
  async function store(ctx: FileContext, one: Kept, content: IcsContent, url: string, given = ''): Promise<boolean> {
    const old = await fileOf(ctx, one.id);
    const secret = secretsOf(url);
    // Also a name set on a device that has no link to know it by.
    one.name = [given, old?.file?.name, one.name].find((name) => name && !holds(name, secret)) ?? content.name ?? defaultName(one.from);
    one.color = old?.file?.color ?? one.color;
    const file: CalendarFile = { version: 1, id: one.id, name: one.name, color: one.color, from: one.from, ...(one.personal && { personal: true }),
      device: await device(), ...windowOf(new Date()), events: content.events };
    const bytes = Buffer.from(JSON.stringify(file) + '\n');
    one.written = true;
    one.lastLook = new Date().toISOString();
    one.problem = content.unread ? 'One repeating event could not be read.' : null;
    if (old?.raw.equals(bytes)) return false;
    await atomicWrite(await safePath(ctx.root, calendarPath(one.id)), bytes);
    return true;
  }

  /** Inside the lock, when the desk is still the one that was open. */
  async function onDesk<T>(ctx: FileContext, run: () => Promise<T>): Promise<T | null> {
    return withLock(ctx.deskId, async () => (await context())?.root === ctx.root ? run() : null);
  }

  /** One run, of one desk: it stops when another one is opened. */
  async function look(ctx: FileContext): Promise<Result<LinkedCalendar[]>> {
    const open = async () => (await context())?.root === ctx.root;
    let wrote = false, any = false;
    try {
      const before = await load(ctx);
      any = before.length > 0;
      const found = any ? await onDesk(ctx, () => prune(ctx)) : null;
      wrote = !!found && found.all.length !== before.length;
      for (const { id, missingSince } of found?.own ?? []) {
        if (missingSince !== undefined) continue;
        if (!await open()) break;
        // It may have been removed while another one was read.
        const link = (await load(ctx)).find((c) => c.id === id)?.link;
        if (!link) continue;
        const url = await unseal(link);
        const parsed = url === null ? null : parseLink(url, limits?.http);
        let content: IcsContent | undefined, problem = '';
        if (!await open()) break;
        if (!parsed || parsed.problem !== undefined) problem = 'Paste the link again.';
        else try { content = await readLink(parsed.url, worker, limits); }
        catch (error) { problem = problemOf(error); }
        await onDesk(ctx, async () => {
          const { all, own } = await prune(ctx);
          const one = own.find((c) => c.id === id);
          // Removed meanwhile.
          if (!one || one.missingSince !== undefined) return;
          // Kept as it was while there was no safe store.
          if ('plain' in one.link) one.link = await seal(one.link.plain);
          if (content) {
            try { wrote = await store(ctx, one, content, url!) || wrote; }
            catch (error) { one.problem = problemOf(error); }
          } else one.problem = problem;
          await save(ctx, all);
        });
      }
      return ok(await listed(ctx));
    } catch { return fail('storage', 'Could not look at the calendars.'); }
    finally { if (any) changed(wrote); }
  }

  let running: { root: string; done: Promise<Result<LinkedCalendar[]>> } | undefined;
  async function refresh(): Promise<Result<LinkedCalendar[]>> {
    const ctx = await context();
    if (!ctx) return fail('noDesk', 'Open a desk first.');
    // A run of another desk is not joined.
    if (running?.root === ctx.root) return running.done;
    const run = { root: ctx.root, done: look(ctx) };
    running = run;
    void run.done.finally(() => { if (running === run) running = undefined; });
    return run.done;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  /** No timer while there is nothing to look at. */
  async function schedule(ms: number): Promise<void> {
    const ctx = await context();
    const any = !!ctx && (await ownOf(ctx, await load(ctx))).length > 0;
    clearTimeout(timer);
    if (!active || !any) return;
    timer = setTimeout(() => void refresh().then(() => schedule(EVERY)).catch(() => undefined), ms);
    timer.unref();
  }

  async function view(ctx: FileContext, id: string): Promise<Result<LinkedCalendar>> {
    const found = (await listed(ctx)).find((one) => one.id === id);
    return found ? ok(found) : gone();
  }

  return {
    async list(): Promise<LinkedCalendar[]> {
      const ctx = await context();
      return ctx ? listed(ctx) : [];
    },

    async add({ url: raw, name }: { url: string; name?: string }): Promise<Result<LinkedCalendar>> {
      const parsed = parseLink(raw, limits?.http);
      if (parsed.problem !== undefined) return fail('invalid', parsed.problem);
      const { url, from, personal } = parsed;
      const hash = hashBytes(Buffer.from(url.href));
      try {
        const ctx = await context();
        if (!ctx) return fail('noDesk', 'Open a desk first.');
        /** The one that has this link already, unless its link cannot be read any more. */
        const same = async (own: Kept[]) => {
          const one = own.find((c) => c.hash === hash);
          return { one, readable: !!one && await unseal(one.link) !== null };
        };
        const known = await onDesk(ctx, async () => same((await prune(ctx)).own));
        if (known?.readable) return there();
        let content: IcsContent;
        try { content = await readLink(url, worker, limits); }
        catch (error) { return refusal(error, from); }
        const added = await onDesk(ctx, async (): Promise<Result<LinkedCalendar>> => {
          const { all, own } = await prune(ctx);
          const found = await same(own);
          if (found.readable) return there();
          const before = JSON.stringify(all);
          let one = found.one;
          if (!one) {
            const used = (await listed(ctx)).map((c) => c.color);
            const free = [0, 1, 2, 3, 4, 5, 6, 7].find((color) => !used.includes(color));
            one = { id: randomUUID(), name: '', color: free ?? used.length % 8, from, ...(personal && { personal }), link: await seal(url.href), hash,
              root: ctx.root, lastLook: null, problem: null, written: false };
            all.push(one);
          } else one.link = await seal(url.href);
          if (one.missingSince !== undefined) return there();
          const old = await fileOf(ctx, one.id);
          try {
            // The link first: a file without one would be nobody's.
            await save(ctx, all);
            await store(ctx, one, content, url.href, typed(name, secretParts(url)));
            await save(ctx, all);
          } catch (error) {
            // Nothing is left of an Add that failed.
            await save(ctx, JSON.parse(before) as Kept[]).catch(() => undefined);
            await safePath(ctx.root, calendarPath(one.id))
              .then((file) => old ? atomicWrite(file, old.raw) : rm(file, { force: true })).catch(() => undefined);
            throw error;
          }
          return view(ctx, one.id);
        });
        if (!added) return fail('changed', 'Another desk was opened. Add the calendar again.');
        if (added.ok) {
          changed(true);
          if (active) await schedule(EVERY);
        }
        return added;
      } catch { return fail('storage', 'Could not add the calendar.'); }
    },

    async update(id: string, patch: { name?: string; color?: number }): Promise<Result<LinkedCalendar>> {
      try {
        const ctx = await context();
        if (!ctx) return fail('noDesk', 'Open a desk first.');
        const done = await onDesk(ctx, async (): Promise<Result<LinkedCalendar>> => {
          const all = await load(ctx);
          const one = (await ownOf(ctx, all)).find((c) => c.id === id);
          const old = await fileOf(ctx, id);
          if (!old?.file && (!one || one.written)) return gone();
          const name = typed(patch.name, secretsOf(one ? await unseal(one.link) : null));
          const set = { ...(name && { name }), ...(patch.color !== undefined && { color: patch.color }) };
          if (old?.file) await atomicWrite(await safePath(ctx.root, calendarPath(id)), Buffer.from(JSON.stringify({ ...old.file, ...set }) + '\n'));
          if (one) {
            Object.assign(one, set);
            await save(ctx, all);
          }
          return view(ctx, id);
        });
        if (done?.ok) changed(true);
        return done ?? gone();
      } catch { return fail('storage', 'Could not save.'); }
    },

    async remove(id: string): Promise<Result> {
      try {
        const ctx = await context();
        if (!ctx) return fail('noDesk', 'Open a desk first.');
        await onDesk(ctx, async () => {
          const all = await load(ctx);
          // Only this folder's link: a copy of the desk leaves the other's alone.
          const own = (await ownOf(ctx, all)).filter((c) => c.id === id);
          // The link first: a file that is left can be removed again.
          if (own.length) await save(ctx, all.filter((c) => !own.includes(c)));
          await rm(await safePath(ctx.root, calendarPath(id)), { force: true });
        });
        changed(true);
        if (active) await schedule(EVERY);
        return ok(null);
      } catch { return fail('storage', 'Could not remove the calendar.'); }
    },

    refresh,
    /** A desk is open and on the screen: look at its links soon, then every half hour. */
    start(): void {
      active = true;
      // After the first paint; the start never waits for this.
      void schedule(3000).catch(() => undefined);
    },
    stop(): void {
      active = false;
      clearTimeout(timer);
    },
  };
}
