import ICAL from 'ical.js';
import { expect, it } from 'vitest';
import type { Meeting } from '../shared/types';
import { icsText } from './icsText';

const first: Meeting = { id: 'one', title: 'Review, now', date: '2027-01-31', version: 'v',
  body: 'Private words', with: ['A', 'B'], place: 'Hall; left' };
const now = new Date('2026-12-31T09:15:00Z');

it('exports an all-day event with an exclusive end, escaped text and no invitations', () => {
  const raw = icsText(first, [], now);
  const event = ICAL.Component.fromString(raw).getFirstSubcomponent('vevent')!;
  expect(event.getFirstPropertyValue('summary')).toBe(first.title);
  expect(event.getFirstPropertyValue('location')).toBe(first.place);
  expect(event.getFirstPropertyValue('description')).toBe('With A, B');
  expect(raw).toContain('DTSTART;VALUE=DATE:20270131\r\nDTEND;VALUE=DATE:20270201');
  expect(raw).not.toMatch(/ATTENDEE|Private words/);
});

it('keeps floating times, skipped dates and the original time of a moved note', () => {
  const m = { ...first, time: '21:15', end: '00:15', repeat: 'FREQ=WEEKLY;UNTIL=20270228', skip: ['2027-02-07'] };
  const note = { ...first, id: 'two', series: m.id, date: '2027-02-15', occurrence: '2027-02-14', time: '14:00' };
  const raw = icsText(m, [m, note], now);
  expect(raw).toContain('DTSTART:20270131T211500\r\nDTEND:20270201T001500');
  expect(raw).toContain('RRULE:FREQ=WEEKLY;UNTIL=20270228T211500');
  expect(raw).toContain('EXDATE:20270207T211500');
  expect(raw).not.toContain('EXDATE:20270214T211500');
  expect(raw).toContain('RECURRENCE-ID:20270214T211500');
  expect(raw).toContain('DTSTART:20270215T140000');
  expect(raw.match(/UID:one\r\n/g)).toHaveLength(2);
  expect(ICAL.Component.fromString(raw).getAllSubcomponents('vevent')).toHaveLength(2);
});

it('imports written dates as overrides even if the date was also skipped', () => {
  const m = { ...first, time: '14:00', repeat: 'FREQ=WEEKLY;COUNT=4', skip: ['2027-02-07', '2027-02-14'] };
  const moved = { ...first, id: 'two', series: m.id, occurrence: '2027-02-14', date: '2027-02-15', time: '16:00' };
  const [main, exception] = ICAL.Component.fromString(icsText(m, [m, moved], now)).getAllSubcomponents('vevent');
  const event = new ICAL.Event(main);
  event.relateException(exception!);
  const dates = event.iterator();
  const starts: string[] = [];
  for (let date = dates.next(); date; date = dates.next()) starts.push(event.getOccurrenceDetails(date).startDate.toString());
  expect(starts).toEqual(['2027-01-31T14:00:00', '2027-02-15T16:00:00', '2027-02-21T14:00:00']);
});

it('uses the first id for duplicate notes, and gives dates outside the new rule their own UIDs', () => {
  const m = { ...first, repeat: 'FREQ=WEEKLY;COUNT=2' };
  const written = { ...first, id: 'a', series: m.id, occurrence: '2027-02-07', date: '2027-02-08', title: 'First' };
  const notes = [m, { ...written, id: 'z', title: 'Second' }, written,
    { ...written, id: 'b', occurrence: m.date }, { ...written, id: 'c', occurrence: '2027-02-14' }];
  const events = ICAL.Component.fromString(icsText(m, notes, now)).getAllSubcomponents('vevent');
  expect(events.map(e => [e.getFirstPropertyValue('uid'), e.getFirstPropertyValue('recurrence-id')?.toString()])).toEqual([
    ['one', undefined], ['one', '2027-02-07'], ['b', undefined], ['c', undefined],
  ]);
  expect(events[1]?.getFirstPropertyValue('summary')).toBe('First');
  expect(icsText(first, notes, now)).not.toContain('RECURRENCE-ID');
  expect(icsText(first, notes, now)).toContain('UID:a\r\n');
});

it('keeps an exclusive end at midnight in the export', () => {
  expect(icsText({ ...first, time: '22:00', end: '00:00' }, [], now)).toContain('DTEND:20270201T000000');
});
