import type { CalendarEntry, ClockTime, IsoDate, LinkedCalendar } from '../../shared/types';
import type { IconName } from '../parts/bits';
import { formatClock } from '../parts/format';

const two = (n: number) => String(n).padStart(2, '0');

export const CALENDAR_COLORS = ['Teal', 'Ochre', 'Sage', 'Plum', 'Rose', 'Blue', 'Olive', 'Stone'] as const;

export const calendarColorVar = (color: number) => `var(--cal-${((color % 8) + 8) % 8})`;

export const entryIcon = (kind: CalendarEntry['kind']): IconName => {
  switch (kind) {
    case 'meeting': return 'meetings';
    case 'task': return 'tasks';
    case 'draft': return 'drafts';
    default: return 'calendar';
  }
};

export const entryKindName = (kind: CalendarEntry['kind']): string => {
  switch (kind) {
    case 'meeting': return 'Meeting';
    case 'event': return 'Calendar entry';
    case 'task': return 'Task';
    case 'draft': return 'Draft';
    case 'linked': return 'Linked calendar';
  }
};

export const entryKindAttr = (kind: CalendarEntry['kind']): string => {
  switch (kind) {
    case 'meeting': return 'meetings';
    case 'task': return 'tasks';
    case 'draft': return 'drafts';
    case 'event': return 'calendar';
    case 'linked': return 'none';
  }
};

export function parseIso(date: IsoDate): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 12);
}

export function toIso(d: Date): IsoDate {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const d = parseIso(date);
  d.setDate(d.getDate() + days);
  return toIso(d);
}

export function addMonths(date: IsoDate, months: number): IsoDate {
  const [y, m, day] = date.split('-').map(Number) as [number, number, number];
  const target = new Date(y, m - 1 + months, 1, 12);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0, 12).getDate();
  target.setDate(Math.min(day, last));
  return toIso(target);
}

/** First day of week as JS weekday (0 = Sun, 1 = Mon, ...). Uses Intl.Locale weekInfo, else Monday. */
export function firstDayOfWeek(): number {
  try {
    const lang = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-GB';
    const locale = new Intl.Locale(lang) as Intl.Locale & {
      getWeekInfo?: () => { firstDay?: number };
      weekInfo?: { firstDay?: number };
    };
    const first = locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay;
    if (first && first >= 1 && first <= 7) return first % 7;
  } catch {
    // Fallback below.
  }
  return 1;
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export function weekdayHeaders(firstDay: number): { short: string; long: string }[] {
  return Array.from({ length: 7 }, (_, i) => {
    const day = (firstDay + i) % 7;
    return { short: WEEKDAY_SHORT[day]!, long: WEEKDAY_LONG[day]! };
  });
}

/** 35 or 42 dates covering the full calendar grid for the month of `anchor`. */
export function monthGrid(anchor: IsoDate, firstDay: number): IsoDate[] {
  const firstOfMonth = `${anchor.slice(0, 7)}-01`;
  const startDow = parseIso(firstOfMonth).getDay();
  const lead = (startDow - firstDay + 7) % 7;
  const gridStart = addDays(firstOfMonth, -lead);
  const [y, m] = anchor.split('-').map(Number) as [number, number];
  const daysInMonth = new Date(y, m, 0).getDate();
  const total = lead + daysInMonth <= 35 ? 35 : 42;
  return Array.from({ length: total }, (_, i) => addDays(gridStart, i));
}

/** 7 dates of the week containing `anchor`. */
export function weekDays(anchor: IsoDate, firstDay: number): IsoDate[] {
  const dow = parseIso(anchor).getDay();
  const lead = (dow - firstDay + 7) % 7;
  const start = addDays(anchor, -lead);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export function monthTitle(date: IsoDate): string {
  return parseIso(date).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
}

export function weekTitle(days: IsoDate[]): string {
  const a = parseIso(days[0]!);
  const b = parseIso(days[6]!);
  if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) {
    return `${a.getDate()}–${b.getDate()} ${a.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}`;
  }
  const fmt = (d: Date, withYear: boolean) =>
    d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) });
  return `${fmt(a, a.getFullYear() !== b.getFullYear())} – ${fmt(b, true)}`;
}

