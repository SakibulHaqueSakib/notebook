import { expect, test } from 'vitest';
import { formatClock, parseDate, shortDate } from './format';

const now = new Date(2026, 11, 24, 15);

test('reads typed dates', () => {
  for (const [typed, date] of [
    ['24 Dec', '2026-12-24'], ['24 december', '2026-12-24'], ['Dec 24', '2026-12-24'], ['24/12', '2026-12-24'],
    ['2026-12-24', '2026-12-24'], ['tomorrow', '2026-12-25'], ['Today', '2026-12-24'], [' 3/1/2027 ', '2027-01-03'],
    ['5 Sept 2027', '2027-09-05'], ['24.12.26', '2026-12-24'], ['', ''],
    // No year: the one nearest to today.
    ['5 Jan', '2027-01-05'], ['1 Jul', '2026-07-01'],
  ]) expect(parseDate(typed!, now), typed).toBe(date);
});

test('without a year, a date already there says which year is meant', () => {
  const started = new Date(2026, 0, 5, 12);
  expect(parseDate('6 Jan', now, started)).toBe('2026-01-06');
  expect(parseDate('28 Dec', now, started)).toBe('2025-12-28');
  expect(parseDate('tomorrow', now, started)).toBe('2026-12-25');
});

test('refuses what is not a date', () => {
  for (const typed of ['31/2', '29 Feb 2027', '12', 'Friday-ish', '24/13', '0/1', '24 Decxyz', '2026-13-01']) {
    expect(parseDate(typed, now), typed).toBeNull();
  }
});

test('reads back what the app shows', () => {
  for (let month = 0; month < 12; month++) {
    const date = `${new Date().getFullYear()}-${String(month + 1).padStart(2, '0')}-15`;
    // Read near that day: without a year the nearest one is meant.
    expect(parseDate(shortDate(date), new Date(`${date}T12:00:00`)), shortDate(date)).toBe(date);
    expect(parseDate(shortDate(`2031-${String(month + 1).padStart(2, '0')}-15`))).toBe(`2031-${String(month + 1).padStart(2, '0')}-15`);
  }
});

test('formats times for 12-hour and 24-hour clocks', () => {
  expect(formatClock('10:00', false, 'en-US')).toMatch(/^10:00\sAM$/);
  expect(formatClock('10:00', true, 'en-US')).toMatch(/^10\sAM$/);
  expect(formatClock('10:30', true, 'en-US')).toMatch(/^10:30\sAM$/);
  expect(formatClock('14:00', true, 'en-US')).toMatch(/^2\sPM$/);
  expect(formatClock('10:00', false, 'en-GB')).toBe('10:00');
  expect(formatClock('10:00', true, 'en-GB')).toBe('10:00');
  expect(formatClock('09:30', true, 'en-GB')).toBe('09:30');
});
