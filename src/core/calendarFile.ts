import type { ClockTime, IsoDate, LinkedCalendar } from '../shared/types';

/** One event of a calendar brought in, each date of a repeating one by itself. */
export interface LinkedEvent {
  title: string;
  /** A whole day: `YYYY-MM-DD`, `end` is the last day. With a time: UTC, `YYYY-MM-DDTHH:MM:SSZ`, `end` is the moment it ends. */
  start: string;
  end: string;
  place?: string;
}
/** `Calendar/<id>.json` in the desk. Written by one device only (`device`). */
export interface CalendarFile extends Pick<LinkedCalendar, 'id' | 'name' | 'color' | 'from' | 'personal' | 'device'> {
  version: 1;
  /** The days the events were taken for. */
  first: IsoDate;
  last: IsoDate;
  events: LinkedEvent[];
}

const FILE = /^Calendar\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/;
export const calendarPath = (id: string) => `Calendar/${id}.json`;
/** The id in the name of such a file; other files in the folder are not ours. */
export const calendarIdOf = (path: string) => FILE.exec(path)?.[1];

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const when = (v: unknown) => typeof v === 'string' && (DAY.test(v) || MOMENT.test(v)) && !Number.isNaN(Date.parse(v));

/** It comes from the storage: a file that is not as it should be gives null, a bad event is left out. */
export function parseCalendarFile(path: string, raw: string): CalendarFile | null {
  let file: CalendarFile;
  try { file = JSON.parse(raw) as CalendarFile; } catch { return null; }
  if (!file || typeof file !== 'object' || file.version !== 1 || !calendarIdOf(path) || file.id !== calendarIdOf(path)) return null;
  if (!text(file.name, 500) || !text(file.device, 500) || !Number.isInteger(file.color) || !['google', 'outlook', 'other'].includes(file.from)) return null;
  if (!DAY.test(String(file.first)) || !DAY.test(String(file.last)) || !Array.isArray(file.events)) return null;
  return { ...file, events: file.events.filter((e) => e && typeof e === 'object' && text(e.title, 2000) && when(e.start) && when(e.end)
    && e.start.length === e.end.length && e.start <= e.end && (e.place === undefined || text(e.place, 2000))) };
}

const two = (n: number) => String(n).padStart(2, '0');
/** A moment on this device's clock. */
export function localTime(moment: string): { date: IsoDate; time: ClockTime } {
  const at = new Date(moment);
  return { date: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, time: `${two(at.getHours())}:${two(at.getMinutes())}` };
}
