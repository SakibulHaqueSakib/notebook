import { expect, it } from 'vitest';
import { MAX_EVENTS, readIcs, windowOf } from './ics';

const NOW = new Date(2027, 2, 15);
const calendar = (...parts: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...parts, 'END:VCALENDAR', ''].join('\r\n');
const event = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const read = (...events: string[]) => readIcs(calendar(...events), NOW).events;
const starts = (...events: string[]) => read(...events).map((e) => e.start);
/** A time on this device's clock, as it is kept. */
const local = (month: number, day: number, hour: number) => new Date(2027, month - 1, day, hour).toISOString().slice(0, 19) + 'Z';

const GOOGLE = calendar(
  'PRODID:-//Google Inc//Google Calendar 70.9054//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Lab\\, group A', 'X-WR-TIMEZONE:Europe/London',
  ['BEGIN:VTIMEZONE', 'TZID:Europe/London', 'X-LIC-LOCATION:Europe/London',
    'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0100', 'TZNAME:BST', 'DTSTART:19700329T010000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
    'BEGIN:STANDARD', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0000', 'TZNAME:GMT', 'DTSTART:19701025T020000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
    'END:VTIMEZONE'].join('\r\n'),
  // Every week across the change of the clocks, one date left out, one moved.
  event('DTSTART;TZID=Europe/London:20270318T100000', 'DTEND;TZID=Europe/London:20270318T110000', 'RRULE:FREQ=WEEKLY;UNTIL=20270415T090000Z;BYDAY=TH',
    'EXDATE;TZID=Europe/London:20270325T100000', 'DTSTAMP:20270301T000000Z', 'UID:weekly@google.com', 'LOCATION:Room 2\\, west', 'SUMMARY:Group mee', ' ting',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:This is a reminder', 'TRIGGER:-P0DT0H10M0S', 'END:VALARM'),
  event('DTSTART;TZID=Europe/London:20270402T140000', 'DTEND;TZID=Europe/London:20270402T153000', 'RECURRENCE-ID;TZID=Europe/London:20270401T100000',
    'UID:weekly@google.com', 'SUMMARY:Group meeting (moved)', 'DESCRIPTION:Not kept', 'ATTENDEE:mailto:someone@example.invalid'),
  event('DTSTART:20270408T090000Z', 'DTEND:20270408T100000Z', 'RECURRENCE-ID;TZID=Europe/London:20270408T100000', 'UID:weekly@google.com', 'STATUS:CANCELLED', 'SUMMARY:Group meeting'),
  event('DTSTART;VALUE=DATE:20270503', 'DTEND;VALUE=DATE:20270506', 'UID:days@google.com', 'SUMMARY:Conference'),
  event('DTSTART:20270320T120000Z', 'DURATION:PT45M', 'UID:no-title@google.com'),
  event('DTSTART:20270321T120000Z', 'DTEND:20270321T130000Z', 'UID:off@google.com', 'STATUS:CANCELLED', 'SUMMARY:Called off'),
);

it('reads a Google calendar', () => {
  const { name, events } = readIcs(GOOGLE, NOW);
  expect(name).toBe('Lab, group A');
  expect(events).toEqual([
    { title: 'Group meeting', start: '2027-03-18T10:00:00Z', end: '2027-03-18T11:00:00Z', place: 'Room 2, west' },
    { title: 'Busy', start: '2027-03-20T12:00:00Z', end: '2027-03-20T12:45:00Z' },
    { title: 'Group meeting (moved)', start: '2027-04-02T13:00:00Z', end: '2027-04-02T14:30:00Z' },
    { title: 'Group meeting', start: '2027-04-15T09:00:00Z', end: '2027-04-15T10:00:00Z', place: 'Room 2, west' },
    { title: 'Conference', start: '2027-05-03', end: '2027-05-05' },
  ]);
});

const zone = (tzid: string, ...offsets: string[]) => ['BEGIN:VTIMEZONE', `TZID:${tzid}`,
  'BEGIN:STANDARD', 'DTSTART:16010101T000000', `TZOFFSETFROM:${offsets[0]}`, `TZOFFSETTO:${offsets[0]}`, 'END:STANDARD', 'END:VTIMEZONE'].join('\r\n');

it('reads an Outlook calendar, with zones of its own and Windows names', () => {
  expect(read(
    zone('China Standard Time', '+0800'),
    // Its own description wins over the name.
    zone('Eastern Standard Time', '+0200'),
    event('UID:040000008200E00074C5', 'SUMMARY;LANGUAGE=en-us:Seminar', 'DTSTART;TZID=China Standard Time:20270310T090000', 'DTEND;TZID=China Standard Time:20270310T100000',
      'CLASS:PUBLIC', 'PRIORITY:5', 'TRANSP:OPAQUE', 'STATUS:CONFIRMED', 'X-MICROSOFT-CDO-BUSYSTATUS:BUSY', 'X-MICROSOFT-CDO-ALLDAYEVENT:FALSE'),
    event('UID:a', 'SUMMARY:Own zone', 'DTSTART;TZID=Eastern Standard Time:20270311T090000', 'DTEND;TZID=Eastern Standard Time:20270311T100000'),
    // No description: the Windows name, in summer time.
    event('UID:b', 'SUMMARY:Windows', 'DTSTART;TZID=Pacific Standard Time:20270601T090000', 'DTEND;TZID=Pacific Standard Time:20270601T100000'),
    event('UID:c', 'SUMMARY:IANA', 'DTSTART;TZID=Asia/Kolkata:20270602T090000', 'DTEND;TZID=Asia/Kolkata:20270602T100000'),
  ).map((e) => e.start)).toEqual(['2027-03-10T01:00:00Z', '2027-03-11T07:00:00Z', '2027-06-01T16:00:00Z', '2027-06-02T03:30:00Z']);
});

it('takes floating times and unknown zones on the device’s clock', () => {
  expect(starts(event('UID:a', 'DTSTART:20270310T090000'), event('UID:b', 'DTSTART;TZID=Nowhere Time:20270311T090000'))).toEqual([local(3, 10, 9), local(3, 11, 9)]);
});

it('takes added and left out dates, and moved ones that come into the window from outside', () => {
  expect(starts(
    event('UID:a', 'DTSTART;VALUE=DATE:20270301', 'RRULE:FREQ=DAILY;COUNT=4', 'EXDATE;VALUE=DATE:20270302,20270303', 'RDATE;VALUE=DATE:20270320,20270322'),
  )).toEqual(['2027-03-01', '2027-03-04', '2027-03-20', '2027-03-22']);
  expect(starts(
    event('UID:b', 'DTSTART;VALUE=DATE:20200105', 'RRULE:FREQ=YEARLY;UNTIL=20220105'),
    event('UID:b', 'RECURRENCE-ID;VALUE=DATE:20210105', 'DTSTART;VALUE=DATE:20270309'),
  )).toEqual(['2027-03-09']);
  // A series from long ago still counts from its start.
  expect(starts(event('UID:c', 'DTSTART;VALUE=DATE:20200106', 'RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20270125'))).toEqual(['2027-01-11', '2027-01-25']);
});

/** What Python's `dateutil` gives in the window: how many dates, the first four and the last. */
const DATEUTIL: [rule: string, start: string, count: number, dates: string][] = [
  ['FREQ=DAILY;BYMONTHDAY=-1', '20260131', 16, '27-01-31 27-02-28 27-03-31 27-04-30 .. 28-04-30'],
  ['FREQ=DAILY;INTERVAL=3;BYDAY=SA,SU;COUNT=200', '20260103', 46, '27-01-10 27-01-16 27-01-31 27-02-06 .. 28-04-22'],
  ['FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29', '20260101', 1, '28-02-29'],
  ['FREQ=WEEKLY;BYDAY=MO,FR;BYSETPOS=-1', '20260102', 70, '27-01-01 27-01-08 27-01-15 27-01-22 .. 28-04-28'],
  ['FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=TU,SU;COUNT=40', '20261201', 35, '27-01-10 27-01-12 27-01-24 27-01-26 .. 27-09-05'],
  ['FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;COUNT=40', '20261201', 35, '27-01-03 27-01-12 27-01-17 27-01-26 .. 27-08-29'],
  ['FREQ=WEEKLY;BYMONTH=1,7;INTERVAL=3', '20240219', 4, '27-01-04 27-01-25 27-07-12 28-01-17'],
  ['FREQ=MONTHLY;BYMONTHDAY=31', '20250131', 9, '27-01-31 27-03-31 27-05-31 27-07-31 .. 28-03-31'],
  ['FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1', '20260131', 16, '27-01-31 27-02-28 27-03-31 27-04-30 .. 28-04-30'],
  ['FREQ=MONTHLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1,-2', '20250301', 16, '27-01-28 27-01-29 27-03-30 27-03-31 .. 28-03-31'],
  ['FREQ=MONTHLY;BYDAY=5MO,-1SU', '20250101', 21, '27-01-31 27-02-28 27-03-28 27-03-29 .. 28-04-30'],
  ['FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13', '20240913', 1, '27-08-13'],
  ['FREQ=MONTHLY;BYDAY=2TU;COUNT=40', '20240109', 4, '27-01-12 27-02-09 27-03-09 27-04-13'],
  ['FREQ=YEARLY;BYMONTHDAY=1;COUNT=6', '20260101', 0, ''],
  ['FREQ=YEARLY;INTERVAL=2;BYMONTH=1,3;BYMONTHDAY=-1', '20260131', 2, '28-01-31 28-03-31'],
  ['FREQ=YEARLY;BYDAY=20MO', '20240513', 1, '27-05-17'],
  ['FREQ=YEARLY;BYDAY=-1FR', '20241227', 1, '27-12-31'],
  ['FREQ=YEARLY;BYMONTH=3,9;BYDAY=SU;BYSETPOS=2', '20250309', 2, '27-03-14 28-03-12'],
  ['FREQ=YEARLY;BYDAY=TU,TH;BYSETPOS=3,-3', '20250102', 3, '27-01-12 27-12-23 28-01-11'],
  ['FREQ=YEARLY;BYMONTH=11;BYDAY=4TH;UNTIL=20271231', '20201126', 1, '27-11-25'],
  ['FREQ=YEARLY', '20240229', 1, '28-02-29'],
];

it.each(DATEUTIL)('gives the dates of %s from %s as dateutil does', (rule, day, count, dates) => {
  const got = starts(event('UID:a', `DTSTART;VALUE=DATE:${day}`, `RRULE:${rule}`)).map((d) => d.slice(2));
  expect([got.length, [...got.slice(0, 4), ...got.length > 4 ? ['..', got.at(-1)] : []].join(' ')]).toEqual([count, dates]);
});

it('begins a rule by the hour or shorter near the window, or leaves it out', () => {
  const some = (rule: string) => read(event('UID:a', 'DTSTART:20180101T000000Z', `RRULE:${rule}`)).map((e) => e.start);
  for (const rule of ['FREQ=HOURLY;COUNT=10000000', 'FREQ=HOURLY;BYMINUTE=0,30', 'FREQ=MINUTELY;COUNT=10000000', 'FREQ=SECONDLY']) {
    expect(some(rule).some((s) => Math.abs(Date.parse(s) - NOW.getTime()) < 3_600_000), rule).toBe(true);
  }
  // Its COUNT is used up long ago, or cannot be counted on from a later day.
  expect(some('FREQ=HOURLY;COUNT=100')).toEqual([]);
  expect(some('FREQ=HOURLY;BYMINUTE=0,30;COUNT=10000000')).toEqual([]);
});

it('moves a time that the clock skips on by the length of the gap', () => {
  const newYork = ['BEGIN:VTIMEZONE', 'TZID:America/New_York',
    'BEGIN:DAYLIGHT', 'DTSTART:20070311T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'END:DAYLIGHT',
    'BEGIN:STANDARD', 'DTSTART:20071104T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'END:STANDARD',
    'END:VTIMEZONE'].join('\r\n');
  const daily = event('UID:a', 'DTSTART;TZID=America/New_York:20270313T023000', 'RRULE:FREQ=DAILY;COUNT=3');
  const want = ['2027-03-13T07:30:00Z', '2027-03-14T07:30:00Z', '2027-03-15T06:30:00Z'];
  expect(starts(newYork, daily)).toEqual(want);
  expect(starts(daily)).toEqual(want);
  expect(starts(event('UID:b', 'DTSTART;TZID=Europe/Berlin:20270328T023000'))).toEqual(['2027-03-28T01:30:00Z']);
});

it('calls a date off without a start of its own, and takes the end a period gives', () => {
  expect(starts(
    event('UID:a', 'DTSTART;VALUE=DATE:20270301', 'RRULE:FREQ=DAILY;COUNT=3'),
    event('UID:a', 'RECURRENCE-ID;VALUE=DATE:20270302', 'STATUS:CANCELLED'),
  )).toEqual(['2027-03-01', '2027-03-03']);
  expect(read(event('UID:b', 'DTSTART:20270301T100000Z', 'DTEND:20270301T110000Z',
    'RDATE;VALUE=PERIOD:20270302T100000Z/20270302T150000Z,20270303T100000Z/PT30M')).map((e) => e.end))
    .toEqual(['2027-03-01T11:00:00Z', '2027-03-02T15:00:00Z', '2027-03-03T10:30:00Z']);
});

it('keeps 300 letters, and nothing that carries a part of the link', () => {
  const secrets = ['private-0123456789abcdef'];
  const { name, events } = readIcs(calendar('X-WR-CALNAME:at https://example.invalid/PRIVATE-0123456789abcdef/a.ics',
    // Cut short, the end of the link would be left: the whole line is looked at first.
    event('UID:a', 'DTSTART;VALUE=DATE:20270301', `SUMMARY:${'x'.repeat(290)} private-0123456789abcdef`, `LOCATION:${'y'.repeat(400)}`)), NOW, new Set(), () => {}, secrets);
  expect(name).toBeUndefined();
  expect(events).toEqual([{ title: 'Busy', start: '2027-03-01', end: '2027-03-01', place: 'y'.repeat(300) }]);
});

it('loses one bad event only, and refuses a file that is cut off or is no calendar', () => {
  expect(starts(
    event('UID:a', 'DTSTART:not a time'),
    event('UID:b', 'DTSTART;VALUE=DATE:20270310', 'RRULE:FREQ=SOMETIMES'),
    event('this line is broken'),
    event('UID:c', 'DTSTART;VALUE=DATE:20270311'),
  )).toContain('2027-03-11');
  expect(() => readIcs(GOOGLE.slice(0, GOOGLE.length / 2), NOW)).toThrow();
  expect(() => readIcs('hello', NOW)).toThrow();
});

it('keeps the window and at most 10 000 events, the nearest ones', () => {
  expect(windowOf(NOW)).toEqual({ first: '2027-01-01', last: '2028-04-30' });
  expect(starts(event('UID:a', 'DTSTART;VALUE=DATE:20261231'), event('UID:b', 'DTSTART;VALUE=DATE:20261231', 'DTEND;VALUE=DATE:20270102'),
    event('UID:c', 'DTSTART;VALUE=DATE:20280501'))).toEqual(['2026-12-31']);
  const daily = Array.from({ length: 30 }, (_, i) => event(`UID:${i}`, 'DTSTART;VALUE=DATE:20270101', 'RRULE:FREQ=DAILY'));
  const events = read(...daily);
  expect(events).toHaveLength(MAX_EVENTS);
  expect(events.some((e) => e.start === '2027-03-15')).toBe(true);
});

it('gives a series that is skipped its first date only, and says which one it works on', () => {
  const text = calendar(event('UID:a', 'DTSTART;VALUE=DATE:20270301', 'RRULE:FREQ=DAILY;COUNT=3'), event('UID:b', 'DTSTART;VALUE=DATE:20270401', 'RRULE:FREQ=DAILY;COUNT=2'));
  const seen: number[] = [];
  const read = readIcs(text, NOW, new Set([0]), (at) => seen.push(at));
  expect(read.events.map((e) => e.start)).toEqual(['2027-03-01', '2027-04-01', '2027-04-02']);
  expect([seen, read.unread]).toEqual([[1], true]);
});
