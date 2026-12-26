/**
 * The events of a calendar file (iCalendar) as `Calendar/<id>.json` keeps them. `ical.js` reads the lines; dates
 * of repeating events and times are worked out here. Rules `ical.js` still reads can run for ever: call it in a
 * worker.
 */
import ICAL from 'ical.js';
import type { LinkedEvent } from './calendarFile';

export interface IcsContent {
  /** The calendar's own name, when it has one. */
  name?: string;
  events: LinkedEvent[];
  /** A repeating event was left with its first date: its rule does not end. */
  unread?: boolean;
}
/**
 * The file in the desk is parsed on the app's own thread, so it must stay small. 10 000 events of the usual
 * length are 1.3 MB, parsed in 4 ms; at 300 letters of title and place, 7 MB in 6 ms. One
 * person's calendar has far fewer in these sixteen months.
 */
export const MAX_EVENTS = 10_000;
/** Of a title, a place or a name. */
export const MAX_TEXT = 300;
/** True when `text` carries a part of the private link (`secretParts`): a server may send it back. */
export const holds = (text: string, secrets: readonly string[]) => { const low = text.toLowerCase(); return secrets.some((s) => low.includes(s)); };

interface Wall { year: number; month: number; day: number; hour: number; minute: number; second: number }
/** A time as written: on the clock of `zone` (`UTC`, a TZID, or null for the device's own), or a whole day. */
interface Written { wall: Wall; zone: string | null; isDate: boolean }

const DAY = 86_400_000;
const two = (n: number) => String(n).padStart(2, '0');
const dayOf = (w: Pick<Wall, 'year' | 'month' | 'day'>) => `${String(w.year).padStart(4, '0')}-${two(w.month)}-${two(w.day)}`;
const utcOf = (w: Wall) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
const wallAt = (ms: number): Wall => {
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
};
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);

/** The days that are kept: from the month two before this one to the month thirteen after. */
export function windowOf(now: Date): { first: string; last: string } {
  const at = (month: number, day: number) => { const d = new Date(now.getFullYear(), month, day); return dayOf({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() }); };
  return { first: at(now.getMonth() - 2, 1), last: at(now.getMonth() + 14, 0) };
}

/** The names Outlook writes, for the zones people are likely to have. */
const WINDOWS: Record<string, string> = Object.fromEntries(Object.entries({
  'Pacific/Honolulu': 'Hawaiian', 'America/Anchorage': 'Alaskan', 'America/Los_Angeles': 'Pacific', 'America/Phoenix': 'US Mountain',
  'America/Denver': 'Mountain', 'America/Chicago': 'Central', 'America/Regina': 'Canada Central', 'America/Guatemala': 'Central America',
  'America/New_York': 'Eastern', 'America/Halifax': 'Atlantic', 'America/St_Johns': 'Newfoundland', 'America/Bogota': 'SA Pacific',
  'America/La_Paz': 'SA Western', 'America/Buenos_Aires': 'Argentina', 'America/Sao_Paulo': 'E. South America', 'Europe/London': 'GMT',
  'Atlantic/Reykjavik': 'Greenwich', 'Europe/Berlin': 'W. Europe', 'Europe/Budapest': 'Central Europe', 'Europe/Paris': 'Romance',
  'Europe/Warsaw': 'Central European', 'Europe/Bucharest': 'GTB', 'Europe/Chisinau': 'E. Europe', 'Europe/Helsinki': 'FLE',
  'Europe/Istanbul': 'Turkey', 'Asia/Jerusalem': 'Israel', 'Africa/Cairo': 'Egypt', 'Africa/Johannesburg': 'South Africa',
  'Europe/Moscow': 'Russian', 'Asia/Baghdad': 'Arabic', 'Asia/Riyadh': 'Arab', 'Asia/Tehran': 'Iran', 'Asia/Dubai': 'Arabian',
  'Asia/Karachi': 'Pakistan', 'Asia/Tashkent': 'West Asia', 'Asia/Kolkata': 'India', 'Asia/Colombo': 'Sri Lanka', 'Asia/Katmandu': 'Nepal',
  'Asia/Dhaka': 'Bangladesh', 'Asia/Almaty': 'Central Asia', 'Asia/Rangoon': 'Myanmar', 'Asia/Bangkok': 'SE Asia', 'Asia/Shanghai': 'China',
  'Asia/Singapore': 'Singapore', 'Australia/Perth': 'W. Australia', 'Asia/Taipei': 'Taipei', 'Asia/Tokyo': 'Tokyo', 'Asia/Seoul': 'Korea',
  'Australia/Adelaide': 'Cen. Australia', 'Australia/Darwin': 'AUS Central', 'Australia/Brisbane': 'E. Australia',
  'Australia/Sydney': 'AUS Eastern', 'Australia/Hobart': 'Tasmania', 'Pacific/Auckland': 'New Zealand',
}).map(([zone, name]) => [name + ' Standard Time', zone]));

