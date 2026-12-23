import type { IsoDate } from '../../shared/types';

export function today(offset = 0): IsoDate {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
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
export const dateWords = (text: string) => text.replace(DATE_MARK, (_, word: string, date: string) => `${word} ${shortDate(date)}`);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
