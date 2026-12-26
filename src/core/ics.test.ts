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

it('gets right the monthly and yearly rules that ical.js gets wrong', () => {
  const dates = (rule: string, day = '20270129') => starts(event('UID:a', `DTSTART;VALUE=DATE:${day}`, `RRULE:${rule}`)).map((d) => d.slice(5)).join(' ');
  // Outlook: "day 31, or the last day of a shorter month", and "the last weekday".
  expect(dates('FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1;COUNT=4', '20270131')).toBe('01-31 02-28 03-31 04-30');
  expect(dates('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=4')).toBe('01-29 02-26 03-31 04-30');
  expect(dates('FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2;COUNT=3', '20270112')).toBe('01-12 02-09 03-09');
  expect(dates('FREQ=MONTHLY;BYDAY=MO;BYMONTHDAY=1,2,3,4,5,6,7;COUNT=2', '20270301')).toBe('03-01 04-05');
  expect(dates('FREQ=YEARLY;BYMONTH=3;BYDAY=SU;BYSETPOS=-1', '20270328')).toBe('03-28 03-26');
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
  expect(readIcs(text, NOW, new Set([0]), (at) => seen.push(at)).events.map((e) => e.start)).toEqual(['2027-03-01', '2027-04-01', '2027-04-02']);
  expect(seen).toEqual([1]);
});