export function dayHeading(date: IsoDate, todayIso: IsoDate): string {
  const d = parseIso(date);
  const year = d.getFullYear() === parseIso(todayIso).getFullYear() ? undefined : 'numeric';
  const base = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year });
  if (date === todayIso) return `Today · ${base}`;
  if (date === addDays(todayIso, 1)) return `Tomorrow · ${base}`;
  return base;
}

export function dayAriaLabel(date: IsoDate): string {
  return parseIso(date).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * Order within a day: whole-day and multi-day events, timed meetings/entries/events by time,
 * drafts, open tasks, done tasks last. So busy month cells hide tasks first.
 */
function dayOrderRank(entry: CalendarEntry): number {
  if (entry.kind === 'task') return entry.done ? 4 : 3;
  if (entry.kind === 'draft') return 2;
  return !entry.time || entry.endDate ? 0 : 1;
}

export function sortDayEntries(entries: readonly CalendarEntry[]): CalendarEntry[] {
  return [...entries].sort(
    (a, b) =>
      dayOrderRank(a) - dayOrderRank(b) ||
      (a.time ?? '').localeCompare(b.time ?? '') ||
      a.title.localeCompare(b.title),
  );
}

export function entriesOnDay(entries: readonly CalendarEntry[], date: IsoDate): CalendarEntry[] {
  return sortDayEntries(entries.filter((e) => e.date <= date && (e.endDate ?? e.date) >= date));
}

export const isWholeDay = (entry: CalendarEntry): boolean => !entry.time || !!entry.endDate;

export function toMinutes(time: ClockTime): number {
  const [h, m] = time.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

export function formatTimeRange(entry: Pick<CalendarEntry, 'time' | 'end'>): string {
  if (!entry.time) return 'Whole day';
  return entry.end ? `${formatClock(entry.time)}–${formatClock(entry.end)}` : formatClock(entry.time);
}

export interface TimedPlacement {
  entry: CalendarEntry;
  startMin: number;
  endMin: number;
  col: number;
  cols: number;
}

/** Position overlapping timed events side by side within a day column. */
export function layoutOverlap(entries: readonly CalendarEntry[]): TimedPlacement[] {
  const items = entries
    .filter((e) => e.time && !e.endDate)
    .map((entry) => {
      const startMin = toMinutes(entry.time!);
      let endMin = entry.end ? toMinutes(entry.end) : startMin + 60;
      if (endMin <= startMin) endMin = 1440;
      return { entry, startMin, endMin: Math.max(endMin, startMin + 30) };
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

  const out: TimedPlacement[] = [];
  let cluster: typeof items = [];
  let clusterEnd = -1;

  const flush = () => {
    if (!cluster.length) return;
    const colEnds: number[] = [];
    const placed: { item: (typeof items)[number]; col: number }[] = [];
    for (const item of cluster) {
      let col = colEnds.findIndex((end) => end <= item.startMin);
      if (col < 0) {
        col = colEnds.length;
        colEnds.push(item.endMin);
      } else {
        colEnds[col] = item.endMin;
      }
      placed.push({ item, col });
    }
    const cols = Math.max(1, colEnds.length);
    for (const { item, col } of placed) {
      out.push({ ...item, col, cols });
    }
    cluster = [];
    clusterEnd = -1;
  };

  for (const item of items) {
    if (cluster.length && item.startMin >= clusterEnd) flush();
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.endMin);
  }
  flush();
  return out;
}

export const hasPersonalOutlook = (calendars: readonly LinkedCalendar[]): boolean =>
  calendars.some((c) => c.from === 'outlook' && c.personal === true);
