import { useEffect, useState } from 'react';
import { isRepeat } from '../../core/repeat';
import { countOf, preserveEnd, repeatBase, repeatChoices, repeatEndProblem, repeatNote, repeatWords, untilOf, withCount, withUntil } from '../../core/repeatWords';
import type { IsoDate } from '../../shared/types';
import { DateInput } from '../parts';

/** Repeat rule selector + optional end date. Used in EntryDialog, QuickAdd, and Meetings. */
export function RepeatField({
  date,
  value,
  onChange,
  onProblem,
  initialEndMode,
  compact = false,
}: {
  date: IsoDate;
  value: string | null | undefined;
  onChange: (next: string | null) => void;
  /** Reports validation problems (missing end date, or end before start) to an enclosing form. */
  onProblem?: (problem: string | null) => void;
  /** Used when reopening an unsaved draft that had "On a date" selected with no date yet. */
  initialEndMode?: 'never' | 'until' | 'count';
  compact?: boolean;
}) {
  const rule = value && isRepeat(value) ? value : null;
  const base = rule ? repeatBase(rule) : '';
  const until = untilOf(rule);
  const count = countOf(rule);

  const [pickingEnd, setPickingEnd] = useState(() => initialEndMode === 'until' && !until);
  const [badEndDate, setBadEndDate] = useState<IsoDate | null>(null);
  const endMode: 'never' | 'until' | 'count' = pickingEnd || !!until || !!badEndDate ? 'until' : count ? 'count' : 'never';
  const showEndDate = endMode === 'until';
  const shownUntil = badEndDate ?? until ?? '';
  const endProblem = rule ? repeatEndProblem(endMode, shownUntil || null, date) : null;

  useEffect(() => {
    onProblem?.(endProblem);
  }, [onProblem, endProblem]);

  const choices = repeatChoices(date);
  const custom = base && !choices.some((c) => c.rule === base) ? repeatWords(base, date) : null;
  const note = repeatNote(rule, date);

  const pickRule = (nextBase: string) => {
    if (!nextBase) {
      setPickingEnd(false);
      setBadEndDate(null);
      onChange(null);
      return;
    }
    onChange(preserveEnd(nextBase, rule));
  };

  const pickEndMode = (mode: 'never' | 'until' | 'count') => {
    if (!rule) return;
    if (mode === 'never') {
      setPickingEnd(false);
      setBadEndDate(null);
      onChange(repeatBase(rule));
    } else if (mode === 'count') {
      setPickingEnd(false);
      setBadEndDate(null);
      if (count) onChange(withCount(rule, count));
    } else {
      setPickingEnd(true);
      setBadEndDate(null);
    }
  };

  const commitEndDate = (nextDate: string) => {
    if (!rule) return;
    if (!nextDate) {
      setPickingEnd(true);
      setBadEndDate(null);
      if (until) onChange(repeatBase(rule));
      return;
    }
    if (nextDate < date) {
      setPickingEnd(true);
      setBadEndDate(nextDate);
      return;
    }
    setPickingEnd(false);
    setBadEndDate(null);
    onChange(withUntil(rule, nextDate));
  };

  return (
    <div className={compact ? 'repeat-field repeat-field--compact' : 'repeat-field'}>
      <select
        className="select"
        aria-label="Repeat"
        value={base}
        onChange={(e) => pickRule(e.target.value)}
      >
        {choices.map((c) => (
          <option key={c.rule ?? 'none'} value={c.rule ?? ''}>
            {c.label}
          </option>
        ))}
        {custom && <option value={base}>{custom}</option>}
      </select>
      {rule && (
        <div className="repeat-end-row">
          <label className="repeat-end-label">
            <span className="prop-label">Ends</span>
            <select
              className="select"
              aria-label="Repeat ends"
              value={endMode}
              onChange={(e) => pickEndMode(e.target.value as 'never' | 'until' | 'count')}
            >
              <option value="never">Never</option>
              <option value="until">On a date</option>
              {count && (
                <option value="count">
                  After {count} {count === 1 ? 'time' : 'times'}
                </option>
              )}
            </select>
          </label>
          {showEndDate && (
            <DateInput
              value={shownUntil}
              label="Repeat end date"
              className="input date-btn date-btn--form"
              onCommit={commitEndDate}
            />
          )}
        </div>
      )}
      {endProblem && !onProblem && (
        <p className="error-line" role="alert">
          {endProblem}
        </p>
      )}
      {note && <p className="field-note">{note}</p>}
    </div>
  );
}
