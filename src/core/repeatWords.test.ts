import { expect, it } from 'vitest';
import { countOf, followDate, preserveEnd, repeatChoices, repeatEndProblem, repeatNote, repeatWords, untilOf, withCount, withUntil } from './repeatWords';

it('builds choices that follow the date', () => {
  // 2027-01-12 is the second Tuesday of January (not the last day).
  const jan12 = repeatChoices('2027-01-12');
  expect(jan12.map((c) => [c.rule, c.label])).toEqual([
    [null, 'Does not repeat'],
    ['FREQ=DAILY', 'Every day'],
    ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'Every weekday'],
    ['FREQ=WEEKLY', 'Every week'],
    ['FREQ=WEEKLY;INTERVAL=2', 'Every 2 weeks'],
    ['FREQ=MONTHLY', 'Every month on the 12th'],
    ['FREQ=MONTHLY;BYDAY=2TU', 'Every month on the second Tuesday'],
    ['FREQ=YEARLY', 'Every year'],
  ]);
  expect(jan12.find((c) => c.rule === 'FREQ=MONTHLY')?.note).toBeUndefined();

  // 2027-01-31 is the 5th Sunday (last Sunday) and the last day of the month.
  const jan31 = repeatChoices('2027-01-31');
  expect(jan31.find((c) => c.rule === 'FREQ=MONTHLY')).toMatchObject({
    label: 'Every month on the 31st',
    note: 'Shorter months are left out.',
  });
  expect(jan31.find((c) => c.rule === 'FREQ=MONTHLY;BYDAY=-1SU')?.label).toBe('Every month on the last Sunday');
  expect(jan31.find((c) => c.rule === 'FREQ=MONTHLY;BYMONTHDAY=-1')?.label).toBe('Every month on the last day');

  // 2027-02-28 is the last day of February, but not 29..31.
  const feb28 = repeatChoices('2027-02-28');
  expect(feb28.find((c) => c.rule === 'FREQ=MONTHLY;BYMONTHDAY=-1')?.label).toBe('Every month on the last day');
  expect(feb28.find((c) => c.rule === 'FREQ=MONTHLY')?.note).toBeUndefined();
});

it('describes any rule isRepeat allows', () => {
  expect(repeatWords(null)).toBe('');
  expect(repeatWords('FREQ=SECONDLY')).toBe('');
  expect(repeatWords('FREQ=DAILY')).toBe('Every day');
  expect(repeatWords('FREQ=DAILY;INTERVAL=3')).toBe('Every 3 days');
  expect(repeatWords('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR')).toBe('Every weekday');
  expect(repeatWords('FREQ=WEEKLY;BYDAY=MO,WE,FR')).toBe('Every week on Mon, Wed, Fri');
  expect(repeatWords('FREQ=WEEKLY;INTERVAL=2;BYDAY=TH')).toBe('Every 2 weeks on Thursday');
  expect(repeatWords('FREQ=MONTHLY', '2027-03-01')).toBe('Every month on the 1st');
  expect(repeatWords('FREQ=MONTHLY', '2027-03-22')).toBe('Every month on the 22nd');
  expect(repeatWords('FREQ=MONTHLY;INTERVAL=2;BYDAY=3WE')).toBe('Every 2 months on the third Wednesday');
  expect(repeatWords('FREQ=MONTHLY;BYDAY=-1FR')).toBe('Every month on the last Friday');
  expect(repeatWords('FREQ=MONTHLY;BYMONTHDAY=-1')).toBe('Every month on the last day');
  expect(repeatWords('FREQ=YEARLY;INTERVAL=2')).toBe('Every 2 years');
  expect(repeatWords('FREQ=WEEKLY;UNTIL=20270312')).toBe('Every week, until 12 Mar 2027');
  expect(repeatWords('FREQ=DAILY;COUNT=1')).toBe('Every day, once');
  expect(repeatWords('FREQ=WEEKLY;COUNT=5')).toBe('Every week, 5 times');
});

it('sets, reads, and clears UNTIL', () => {
  expect(withUntil('FREQ=WEEKLY', '2027-04-30')).toBe('FREQ=WEEKLY;UNTIL=20270430');
  expect(withUntil('FREQ=WEEKLY;UNTIL=20270101', '2027-04-30')).toBe('FREQ=WEEKLY;UNTIL=20270430');
  expect(withUntil('FREQ=WEEKLY;COUNT=4', '2027-04-30')).toBe('FREQ=WEEKLY;UNTIL=20270430');
  expect(withUntil('FREQ=WEEKLY;UNTIL=20270430', null)).toBe('FREQ=WEEKLY');
  expect(untilOf('FREQ=WEEKLY;UNTIL=20270430')).toBe('2027-04-30');
  expect(untilOf('FREQ=WEEKLY')).toBeNull();
});

it('updates date-dependent rules and reports shorter-month notes', () => {
  expect(followDate('FREQ=MONTHLY;BYDAY=2TU;UNTIL=20271231', '2027-01-21')).toBe('FREQ=MONTHLY;BYDAY=3TH;UNTIL=20271231');
  expect(followDate('FREQ=MONTHLY;BYMONTHDAY=-1', '2027-01-15')).toBe('FREQ=MONTHLY');
  expect(followDate('FREQ=MONTHLY;BYMONTHDAY=-1', '2027-02-28')).toBe('FREQ=MONTHLY;BYMONTHDAY=-1');
  expect(repeatNote('FREQ=MONTHLY', '2027-01-29')).toBe('Shorter months are left out.');
  expect(repeatNote('FREQ=MONTHLY', '2027-01-28')).toBeNull();
  expect(repeatNote('FREQ=MONTHLY;BYMONTHDAY=-1', '2027-01-31')).toBeNull();
});

it('reads, preserves, and validates COUNT and end dates', () => {
  expect(countOf('FREQ=DAILY;COUNT=3')).toBe(3);
  expect(countOf('FREQ=DAILY')).toBeNull();
  expect(withCount('FREQ=WEEKLY;UNTIL=20270430', 5)).toBe('FREQ=WEEKLY;COUNT=5');
  expect(preserveEnd('FREQ=WEEKLY', 'FREQ=DAILY;COUNT=3')).toBe('FREQ=WEEKLY;COUNT=3');
  expect(preserveEnd('FREQ=WEEKLY', 'FREQ=DAILY;UNTIL=20270430')).toBe('FREQ=WEEKLY;UNTIL=20270430');
  expect(preserveEnd('FREQ=WEEKLY', 'FREQ=DAILY')).toBe('FREQ=WEEKLY');
  expect(repeatEndProblem('until', null, '2027-01-12')).toBe('Choose an end date.');
  expect(repeatEndProblem('until', '2027-01-11', '2027-01-12')).toBe('The end is before the first date.');
  expect(repeatEndProblem('until', '2027-01-12', '2027-01-12')).toBeNull();
  expect(repeatEndProblem('count', null, '2027-01-12')).toBeNull();
});
