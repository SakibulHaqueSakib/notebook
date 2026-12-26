import type { CalendarEntry, ClockTime, IsoDate, Reminder, ReminderSettings } from '../shared/types';
import { validDay, validTime } from './calendar';

export const REMINDER_DAYS = 30;
export const REMINDER_LIMIT = 200;

export const DEFAULT_REMINDERS: ReminderSettings = {
  on: null,
  before: 10,
  linked: true,
  morning: '08:00',
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export function reminderSettings(saved?: Partial<ReminderSettings> | null): ReminderSettings {
  return {
    on: saved?.on ?? DEFAULT_REMINDERS.on,
    before:
      typeof saved?.before === 'number' && Number.isInteger(saved.before) && saved.before >= 0 && saved.before <= 1440
        ? saved.before
        : DEFAULT_REMINDERS.before,
    linked: saved?.linked ?? DEFAULT_REMINDERS.linked,
    morning:
      saved?.morning === null
        ? null
        : typeof saved?.morning === 'string' && validTime(saved.morning)
          ? saved.morning
          : DEFAULT_REMINDERS.morning,
  };
}

const two = (n: number) => String(n).padStart(2, '0');

export function localIso(d: Date): IsoDate {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** Shift a local calendar day without UTC or DST drift (anchored at local noon). */
export function shiftLocalDay(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return localIso(new Date(y, m - 1, d + days, 12, 0, 0, 0));
}

export function localMs(date: IsoDate, time: ClockTime): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  return new Date(y, m - 1, d, h, mi, 0, 0).getTime();
}

export function formatReminderClock(time: ClockTime, locale?: string): string {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m) return time;
  const sample = new Date(2000, 0, 1, Number(m[1]), Number(m[2]));
  const fmt = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' });
  const raw =
    fmt.resolvedOptions().hour12 === true
      ? fmt.format(sample)
      : new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(sample);
  return raw.replace(/[\u00a0\u202f]/g, ' ');
}

