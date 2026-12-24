/** A separate PDF window sends the main one somewhere. localStorage is shared, and tells the other windows of a change. */
import type { Route } from './context';

const KEY = 'notebook:go';

export function showInMain(route: Route): void {
  localStorage.setItem(KEY, JSON.stringify(route));
  // Told already; nothing stays, so the same place can be sent again.
  localStorage.removeItem(KEY);
}

export function onShowInMain(go: (route: Route) => void): () => void {
  const listen = (event: StorageEvent) => {
    if (event.key === KEY && event.newValue) go(JSON.parse(event.newValue) as Route);
  };
  addEventListener('storage', listen);
  return () => removeEventListener('storage', listen);
}
