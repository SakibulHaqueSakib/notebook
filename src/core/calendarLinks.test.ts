import { expect, it } from 'vitest';
import { canLinkSeriesToGoogle, googleCalendarUrl, outlookCalendarUrl } from './calendarLinks';

it('builds a Google Calendar link with local times, zone, location and repeat', () => {
  const url = googleCalendarUrl(
    {
      title: 'Lab & stats meeting',
      date: '2027-01-12',
      time: '10:30',
      end: '11:45',
      place: 'Room 304 / B',
      repeat: 'FREQ=WEEKLY;INTERVAL=2',
    },
    'Etc/GMT+5',
  );
  expect(url).toContain('https://calendar.google.com/calendar/render?action=TEMPLATE');
  expect(url).toContain('text=Lab%20%26%20stats%20meeting');
  expect(url).toContain('dates=20270112T103000%2F20270112T114500');
  // A + in a time zone must be encoded as %2B.
  expect(url).toContain('ctz=Etc%2FGMT%2B5');
  expect(url).toContain('location=Room%20304%20%2F%20B');
  expect(url).toContain('recur=RRULE%3AFREQ%3DWEEKLY%3BINTERVAL%3D2');
});

it('handles whole-day, multi-day, default end and overnight events in Google Calendar', () => {
  const whole = googleCalendarUrl({ title: 'Field day', date: '2027-03-31' }, 'UTC');
  expect(whole).toContain('dates=20270331%2F20270401');
  expect(whole).not.toContain('ctz=');

  const multi = googleCalendarUrl({ title: 'Workshop', date: '2027-03-30', endDate: '2027-04-01' }, 'UTC');
  expect(multi).toContain('dates=20270330%2F20270402');

  const noEnd = googleCalendarUrl({ title: 'Late check', date: '2027-03-31', time: '23:30' }, 'UTC');
  expect(noEnd).toContain('dates=20270331T233000%2F20270401T003000');

  const overnight = googleCalendarUrl({ title: 'Night watch', date: '2027-03-31', time: '22:00', end: '01:00' }, 'UTC');
  expect(overnight).toContain('dates=20270331T220000%2F20270401T010000');
});

it('builds Outlook links for work and personal accounts without repeat', () => {
  const work = outlookCalendarUrl({
    title: 'Supervision + review',
    date: '2027-01-12',
    time: '14:00',
    end: '15:00',
    place: 'Room 2',
    repeat: 'FREQ=WEEKLY',
  });
  expect(work).toMatch(/^https:\/\/outlook\.office\.com\/calendar\/0\/deeplink\/compose\?/);
  expect(work).toContain('subject=Supervision%20%2B%20review');
  expect(work).toContain('startdt=2027-01-12T14%3A00%3A00');
  expect(work).toContain('enddt=2027-01-12T15%3A00%3A00');
  expect(work).toContain('allday=false');
  expect(work).toContain('location=Room%202');
  expect(work).not.toContain('FREQ=');

  const personal = outlookCalendarUrl({ title: 'Conference', date: '2027-05-01', endDate: '2027-05-03' }, { personal: true });
  expect(personal).toMatch(/^https:\/\/outlook\.live\.com\/calendar\/0\/deeplink\/compose\?/);
  expect(personal).toContain('startdt=2027-05-01');
  expect(personal).toContain('enddt=2027-05-04');
  expect(personal).toContain('allday=true');
});

it('disables Google web link when a repeating series has skips or written dates of its own', () => {
  expect(canLinkSeriesToGoogle({ repeat: 'FREQ=WEEKLY' }, false)).toBe(true);
  expect(canLinkSeriesToGoogle({ repeat: 'FREQ=WEEKLY', skip: ['2027-01-12'] }, false)).toBe(false);
  expect(canLinkSeriesToGoogle({ repeat: 'FREQ=WEEKLY' }, true)).toBe(false);
  expect(canLinkSeriesToGoogle({ repeat: null }, true)).toBe(true);
});
