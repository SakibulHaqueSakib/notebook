import { expect, it, vi } from 'vitest';
import { calendarEntries } from './calendar';
import type { CalendarFile } from './calendarFile';
import type { Meeting } from '../shared/types';

const first = '2027-03-27', last = '2027-03-28';
const series: Meeting = { id: 's', title: 'Study', date: first, with: [], version: 'v', body: '',
  repeat: 'FREQ=DAILY;COUNT=3', time: '23:30', end: '01:00' };
const file: CalendarFile = {
  id: 'cal', name: 'Visits', color: 0, device: 'Desk', from: 'other', version: 1, first, last,
  events: [
    { title: 'Break', start: '2027-03-26', end: last },
    { title: 'Visit', start: '2027-03-27T12:00:00Z', end: '2027-03-27T23:00:00Z' },
    { title: 'Visit', start: '2027-03-28T12:00:00Z', end: '2027-03-28T22:00:00Z' },
    { title: 'Study', start: '2027-03-28T21:30:00Z', end: '2027-03-28T22:30:00Z' },
  ],
};

it('includes the night before, and replaces a written date even outside the window', () => {
  const written = { ...series, id: 'other', repeat: null, series: 's', occurrence: last, date: '2027-04-02' };
  expect(calendarEntries(last, last, [series, written], [], [], [])).toMatchObject([
    { noteId: 's', date: first, endDate: last, repeats: true },
  ]);
  expect(calendarEntries(written.date, written.date, [series, written], [], [], [])).toMatchObject([
    { noteId: 'other', repeats: true },
  ]);
  expect(calendarEntries(last, first, [series], [], [], [])).toEqual([]);
  expect(calendarEntries('2027-01-01', '2028-02-05', [series], [], [], [])).toEqual([]);
  expect(calendarEntries('2027-01-01', '2028-02-04', [series], [], [], [])).toHaveLength(3);
});

it('uses local time on both sides of the Berlin clock change and excludes midnight', () => {
  vi.stubEnv('TZ', 'Europe/Berlin');
  try {
    const entries = calendarEntries(first, last, [series], [], [], [file]);
    expect(entries.map(e => [e.title, e.date, e.time, e.endDate])).toEqual([
      ['Break', '2027-03-26', undefined, last],
      ['Visit', first, '13:00', undefined],
      ['Study', first, '23:30', last],
      ['Visit', last, '14:00', undefined],
      ['Study', last, '23:30', '2027-03-29'],
    ]);
    expect(entries.at(-1)).toMatchObject({ series: 's', repeats: true });
    expect(entries.at(-1)).not.toHaveProperty('noteId');
    expect(calendarEntries(last, last, [], [], [], [file]).map(e => e.title)).toEqual(['Break', 'Visit', 'Study']);
  } finally { vi.unstubAllEnvs(); }
});
