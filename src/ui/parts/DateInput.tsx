import { useRef } from 'react';
import { shortDate } from './format';

/**
 * A date shown as `15 Dec`. The button opens the system date picker; the native field behind it
 * is never shown, because it writes dates as `mm/dd/yyyy`.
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
  const shown = value ? shortDate(value) : 'Add date';

  return (
    <span className="date-field">
      <button
        type="button"
        className={value ? className : `${className} is-empty`}
        aria-label={`${label}: ${shown}`}
        data-date={label}
        onClick={() => field.current?.showPicker()}
      >
        {shown}
      </button>
      <input
        ref={field}
        type="date"
        className="date-native"
        tabIndex={-1}
        aria-hidden="true"
        value={value}
        onChange={(event) => onCommit(event.target.value)}
      />
    </span>
  );
}