/** How far a zone's clock is ahead at a moment; null: `Intl` does not know the zone. */
function intlZone(name: string): ((moment: number) => number) | null {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone: name, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  } catch { return null; }
  return (moment) => {
    const part = Object.fromEntries(format.formatToParts(moment).map((p) => [p.type, Number(p.value)])) as unknown as Wall;
    return utcOf(part) - Math.floor(moment / 1000) * 1000;
  };
}

/** Turns a time as written into a moment: by the file's own zone, else `Intl`, else the device's clock. */
function clock(zones: Map<string, ICAL.Timezone>): (w: Wall, zone: string | null) => number {
  const known = new Map<string, ((moment: number) => number) | null>();
  /** How far the zone's clock is ahead when it shows `wall`; null: the zone is not known. */
  function ahead(zone: string): ((wall: number) => number) | null {
    const own = zones.get(zone);
    if (own) return (wall) => own.utcOffset(ICAL.Time.fromData(wallAt(wall))) * 1000;
    if (!known.has(zone)) known.set(zone, intlZone(zone) ?? (WINDOWS[zone] ? intlZone(WINDOWS[zone]) : null));
    const offset = known.get(zone);
    // Twice: the offset is that of the moment, which is not yet known.
    return offset ? (wall) => offset(wall - offset(wall)) : null;
  }
  return (w, zone) => {
    if (zone === 'UTC') return utcOf(w);
    const offset = zone === null ? null : ahead(zone);
    // The device's own clock moves a skipped time on by itself.
    if (!offset) return new Date(w.year, w.month - 1, w.day, w.hour, w.minute, w.second).getTime();
    const wall = utcOf(w), here = offset(wall), before = offset(wall - DAY), after = offset(wall + DAY);
    // A time that the clock skips goes on by the length of the gap: 02:30 becomes 03:30.
    if (after > before && here !== before && offset(wall - (after - before)) === before) return wall - before;
    return wall - here;
  };
}

function written(value: ICAL.Time, tzid: unknown): Written {
  const { year, month, day, hour, minute, second, isDate } = value;
  const zone = value.zone?.tzid === 'UTC' ? 'UTC' : typeof tzid === 'string' ? tzid : null;
  return { wall: { year, month, day, hour: isDate ? 0 : hour, minute: isDate ? 0 : minute, second: isDate ? 0 : second }, zone, isDate };
}
/** Every value of every such property: EXDATE and RDATE may have several, in one line or in many. */
function times(event: ICAL.Component, name: string): (Written & { period?: { end?: Written; seconds?: number } })[] {
  return event.getAllProperties(name).flatMap((property) => (property.getValues() as (ICAL.Time | ICAL.Period)[]).map((value) => {
    const tzid = property.getParameter('tzid');
    if (!('start' in value)) return written(value, tzid);
    const { start, end, duration } = value;
    return { ...written(start, tzid), period: { end: end ? written(end, tzid) : undefined, seconds: duration?.toSeconds() } };
  }));
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const PARTS = ['BYMONTH', 'BYMONTHDAY', 'BYDAY', 'BYSETPOS'];
/** Days since 1970; a month past December goes on into the next year. */
const dayNumber = (year: number, month: number, day: number) => Date.UTC(year, month - 1, day) / DAY;
const weekdayOf = (day: number) => ((day + 4) % 7 + 7) % 7;
/** Daily, weekly, monthly and yearly rules that pick their days by these parts. */
const byPeriod = (rule: ICAL.Recur) => ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq)
  && Object.keys(rule.parts).every((part) => PARTS.includes(part));