function formatLead(title: string, minutes: number): string {
  if (minutes <= 0) return `${title} now`;
  if (minutes === 1440) return `${title} in 1 day`;
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${title} in ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  }
  return `${title} in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

function formatTimedBody(entry: CalendarEntry, locale?: string): string {
  const time = entry.time!;
  const range = entry.end
    ? `${formatReminderClock(time, locale)}–${formatReminderClock(entry.end, locale)}`
    : formatReminderClock(time, locale);
  const place = entry.place?.trim();
  return place ? `${range} · ${place}` : range;
}

/** Steady: a date of a series gets another note once it is written, and a linked event another place in its list. */
function timedBaseId(entry: CalendarEntry): string {
  return `timed:${entry.kind === 'linked' ? `linked:${entry.calendar ?? ''}:` : ''}${entry.date}:${entry.time}:${entry.title}`;
}

function timedTarget(entry: CalendarEntry): Pick<Reminder, 'date' | 'noteId'> {
  const noteId = entry.noteId ?? entry.series;
  return noteId ? { date: entry.date, noteId } : { date: entry.date };
}

/** Local timestamp when a calendar entry ends. */
export function entryEndMs(entry: CalendarEntry): number {
  const last = entry.endDate && validDay(entry.endDate) ? entry.endDate : entry.date;
  if (!entry.time || !validTime(entry.time)) return localMs(shiftLocalDay(last, 1), '00:00');
  if (!entry.end || !validTime(entry.end)) {
    return entry.endDate && validDay(entry.endDate) && entry.endDate > entry.date
      ? localMs(shiftLocalDay(entry.endDate, 1), '00:00')
      : localMs(entry.date, entry.time) + HOUR;
  }
  if (entry.end === '00:00' || (last === entry.date && entry.end <= entry.time)) {
    return localMs(shiftLocalDay(last, 1), entry.end);
  }
  return localMs(last, entry.end);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function morningReminderFor(
  day: IsoDate,
  morningAt: number,
  entries: readonly CalendarEntry[],
  settings: ReminderSettings,
  includeOverdue: boolean,
): Reminder | null {
  const tasksDue: CalendarEntry[] = [];
  const draftsDue: CalendarEntry[] = [];
  const overdue: CalendarEntry[] = [];
  const wholeDay: CalendarEntry[] = [];

  for (const entry of entries) {
    if (!validDay(entry.date)) continue;
    if (entry.kind === 'task') {
      if (entry.done) continue;
      if (entry.date === day) tasksDue.push(entry);
      else if (includeOverdue && entry.date < day) overdue.push(entry);
    } else if (entry.kind === 'draft') {
      if (entry.date === day) draftsDue.push(entry);
      else if (includeOverdue && entry.date < day) overdue.push(entry);
    } else if (!entry.time) {
      if (entry.kind === 'linked' && !settings.linked) continue;
      const last = entry.endDate && validDay(entry.endDate) ? entry.endDate : entry.date;
      if (entry.date <= day && last >= day) wholeDay.push(entry);
    }
  }

  const all = [...tasksDue, ...draftsDue, ...overdue, ...wholeDay];
  if (!all.length) return null;

  const parts: string[] = [];
  if (tasksDue.length) parts.push(`${plural(tasksDue.length, 'task')} due`);
  if (draftsDue.length) parts.push(`${plural(draftsDue.length, 'draft')} due`);
  if (overdue.length) parts.push(`${overdue.length} overdue`);
  if (wholeDay.length) parts.push(plural(wholeDay.length, 'event'));

  const title = `Today: ${parts.join(', ')}`;
  const names = all.map((e) => e.title);
  const text =
    names.length === 1
      ? names[0]!
      : names.length <= 3
        ? names.join(', ')
        : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;

  return { id: `morning:${day}`, at: morningAt, title, text };
}

/**
 * This morning's message, past its time. It is for who begins the day later than that: once the app has
 * been open, a task added at ten must not bring it up while the user types.
 */
export const isLateMorning = (reminder: Reminder, nowMs: number): boolean =>
  reminder.id.startsWith('morning:') && nowMs - reminder.at > 2 * MINUTE;

/**
 * Upcoming reminders for the next 30 days (at most 200, soonest first).
 * Empty when reminders are off (`settings.on !== true`).
 */
export function remindersFrom(
  entries: readonly CalendarEntry[],
  settings: ReminderSettings,
  now: Date = new Date(),
  locale?: string,
): Reminder[] {
  if (settings.on !== true) return [];
  const nowMs = now.getTime();
  const todayIso = localIso(now);
  const untilMs = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + REMINDER_DAYS,
    now.getHours(),
    now.getMinutes(),
    now.getSeconds(),
    now.getMilliseconds(),
  ).getTime();

  const out: Reminder[] = [];
  const seenIds = new Map<string, number>();

  for (const entry of entries) {
    if (entry.kind === 'task' || entry.kind === 'draft') continue;
    if (entry.kind === 'linked' && !settings.linked) continue;
    if (!entry.time || !validDay(entry.date) || !validTime(entry.time)) continue;

    const startMs = localMs(entry.date, entry.time);
    const reminderAt = startMs - settings.before * MINUTE;
    if (reminderAt > untilMs) continue;

    let at: number;
    if (reminderAt >= nowMs) {
      at = reminderAt;
    } else if (startMs > nowMs) {
      // Reminder time already passed, but the meeting has not begun yet: remind at once.
      at = nowMs;
    } else {
      continue;
    }

    const base = timedBaseId(entry);
    const count = (seenIds.get(base) ?? 0) + 1;
    seenIds.set(base, count);
    const id = count === 1 ? base : `${base}:${count}`;
    const leadMinutes = Math.max(0, Math.round((startMs - at) / MINUTE));
    out.push({
      id,
      at,
      title: formatLead(entry.title, leadMinutes),
      text: formatTimedBody(entry, locale),
      ...timedTarget(entry),
    });
  }

  if (settings.morning && validTime(settings.morning)) {
    const todayMorningMs = localMs(todayIso, settings.morning);
    const todayNoonMs = localMs(todayIso, '12:00');
    const lateTodayMorning = todayMorningMs < nowMs && nowMs < todayNoonMs;
    const firstMorningDay = todayMorningMs >= nowMs || lateTodayMorning ? todayIso : shiftLocalDay(todayIso, 1);
    for (let offset = 0; offset <= REMINDER_DAYS; offset++) {
      const day = shiftLocalDay(todayIso, offset);
      const morningAt = localMs(day, settings.morning);
      if (!(offset === 0 && lateTodayMorning) && (morningAt < nowMs || morningAt > untilMs)) continue;
      const summary = morningReminderFor(day, morningAt, entries, settings, day === firstMorningDay);
      if (summary) out.push(summary);
    }
  }

  out.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return out.slice(0, REMINDER_LIMIT);
}

/**
 * Reminders whose trigger time fell between `since` and `now` (e.g. while the computer slept)
 * and whose meeting has not yet ended (or today's morning summary if still the same day).
 */
export function missedReminders(
  entries: readonly CalendarEntry[],
  settings: ReminderSettings,
  since: Date,
  now: Date,
  locale?: string,
): Reminder[] {
  if (settings.on !== true) return [];
  const sinceMs = since.getTime();
  const nowMs = now.getTime();
  if (sinceMs > nowMs) return [];
  const todayIso = localIso(now);

  const out: Reminder[] = [];
  const seenIds = new Map<string, number>();

  for (const entry of entries) {
    if (entry.kind === 'task' || entry.kind === 'draft') continue;
    if (entry.kind === 'linked' && !settings.linked) continue;
    if (!entry.time || !validDay(entry.date) || !validTime(entry.time)) continue;

    const startMs = localMs(entry.date, entry.time);
    const reminderAt = startMs - settings.before * MINUTE;
    if (reminderAt < sinceMs || reminderAt > nowMs) continue;
    const endMs = entryEndMs(entry);
    if (endMs <= nowMs) continue;

    const base = timedBaseId(entry);
    const count = (seenIds.get(base) ?? 0) + 1;
    seenIds.set(base, count);
    const id = count === 1 ? base : `${base}:${count}`;
    const leadMinutes = startMs > nowMs ? Math.max(0, Math.round((startMs - nowMs) / MINUTE)) : 0;
    out.push({
      id,
      at: reminderAt,
      title: formatLead(entry.title, leadMinutes),
      text: formatTimedBody(entry, locale),
      ...timedTarget(entry),
    });
  }

  if (settings.morning && validTime(settings.morning)) {
    const todayMorningMs = localMs(todayIso, settings.morning);
    if (todayMorningMs >= sinceMs && todayMorningMs <= nowMs) {
      const summary = morningReminderFor(todayIso, todayMorningMs, entries, settings, true);
      if (summary) out.push(summary);
    }
  }

  out.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return out.slice(0, REMINDER_LIMIT);
}
