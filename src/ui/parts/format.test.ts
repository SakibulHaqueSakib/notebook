import { expect, test } from 'vitest';
import { parseDate, shortDate } from './format';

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
