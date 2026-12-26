/** Reading with re-read on `subscribe`, and the one place where problems are told. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Desk, IsoDate, Result } from '../../shared/types';
import { useApp } from './context';
import { today } from './format';

/**
 * Load from the desk, and load again after every change. `load` must be stable:
 * a function outside the component, or wrapped in `useCallback`.
 * `data` is undefined while the first load runs unless `keepPrevious` is set.
 */
export function useData<T>(
  load: (desk: Desk) => Promise<T>,
  options?: { keepPrevious?: boolean },
): { data: T | undefined; failed: boolean; loading: boolean } {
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
  if (state.load === load) return { data: state.data, failed: state.failed, loading: false };
  if (options?.keepPrevious) return { data: state.data, failed: false, loading: true };
  return { data: undefined, failed: false, loading: true };
}

/** One action at a time: a second click while the first is still being written does nothing. */
export function useOnce(): (act: () => unknown) => void {
  const busy = useRef(false);
  return useCallback((act: () => unknown) => {
    if (busy.current) return;
    busy.current = true;
    void (async () => act())().finally(() => (busy.current = false));
  }, []);
}

/** Today's local ISO date. Updates at midnight, after waking up, and when the window is shown again. */
export function useToday(): IsoDate {
  const [day, setDay] = useState<IsoDate>(() => today());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const now = new Date();
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 50);
      // Cap at 60 s so waking from sleep catches a missed midnight even if focus/visibility do not fire.
      const delay = Math.min(60_000, Math.max(50, next.getTime() - now.getTime()));
      timer = setTimeout(check, delay);
    };
    const check = () => {
      const nowDay = today();
      setDay((prev) => (prev === nowDay ? prev : nowDay));
      arm();
    };
    const onVisible = () => {
      if (document.hidden) clearTimeout(timer);
      else check();
    };
    check();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', check);
    };
  }, []);
  return day;
}

const minutesNow = () => {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
};

/** Minutes since local midnight. Updates each minute only while `active` is true. */
export function useNowMinutes(active: boolean): number {
  const [minutes, setMinutes] = useState(minutesNow);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const now = new Date();
      const delay = Math.max(50, (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 50);
      timer = setTimeout(tick, delay);
    };
    const tick = () => {
      const m = minutesNow();
      setMinutes((prev) => (prev === m ? prev : m));
      arm();
    };
    const onVisible = () => {
      if (document.hidden) clearTimeout(timer);
      else tick();
    };
    tick();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', tick);
    window.addEventListener('pageshow', tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', tick);
      window.removeEventListener('pageshow', tick);
    };
  }, [active]);
  return minutes;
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
  clearTimeout(timer);
  timer = undefined;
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
