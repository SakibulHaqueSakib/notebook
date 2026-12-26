import { useState } from 'react';
import { isRepeat } from '../../core/repeat';
import { repeatBase, repeatChoices, repeatNote, repeatWords, untilOf, withUntil } from '../../core/repeatWords';
import type { IsoDate } from '../../shared/types';
import { DateInput } from '../parts';

/** Repeat rule selector + optional end date. Used in EntryDialog, QuickAdd, and Meetings. */
export function RepeatField({
  date,
  value,
  onChange,
  compact = false,
}: {
  date: IsoDate;
  value: string | null | undefined;
  onChange: (next: string | null) => void;
  compact?: boolean;
}) {
  const rule = value && isRepeat(value) ? value : null;
  const base = rule ? repeatBase(rule) : '';
  const until = untilOf(rule);
  const [pickingEnd, setPickingEnd] = useState(false);
  const showEndDate = !!until || pickingEnd;

  const choices = repeatChoices(date);
  const custom = base && !choices.some((c) => c.rule === base) ? repeatWords(base, date) : null;
  const note = repeatNote(rule, date);

  const pickRule = (nextBase: string) => {
    if (!nextBase) {
      setPickingEnd(false);
      onChange(null);
      return;
    }
    onChange(until ? withUntil(nextBase, until) : nextBase);
  };

  const pickEndMode = (mode: 'never' | 'until') => {
    if (!rule) return;
    if (mode === 'never') {
      setPickingEnd(false);
      if (until) onChange(withUntil(rule, null));
    } else {
      setPickingEnd(true);
    }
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
              value={showEndDate ? 'until' : 'never'}
              onChange={(e) => pickEndMode(e.target.value as 'never' | 'until')}
            >
              <option value="never">Never</option>
              <option value="until">On a date</option>
            </select>
          </label>
          {showEndDate && (
            <DateInput
              value={until ?? ''}
              label="Repeat end date"
              className="input date-btn date-btn--form"
              onCommit={(nextDate) => {
                if (!nextDate) {
                  setPickingEnd(false);
                  onChange(withUntil(rule, null));
                } else {
                  setPickingEnd(false);
                  onChange(withUntil(rule, nextDate));
                }
              }}
            />
          )}
        </div>
      )}
      {note && <p className="field-note">{note}</p>}
    </div>
  );
}
