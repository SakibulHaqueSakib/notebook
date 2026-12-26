import ICAL from 'ical.js';
import { expect, it, vi } from 'vitest';
import { isRepeat, repeatDates } from './repeat';

const dates = (rule: string, start: string, to: string, skip?: string[]) => repeatDates(rule, start, start, to, skip).map((d) => d.slice(5)).join(' ');

it('gives the dates of a series', () => {
  expect(dates('FREQ=DAILY', '2026-12-30', '2027-01-02')).toBe('12-30 12-31 01-01 01-02');
  expect(dates('FREQ=WEEKLY;INTERVAL=2', '2026-12-29', '2027-02-01')).toBe('12-29 01-12 01-26');
  expect(dates('FREQ=MONTHLY;BYDAY=2TU', '2027-01-12', '2027-04-30')).toBe('01-12 02-09 03-09 04-13');
  expect(dates('FREQ=MONTHLY;BYDAY=-1FR', '2027-01-29', '2027-03-31')).toBe('01-29 02-26 03-26');
  expect(dates('FREQ=MONTHLY;BYMONTHDAY=-1', '2027-01-31', '2027-04-30')).toBe('01-31 02-28 03-31 04-30');
  expect(dates('FREQ=WEEKLY;UNTIL=20270112', '2026-12-29', '2027-12-31')).toBe('12-29 01-05 01-12');
  expect(dates('FREQ=WEEKLY;COUNT=2', '2026-12-29', '2027-12-31')).toBe('12-29 01-05');
});

it('keeps the first date, leaves out skipped ones, and looks at the asked days only', () => {
  // A Saturday: the first meeting took place, whatever the rule says.
  expect(dates('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '2026-12-26', '2026-12-29')).toBe('12-26 12-28 12-29');
  expect(dates('FREQ=WEEKLY', '2026-12-29', '2027-01-19', ['2027-01-05'])).toBe('12-29 01-12 01-19');
  expect(repeatDates('FREQ=WEEKLY', '2020-01-01', '2027-01-01', '2027-01-08')).toEqual(['2027-01-06']);
  expect(repeatDates('FREQ=WEEKLY', '2027-02-01', '2027-01-01', '2027-01-31')).toEqual([]);
});

it('takes only rules that come to an end', () => {
  for (const bad of ['', 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', 'FREQ=SECONDLY', 'FREQ=MONTHLY;BYDAY=5MO', 'FREQ=DAILY;BYDAY=2TU', 'FREQ=YEARLY;BYMONTHDAY=-1',
    'FREQ=WEEKLY;INTERVAL=0', 'FREQ=MONTHLY;BYMONTHDAY=28;BYSETPOS=-1', 'freq=weekly', 'FREQ=WEEKLY\n', 7, null]) expect(isRepeat(bad), String(bad)).toBe(false);
  expect(dates('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', '2027-01-01', '2028-01-01')).toBe('01-01');
});

it('jumps whole intervals and agrees with walking from the start', () => {
  const from = '2028-02-27', to = '2028-04-05';
  const step = vi.spyOn(ICAL.RecurIterator.prototype, 'next');
  try {
    expect(repeatDates('FREQ=DAILY', '2001-01-01', from, to)[0]).toBe(from);
    expect(step.mock.calls.length).toBeLessThan(50);
  } finally { step.mockRestore(); }

  for (const start of ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2024-02-29']) {
    for (const base of ['FREQ=DAILY', 'FREQ=DAILY;INTERVAL=17', 'FREQ=WEEKLY', 'FREQ=WEEKLY;INTERVAL=3',
      'FREQ=WEEKLY;BYDAY=MO,FR', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO,WE', 'FREQ=WEEKLY;INTERVAL=6;BYDAY=TH']) {
      for (const limit of ['', ';UNTIL=20280303', ';COUNT=13']) {
        const rule = base + limit;
        const all = repeatDates(rule, start, start, to);
        expect(repeatDates(rule, start, from, to), start + ' ' + rule).toEqual(all.filter(d => d >= from));
      }
    }
  }
});
