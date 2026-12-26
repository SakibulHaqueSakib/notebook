import type { ClockTime, IsoDate } from '../../shared/types';

/** Format `HH:MM` in the system's 12- or 24-hour clock. `short` drops `:00` on 12-hour clocks ("10 AM"). */
export function formatClock(time: ClockTime, short = false, locale?: string): string {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m) return time;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const sample = new Date(2000, 0, 1, hour, minute);
  const fmt = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' });
  const is12h = fmt.resolvedOptions().hour12 === true;
  if (short && is12h && minute === 0) {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric' }).format(sample);
  }
  if (!is12h) {
    return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(sample);
  }
  return fmt.format(sample);
}

export function today(offset = 0): IsoDate {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/**
 * A date as typed: `24 Dec`, `24/12` (day first), `2026-12-24`, `today`, `tomorrow`. `''` stays `''`;
 * null if it is not a date. Without a year it is the one nearest to `near`: the date being
 * corrected, or else today.
 */
export function parseDate(typed: string, now = new Date(), near = now): IsoDate | null {
  const text = typed.trim().toLowerCase();
  if (!text) return '';
  const two = (n: number) => String(n).padStart(2, '0');
  const at = (year: number, month: number, day: number) => {
    const d = new Date(year, month - 1, day, 12);
    return d.getMonth() === month - 1 && d.getDate() === day ? d : null;
  };
  const iso = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  if (text === 'today' || text === 'tomorrow') {
    return iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + (text === 'today' ? 0 : 1), 12));
  }
  // "sep", "sept" and "september" are all September.
  const month = (word: string) => (word.length < 3 ? 0 : MONTHS.findIndex((m) => m.startsWith(word)) + 1);
  let found: [number, number, string | undefined] | undefined; // day, month, year
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d\d?)-(\d\d?)$/.exec(text))) found = [Number(m[3]), Number(m[2]), m[1]];
  else if ((m = /^(\d\d?)[/.](\d\d?)(?:[/.](\d\d|\d{4}))?$/.exec(text))) found = [Number(m[1]), Number(m[2]), m[3]];
  else if ((m = /^(\d\d?) ([a-z]+)\.?(?: (\d{4}))?$/.exec(text))) found = [Number(m[1]), month(m[2]!), m[3]];
  else if ((m = /^([a-z]+)\.? (\d\d?)(?:,? (\d{4}))?$/.exec(text))) found = [Number(m[2]), month(m[1]!), m[3]];
  if (!found) return null;
  const [day, mon, year] = found;
  const around = [-1, 0, 1].map((step) => near.getFullYear() + step);
  const years = year ? [year.length === 2 ? 2000 + Number(year) : Number(year)] : around;
  const dates = years.flatMap((y) => at(y, mon, day) ?? []);
  dates.sort((a, b) => Math.abs(a.getTime() - near.getTime()) - Math.abs(b.getTime() - near.getTime()));
  return dates[0] ? iso(dates[0]) : null;
}

/** `Mar 12`, with the year if it is not this one. */
export function shortDate(date: IsoDate): string {
  const d = new Date(`${date.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year });
}

export function longDate(date: Date = new Date()): string {
  return date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

/** "just now", "5 min ago", or the date. */
export function ago(moment: string): string {
  const minutes = Math.round((Date.now() - new Date(moment).getTime()) / 60_000);
  if (!(minutes >= 1)) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
  return shortDate(moment);
}

/** `Today, 09:18`, or the date with the time. */
export function moment(at: string): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  const name = day === today() ? 'Today' : day === today(-1) ? 'Yesterday' : shortDate(day);
  return `${name}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** `due:2030-01-02` in a note reads as "due 2 Jan 2030". Only the look: the text stays. */
export const DATE_MARK = /(?<=^|\s)(due|done):(\d{4}-\d{2}-\d{2})(?=\s|$)/g;
export const dateWords = (text: string) =>
  text
    .replace(DATE_MARK, (_, word: string, date: string) => `${word} ${shortDate(date)}`)
    // The place of a draft's edit, where a whole note is read.
    .replace(/(?<=^|\s)at:(\S+?\.[A-Za-z0-9]+)(?::(\d+))?(?=\s|$)/g, (_, file: string, line?: string) => `in ${file.replace(/%20/g, ' ')}${line ? `, line ${line}` : ''}`);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
