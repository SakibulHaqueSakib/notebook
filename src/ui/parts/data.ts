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
    let alive = true;
    let reading = false;
    let again = false;
    const run = async () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      do {
        again = false;
        try {
          const data = await load(desk);
          if (alive) setState({ load, data, failed: false });
        } catch {
          if (alive) setState((s) => ({ load, data: s.load === load ? s.data : undefined, failed: true }));
        }
      } while (alive && again);
      reading = false;
    };
    void run();
    const stop = desk.subscribe(() => void run());
    return () => {
      alive = false;
      stop();
    };
  }, [desk, load]);
  return state.load === load ? state : { data: undefined, failed: false };
}

// ---------- The message at the bottom of the window ----------

let message = '';
let action: { label: string; run: () => void } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const MAC = navigator.platform.startsWith('Mac');
/** The shortcut key as written on this computer: "Ctrl+" or the Mac's command sign. */
export const MOD = MAC ? '⌘' : 'Ctrl+';

export function notify(text: string, todo?: { label: string; run: () => void }): void {
  message = text;
  action = todo ?? null;
  clearTimeout(timer);
  timer = setTimeout(dismiss, todo ? 10_000 : 6000);
  emit();
}

export function dismiss(): void {
  message = '';
  action = null;
  emit();
}

export const useNotice = (): string => useSyncExternalStore(listen, () => message);
export const useNoticeAction = () => useSyncExternalStore(listen, () => action);

/** True if the change happened; otherwise the problem is shown. */
export function report<T>(result: Result<T>): result is { ok: true; value: T } {
  if (!result.ok) notify(result.problem.message);
  return result.ok;
}

/** Copy text. The window may not use the clipboard API, so this answers the system's copy event. */
export function copyText(text: string): void {
  const put = (event: ClipboardEvent) => {
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
  };
  document.addEventListener('copy', put);
  const done = document.execCommand('copy');
  document.removeEventListener('copy', put);
  notify(done ? 'Copied.' : `Could not copy. Select the text and press ${MOD}C.`);
}
