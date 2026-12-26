/** Calendars brought in by their private link: only invented ones, from a server of our own on 127.0.0.1. */
import { createServer, type Server } from 'node:http';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDesk } from '../../src/node/desk';
import { deskStateDir } from '../../src/node/files';
import { parseLink, type LinkLimits } from '../../src/node/calendarLink';
import type { TokenStorage } from '../../src/node/tokenStorage';
import { parseCalendarFile } from '../../src/core/calendarFile';
import { syncPlan } from '../../src/core/syncPlan';
import type { Desk, LinkedCalendar, Result } from '../../src/shared/types';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
const calendar = (...events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Invented',
  ...events.flatMap((lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');
const meeting = (uid: string, title: string, ...more: string[]) => [`UID:${uid}`, `SUMMARY:${title}`, `DTSTART;VALUE=DATE:${day(3)}`, ...more];
const PLAIN = calendar(meeting('a', 'Seminar'));
const hanging = (uid: string) => meeting(uid, 'Never', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30');

let temp: string;
let server: Server;
let base: string;
/** What the server says at each path; `null`: nothing, for ever. */
let pages: Record<string, { status?: number; body?: string; location?: string } | null>;
const asked: string[] = [];

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'calendar-test-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  pages = { '/private-SECRET.ics': { body: PLAIN } };
  asked.length = 0;
  server = createServer((request, response) => {
    asked.push(request.url!);
    const page = request.url! in pages ? pages[request.url!] : { status: 404 };
    if (!page) return;
    response.writeHead(page.status ?? (page.location ? 302 : 200), page.location ? { location: page.location } : {});
    response.end(page.body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  vi.unstubAllEnvs();
  await rm(temp, { recursive: true, force: true });
});

/** A safe store that turns the text round; `lost`: its key is gone. */
const store = (lost = false): TokenStorage => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from([...text].reverse().join('')),
  decrypt: async (bytes) => { if (lost) throw new Error('No key'); return [...bytes.toString()].reverse().join(''); },
});
const open = (secrets: TokenStorage | undefined = store(), limits: LinkLimits = {}) =>
  createDesk({ who: 'user', secrets, calendarWorker: resolve('src/node/icsWorker.ts'), calendarLimits: { http: true, ...limits } });
async function started(secrets?: TokenStorage, limits?: LinkLimits): Promise<Desk> {
  const desk = open(secrets, limits);
  expect((await desk.createDesk(join(temp, 'desk'))).ok).toBe(true);
  return desk;
}
const value = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
};
const add = async (desk: Desk, path = '/private-SECRET.ics', name?: string) => value(await desk.addCalendar({ url: base + path, name }));
const filePath = (calendar: LinkedCalendar) => join(temp, 'desk', 'Calendar', calendar.id + '.json');
const fileOf = async (calendar: LinkedCalendar) => parseCalendarFile(`Calendar/${calendar.id}.json`, await readFile(filePath(calendar), 'utf8'))!;
async function stateFile(desk: Desk): Promise<string> {
  return join(deskStateDir((await desk.getSettings()).deskId!), 'calendars.json');
}
/** Every byte of every file under `folder`. */
async function everything(folder: string): Promise<string> {
  const names = await readdir(folder, { recursive: true, withFileTypes: true });
  return (await Promise.all(names.filter((n) => n.isFile()).map(async (n) => n.name + await readFile(join(n.parentPath, n.name), 'utf8')))).join('\n');
}
const problem = async (desk: Desk) => value(await desk.refreshCalendars())[0]!.problem;

it('adds a calendar: its events in the desk, its link nowhere but sealed in the state folder', async () => {
  const desk = await started();
  const added = await add(desk);
  expect(added).toMatchObject({ name: 'Invented', color: 0, from: 'other', here: true, problem: null });
  expect(added.lastLook).toBeTruthy();
  expect((await fileOf(added)).events).toMatchObject([{ title: 'Seminar' }]);
  expect(await desk.listCalendars()).toEqual([added]);
  expect(await everything(temp)).not.toContain('SECRET');
  expect(JSON.stringify(added)).not.toContain('SECRET');
  if (process.platform !== 'win32') expect((await stat(await stateFile(desk))).mode & 0o777).toBe(0o600);
  expect((await desk.listBrokenFiles())).toEqual([]);
  expect(await desk.addCalendar({ url: ` ${base}/private-SECRET.ics ` })).toMatchObject({ ok: false, problem: { message: 'That calendar is there already.' } });
  pages['/two-SECRET.ics'] = { body: PLAIN };
  expect(await add(desk, '/two-SECRET.ics', ' Mine ')).toMatchObject({ name: 'Mine', color: 1 });
});

it('keeps the link as it is where the system has no safe store, still outside the desk', async () => {
  const desk = await started({ ...store(), available: async () => false });
  await add(desk);
  expect(await readFile(await stateFile(desk), 'utf8')).toContain('private-SECRET');
  expect(await everything(join(temp, 'desk'))).not.toContain('SECRET');
});

it('asks for the link again when it cannot be read, and takes it back', async () => {
  const added = await add(await started());
  const desk = open(store(true));
  expect(await problem(desk)).toBe('Paste the link again.');
  expect((await desk.listCalendars())[0]).toMatchObject({ id: added.id, here: true });
  expect(await add(desk)).toMatchObject({ id: added.id, problem: null });
  expect(await desk.listCalendars()).toHaveLength(1);
});

it('refuses what is not a private link, with no link in the answer', async () => {
  const desk = await started();
  for (const url of ['ftp://example.invalid/SECRET', 'http://example.invalid/SECRET.ics', 'SECRET', 'https://']) {
    const result = await desk.addCalendar({ url });
    expect(result).toMatchObject({ ok: false, problem: { code: 'invalid' } });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  }
  expect(parseLink('https://calendar.google.com/calendar/u/0/r')).toEqual({ problem: 'Copy the "Secret address in iCal format" from the calendar’s settings.' });
  expect(parseLink('https://outlook.live.com/owa/calendar/a/b/calendar.html')).toEqual({ problem: 'Copy the ICS link, not the HTML link.' });
  expect(parseLink('webcal://calendar.google.com/calendar/ical/a%40example.invalid/private-1/basic.ics')).toMatchObject({ from: 'google', url: { protocol: 'https:' } });
  expect(parseLink('https://outlook.office365.com/owa/calendar/a/b/calendar.ics')).toMatchObject({ from: 'outlook' });
  // Never in the app.
  expect(parseLink('http://127.0.0.1/a.ics')).toHaveProperty('problem');
});

it('follows a redirect only to a safe address, and keeps nothing of a link that fails', async () => {
  const desk = await started(store(), { bytes: 2000, ms: 500 });
  Object.assign(pages, {
    '/moved': { location: '/private-SECRET.ics' }, '/out': { location: 'http://example.invalid/SECRET.ics' }, '/round': { location: '/round' },
    '/page': { body: '<!doctype html><title>Sign in</title>' }, '/words': { body: 'hello' }, '/large': { body: PLAIN + ' '.repeat(3000) }, '/slow': null,
  });
  for (const [path, said] of [
    ['/out', 'not safe'], ['/round', 'not safe'], ['/page', 'web page'], ['/words', 'does not give a calendar'],
    ['/large', 'larger than'], ['/slow', 'did not answer'], ['/SECRET-gone', 'does not work'],
  ] as const) {
    const result = await desk.addCalendar({ url: base + path });
    expect(result, path).toMatchObject({ ok: false, problem: { message: expect.stringContaining(said) as string } });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  }
  expect(asked.filter((path) => path === '/round')).toHaveLength(6);
  expect(await desk.listCalendars()).toEqual([]);
  await expect(readdir(join(temp, 'desk', 'Calendar'))).rejects.toThrow();
  expect((await add(desk, '/moved')).name).toBe('Invented');
});

it('keeps what was read when the link stops working, and writes only what changed', async () => {
  const desk = await started();
  const added = await add(desk);
  const before = await stat(filePath(added));
  expect(await problem(desk)).toBeNull();
  expect((await stat(filePath(added))).mtimeMs).toBe(before.mtimeMs);

  pages['/private-SECRET.ics'] = { status: 404 };
  expect(await problem(desk)).toBe('This link no longer works. Paste a new one.');
  pages['/private-SECRET.ics'] = { status: 500 };
  expect(await problem(desk)).toContain('error 500');
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  expect(await problem(desk)).toBe('Offline. Showing what was read before.');
  expect((await fileOf(added)).events).toMatchObject([{ title: 'Seminar' }]);
  expect(await everything(temp)).not.toContain('SECRET');
});

it('writes what changed', async () => {
  const desk = await started();
  const added = await add(desk);
  pages['/private-SECRET.ics'] = { body: calendar(meeting('a', 'Moved seminar')) };
  await desk.refreshCalendars();
  expect((await fileOf(added)).events).toMatchObject([{ title: 'Moved seminar' }]);
});

it('leaves a series that never ends with its first date, and keeps the last good events when nothing can be read', async () => {
  const desk = await started(store(), { workerMs: 1500 });
  pages['/private-SECRET.ics'] = { body: calendar(hanging('h'), meeting('a', 'Seminar')) };
  const added = await add(desk);
  expect((await fileOf(added)).events.map((e) => e.title)).toEqual(['Never', 'Seminar']);
  pages['/private-SECRET.ics'] = { body: calendar(hanging('h'), hanging('i'), hanging('j'), hanging('k')) };
  expect(await problem(desk)).toBe('This calendar could not be read. Showing what was read before.');
  expect((await fileOf(added)).events.map((e) => e.title)).toEqual(['Never', 'Seminar']);
}, 30_000);

it('keeps the name and colour another device set', async () => {
  const desk = await started();
  const added = await add(desk);
  // As another device writes it: the file only.
  await writeFile(filePath(added), JSON.stringify({ ...await fileOf(added), name: 'Theirs', color: 5 }) + '\n');
  pages['/private-SECRET.ics'] = { body: calendar(meeting('a', 'New')) };
  expect(value(await desk.refreshCalendars())).toMatchObject([{ name: 'Theirs', color: 5 }]);
  expect(await fileOf(added)).toMatchObject({ name: 'Theirs', color: 5, events: [{ title: 'New' }] });
  expect(value(await desk.updateCalendar(added.id, { name: 'Ours', color: 2 }))).toMatchObject({ name: 'Ours', color: 2 });
  expect(await fileOf(added)).toMatchObject({ name: 'Ours', color: 2, events: [{ title: 'New' }] });
});

it('drops the link of a calendar removed on another device, and removes its own', async () => {
  const desk = await started();
  const added = await add(desk);
  await rm(filePath(added));
  expect(value(await desk.refreshCalendars())).toEqual([]);
  await expect(stat(filePath(added))).rejects.toThrow();
  expect(await readFile(await stateFile(desk), 'utf8')).not.toContain(added.id);
  const again = await add(desk);
  value(await desk.removeCalendar(again.id));
  await expect(stat(filePath(again))).rejects.toThrow();
  expect(await desk.listCalendars()).toEqual([]);
  expect(await readFile(await stateFile(desk), 'utf8')).not.toContain(again.id);
});

it('shows a second computer the files only', async () => {
  const added = await add(await started());
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'other'));
  const other = open();
  value(await other.openDesk(join(temp, 'desk')));
  expect(await other.listCalendars()).toEqual([{ id: added.id, name: 'Invented', color: 0, from: 'other', device: added.device, here: false }]);
  expect(value(await other.refreshCalendars())).toHaveLength(1);
  value(await other.removeCalendar(added.id));
  expect(await other.listCalendars()).toEqual([]);
});

it('looks by itself once the desk is on the screen', async () => {
  await add(await started());
  asked.length = 0;
  const desk = open();
  const leave = desk.subscribe(() => undefined);
  try { await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 10_000 }); }
  finally { leave(); }
}, 15_000);

it('is not for agents', async () => {
  await started();
  const agent = createDesk({ who: 'agent' });
  expect(await agent.addCalendar({ url: base + '/private-SECRET.ics' })).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  expect(await agent.refreshCalendars()).toMatchObject({ ok: false });
  expect(asked).toEqual([]);
});

it('lets one of two versions of a calendar file win, with nothing to choose', () => {
  expect(syncPlan('Calendar/11111111-1111-1111-1111-111111111111.json', 'a', 'b', 'c')).toBe('highlights');
});
