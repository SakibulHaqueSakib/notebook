import { expect, test } from 'vitest';
import type { CalendarEntry } from '../../shared/types';
import { formatClock } from '../parts/format';
import {
  dayMonthLabel,
  dayTimedSlice,
  defaultDayForPeriod,
  entriesOnDay,
  formatTimeRange,
  isWholeDay,
  layoutOverlap,
  sortDayEntries,
  weekColumnLimits,
} from './dates';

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

test('defaultDayForPeriod chooses today when in view, else the first day of the month, week or list', () => {
  expect(defaultDayForPeriod('month', '2026-12-01', '2026-12-26', 1)).toBe('2026-12-26');
  expect(defaultDayForPeriod('month', '2027-01-26', '2026-12-26', 1)).toBe('2027-01-01');
  expect(defaultDayForPeriod('week', '2026-12-21', '2026-12-26', 1)).toBe('2026-12-26');
  expect(defaultDayForPeriod('week', '2027-01-01', '2026-12-26', 1)).toBe('2026-12-28');
  expect(defaultDayForPeriod('week', '2027-01-01', '2026-12-26', 0)).toBe('2026-12-27');
  expect(defaultDayForPeriod('list', '2026-12-20', '2026-12-26', 1)).toBe('2026-12-26');
  expect(defaultDayForPeriod('list', '2027-01-09', '2026-12-26', 1)).toBe('2027-01-09');
});

test('overnight events under 24 hours stay timed on both days; 24 hours or longer are whole day', () => {
  const overnight: CalendarEntry = {
    key: 'ov',
    kind: 'event',
    title: 'Night shift',
    date: '2026-12-27',
    endDate: '2026-12-28',
    time: '22:00',
    end: '01:00',
  };
  const exact24h: CalendarEntry = {
    key: 'd24',
    kind: 'event',
    title: '24h run',
    date: '2026-12-27',
    endDate: '2026-12-28',
    time: '10:00',
    end: '10:00',
  };
  const multiDayTimed: CalendarEntry = {
    key: 'multi',
    kind: 'linked',
    title: 'Field trip',
    date: '2026-12-25',
    endDate: '2026-12-28',
    time: '20:00',
    end: '10:30',
    calendar: 'c1',
  };

  expect(isWholeDay(overnight)).toBe(false);
  expect(isWholeDay(exact24h)).toBe(true);
  expect(isWholeDay(multiDayTimed)).toBe(true);

  expect(dayTimedSlice(overnight, '2026-12-27')).toEqual({ startMin: 1320, endMin: 1440 });
  expect(dayTimedSlice(overnight, '2026-12-28')).toEqual({ startMin: 0, endMin: 60 });
  expect(dayTimedSlice(exact24h, '2026-12-27')).toBeNull();
  expect(dayTimedSlice(multiDayTimed, '2026-12-26')).toBeNull();

  // Per-day hours in List view.
  expect(formatTimeRange(overnight, '2026-12-27')).toBe(`${formatClock('22:00')}–${formatClock('00:00')}`);
  expect(formatTimeRange(overnight, '2026-12-28')).toBe(`${formatClock('00:00')}–${formatClock('01:00')}`);
  expect(formatTimeRange(multiDayTimed, '2026-12-25')).toBe(`${formatClock('20:00')}–${formatClock('00:00')}`);
  expect(formatTimeRange(multiDayTimed, '2026-12-26')).toBe('Whole day');
  expect(formatTimeRange(multiDayTimed, '2026-12-28')).toBe(`${formatClock('00:00')}–${formatClock('10:30')}`);
  // Without a day (e.g. popover): full start-to-end range.
  expect(formatTimeRange(overnight)).toBe(`${formatClock('22:00')}–${formatClock('01:00')}`);

  // On the second day, the overnight tail sorts ahead of a 09:00 meeting.
  const morning: CalendarEntry = { key: 'm9', kind: 'meeting', title: 'Standup', date: '2026-12-28', time: '09:00' };
  expect(entriesOnDay([morning, overnight], '2026-12-28').map((e) => e.key)).toEqual(['ov', 'm9']);
});

test('dayMonthLabel formats accessible day and month names', () => {
  expect(dayMonthLabel('2026-12-26')).toBe('26 December');
});

test('layoutOverlap caps side-by-side events to readable width and groups the rest into overflow', () => {
  const ten: CalendarEntry[] = Array.from({ length: 10 }, (_, i) => ({
    key: `m-${i}`,
    kind: 'meeting',
    title: `Meeting ${i + 1}`,
    date: '2026-12-26',
    time: '11:00',
    end: '12:00',
  }));

  // 104 px column (~1000 px window): 1 readable event + "+9" overflow.
  const narrow = weekColumnLimits(104);
  const resNarrow = layoutOverlap(ten, '2026-12-26', narrow.maxCols, narrow.overflowCols);
  expect(resNarrow.placed).toHaveLength(1);
  expect(resNarrow.placed[0]!.hasOverflow).toBe(true);
  expect(resNarrow.overflow).toEqual([{ startMin: 660, endMin: 720, count: 9 }]);

  // 235 px column: 3 readable events + "+7" overflow.
  const wide = weekColumnLimits(235);
  const resWide = layoutOverlap(ten, '2026-12-26', wide.maxCols, wide.overflowCols);
  expect(resWide.placed).toHaveLength(3);
  expect(resWide.overflow).toEqual([{ startMin: 660, endMin: 720, count: 7 }]);

  // Two overlapping events in a 144 px column fit side by side with no overflow.
  const med = weekColumnLimits(144);
  const resTwo = layoutOverlap(ten.slice(0, 2), '2026-12-26', med.maxCols, med.overflowCols);
  expect(resTwo.placed).toHaveLength(2);
  expect(resTwo.placed.every((p) => !p.hasOverflow && p.cols === 2)).toBe(true);
  expect(resTwo.overflow).toEqual([]);
});
