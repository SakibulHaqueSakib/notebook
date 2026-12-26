import ICAL from 'ical.js';
import type { IsoDate } from '../shared/types';

/**
 * The rules a meeting may have. Only these: with others (a 30 February every day) ical.js never comes back,
 * and with BYSETPOS its dates are wrong.
 */
const RULE = /^FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)(?:;INTERVAL=[1-9]\d?)?(?:;BYDAY=(?:MO|TU|WE|TH|FR|SA|SU)(?:,(?:MO|TU|WE|TH|FR|SA|SU))*|;BYDAY=(?:[1-4]|-1)(?:MO|TU|WE|TH|FR|SA|SU)|;BYMONTHDAY=-1)?(?:;UNTIL=\d{8}|;COUNT=[1-9]\d{0,2})?$/;
export const isRepeat = (rule: unknown): rule is string => typeof rule === 'string' && RULE.test(rule)
  && (/;BYDAY=-?\d|;BYMONTHDAY/.test(rule) ? rule.startsWith('FREQ=MONTHLY') : !rule.includes(';BYDAY') || rule.startsWith('FREQ=WEEKLY'));

/** The dates of a series from `from` to `to`, both included. `start` is always one of them, as the first. */
export function repeatDates(rule: string, start: IsoDate, from: IsoDate, to: IsoDate, skip: readonly IsoDate[] = []): IsoDate[] {
  const dates = new Set([start]);
  if (isRepeat(rule)) {
    const recur = ICAL.Recur.fromString(rule);
    const first = ICAL.Time.fromDateString(start);
    // Keep one interval before the window for other weekdays in the same week.
    if (!recur.count && from > start && (recur.freq === 'DAILY' || recur.freq === 'WEEKLY')) {
      const days = recur.interval * (recur.freq === 'DAILY' ? 1 : 7);
      const steps = Math.floor((Date.parse(from) - Date.parse(start)) / (86_400_000 * days));
      if (steps > 1) first.adjust((steps - 1) * days, 0, 0, 0);
    }
    const next = recur.iterator(first);
    for (let i = 0; i < 20_000; i++) {
      const date = next.next()?.toString();
      if (!date || date > to) break;
      dates.add(date);
    }
  }
  return [...dates].filter((date) => date >= from && date <= to && !skip.includes(date));
}
