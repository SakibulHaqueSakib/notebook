/** The way here, for "back": the last route is the one shown. */
import type { Route } from './context';

const same = (a: Route | undefined, b: Route) => !!a && JSON.stringify(a) === JSON.stringify(b);
const isScreen = (route: Route) => Object.entries(route).every(([key, value]) => key === 'screen' || value === undefined);

/** What to show when `id` leaves a list: the one after it, else the one before. */
export function neighbour<T>(ids: readonly T[], id: T): T | undefined {
  const at = ids.indexOf(id);
  return at < 0 ? undefined : (ids[at + 1] ?? ids[at - 1]);
}

export const START: Route = { screen: 'today' };

/** A screen itself lies right behind Today; what is opened from a screen lies behind that screen. */
export function step(way: Route[], to: Route): Route[] {
  if (isScreen(to)) return to.screen === START.screen ? [to] : [START, to];
  // Where we are already: anew, so that a section is scrolled to again.
  if (same(way.at(-1), to)) return [...way.slice(0, -1), to];
  if (same(way.at(-2), to)) return way.slice(0, -1);
  return [...way, to].slice(-50);
}
