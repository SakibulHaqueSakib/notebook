/** Undo and redo of what was done with a click. Typed words have the undo of their own field. */
import type { Desk, Result } from '../../shared/types';
import { notify, report } from './data';
import { flushAll } from './drafts';

/** Take back the newest step, or the one with this `id`. Words being typed are saved first, and stay. */
export async function undo(desk: Desk, id: string | null = null): Promise<void> {
  await flushAll();
  const result = await desk.undo(id);
  if (report(result)) notify(`Undone in “${result.value.name}”.`, { label: 'Redo', run: () => void redo(desk) });
}

export async function redo(desk: Desk): Promise<void> {
  await flushAll();
  const result = await desk.redo();
  if (report(result)) notify(`Done again in “${result.value.name}”.`);
}

/** Do it and say so, with an **Undo** button for this one step. False if it did not happen. */
export async function undoable(desk: Desk, words: string, act: () => Promise<Result<unknown>>): Promise<boolean> {
  const before = (await desk.undoState()).undo?.id;
  if (!report(await act())) return false;
  const step = (await desk.undoState()).undo?.id;
  // Without a new step nothing was changed: an older one must not get this button.
  notify(words, step && step !== before ? { label: 'Undo', run: () => void undo(desk, step) } : undefined);
  return true;
}
