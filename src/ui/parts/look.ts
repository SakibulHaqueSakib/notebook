/**
 * How strongly sections and kinds are marked. Each computer has its own choice. Kept in localStorage, not
 * with the settings: those are read too late for the first paint. Every window follows at once.
 */
import { useSyncExternalStore } from 'react';

export type Look = 'clear' | 'calm' | 'plain';

const KEY = 'notebook:look';
const heard = new Set<() => void>();

const chosen = (): Look => {
  const kept = globalThis.localStorage?.getItem(KEY);
  return kept === 'calm' || kept === 'plain' ? kept : 'clear';
};
const apply = () => {
  document.documentElement.dataset['look'] = chosen();
  heard.forEach((tell) => tell());
};

// On import, so before anything is drawn. The other window hears `storage`.
if (globalThis.document) {
  apply();
  addEventListener('storage', apply);
}

export function setLook(look: Look): void {
  localStorage.setItem(KEY, look);
  apply();
}

export const useLook = () =>
  useSyncExternalStore((tell) => {
    heard.add(tell);
    return () => heard.delete(tell);
  }, chosen);
