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
  expect(raw).toContain('EXDATE:20270214T211500');
  expect(raw).toContain('RECURRENCE-ID:20270214T211500');
  expect(raw).toContain('DTSTART:20270215T140000');
  expect(raw.match(/UID:one\r\n/g)).toHaveLength(2);
  expect(ICAL.Component.fromString(raw).getAllSubcomponents('vevent')).toHaveLength(2);
});