/**
 * The dates of such a rule, without its UNTIL: period by period up to `to`, so it ends for every rule. `ical.js`
 * gives wrong dates for many of them, and for some it never comes back. Without COUNT it begins at `from`.
 */
function* periodDates(rule: ICAL.Recur, start: Wall, from: string, to: string): Generator<Wall> {
  const { BYMONTH, BYMONTHDAY, BYDAY, BYSETPOS } = rule.parts as { BYMONTH?: number[]; BYMONTHDAY?: number[]; BYDAY?: string[]; BYSETPOS?: number[] };
  const { freq, count } = rule;
  const step = rule.interval || 1;
  const first = dayNumber(start.year, start.month, start.day);
  const week = first - (weekdayOf(first) - (rule.wkst - 1) + 7) % 7;
  /** The first day of the period `k` after the first one. */
  const begins = (k: number) => freq === 'DAILY' ? first + k : freq === 'WEEKLY' ? week + 7 * k
    : freq === 'MONTHLY' ? dayNumber(start.year, start.month + k, 1) : dayNumber(start.year + k, 1, 1);
  let k = 0;
  if (!count) {
    const day = Date.parse(from) / DAY, at = wallAt(day * DAY);
    const past = freq === 'DAILY' ? day - first : freq === 'WEEKLY' ? Math.floor((day - week) / 7)
      : freq === 'MONTHLY' ? (at.year - start.year) * 12 + at.month - start.month : at.year - start.year;
    k = Math.max(0, Math.floor(past / step) * step);
  }
  const last = Date.parse(to) / DAY;
  let given = 0;
  for (; begins(k) <= last; k += step) {
    const opens = begins(k), closes = freq === 'DAILY' ? opens + 1 : freq === 'WEEKLY' ? opens + 7 : begins(k + 1);
    let days: Wall[] = [];
    for (let n = opens; n < closes; n++) {
      const { year, month, day } = wallAt(n * DAY);
      if (BYMONTH ? !BYMONTH.includes(month) : freq === 'YEARLY' && !BYDAY && !BYMONTHDAY && month !== start.month) continue;
      const length = dayNumber(year, month + 1, 1) - dayNumber(year, month, 1);
      if (BYMONTHDAY ? !BYMONTHDAY.includes(day) && !BYMONTHDAY.includes(day - length - 1)
        : !BYDAY && (freq === 'MONTHLY' || freq === 'YEARLY') && day !== start.day) continue;
      if (BYDAY) {
        const weekday = WEEKDAYS[weekdayOf(n)];
        // `2TU` counts within the month, in a yearly rule without BYMONTH within the year.
        const [at, of] = freq === 'YEARLY' && !BYMONTH ? [n - opens + 1, closes - opens] : [day, length];
        if (!BYDAY.some((value) => {
          const nth = freq === 'MONTHLY' || freq === 'YEARLY' ? parseInt(value, 10) : 0;
          return value.slice(-2) === weekday && (!nth || nth === (nth > 0 ? Math.ceil(at / 7) : -Math.ceil((of - at + 1) / 7)));
        })) continue;
      } else if (!BYMONTHDAY && freq === 'WEEKLY' && weekdayOf(n) !== weekdayOf(first)) continue;
      days.push({ ...start, year, month, day });
    }
    if (BYSETPOS) days = days.filter((_, i) => BYSETPOS.includes(i + 1) || BYSETPOS.includes(i - days.length));
    for (const day of days) {
      if (dayNumber(day.year, day.month, day.day) < first) continue;
      if (count && ++given > count) return;
      yield day;
    }
  }
}
/**
 * The other rules (by the hour or shorter, BYWEEKNO, BYYEARDAY), by `ical.js`, without their UNTIL. One that
 * began long ago is begun near the window; where the COUNT cannot be kept then, it gives nothing.
 */
