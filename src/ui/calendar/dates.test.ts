import { expect, test } from 'vitest';
import type { CalendarEntry } from '../../shared/types';
import { sortDayEntries } from './dates';

test('orders day entries so timed meetings and events stay ahead of drafts and tasks', () => {
  const entries: CalendarEntry[] = [
    { key: 't-done', kind: 'task', title: 'Done task', date: '2026-12-26', done: true },
    { key: 't-open', kind: 'task', title: 'Open task', date: '2026-12-26', done: false },
    { key: 'draft', kind: 'draft', title: 'Paper draft', date: '2026-12-26' },
    { key: 'm-late', kind: 'meeting', title: 'Afternoon lab', date: '2026-12-26', time: '14:00' },
    { key: 'l-timed', kind: 'linked', title: 'Seminar', date: '2026-12-26', time: '11:00', calendar: 'c1' },
    { key: 'e-timed', kind: 'event', title: 'Quick entry', date: '2026-12-26', time: '09:30' },
    { key: 'l-multi', kind: 'linked', title: 'Workshop', date: '2026-12-25', endDate: '2026-12-27', calendar: 'c1' },
    { key: 'm-allday', kind: 'meeting', title: 'Retreat', date: '2026-12-26' },
  ];

  expect(sortDayEntries(entries).map((e) => e.key)).toEqual([
    'm-allday',
    'l-multi',
    'e-timed',
    'l-timed',
    'm-late',
    'draft',
    't-open',
    't-done',
  ]);
});
