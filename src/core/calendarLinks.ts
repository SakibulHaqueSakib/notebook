import type { ClockTime, IsoDate } from '../shared/types';
import { isRepeat } from './repeat';

export interface CalendarLinkEvent {
  title: string;
  date: IsoDate;
  /** Inclusive last day for multi-day entries. */
  endDate?: IsoDate | null;
  time?: ClockTime | null;
  end?: ClockTime | null;
  place?: string | null;
  repeat?: string | null;
}

const two = (n: number) => String(n).padStart(2, '0');

function addDays(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + days));
  return `${next.getUTCFullYear()}-${two(next.getUTCMonth() + 1)}-${two(next.getUTCDate())}`;
}

function addMinutes(date: IsoDate, time: ClockTime, delta: number): { date: IsoDate; time: ClockTime } {
  const [h, m] = time.split(':').map(Number) as [number, number];
  const total = h * 60 + m + delta;
  const dayShift = Math.floor(total / 1440);
  const mins = ((total % 1440) + 1440) % 1440;
  return {
    date: dayShift ? addDays(date, dayShift) : date,
    time: `${two(Math.floor(mins / 60))}:${two(mins % 60)}`,
  };
}

function timedEnd(event: CalendarLinkEvent): { date: IsoDate; time: ClockTime } {
  const time = event.time!;
  if (event.end) {
    if (event.endDate && event.endDate > event.date) return { date: event.endDate, time: event.end };
    return { date: event.end <= time ? addDays(event.date, 1) : event.date, time: event.end };
  }
  return addMinutes(event.date, time, 60);
}

const encode = (pairs: [string, string][]) =>
  pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

const compactDate = (date: IsoDate) => date.replace(/-/g, '');
const compactTime = (time: ClockTime) => `${time.replace(':', '')}00`;

function defaultZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

/** Link to open Google Calendar with an event filled in. */
export function googleCalendarUrl(event: CalendarLinkEvent, timeZone = defaultZone()): string {
  const params: [string, string][] = [
    ['action', 'TEMPLATE'],
    ['text', event.title],
  ];
  if (event.time) {
    const end = timedEnd(event);
    params.push(['dates', `${compactDate(event.date)}T${compactTime(event.time)}/${compactDate(end.date)}T${compactTime(end.time)}`]);
    if (timeZone) params.push(['ctz', timeZone]);
  } else {
    const last = event.endDate && event.endDate >= event.date ? event.endDate : event.date;
    params.push(['dates', `${compactDate(event.date)}/${compactDate(addDays(last, 1))}`]);
  }
  if (event.place?.trim()) params.push(['location', event.place.trim()]);
  if (event.repeat && isRepeat(event.repeat)) params.push(['recur', `RRULE:${event.repeat}`]);
  return `https://calendar.google.com/calendar/render?${encode(params)}`;
}

/** Link to open Outlook on the web with an event filled in (no repeat: Outlook ignores RRULE here). */
export function outlookCalendarUrl(event: CalendarLinkEvent, options: { personal?: boolean } = {}): string {
  const host = options.personal ? 'outlook.live.com' : 'outlook.office.com';
  const params: [string, string][] = [['subject', event.title]];
  if (event.time) {
    const end = timedEnd(event);
    params.push(['startdt', `${event.date}T${event.time}:00`]);
    params.push(['enddt', `${end.date}T${end.time}:00`]);
    params.push(['allday', 'false']);
  } else {
    const last = event.endDate && event.endDate >= event.date ? event.endDate : event.date;
    params.push(['startdt', event.date]);
    params.push(['enddt', addDays(last, 1)]);
    params.push(['allday', 'true']);
  }
  if (event.place?.trim()) params.push(['location', event.place.trim()]);
  return `https://${host}/calendar/0/deeplink/compose?${encode(params)}`;
}

/**
 * Google Calendar's web link cannot carry skipped dates or edited occurrences.
 * When false, offer saving the `.ics` calendar file instead.
 */
export function canLinkSeriesToGoogle(
  series: { repeat?: string | null; skip?: readonly IsoDate[] } | null | undefined,
  hasOwnDates: boolean,
): boolean {
  if (!series?.repeat) return true;
  return !(series.skip?.length || hasOwnDates);
}
