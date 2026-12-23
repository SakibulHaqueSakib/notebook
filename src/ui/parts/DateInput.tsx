import { useRef, useState } from 'react';
import { Icon } from './bits';
import { parseDate, shortDate } from './format';

const HELP = 'Type a date like 24 Dec, 24/12, 2026-12-24 or tomorrow.';

/**
 * A date shown as `15 Dec`: type another, or pick one with the button beside it. The native field
 * behind the button is never shown, because it writes dates as `mm/dd/yyyy`.
 */
export function DateInput({
  value,
  label,
  className = 'input date-btn',
  onCommit,
}: {
  value: string;
  label: string;
  className?: string;
  /** `''` when the date was cleared. */
  onCommit: (value: string) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const words = useRef<HTMLInputElement>(null);
  const read = (text: string) => parseDate(text, new Date(), value ? new Date(`${value}T12:00:00`) : undefined);
  const shown = value ? shortDate(value) : '';
  const [typed, setTyped] = useState<string | null>(null);
  const classes = value ? className : `${className} is-empty`;

  /** False while the words are not a date: they stay, and a form around them will not save. */
  const commit = (box: HTMLInputElement) => {
    if (typed === null || typed === shown) {
      setTyped(null);
      return true;
    }
    const date = read(typed);
    if (date === null) return box.reportValidity();
    setTyped(null);
    if (date !== value) onCommit(date);
    return true;
  };

  return (
    <span className="date-field">
      <input
        ref={words}
        type="text"
        className={`${classes} date-text`}
        aria-label={label}
        data-date={label}
        placeholder="Add date"
        size={11}
        value={typed ?? shown}
        onFocus={(event) => event.target.select()}
        onChange={(event) => {
          setTyped(event.target.value);
          event.target.setCustomValidity(read(event.target.value) === null ? HELP : '');
        }}
        onBlur={(event) => void commit(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && typed !== null) {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.setCustomValidity('');
            setTyped(null);
          } else if (event.key === 'Enter' && typed !== null && typed !== shown) {
            // In a form, a second Enter saves: by then the date is taken.
            event.preventDefault();
            commit(event.currentTarget);
          }
        }}
      />
      <button
        type="button"
        className={`${classes} date-pick`}
        aria-label={`${label}: ${shown || 'Add date'}`}
        title="Pick a date"
        onClick={() => field.current?.showPicker()}
      >
        <Icon name="calendar" small />
      </button>
      <input
        ref={field}
        type="date"
        className="date-native"
        tabIndex={-1}
        aria-hidden="true"
        value={value}
        onChange={(event) => {
          setTyped(null);
          // The words that were not a date are gone: a form around them may save again.
          words.current?.setCustomValidity('');
          onCommit(event.target.value);
        }}
      />
    </span>
  );
}
