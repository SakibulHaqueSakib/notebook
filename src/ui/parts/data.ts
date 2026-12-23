/** Reading with re-read on `subscribe`, and the one place where problems are told. */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Desk, Result } from '../../shared/types';
import { useApp } from './context';

/**
 * Load from the desk, and load again after every change. `load` must be stable:
 * a function outside the component, or wrapped in `useCallback`.
 * `data` is undefined while the first load runs.
 */
export function useData<T>(load: (desk: Desk) => Promise<T>): { data: T | undefined; failed: boolean } {
  const { desk } = useApp();
  const [state, setState] = useState<{ load: unknown; data: T | undefined; failed: boolean }>({
    load: null,
    data: undefined,
    failed: false,
  });
  useEffect(() => {
    let latest = 0;
    let alive = true;
    const run = () => {
      const mine = ++latest;
      load(desk).then(
        (data) => {
          if (alive && mine === latest) setState({ load, data, failed: false });
        },
        () => {
          if (alive && mine === latest) setState((s) => ({ load, data: s.data, failed: true }));
        },
      );
    };
    run();
    const stop = desk.subscribe(run);
    return () => {
      alive = false;
      stop();
    };
  }, [desk, load]);
  return state.load === load ? state : { data: undefined, failed: false };
}

// ---------- The message at the bottom of the window ----------

let message = '';
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function notify(text: string): void {
  message = text;
  clearTimeout(timer);
  timer = setTimeout(() => {
    message = '';
    emit();
  }, 6000);
  emit();
}

export const useNotice = (): string => useSyncExternalStore(listen, () => message);

/** True if the change happened; otherwise the problem is shown. */
export function report<T>(result: Result<T>): result is { ok: true; value: T } {
  if (!result.ok) notify(result.problem.message);
  return result.ok;
}
