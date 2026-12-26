import ICAL from 'ical.js';
import type { Meeting } from '../shared/types';
import { lastDay, validDay } from './calendar';
import { ownId } from './notes';
import { repeatDates } from './repeat';

const start = (date: string, time?: string | null) => time
  ? ICAL.Time.fromDateTimeString(date + 'T' + time + ':00') : ICAL.Time.fromDateString(date);

export function icsText(meeting: Meeting, notes: Meeting[], now: Date): string {
  const calendar = new ICAL.Component('vcalendar');
  calendar.addPropertyWithValue('version', '2.0');
  calendar.addPropertyWithValue('prodid', '-//Notebook//Calendar//EN');
  const stamp = ICAL.Time.fromJSDate(now, true);

  function add(m: Meeting, original?: string) {
    const event = new ICAL.Component('vevent');
    calendar.addSubcomponent(event);
    event.addPropertyWithValue('uid', ownId(original ? meeting.id : m.id));
    event.addPropertyWithValue('dtstamp', stamp);
    if (original) event.addPropertyWithValue('recurrence-id', start(original, meeting.time));
    event.addPropertyWithValue('summary', m.title);
    event.addPropertyWithValue('dtstart', start(m.date, m.time));
    if (!m.time) {
      const tomorrow = start(m.date);
      tomorrow.adjust(1, 0, 0, 0);
      event.addPropertyWithValue('dtend', tomorrow);
    } else if (m.end) event.addPropertyWithValue('dtend', start(lastDay(m), m.end));
    if (m.place) event.addPropertyWithValue('location', m.place);
    if (m.with.length) event.addPropertyWithValue('description', 'With ' + m.with.join(', '));
    return event;
  }

  const main = add(meeting);
  if (meeting.repeat) {
    const rule = ICAL.Recur.fromString(meeting.repeat);
    if (rule.until && meeting.time) rule.until = start(rule.until.toString(), meeting.time);
    main.addPropertyWithValue('rrule', rule);
  }

  const dates = new Set<string>();
  const id = ownId(meeting.id);
  const written = notes.filter(n => n.series && ownId(n.series) === id && validDay(n.date))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const note of written) {
    const date = note.occurrence;
    if (!validDay(date) || dates.has(date)) continue;
    dates.add(date);
    const onRule = meeting.repeat && date > meeting.date && repeatDates(meeting.repeat, meeting.date, date, date).includes(date);
    add(note, onRule ? date : undefined);
  }
  // EXDATE cancels even a moved date with its own RECURRENCE-ID.
  if (meeting.repeat) for (const date of new Set(meeting.skip)) {
    if (date !== meeting.date && !dates.has(date)) main.addPropertyWithValue('exdate', start(date, meeting.time));
  }
  return calendar.toString() + '\r\n';
}
