import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEntry, Meeting, ReminderSettings } from '../shared/types';
import { calendarEntries } from './calendar';
import { DEFAULT_REMINDERS, entryEndMs, missedReminders, reminderSettings, remindersFrom } from './reminders';

const ON: ReminderSettings = { ...DEFAULT_REMINDERS, on: true };

const entry = (over: Partial<CalendarEntry>): CalendarEntry => ({
  key: 'meeting:m1:2026-04-06',
  kind: 'meeting',
  title: 'Lab meeting',
  date: '2026-04-06',
  noteId: 'm1',
  ...over,
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('remindersFrom', () => {
  it('returns nothing when reminders are off or not asked yet', () => {
    const items = [entry({ time: '14:00', end: '15:00' })];
    const now = new Date(2026, 3, 6, 12, 0);
    expect(remindersFrom(items, { ...DEFAULT_REMINDERS, on: null }, now)).toEqual([]);
    expect(remindersFrom(items, { ...DEFAULT_REMINDERS, on: false }, now)).toEqual([]);
  });

  it('formats timed reminders with lead time, clock range, and place', () => {
    const items = [entry({ time: '14:00', end: '15:00', place: 'Room 304' })];
    const now = new Date(2026, 3, 6, 12, 0);

    const us = remindersFrom(items, { ...ON, before: 10 }, now, 'en-US');
    expect(us).toHaveLength(1);
    expect(us[0]).toMatchObject({
      title: 'Lab meeting in 10 minutes',
      text: '2:00 PM–3:00 PM · Room 304',
      at: new Date(2026, 3, 6, 13, 50).getTime(),
      date: '2026-04-06',
      noteId: 'm1',
    });

    const uk = remindersFrom(items, { ...ON, before: 10 }, now, 'en-GB');
    expect(uk[0]!.text).toBe('14:00–15:00 · Room 304');

    const atStart = remindersFrom(items, { ...ON, before: 0 }, now, 'en-US');
    expect(atStart[0]!.title).toBe('Lab meeting now');
    expect(atStart[0]!.at).toBe(new Date(2026, 3, 6, 14, 0).getTime());

    const oneHour = remindersFrom(items, { ...ON, before: 60 }, now, 'en-US');
    expect(oneHour[0]!.title).toBe('Lab meeting in 1 hour');

    const oneDay = remindersFrom(items, { ...ON, before: 1440 }, new Date(2026, 3, 5, 10, 0), 'en-US');
    expect(oneDay[0]!.title).toBe('Lab meeting in 1 day');

    const noEndOrPlace = remindersFrom([entry({ time: '15:30' })], { ...ON, before: 15 }, now, 'en-GB');
    expect(noEndOrPlace[0]!.text).toBe('15:30');
  });

  it('reminds at once when reminder time passed but meeting has not begun, and omits meetings already begun', () => {
    const items = [
      entry({ key: 'meeting:soon:2026-04-06', noteId: 'soon', title: 'Soon', time: '14:10', end: '15:00' }),
      entry({ key: 'meeting:begun:2026-04-06', noteId: 'begun', title: 'Begun', time: '14:00', end: '15:00' }),
    ];
    const now1 = new Date(2026, 3, 6, 14, 4);
    const now2 = new Date(2026, 3, 6, 14, 6);
    const first = remindersFrom(items, { ...ON, before: 10 }, now1, 'en-GB');
    const second = remindersFrom(items, { ...ON, before: 10 }, now2, 'en-GB');

    expect(first).toHaveLength(1);
    expect(first[0]!.title).toBe('Soon in 6 minutes');
    expect(first[0]!.at).toBe(now1.getTime());

    expect(second).toHaveLength(1);
    expect(second[0]!.title).toBe('Soon in 4 minutes');
    expect(second[0]!.at).toBe(now2.getTime());
    // Steady id across runs even when `at` moves with `now`.
    expect(second[0]!.id).toBe(first[0]!.id);
  });

  it('keeps linked calendar reminder ids steady even when array indices shift, and respects settings.linked', () => {
    const ev = entry({ key: 'linked:cal-1:0', kind: 'linked', calendar: 'cal-1', noteId: undefined, title: 'Colloquium', time: '16:00', end: '17:00' });
    const shifted = { ...ev, key: 'linked:cal-1:7' };
    const now = new Date(2026, 3, 6, 12, 0);

    const a = remindersFrom([ev], { ...ON, linked: true }, now, 'en-GB');
    const b = remindersFrom([shifted], { ...ON, linked: true }, now, 'en-GB');
    expect(a).toHaveLength(1);
    expect(a[0]!.id).toBe(b[0]!.id);
    expect(a[0]!.noteId).toBeUndefined();
    expect(a[0]!.date).toBe('2026-04-06');

    expect(remindersFrom([ev], { ...ON, linked: false }, now)).toEqual([]);
  });

  it('builds morning summaries for due tasks, drafts, overdue, and whole-day events, skipping done tasks and empty days', () => {
    const now = new Date(2026, 3, 6, 7, 0);
    const items: CalendarEntry[] = [
      entry({ key: 'task:t1', kind: 'task', title: 'Submit form', date: '2026-04-06', done: false }),
      entry({ key: 'task:t2', kind: 'task', title: 'Check probes', date: '2026-04-06', done: false }),
      entry({ key: 'task:t3', kind: 'task', title: 'Done task', date: '2026-04-06', done: true }),
      entry({ key: 'task:t4', kind: 'task', title: 'Email Sam', date: '2026-04-05', done: false }),
      // Single item on another day
      entry({ key: 'draft:d1', kind: 'draft', title: 'Chapter 3', date: '2026-04-08', noteId: 'd1' }),
      // Many items on day 4 (6 items -> first 3 + "and 3 more")
      entry({ key: 'task:m1', kind: 'task', title: 'Alpha', date: '2026-04-10', done: false }),
      entry({ key: 'task:m2', kind: 'task', title: 'Beta', date: '2026-04-10', done: false }),
      entry({ key: 'task:m3', kind: 'task', title: 'Gamma', date: '2026-04-10', done: false }),
      entry({ key: 'task:m4', kind: 'task', title: 'Delta', date: '2026-04-10', done: false }),
      entry({ key: 'event:e1', kind: 'event', title: 'Field trip', date: '2026-04-10', noteId: 'e1' }),
      entry({ key: 'linked:l1', kind: 'linked', calendar: 'c1', noteId: undefined, title: 'Holiday', date: '2026-04-10' }),
    ];

    const list = remindersFrom(items, { ...ON, morning: '08:00' }, now);
    expect(list.map((r) => r.id)).toEqual(['morning:2026-04-06', 'morning:2026-04-08', 'morning:2026-04-10']);

    expect(list[0]).toMatchObject({
      title: 'Today: 2 tasks due, 1 overdue',
      text: 'Submit form, Check probes, Email Sam',
      at: new Date(2026, 3, 6, 8, 0).getTime(),
    });
    expect(list[0]!.date).toBeUndefined();
    expect(list[0]!.noteId).toBeUndefined();

    // One alone: its name
    expect(list[1]).toMatchObject({
      title: 'Today: 1 draft due',
      text: 'Chapter 3',
    });

    // Many items: first 3 names + "and 3 more"
    expect(list[2]).toMatchObject({
      title: 'Today: 4 tasks due, 2 events',
      text: 'Alpha, Beta, Gamma and 3 more',
    });

    // Morning off -> none
    expect(remindersFrom(items, { ...ON, morning: null }, now)).toEqual([]);

    // Linked off -> linked whole-day event excluded from day 4
    const noLinked = remindersFrom(items, { ...ON, linked: false, morning: '08:00' }, now);
    expect(noLinked[2]!.title).toBe('Today: 4 tasks due, 1 event');
    expect(noLinked[2]!.text).toBe('Alpha, Beta, Gamma and 2 more');

    // Past morning time on the same day: still included before noon, dropped from noon on.
    const lateMorning = remindersFrom(items, { ...ON, morning: '08:00' }, new Date(2026, 3, 6, 10, 30));
    expect(lateMorning[0]).toMatchObject({
      id: 'morning:2026-04-06',
      at: new Date(2026, 3, 6, 8, 0).getTime(),
      title: 'Today: 2 tasks due, 1 overdue',
    });
    const afternoon = remindersFrom(items, { ...ON, morning: '08:00' }, new Date(2026, 3, 6, 12, 0));
    expect(afternoon.some((r) => r.id === 'morning:2026-04-06')).toBe(false);
    expect(afternoon[0]!.id).toBe('morning:2026-04-07');
  });

  it('handles multi-day whole-day events across several days', () => {
    const now = new Date(2026, 3, 6, 7, 0);
    const items = [entry({ key: 'event:conf', kind: 'event', title: 'Spring symposium', date: '2026-04-06', endDate: '2026-04-08', noteId: 'conf' })];
    const list = remindersFrom(items, { ...ON, morning: '08:30' }, now);
    expect(list.map((r) => r.id)).toEqual(['morning:2026-04-06', 'morning:2026-04-07', 'morning:2026-04-08']);
    expect(list.every((r) => r.text === 'Spring symposium')).toBe(true);
  });

  it('handles midnight starts and overnight meetings', () => {
    const now = new Date(2026, 3, 6, 23, 0);
    const items = [
      entry({ key: 'meeting:mid:2026-04-07', noteId: 'mid', title: 'Midnight check', date: '2026-04-07', time: '00:00', end: '00:30' }),
      entry({ key: 'meeting:over:2026-04-06', noteId: 'over', title: 'Night shift', date: '2026-04-06', time: '23:30', end: '01:00', endDate: '2026-04-07' }),
    ];
    const list = remindersFrom(items, { ...ON, before: 10, morning: null }, now, 'en-GB');
    expect(list.map((r) => [r.title, r.at])).toEqual([
      ['Night shift in 10 minutes', new Date(2026, 3, 6, 23, 20).getTime()],
      ['Midnight check in 10 minutes', new Date(2026, 3, 6, 23, 50).getTime()],
    ]);
    expect(entryEndMs(items[1]!)).toBe(new Date(2026, 3, 7, 1, 0).getTime());
    // Meeting ending at 00:00 ends at next day's midnight.
    expect(entryEndMs(entry({ date: '2026-04-06', time: '22:00', end: '00:00' }))).toBe(new Date(2026, 3, 7, 0, 0).getTime());
  });

  it('keeps the id of a date of a series when its notes are written', () => {
    const now = new Date(2026, 3, 6, 13, 0);
    const at = { title: 'Lab meeting', date: '2026-04-06', time: '14:00' };
    const [before] = remindersFrom([entry({ ...at, key: 'a', kind: 'meeting', noteId: undefined, series: 's1' })], { ...ON, morning: null }, now);
    const [after] = remindersFrom([entry({ ...at, key: 'b', kind: 'meeting', noteId: 'n2' })], { ...ON, morning: null }, now);
    expect(after!.id).toBe(before!.id);
  });

  it('skips left-out dates of a repeating series', () => {
    const series: Meeting = {
      id: 'series-1',
      title: 'Weekly standup',
      date: '2026-04-06',
      time: '10:00',
      end: '10:30',
      repeat: 'FREQ=WEEKLY',
      skip: ['2026-04-13'],
      with: [],
      body: '',
      version: '1',
    };
    const entries = calendarEntries('2026-04-06', '2026-05-06', [series], [], [], []);
    const list = remindersFrom(entries, { ...ON, before: 10, morning: null }, new Date(2026, 3, 6, 8, 0));
    expect(list.map((r) => r.date)).toEqual(['2026-04-06', '2026-04-20', '2026-04-27', '2026-05-04']);
    // Later occurrences carry the series id so clicking opens that date in Calendar.
    expect(list[1]!.noteId).toBe('series-1');
  });

  it('handles daylight saving transitions cleanly (spring forward and fall back)', () => {
    vi.stubEnv('TZ', 'America/New_York');
    // Spring forward: 2026-03-08 02:00 EST -> 03:00 EDT.
    const springNow = new Date(2026, 2, 7, 12, 0);
    const springItems = [
      entry({ key: 'meeting:s1', noteId: 's1', title: 'Early call', date: '2026-03-08', time: '03:05', end: '03:30' }),
      entry({ key: 'meeting:s2', noteId: 's2', title: 'Morning sync', date: '2026-03-08', time: '10:00', end: '11:00' }),
      entry({ key: 'task:s3', kind: 'task', title: 'DST task', date: '2026-03-08', done: false }),
    ];
    const spring = remindersFrom(springItems, { ...ON, before: 10, morning: '08:00' }, springNow);
    // 10 real minutes before 03:05 EDT is 01:55 EST.
    expect(spring[0]!.at).toBe(new Date(2026, 2, 8, 3, 5).getTime() - 10 * 60_000);
    expect(new Date(spring[0]!.at).getHours()).toBe(1);
    expect(new Date(spring[0]!.at).getMinutes()).toBe(55);
    // Morning summary stays at 08:00 local wall clock, not 09:00.
    expect(spring[1]!.at).toBe(new Date(2026, 2, 8, 8, 0).getTime());
    expect(new Date(spring[1]!.at).getHours()).toBe(8);
    // 10:00 EDT meeting reminds at 09:50 EDT.
    expect(spring[2]!.at).toBe(new Date(2026, 2, 8, 9, 50).getTime());

    // Fall back: 2026-11-01 02:00 EDT -> 01:00 EST.
    const fallNow = new Date(2026, 9, 31, 12, 0);
    const fallItems = [
      entry({ key: 'meeting:f1', noteId: 'f1', title: 'Autumn sync', date: '2026-11-01', time: '10:00', end: '11:00' }),
      entry({ key: 'task:f2', kind: 'task', title: 'Fall task', date: '2026-11-01', done: false }),
    ];
    const fall = remindersFrom(fallItems, { ...ON, before: 10, morning: '08:00' }, fallNow);
    expect(fall[0]!.at).toBe(new Date(2026, 10, 1, 8, 0).getTime());
    expect(new Date(fall[0]!.at).getHours()).toBe(8);
    expect(fall[1]!.at).toBe(new Date(2026, 10, 1, 9, 50).getTime());
  });

  it('caps output at 200 soonest reminders within 30 days', () => {
    const now = new Date(2026, 3, 6, 0, 0);
    const items: CalendarEntry[] = [];
    for (let day = 0; day < 35; day++) {
      const d = new Date(2026, 3, 6 + day, 12, 0);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      for (let h = 8; h < 18; h++) {
        items.push(entry({ key: `meeting:${day}-${h}`, noteId: `m-${day}-${h}`, title: `Item ${day}-${h}`, date: iso, time: `${String(h).padStart(2, '0')}:00` }));
      }
    }
    const list = remindersFrom(items, { ...ON, before: 10, morning: null }, now);
    expect(list).toHaveLength(200);
    for (let i = 1; i < list.length; i++) {
      expect(list[i]!.at).toBeGreaterThanOrEqual(list[i - 1]!.at);
    }
    expect(list.at(-1)!.at).toBeLessThanOrEqual(new Date(2026, 4, 6, 0, 0).getTime());
  });
});

describe('missedReminders', () => {
  it('returns reminders missed while asleep only if the meeting has not ended', () => {
    const items = [
      entry({ key: 'meeting:ongoing', noteId: 'ongoing', title: 'Ongoing', date: '2026-04-06', time: '14:00', end: '15:00' }),
      entry({ key: 'meeting:ended', noteId: 'ended', title: 'Ended', date: '2026-04-06', time: '14:00', end: '14:15' }),
      entry({ key: 'meeting:overnight', noteId: 'overnight', title: 'Night', date: '2026-04-06', time: '23:30', end: '00:30', endDate: '2026-04-07' }),
    ];
    const sleptAt = new Date(2026, 3, 6, 13, 45);
    const wokeAt = new Date(2026, 3, 6, 14, 20);
    const missed = missedReminders(items, { ...ON, before: 10, morning: null }, sleptAt, wokeAt, 'en-GB');
    expect(missed.map((r) => r.noteId)).toEqual(['ongoing']);
    expect(missed[0]!.title).toBe('Ongoing now');

    // Waking during overnight meeting after midnight still shows it; after 00:30 does not.
    const sleptNight = new Date(2026, 3, 6, 23, 10);
    expect(missedReminders(items, { ...ON, before: 10, morning: null }, sleptNight, new Date(2026, 3, 7, 0, 10)).map((r) => r.noteId)).toEqual(['overnight']);
    expect(missedReminders(items, { ...ON, before: 10, morning: null }, sleptNight, new Date(2026, 3, 7, 0, 35))).toEqual([]);
  });

  it('normalizes partial or invalid reminder settings', () => {
    expect(reminderSettings(undefined)).toEqual(DEFAULT_REMINDERS);
    expect(reminderSettings({ on: true, before: -5, morning: 'bad' })).toEqual({ on: true, before: 10, linked: true, morning: '08:00' });
    expect(reminderSettings({ on: false, before: 1440, linked: false, morning: null })).toEqual({ on: false, before: 1440, linked: false, morning: null });
  });
});