function* icalDates(rule: ICAL.Recur, start: Written, from: string, now: Date): Generator<Wall> {
  const own = rule.clone();
  own.until = null;
  let { wall } = start;
  const unit = ({ HOURLY: 3_600_000, MINUTELY: 60_000, SECONDLY: 1000 } as Record<string, number>)[rule.freq];
  if (unit) {
    const step = unit * (rule.interval || 1);
    // Not too long before today: only so many steps are taken.
    const k = Math.floor((Math.max(Date.parse(from), now.getTime() - 25_000 * step) - utcOf(wall)) / step);
    if (k > 10_000) {
      if (rule.count) {
        if (Object.keys(rule.parts).length || rule.count <= k) return;
        own.count = rule.count - k;
      }
      wall = wallAt(utcOf(wall) + k * step);
    }
  }
  const next = own.iterator(ICAL.Time.fromData({ ...wall, isDate: start.isDate }));
  // ponytail: enough for every hour of five years.
  for (let steps = 0; steps < 50_000; steps++) {
    const at = next.next() as ICAL.Time | null;
    if (!at) return;
    yield written(at, null).wall;
  }
}

/** The parts of the file, each as its own lines, so that a broken one does not take the others with it. */
function blocks(text: string): { events: string[]; zones: string[]; name?: string } {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events: string[] = [], zones: string[] = [];
  let name: string | undefined, open: { end: string; lines: string[]; into: string[] } | undefined, whole = false, begun = false;
  for (const line of lines) {
    const mark = line.trim().toUpperCase();
    if (open) {
      open.lines.push(line);
      if (mark === open.end) { open.into.push(open.lines.join('\r\n')); open = undefined; }
    } else if (mark === 'BEGIN:VEVENT') open = { end: 'END:VEVENT', lines: [line], into: events };
    else if (mark === 'BEGIN:VTIMEZONE') open = { end: 'END:VTIMEZONE', lines: [line], into: zones };
    else if (mark === 'BEGIN:VCALENDAR') begun = true;
    else if (mark === 'END:VCALENDAR') whole = begun;
    else if (/^X-WR-CALNAME[;:]/i.test(line)) name = line.slice(line.indexOf(':') + 1).replace(/\\([\\;,nN])/g, (_, c: string) => c === 'n' || c === 'N' ? ' ' : c).trim();
  }
  // A file that was cut off would take events away.
  if (!whole || open) throw new Error('Not a whole calendar.');
  return { events, zones, name: name || undefined };
}
const component = (block: string) => new ICAL.Component(ICAL.parse(block) as unknown[]);

interface Read { event: ICAL.Component; uid: string; start: Written; at: number }

/**
 * `series` is told which repeating event is worked on. One in `skip` gives its first date only: the caller's
 * way past a rule that never ends.
 */
