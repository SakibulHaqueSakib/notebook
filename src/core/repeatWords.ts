import type { IsoDate } from '../shared/types';
import { isRepeat } from './repeat';

export interface RepeatChoice {
  rule: string | null;
  label: string;
  note?: string;
}

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const NTH_WORDS: Record<number, string> = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', [-1]: 'last' };

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function partsOf(date: IsoDate) {
  const m = ISO.exec(date);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const weekday = at.getUTCDay();
  const nth = Math.ceil(day / 7);
  return { year, month, day, weekday, lastDay, nthCode: nth <= 4 ? nth : -1 };
}

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const mod10 = n % 10;
  return `${n}${mod10 === 1 ? 'st' : mod10 === 2 ? 'nd' : mod10 === 3 ? 'rd' : 'th'}`;
}

function formatDate(date: IsoDate): string {
  const p = partsOf(date);
  return p ? `${p.day} ${MONTHS[p.month - 1]} ${p.year}` : date;
}

const parseRule = (rule: string) =>
  Object.fromEntries(rule.split(';').map((part) => part.split('=') as [string, string]));

/** Extract `UNTIL` as `YYYY-MM-DD`, or null. */
export function untilOf(rule: string | null | undefined): IsoDate | null {
  if (!rule) return null;
  const m = /;UNTIL=(\d{4})(\d{2})(\d{2})(?:$|;)/.exec(rule);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** Extract `COUNT` as a positive integer, or null. */
export function countOf(rule: string | null | undefined): number | null {
  if (!rule) return null;
  const m = /;COUNT=([1-9]\d{0,2})(?:$|;)/.exec(rule);
  return m ? Number(m[1]) : null;
}

/** Rule without `UNTIL` or `COUNT`. */
export const repeatBase = (rule: string): string => rule.replace(/;(?:UNTIL=\d{8}|COUNT=\d+)/g, '');

/** Set or clear `UNTIL` on a rule (drops `COUNT`, which cannot stand beside `UNTIL`). */
export function withUntil(rule: string, date: IsoDate | null): string {
  const base = repeatBase(rule);
  if (!date || !ISO.test(date)) return base;
  return `${base};UNTIL=${date.replace(/-/g, '')}`;
}

/** Set or clear `COUNT` on a rule (drops `UNTIL`). */
export function withCount(rule: string, count: number | null): string {
  const base = repeatBase(rule);
  if (!count || !Number.isInteger(count) || count < 1 || count > 999) return base;
  return `${base};COUNT=${count}`;
}

/** Carry `UNTIL` or `COUNT` from `previous` onto `nextBase` when only the rhythm changes. */
export function preserveEnd(nextBase: string, previous: string | null | undefined): string {
  const until = untilOf(previous);
  if (until) return withUntil(nextBase, until);
  const count = countOf(previous);
  if (count) return withCount(nextBase, count);
  return repeatBase(nextBase);
}

/** Plain-word problem when an end date is missing or earlier than the first date. */
export function repeatEndProblem(endMode: 'never' | 'until' | 'count', until: IsoDate | null, startDate: IsoDate): string | null {
  if (endMode !== 'until') return null;
  if (!until || !ISO.test(until)) return 'Choose an end date.';
  if (ISO.test(startDate) && until < startDate) return 'The end is before the first date.';
  return null;
}

/** Plain-word choices for a meeting starting on `date`. */
export function repeatChoices(date: IsoDate): RepeatChoice[] {
  const p = partsOf(date);
  const choices: RepeatChoice[] = [
    { rule: null, label: 'Does not repeat' },
    { rule: 'FREQ=DAILY', label: 'Every day' },
    { rule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', label: 'Every weekday' },
    { rule: 'FREQ=WEEKLY', label: 'Every week' },
    { rule: 'FREQ=WEEKLY;INTERVAL=2', label: 'Every 2 weeks' },
  ];
  if (p) {
    choices.push({
      rule: 'FREQ=MONTHLY',
      label: `Every month on the ${ordinal(p.day)}`,
      ...(p.day >= 29 ? { note: 'Shorter months are left out.' } : {}),
    });
    choices.push({
      rule: `FREQ=MONTHLY;BYDAY=${p.nthCode}${DAY_CODES[p.weekday]}`,
      label: `Every month on the ${NTH_WORDS[p.nthCode]} ${DAY_NAMES[p.weekday]}`,
    });
    if (p.day === p.lastDay) {
      choices.push({ rule: 'FREQ=MONTHLY;BYMONTHDAY=-1', label: 'Every month on the last day' });
    }
  } else {
    choices.push({ rule: 'FREQ=MONTHLY', label: 'Every month' });
  }
  choices.push({ rule: 'FREQ=YEARLY', label: 'Every year' });
  return choices;
}

/** A quiet note when a monthly rule on the 29th–31st skips shorter months. */
export function repeatNote(rule: string | null | undefined, date: IsoDate): string | null {
  if (!rule || !isRepeat(rule)) return null;
  const parts = parseRule(rule);
  if (parts['FREQ'] !== 'MONTHLY' || parts['BYDAY'] || parts['BYMONTHDAY']) return null;
  const p = partsOf(date);
  return p && p.day >= 29 ? 'Shorter months are left out.' : null;
}

/** Keep a date-dependent rule in step when the start date moves (e.g. second Tuesday -> third Thursday). */
export function followDate(rule: string | null | undefined, newDate: IsoDate): string | null {
  if (!rule) return null;
  if (!isRepeat(rule)) return rule;
  const p = partsOf(newDate);
  if (!p) return rule;
  const parts = parseRule(rule);
  if (parts['FREQ'] !== 'MONTHLY') return rule;
  if (parts['BYDAY']) {
    return rule.replace(/;BYDAY=-?\d[A-Z]{2}/, `;BYDAY=${p.nthCode}${DAY_CODES[p.weekday]}`);
  }
  if (parts['BYMONTHDAY'] === '-1' && p.day !== p.lastDay) {
    return rule.replace(';BYMONTHDAY=-1', '');
  }
  return rule;
}

const WEEKDAYS = new Set(['MO', 'TU', 'WE', 'TH', 'FR']);

/** Plain words for any rule `isRepeat()` allows. Empty string when there is no valid rule. */
export function repeatWords(rule: string | null | undefined, date?: IsoDate): string {
  if (!rule || !isRepeat(rule)) return '';
  const parts = parseRule(rule);
  const freq = parts['FREQ'];
  const interval = parts['INTERVAL'] ? Number(parts['INTERVAL']) : 1;
  const p = date ? partsOf(date) : null;

  let text = '';
  if (freq === 'DAILY') {
    text = interval === 1 ? 'Every day' : `Every ${interval} days`;
  } else if (freq === 'WEEKLY') {
    const byDay = parts['BYDAY'] ? parts['BYDAY'].split(',') : [];
    const isWeekdays = byDay.length === 5 && byDay.every((d) => WEEKDAYS.has(d)) && new Set(byDay).size === 5;
    if (isWeekdays && interval === 1) {
      text = 'Every weekday';
    } else {
      const base = interval === 1 ? 'Every week' : `Every ${interval} weeks`;
      if (byDay.length) {
        const names = byDay.map((code) => {
          const i = DAY_CODES.indexOf(code as (typeof DAY_CODES)[number]);
          return byDay.length === 1 ? DAY_NAMES[i] : DAY_SHORT[i];
        });
        text = `${base} on ${names.join(', ')}`;
      } else {
        text = base;
      }
    }
  } else if (freq === 'MONTHLY') {
    const base = interval === 1 ? 'Every month' : `Every ${interval} months`;
    if (parts['BYMONTHDAY'] === '-1') {
      text = `${base} on the last day`;
    } else if (parts['BYDAY']) {
      const m = /^(-?\d)([A-Z]{2})$/.exec(parts['BYDAY']);
      if (m) {
        const i = DAY_CODES.indexOf(m[2] as (typeof DAY_CODES)[number]);
        text = `${base} on the ${NTH_WORDS[Number(m[1])]} ${DAY_NAMES[i]}`;
      } else {
        text = base;
      }
    } else if (p) {
      text = `${base} on the ${ordinal(p.day)}`;
    } else {
      text = base;
    }
  } else if (freq === 'YEARLY') {
    text = interval === 1 ? 'Every year' : `Every ${interval} years`;
  }

  const until = untilOf(rule);
  if (until) text += `, until ${formatDate(until)}`;
  else if (parts['COUNT']) {
    const count = Number(parts['COUNT']);
    text += count === 1 ? ', once' : `, ${count} times`;
  }
  return text;
}
