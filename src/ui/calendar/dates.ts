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

export function dayMonthLabel(date: IsoDate): string {
  return parseIso(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
}

/** Default chosen day for a shown period: today when in view, else the first day of that month, week or list. */
export function defaultDayForPeriod(
  view: 'month' | 'week' | 'list',
  anchor: IsoDate,
  todayIso: IsoDate,
  firstDay: number,
): IsoDate {
  if (view === 'month') {
    const month = anchor.slice(0, 7);
    return todayIso.slice(0, 7) === month ? todayIso : `${month}-01`;
  }
  if (view === 'week') {
    const days = weekDays(anchor, firstDay);
    return days.includes(todayIso) ? todayIso : days[0]!;
  }
  return todayIso >= anchor && todayIso <= addDays(anchor, 27) ? todayIso : anchor;
}

function daySpan(a: IsoDate, b: IsoDate): number {
  return Math.round((parseIso(b).getTime() - parseIso(a).getTime()) / 86_400_000);
}

export function toMinutes(time: ClockTime): number {
  const [h, m] = time.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

export function minutesToClock(minutes: number): ClockTime {
  const clamped = Math.max(0, Math.min(1439, Math.floor(minutes)));
  return `${two(Math.floor(clamped / 60))}:${two(clamped % 60)}`;
}

/** Total duration in minutes for a timed entry, or null for whole-day entries. */
function durationMinutes(entry: Pick<CalendarEntry, 'date' | 'endDate' | 'time' | 'end'>): number | null {
  if (!entry.time) return null;
  const span = entry.endDate ? daySpan(entry.date, entry.endDate) : 0;
  const startMin = toMinutes(entry.time);
  if (!entry.end) return span > 0 ? span * 1440 : 60;
  const endMin = toMinutes(entry.end);
  if (span <= 0) {
    if (endMin === 0) return 1440 - startMin;
    if (endMin <= startMin) return 1440 - startMin + endMin;
    return endMin - startMin;
  }
  return span * 1440 + endMin - startMin;
}

/** True for untimed entries and timed entries lasting 24 hours or longer. */
export const isWholeDay = (entry: CalendarEntry): boolean => {
  const mins = durationMinutes(entry);
  return mins === null || mins >= 1440;
};

/** Effective start clock time of an entry on `date` (00:00 on the morning tail of an overnight event). */
export function dayStartTime(entry: CalendarEntry, date?: IsoDate): ClockTime | undefined {
  if (!entry.time) return undefined;
  if (date && entry.endDate && entry.endDate > entry.date && date > entry.date) return '00:00';
  return entry.time;
}

/**
 * Order within a day: whole-day and 24h+ events, timed meetings/entries/events by their time on that day,
 * drafts, open tasks, done tasks last. So busy month cells hide tasks first.
 */
function dayOrderRank(entry: CalendarEntry): number {
  if (entry.kind === 'task') return entry.done ? 4 : 3;
  if (entry.kind === 'draft') return 2;
  return isWholeDay(entry) ? 0 : 1;
}

export function sortDayEntries(entries: readonly CalendarEntry[], date?: IsoDate): CalendarEntry[] {
  return [...entries].sort(
    (a, b) =>
      dayOrderRank(a) - dayOrderRank(b) ||
      (dayStartTime(a, date) ?? '').localeCompare(dayStartTime(b, date) ?? '') ||
      a.title.localeCompare(b.title),
  );
}

export function entriesOnDay(entries: readonly CalendarEntry[], date: IsoDate): CalendarEntry[] {
  return sortDayEntries(entries.filter((e) => e.date <= date && (e.endDate ?? e.date) >= date), date);
}

/**
 * Format clock hours for an entry. When `date` is passed for a multi-day timed entry,
 * shows only the hours belonging to that day (`22:00–00:00`, `Whole day`, or `00:00–01:00`).
 */
export function formatTimeRange(
  entry: Pick<CalendarEntry, 'time' | 'end'> & Partial<Pick<CalendarEntry, 'date' | 'endDate'>>,
  date?: IsoDate,
): string {
  if (!entry.time) return 'Whole day';
  if (date && entry.date && entry.endDate && entry.endDate > entry.date) {
    if (date === entry.date) return `${formatClock(entry.time)}–${formatClock('00:00')}`;
    if (date === entry.endDate) return entry.end ? `${formatClock('00:00')}–${formatClock(entry.end)}` : 'Whole day';
    return 'Whole day';
  }
  return entry.end ? `${formatClock(entry.time)}–${formatClock(entry.end)}` : formatClock(entry.time);
}

/** Minutes `[startMin, endMin]` a timed (< 24h) entry covers on `date`, or null if whole-day / absent. */
export function dayTimedSlice(entry: CalendarEntry, date: IsoDate): { startMin: number; endMin: number } | null {
  if (isWholeDay(entry) || !entry.time) return null;
  const last = entry.endDate ?? entry.date;
  if (date < entry.date || date > last) return null;
  if (last === entry.date) {
    const startMin = toMinutes(entry.time);
    const endMin = entry.end ? (toMinutes(entry.end) <= startMin ? 1440 : toMinutes(entry.end)) : Math.min(1440, startMin + 60);
    return endMin > startMin ? { startMin, endMin } : null;
  }
  if (date === entry.date) {
    const startMin = toMinutes(entry.time);
    return startMin < 1440 ? { startMin, endMin: 1440 } : null;
  }
  if (date === last) {
    const endMin = entry.end ? toMinutes(entry.end) : 0;
    return endMin > 0 ? { startMin: 0, endMin } : null;
  }
  return null;
}

export interface TimedPlacement {
  entry: CalendarEntry;
  startMin: number;
  endMin: number;
  col: number;
  cols: number;
  hasOverflow: boolean;
}

export interface TimedOverflow {
  startMin: number;
  endMin: number;
  count: number;
}

const MIN_EVENT_WIDTH = 60;
const OVERFLOW_BADGE_WIDTH = 36;

/** How many events fit side by side in a week column of `colWidth` px (~60 px each). */
export function weekColumnLimits(colWidth: number): { maxCols: number; overflowCols: number } {
  return {
    maxCols: Math.max(1, Math.floor(colWidth / MIN_EVENT_WIDTH)),
    overflowCols: Math.max(1, Math.floor((colWidth - OVERFLOW_BADGE_WIDTH) / MIN_EVENT_WIDTH)),
  };
}

/** Position overlapping timed events side by side within a day column, capping width at readable columns. */
export function layoutOverlap(
  entries: readonly CalendarEntry[],
  date: IsoDate,
  maxCols = Infinity,
  overflowCols = maxCols,
): { placed: TimedPlacement[]; overflow: TimedOverflow[] } {
  const items = entries
    .flatMap((entry) => {
      const slice = dayTimedSlice(entry, date);
      if (!slice) return [];
      return [{ entry, startMin: slice.startMin, endMin: slice.endMin, layoutEnd: Math.max(slice.endMin, slice.startMin + 30) }];
    })
    .sort((a, b) => a.startMin - b.startMin || b.layoutEnd - a.layoutEnd || a.entry.title.localeCompare(b.entry.title));

  const placed: TimedPlacement[] = [];
  const overflow: TimedOverflow[] = [];
  let cluster: typeof items = [];
  let clusterEnd = -1;

  const flush = () => {
    if (!cluster.length) return;
    const colEnds: number[] = [];
    const assigned: { item: (typeof items)[number]; col: number }[] = [];
    for (const item of cluster) {
      let col = colEnds.findIndex((end) => end <= item.startMin);
      if (col < 0) {
        col = colEnds.length;
        colEnds.push(item.layoutEnd);
      } else {
        colEnds[col] = item.layoutEnd;
      }
      assigned.push({ item, col });
    }
    const totalCols = Math.max(1, colEnds.length);
    if (totalCols <= maxCols) {
      for (const { item, col } of assigned) {
        placed.push({ entry: item.entry, startMin: item.startMin, endMin: item.endMin, col, cols: totalCols, hasOverflow: false });
      }
    } else {
      const keep = Math.max(1, Math.min(overflowCols, maxCols));
      const hidden: (typeof items)[number][] = [];
      for (const { item, col } of assigned) {
        if (col < keep) {
          placed.push({ entry: item.entry, startMin: item.startMin, endMin: item.endMin, col, cols: keep, hasOverflow: true });
        } else {
          hidden.push(item);
        }
      }
      hidden.sort((a, b) => a.startMin - b.startMin || b.layoutEnd - a.layoutEnd);
      let groupStart = -1;
      let groupEnd = -1;
      let groupLayoutEnd = -1;
      let groupCount = 0;
      for (const h of hidden) {
        if (groupCount && h.startMin >= groupLayoutEnd) {
          overflow.push({ startMin: groupStart, endMin: groupEnd, count: groupCount });
          groupCount = 0;
        }
        if (!groupCount) {
          groupStart = h.startMin;
          groupEnd = h.endMin;
          groupLayoutEnd = h.layoutEnd;
          groupCount = 1;
        } else {
          groupEnd = Math.max(groupEnd, h.endMin);
          groupLayoutEnd = Math.max(groupLayoutEnd, h.layoutEnd);
          groupCount++;
        }
      }
      if (groupCount) overflow.push({ startMin: groupStart, endMin: groupEnd, count: groupCount });
    }
    cluster = [];
    clusterEnd = -1;
  };

  for (const item of items) {
    if (cluster.length && item.startMin >= clusterEnd) flush();
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.layoutEnd);
  }
  flush();
  return { placed, overflow };
}

export const hasPersonalOutlook = (calendars: readonly LinkedCalendar[]): boolean =>
  calendars.some((c) => c.from === 'outlook' && c.personal === true);
