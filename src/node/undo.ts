/** What the user did with a click, kept in memory so that it can be taken back, and done again. */
import { randomUUID } from 'node:crypto';
import { ownId, parseNote } from '../core/notes';
import type { Result } from '../shared/types';
import { hashBytes, readBytes, removeFile, replaceFile, type FileContext } from './files';
import type { WorkspaceIndex } from './workspace';

/** One file before and after a change; `null`: it was not there. */
export interface Written { path: string; before: Buffer | null; after: Buffer | null }
interface Step { id: string; name: string; files: Written[] }
export type Way = 'undo' | 'redo';
export const UNDO_STEPS = 100;

/**
 * Make the change `from` → `to` in `now`, where other lines may have changed since. The changed lines are found by
 * themselves, or else with the line before and after them. `null`: they are gone, or it is not clear which they are.
 */
export function reapply(now: string, from: string, to: string): string | null {
  if (from === to) return now;
  // `null` stands for the start and the end, so there is always a line before and after.
  const [a, b, lines] = [from, to, now].map(text => [null, ...text.split('\n'), null]) as [(string | null)[], (string | null)[], (string | null)[]];
  const shorter = Math.min(a.length, b.length);
  let head = 0, tail = 0;
  while (a[head] === b[head]) head++;
  while (tail < shorter - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const old = a.slice(head, a.length - tail), fresh = b.slice(head, b.length - tail);
  const places = (all: (string | null)[], wanted: (string | null)[]) => all.flatMap((_, i) => wanted.every((line, j) => all[i + j] === line) ? [i] : []);
  const only = (found: number[]) => found.length === 1 ? found[0]! : null;
  let at = old.some(line => line?.trim()) && only(places(a, old)) !== null ? only(places(lines, old)) : null;
  if (at === null) {
    const around = only(places(lines, a.slice(head - 1, a.length - tail + 1)));
    if (around === null) return null;
    at = around + 1;
  }
  return [...lines.slice(0, at), ...fresh, ...lines.slice(at + old.length)].slice(1, -1).join('\n');
}

const noteIn = (path: string, bytes: Buffer) => parseNote(path, bytes.toString('utf8'), '');
const sameBytes = (a: Buffer | null, b: Buffer | null) => a && b ? a.equals(b) : a === b;
/** The note's title, or "Tasks". */
function nameOf(files: Written[]): string {
  const notes = files.flatMap(f => noteIn(f.path, (f.before ?? f.after)!) ?? []);
  return (notes.find(n => n.kind !== 'summary') ?? notes[0])?.title ?? files[0]!.path;
}

export class UndoList {
  private deskId = '';
  private steps: Record<Way, Step[]> = { undo: [], redo: [] };
  /** The steps of this desk. Those of another one are forgotten. */
  of(deskId: string): Record<Way, Step[]> {
    if (deskId !== this.deskId) { this.deskId = deskId; this.steps = { undo: [], redo: [] }; }
    return this.steps;
  }
  add(deskId: string, wrote: Written[]): void {
    const files = new Map<string, Written>();
    for (const w of wrote) files.set(w.path, { ...w, before: files.has(w.path) ? files.get(w.path)!.before : w.before });
    const changed = [...files.values()].filter(f => !sameBytes(f.before, f.after));
    if (!changed.length) return;
    const steps = this.of(deskId);
    steps.undo = [...steps.undo, { id: randomUUID(), name: nameOf(changed), files: changed }].slice(-UNDO_STEPS);
    steps.redo = [];
  }
  /**
   * Take the newest step (or the one with this `id`) back, or do it again, in the files as they are now. All of its
   * files are checked before the first is written. Inside withLock. `free`: no file has this name in any spelling.
   */
  async turn(ctx: FileContext, idx: WorkspaceIndex, way: Way, id: string | null, free: (path: string) => Promise<boolean>): Promise<Result<{ name: string }>> {
    const steps = this.of(ctx.deskId);
    const step = id === null ? steps[way].at(-1) : steps[way].find(s => s.id === id);
    if (!step) return { ok: false, problem: { code: 'notFound', message: `Nothing to ${way}.` } };
    const leave = () => { steps[way] = steps[way].filter(s => s !== step); };
    const plan: { path: string; now: Buffer | null; next: Buffer | null }[] = [];
    for (const { path, before, after } of step.files) {
      const [from, to] = way === 'undo' ? [after, before] : [before, after];
      const at = from && to ? placeNow(idx, path, from) : path;
      const now = at === null ? null : (await readBytes(ctx.root, at))?.bytes ?? null;
      const next = !from ? !now && await free(path) ? to : undefined
        : !now ? undefined : now.equals(from) ? to : to ? merged(at!, now, from, to) : undefined;
      if (next === undefined) {
        // It would stand in the way of the steps before it.
        leave();
        return { ok: false, problem: { code: 'changed', message: 'This has changed since. See Older versions.' } };
      }
      plan.push({ path: at!, now, next });
    }
    // A paper is removed after what belongs to it, and comes back before it.
    if (way === 'undo') plan.reverse();
    const put = (path: string, from: Buffer | null, to: Buffer | null): Promise<Result<unknown>> =>
      to ? replaceFile(ctx, path, to, from && hashBytes(from)) : removeFile(ctx, path, hashBytes(from!));
    for (const [i, { path, now, next }] of plan.entries()) {
      const done = await put(path, now, next);
      if (done.ok) continue;
      for (const p of plan.slice(0, i).reverse()) await put(p.path, p.next, p.now);
      return done;
    }
    leave();
    steps[way === 'undo' ? 'redo' : 'undo'].push(step);
    return { ok: true, value: { name: step.name } };
  }
}

/** Where the note of these bytes is now: its title, and with it its file name, may have changed. */
function placeNow(idx: WorkspaceIndex, path: string, bytes: Buffer): string | null {
  const id = noteIn(path, bytes)?.id;
  const files = idx.notes.filter(n => ownId(n.id) === id).map(n => n.path);
  return files.includes(path) ? path : files.length === 1 ? files[0]! : null;
}
function merged(path: string, now: Buffer, from: Buffer, to: Buffer): Buffer | undefined {
  const text = now.toString('utf8');
  const next = Buffer.from(text).equals(now) ? reapply(text, from.toString('utf8'), to.toString('utf8')) : null;
  if (next === null) return undefined;
  const bytes = Buffer.from(next);
  const id = noteIn(path, bytes)?.id;
  return id !== undefined && id === noteIn(path, now)?.id ? bytes : undefined;
}
