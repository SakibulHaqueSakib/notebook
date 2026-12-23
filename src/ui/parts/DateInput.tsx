import { useEffect, useRef, useState } from 'react';

/** A date field that saves after a short pause, so typing a date does not save half of one. */
export function DateInput({
  value,
  label,
  className = 'input',
  onCommit,
}: {
  value: string;
  label: string;
  className?: string;
  /** `''` when the date was cleared. */
  onCommit: (value: string) => void;
}) {
  const [typed, setTyped] = useState(value);
  const [seen, setSeen] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pending = useRef<(() => void) | null>(null);
  if (seen !== value) {
    setSeen(value);
    setTyped(value);
  }
  const commit = () => {
    clearTimeout(timer.current);
    pending.current?.();
    pending.current = null;
  };
  // Leaving the screen must not drop a date that was just picked.
  useEffect(() => commit, []);

  return (
    <input
      type="date"
      className={className}
      aria-label={label}
      value={typed}
      onChange={(event) => {
        const next = event.target.value;
        setTyped(next);
        clearTimeout(timer.current);
        // Years still being typed (0002, 0020, ...) are not dates yet.
        if ((next && next < '1900') || next === value) return void (pending.current = null);
        pending.current = () => onCommit(next);
        // An emptied field waits until it is left: it may be half-way through retyping.
        if (next) timer.current = setTimeout(commit, 800);
      }}
      onBlur={commit}
      onKeyDown={(event) => event.key === 'Enter' && commit()}
    />
  );
}
