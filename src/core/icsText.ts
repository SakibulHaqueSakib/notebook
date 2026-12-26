import ICAL from 'ical.js';
import type { Meeting } from '../shared/types';
import { lastDay } from './calendar';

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
    event.addPropertyWithValue('uid', meeting.id);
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
    const excluded = new Set(meeting.skip);
    for (const note of notes) {
      if (note.series !== meeting.id || !note.occurrence) continue;
      excluded.add(note.occurrence);
      add(note, note.occurrence);
    }
    for (const date of excluded) {
      if (date !== meeting.date) main.addPropertyWithValue('exdate', start(date, meeting.time));
    }
  }
  return calendar.toString() + '\r\n';
}
