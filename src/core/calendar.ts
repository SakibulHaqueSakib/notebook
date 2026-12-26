import { LOOSE_TASKS_ID } from '../shared/app';
import { ownId } from './notes';
import type { CalendarEntry, DraftNote, Meeting, Task } from '../shared/types';
import { localTime, type CalendarFile } from './calendarFile';
import { isRepeat, repeatDates } from './repeat';

const dayMs = 86_400_000;
const shift = (date: string, days: number) => new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
export const validDay = (date: unknown): date is string => typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date)
  && Number.isFinite(Date.parse(date)) && shift(date, 0) === date;
export const validTime = (time: unknown): time is string => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
export const validRule = (rule: unknown): rule is string => isRepeat(rule) && rule.length <= 500
  && (!rule.includes(';UNTIL=') || validDay(rule.slice(-8, -4) + '-' + rule.slice(-4, -2) + '-' + rule.slice(-2)));

export function lastDay({ time, end, date }: Pick<Meeting, 'time' | 'end' | 'date'>) {
  return time && end && end <= time ? shift(date, 1) : date;
}

export const calendarRange = (from: string, to: string) => validDay(from) && validDay(to) && from <= to
  && Date.parse(to) - Date.parse(from) < 400 * dayMs;

export function calendarEntries(from: string, to: string, meetings: Meeting[], tasks: Task[],
  drafts: Pick<DraftNote, 'id' | 'title' | 'due'>[], files: CalendarFile[]): CalendarEntry[] {
  if (!calendarRange(from, to)) return [];
  const entries: CalendarEntry[] = [];
  const overlaps = (date: string, last = date) => date <= to && last >= from;
  const own = new Set<string>();
  const stamp = (entry: CalendarEntry) => JSON.stringify([entry.title.trim().toLowerCase(), entry.date, entry.time]);
  // Written dates replace their original slot even when the note has moved outside this window.
  const written = new Set<string>();
  const series = new Map<string, Meeting>();
  for (const m of meetings) {
    if (m.series && m.occurrence) written.add(ownId(m.series) + ':' + m.occurrence);
    // As in listMeetings, the newest date wins, then the first file by path.
    const id = ownId(m.id);
    if (m.repeat && (series.get(id)?.date ?? '') < m.date) series.set(id, m);
  }
  for (const m of meetings) {
    const id = ownId(m.id);
    if ((m.repeat && series.get(id) !== m) || !validDay(m.date)) continue;
    // Midnight ends the previous day on screen. The export still needs tomorrow at 00:00.
    const overnight = m.time && m.end && m.end !== '00:00' && m.end <= m.time;
    if (m.date > to || (!m.repeat && !overnight && m.date < from)) continue;
    const dates = m.repeat ? repeatDates(m.repeat, m.date, overnight ? shift(from, -1) : from, to, m.skip?.filter(d => d !== m.date)) : [m.date];
    for (const date of dates) {
      const later = date !== m.date;
      const key = (later ? id : m.id) + ':' + date;
      if (later && written.has(key)) continue;
      const endDate = overnight ? shift(date, 1) : date;
      if (!overlaps(date, endDate)) continue;
      const entry: CalendarEntry = {
        key: 'meeting:' + key, kind: m.event ? 'event' : 'meeting', title: m.title, date,
        ...(later ? { series: id } : { noteId: m.id }),
        ...(m.repeat || m.series ? { repeats: true } : {}),
        ...(endDate !== date && { endDate }),
        ...(m.time && { time: m.time }), ...(m.end && { end: m.end }),
        ...(m.place && { place: m.place }), ...(m.madeFrom && { madeFrom: ownId(m.madeFrom) }), with: m.with,
      };
      entries.push(entry);
      own.add(stamp(entry));
    }
  }
  for (const { ref, text, due, done } of tasks) {
    if (validDay(due) && overlaps(due)) entries.push({ kind: 'task', key: 'task:' + ref.noteId + ':' + ref.line,
      ...(ref.noteId !== LOOSE_TASKS_ID && { noteId: ref.noteId }), title: text, date: due, task: ref, done });
  }
  for (const { id, title, due } of drafts) {
    if (validDay(due) && overlaps(due)) entries.push({ kind: 'draft', key: 'draft:' + id, noteId: id, title, date: due });
  }
  // UTC can be a day ahead of or behind the device.
  const earliest = shift(from, -1), latest = shift(to, 1);
  for (const file of files) {
    file.events.forEach(({ title, start, end, place }, i) => {
      const startDay = start.slice(0, 10), endDay = end.slice(0, 10);
      if (startDay > latest || endDay < earliest || !validDay(startDay) || !validDay(endDay)) return;
      const timed = start.length > 10;
      const first = timed ? localTime(start) : { date: start, time: undefined };
      const last = timed ? localTime(end) : { date: end, time: undefined };
      const endDate = last.time === '00:00' && end.endsWith(':00Z') && last.date > first.date ? shift(last.date, -1) : last.date;
      if (!overlaps(first.date, endDate)) return;
      const entry: CalendarEntry = {
        key: 'linked:' + file.id + ':' + i, calendar: file.id, kind: 'linked', title, date: first.date,
        ...(first.time && { time: first.time, end: last.time }), ...(place && { place }),
        ...(endDate !== first.date && { endDate }),
      };
      if (!own.has(stamp(entry))) entries.push(entry);
    });
  }
  return entries.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title));
}
