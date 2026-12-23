/** Compare two texts by lines (Myers), so no diff library is needed. */
import type { DiffLine } from '../shared/types';

/** null: more than `limit` lines differ, which nobody would read line by line. */
export function diffLines(before: string[], after: string[], limit = 3000): DiffLine[] | null {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  const a = before.slice(start, before.length - end);
  const b = after.slice(start, after.length - end);
  const same = (text: string): DiffLine => ({ kind: 'same', text });

  // trace[d][k + d]: how far into `a` the best path with d changes on diagonal k gets.
  const trace: Int32Array[] = [];
  let found = false;
  for (let d = 0; !found; d++) {
    if (d > limit) return null;
    const previous = trace[d - 1];
    const now = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      let x = 0;
      if (previous) x = k === -d || (k !== d && previous[k - 1 + d - 1]! < previous[k + 1 + d - 1]!) ? previous[k + 1 + d - 1]! : previous[k - 1 + d - 1]! + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      now[k + d] = x;
      if (x >= a.length && x - k >= b.length) { found = true; break; }
    }
    trace.push(now);
  }

  const middle: DiffLine[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = trace.length - 1; d > 0; d--) {
    const previous = trace[d - 1]!;
    const k = x - y;
    const added = k === -d || (k !== d && previous[k - 1 + d - 1]! < previous[k + 1 + d - 1]!);
    const fromX = previous[(added ? k + 1 : k - 1) + d - 1]!;
    const fromY = fromX - (added ? k + 1 : k - 1);
    const snake = added ? fromX : fromX + 1;
    while (x > snake) { middle.push(same(a[--x]!)); y--; }
    middle.push(added ? { kind: 'add', text: b[fromY]! } : { kind: 'remove', text: a[fromX]! });
    x = fromX;
    y = fromY;
  }
  while (x > 0) middle.push(same(a[--x]!));
  return [...before.slice(0, start).map(same), ...middle.reverse(), ...before.slice(before.length - end).map(same)];
}

/** Only the changes, with a few lines around each. */
export function hunks(diff: DiffLine[], around = 3): DiffLine[] {
  const keep = new Uint8Array(diff.length);
  diff.forEach((line, i) => {
    if (line.kind !== 'same') keep.fill(1, Math.max(0, i - around), i + around + 1);
  });
  return diff.flatMap((line, i): DiffLine[] => keep[i] ? [line] : i === 0 || keep[i - 1] ? [{ kind: 'gap', text: '' }] : []);
}
