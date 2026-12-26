/**
 * The events of a calendar file (iCalendar) as `Calendar/<id>.json` keeps them. `ical.js` reads the lines and
 * most rules; the times are worked out here. It can run for ever on a bad rule: call it in a worker.
 */
import ICAL from 'ical.js';
import type { LinkedEvent } from './calendarFile';

export interface IcsContent {
  /** The calendar's own name, when it has one. */
  name?: string;
  events: LinkedEvent[];
}
export const MAX_EVENTS = 10_000;

interface Wall { year: number; month: number; day: number; hour: number; minute: number; second: number }
/** A time as written: on the clock of `zone` (`UTC`, a TZID, or null for the device's own), or a whole day. */
interface Written { wall: Wall; zone: string | null; isDate: boolean }

const two = (n: number) => String(n).padStart(2, '0');
const dayOf = (w: Pick<Wall, 'year' | 'month' | 'day'>) => `${String(w.year).padStart(4, '0')}-${two(w.month)}-${two(w.day)}`;
const utcOf = (w: Wall) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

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
  return (w, zone) => {
    if (zone === 'UTC') return utcOf(w);
    const own = zone === null ? undefined : zones.get(zone);
    if (own) return utcOf(w) - own.utcOffset(ICAL.Time.fromData(w)) * 1000;
    if (zone !== null) {
      if (!known.has(zone)) known.set(zone, intlZone(zone) ?? (WINDOWS[zone] ? intlZone(WINDOWS[zone]) : null));
      const offset = known.get(zone);
      // Twice: the offset is that of the moment, which is not yet known.
      if (offset) return utcOf(w) - offset(utcOf(w) - offset(utcOf(w)));
    }
    return new Date(w.year, w.month - 1, w.day, w.hour, w.minute, w.second).getTime();
  };
}

function written(value: ICAL.Time, tzid: unknown): Written {
  const { year, month, day, hour, minute, second, isDate } = value;
  const zone = value.zone?.tzid === 'UTC' ? 'UTC' : typeof tzid === 'string' ? tzid : null;
  return { wall: { year, month, day, hour: isDate ? 0 : hour, minute: isDate ? 0 : minute, second: isDate ? 0 : second }, zone, isDate };
}
/** Every value of every such property: EXDATE and RDATE may have several, in one line or in many. */
function times(event: ICAL.Component, name: string): Written[] {
  return event.getAllProperties(name).flatMap((property) => (property.getValues() as (ICAL.Time | ICAL.Period)[])
    .map((value) => written('start' in value ? value.start : value, property.getParameter('tzid'))));
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const PARTS = ['BYMONTH', 'BYMONTHDAY', 'BYDAY', 'BYSETPOS'];
/**
 * With BYSETPOS, or BYMONTHDAY together with BYDAY, `ical.js` gives wrong dates for many monthly and yearly
 * rules, and for some it never comes back. Those are worked out here, day by day.
 */
function byDays(rule: ICAL.Recur): boolean {
  const parts = rule.parts as Record<string, unknown>;
  return (rule.freq === 'MONTHLY' || rule.freq === 'YEARLY' && !!parts['BYMONTH']) && Object.keys(parts).every((p) => PARTS.includes(p))
    && !!(parts['BYSETPOS'] || parts['BYMONTHDAY'] && parts['BYDAY']);
}
function* daysOf(rule: ICAL.Recur, start: Wall): Generator<Wall> {
  const { BYMONTH, BYMONTHDAY, BYDAY, BYSETPOS } = rule.parts as { BYMONTH?: number[]; BYMONTHDAY?: number[]; BYDAY?: string[]; BYSETPOS?: number[] };
  const yearly = rule.freq === 'YEARLY';
  let count = 0;
  for (let k = 0; k < 2400; k += rule.interval || 1) {
    const year = start.year + (yearly ? k : Math.floor((start.month - 1 + k) / 12));
    const months = yearly ? [...BYMONTH!].sort((a, b) => a - b) : [(start.month - 1 + k) % 12 + 1].filter((m) => !BYMONTH || BYMONTH.includes(m));
    let days: Wall[] = [];
    for (const month of months) {
      const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
      for (let day = 1; day <= length; day++) {
        if (BYMONTHDAY && !BYMONTHDAY.includes(day) && !BYMONTHDAY.includes(day - length - 1)) continue;
        const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
        if (BYDAY && !BYDAY.some((value) => {
          const nth = parseInt(value, 10);
          return value.slice(-2) === weekday && (!nth || nth === (nth > 0 ? Math.ceil(day / 7) : -Math.ceil((length - day + 1) / 7)));
        })) continue;
        if (!BYMONTHDAY && !BYDAY && day !== start.day) continue;
        days.push({ ...start, year, month, day });
      }
    }
    if (BYSETPOS) days = days.filter((_, i) => BYSETPOS.includes(i + 1) || BYSETPOS.includes(i - days.length));
    for (const day of days) {
      if (dayOf(day) < dayOf(start)) continue;
      if (rule.count && ++count > rule.count) return;
      yield day;
    }
  }
}
/** The dates the rule gives, in order, without its UNTIL. */
function* ruleDates(rule: ICAL.Recur, start: Written): Generator<Wall> {
  if (byDays(rule)) {
    yield* daysOf(rule, start.wall);
    return;
  }
  const own = rule.clone();
  own.until = null;
  const next = own.iterator(ICAL.Time.fromData({ ...start.wall, isDate: start.isDate }));
  for (;;) {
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
const oneLine = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 500) : '';

interface Read { event: ICAL.Component; uid: string; start: Written; at: number }

/**
 * `series` is told which repeating event is worked on. One in `skip` gives its first date only: the caller's
 * way past a rule that never ends.
 */
export function readIcs(text: string, now: Date, skip: ReadonlySet<number> = new Set(), series: (at: number) => void = () => {}): IcsContent {
  const file = blocks(text);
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
      const start = times(event, 'dtstart')[0];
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
    if (start.isDate) return Math.max(1, end ? Math.round((utcOf(end.wall) - utcOf(start.wall)) / 86_400_000) : duration ? duration.weeks * 7 + duration.days : 1);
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
        const occur = (at: Written) => {
          const own = key(at, start.isDate);
          if (seen.has(own) || gone.has(own) || gone.has(dayOf(at.wall))) return;
          seen.add(own);
          add(read, { ...at, isDate: start.isDate }, long);
        };
        occur(start);
        for (const at of times(read.event, 'rdate')) occur(at);
        const rule = read.event.getFirstPropertyValue('rrule') as ICAL.Recur | null;
        if (!rule || skip.has(read.at)) continue;
        series(read.at);
        const until = rule.until && written(rule.until, start.zone);
        const stop = until && (until.isDate || start.isDate ? null : moment(until.wall, until.zone));
        const end = addDays(last, 2), early = addDays(first, -Math.ceil(start.isDate ? long : long / 86_400_000) - 2);
        let steps = 0;
        for (const wall of ruleDates(rule, start)) {
          const day = dayOf(wall);
          // ponytail: a rule by the second or minute stops here, long before it reaches today.
          if (++steps > 50_000 || events.length > 100_000 || day > end) break;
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
  return { ...(file.name && { name: file.name.slice(0, 500) }), events };
}
