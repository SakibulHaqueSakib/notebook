import { deskIdForVersion } from '../../shared/app';
import type { Desk, DraftCapture, DraftNote } from '../../shared/types';
import { notify, report } from '../parts';
import { flushAll } from '../parts/drafts';

/** Save after the editor's pending words, and use the latest version in the same desk. */
export async function saveCaptures(desk: Desk, draft: DraftNote, entries: DraftCapture[]): Promise<boolean> {
  try {
    await flushAll();
    const current = (await desk.getDraft(draft.id))?.draft;
    if (!current || deskIdForVersion(current.version) !== deskIdForVersion(draft.version)) {
      notify('Open the original draft to save this.');
      return false;
    }
    const result = await desk.addDraftSources(draft.id, entries, current.version);
    if (!report(result)) return false;
    notify(result.value ? 'Saved to the draft.' : 'Already in the draft.');
    return true;
  } catch {
    notify('Could not save to the draft.');
    return false;
  }
}