export function readIcs(text: string, now: Date, skip: ReadonlySet<number> = new Set(), series: (at: number) => void = () => {},
  secrets: readonly string[] = []): IcsContent {
  const file = blocks(text);
  /** One line, not too long, and nothing of the private link. */
  const oneLine = (value: unknown) => {
    const line = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    // Not cut through the middle of a sign of two halves.
    return holds(line, secrets) ? '' : line.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, '');
  };
  const zones = new Map<string, ICAL.Timezone>();
  for (const block of file.zones) {
    try {
      const zone = component(block);
      const tzid = String(zone.getFirstPropertyValue('tzid'));
      zones.set(tzid, new ICAL.Timezone({ component: zone, tzid }));
    } catch { /* `Intl` may know it. */ }
  }
  const moment = clock(zones);
  const { first, last } = windowOf(now);
  const midnight = (date: string) => new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)).getTime();
  const from = midnight(first), to = midnight(addDays(last, 1));

  const groups = new Map<string, Read[]>();
  for (const [at, block] of file.events.entries()) {
    try {
      const event = component(block);
      // A date that was only called off may name no start of its own.
      const start = times(event, 'dtstart')[0] ?? times(event, 'recurrence-id')[0];
      if (!start) continue;
      const uid = String(event.getFirstPropertyValue('uid') ?? `\n${at}`);
      groups.set(uid, [...groups.get(uid) ?? [], { event, uid, start, at }]);
    } catch { /* Only this one is lost. */ }
  }

  const events: LinkedEvent[] = [];
  const cancelled = (event: ICAL.Component) => String(event.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED';
  /** Days of a whole-day event, or milliseconds. */
  function length({ event, start }: Read): number {
    const end = times(event, 'dtend')[0], duration = event.getFirstPropertyValue('duration') as ICAL.Duration | null;
    if (start.isDate) return Math.max(1, end ? Math.round((utcOf(end.wall) - utcOf(start.wall)) / DAY) : duration ? duration.weeks * 7 + duration.days : 1);
    return Math.max(0, end ? moment(end.wall, end.zone) - moment(start.wall, start.zone) : duration ? duration.toSeconds() * 1000 : 0);
  }
  function add({ event }: Read, start: Written, long: number): void {
    let times: { start: string; end: string };
    if (start.isDate) {
      times = { start: dayOf(start.wall), end: addDays(dayOf(start.wall), long - 1) };
      if (times.start > last || times.end < first) return;
    } else {
      const begins = moment(start.wall, start.zone), ends = begins + long;
      if (begins >= to || ends < from) return;
      const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z';
      times = { start: stamp(begins), end: stamp(ends) };
    }
    const place = oneLine(event.getFirstPropertyValue('location'));
    events.push({ title: oneLine(event.getFirstPropertyValue('summary')) || 'Busy', ...times, ...(place && { place }) });
  }

  for (const group of groups.values()) {
    /** The dates of the series that something else stands for, or that are left out. */
    const gone = new Set<string>();
    const key = (value: Written, wholeDay: boolean) => wholeDay || value.isDate ? dayOf(value.wall) : String(moment(value.wall, value.zone));
    const masters: Read[] = [], moved = new Map<string, Read>();
    for (const read of group) {
      try {
        const of = times(read.event, 'recurrence-id')[0];
        if (!of) masters.push(read);
        // ponytail: RANGE=THISANDFUTURE moves its own date only; Google and Outlook do not write it.
        else moved.set(dayOf(of.wall) + key(of, false), read);
      } catch { /* Only this one is lost. */ }
    }
    for (const read of moved.values()) {
      try {
        const of = times(read.event, 'recurrence-id')[0]!;
        gone.add(key(of, !!masters[0]?.start.isDate));
        if (!cancelled(read.event)) add(read, read.start, length(read));
      } catch { /* Only this one is lost. */ }
    }
    for (const read of masters) {
      try {
        if (cancelled(read.event)) continue;
        const { start } = read, long = length(read);
        for (const value of times(read.event, 'exdate')) gone.add(key(value, start.isDate));
        const seen = new Set<string>();
        const occur = (at: Written, lasts = long) => {
          const own = key(at, start.isDate);
          if (seen.has(own) || gone.has(own) || gone.has(dayOf(at.wall))) return;
          seen.add(own);
          add(read, { ...at, isDate: start.isDate }, lasts);
        };
        occur(start);
        for (const at of times(read.event, 'rdate')) {
          const { end, seconds } = at.period ?? {};
          // A period says itself how long it lasts.
          occur(at, start.isDate ? long : end ? Math.max(0, moment(end.wall, end.zone) - moment(at.wall, at.zone)) : seconds === undefined ? long : seconds * 1000);
        }
        const rule = read.event.getFirstPropertyValue('rrule') as ICAL.Recur | null;
        if (!rule || skip.has(read.at)) continue;
        series(read.at);
        const until = rule.until && written(rule.until, start.zone);
        const stop = until && (until.isDate || start.isDate ? null : moment(until.wall, until.zone));
        const end = addDays(last, 2), early = addDays(first, -Math.ceil(start.isDate ? long : long / DAY) - 2);
        for (const wall of byPeriod(rule) ? periodDates(rule, start.wall, early, end) : icalDates(rule, start, early, now)) {
          const day = dayOf(wall);
          if (events.length > 100_000 || day > end) break;
          if (until && (stop === null ? day > dayOf(until.wall) : moment(wall, start.zone) > stop)) break;
          // Long past: not worth working out its zone.
          if (day < early) continue;
          occur({ ...start, wall });
        }
      } catch { /* Only this one is lost. */ }
    }
  }

  // Too many: those nearest to today stay.
  if (events.length > MAX_EVENTS) {
    events.sort((a, b) => Math.abs(Date.parse(a.start) - now.getTime()) - Math.abs(Date.parse(b.start) - now.getTime()));
    events.length = MAX_EVENTS;
  }
  const order = (e: LinkedEvent) => [e.start, e.end, e.title, e.place ?? ''].join('\n');
  events.sort((a, b) => order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0);
  const name = oneLine(file.name);
  return { ...(name && { name }), events, ...(skip.size && { unread: true }) };
}
