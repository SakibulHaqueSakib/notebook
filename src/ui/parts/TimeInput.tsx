import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Native time input. It saves only what the user typed, not at each digit: when the field is left, at Enter, and when it
 * goes away (another screen or meeting, the window closing). Until then it follows the desk.
 */
export function TimeInput({
  label,
  value,
  disabled,
  required,
  className = 'input',
  onCommit,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  /** Left empty or half typed, it goes back to the time before. */
  required?: boolean;
  className?: string;
  onCommit: (next: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const typed = useRef<string | null>(null);
  const latest = useRef({ value, onCommit });
  useLayoutEffect(() => {
    latest.current = { value, onCommit };
  });
  useEffect(() => {
    if (ref.current && typed.current === null) ref.current.value = value;
  }, [value]);
  const commit = useCallback(() => {
    const next = typed.current;
    typed.current = null;
    if (required && !next) {
      if (ref.current) ref.current.value = latest.current.value;
      return;
    }
    if (next !== null && next !== latest.current.value) latest.current.onCommit(next);
  }, [required]);
  useEffect(() => {
    // As for typed words (App.tsx): a closing window, and a phone that puts the app out of sight.
    const hidden = () => document.hidden && commit();
    window.addEventListener('beforeunload', commit);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('beforeunload', commit);
      document.removeEventListener('visibilitychange', hidden);
      commit();
    };
  }, [commit]);
  return (
    <input
      ref={ref}
      type="time"
      className={className}
      aria-label={label}
      disabled={disabled}
      defaultValue={value}
      onChange={(e) => (typed.current = e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          typed.current = null;
          e.currentTarget.value = value;
        }
      }}
    />
  );
}
