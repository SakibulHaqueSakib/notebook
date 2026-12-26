/** How the text and fields of meetings, thoughts, work and drafts are saved and read back. */
import type { Desk, NoteId, Result } from '../../shared/types';
import { noteRoute } from './context';
import { currentDraftKey, type DraftFinder, type DraftSpec, type Saved } from './drafts';

export type EditableKind = 'meeting' | 'thought' | 'work' | 'draft';
export type FieldName = 'title' | 'with' | 'place' | 'about' | 'area' | 'venue';

interface Item {
  id: NoteId;
  title: string;
  body: string;
  version: string;
  with?: string[];
  place?: string;
  about?: string;
  area?: string;
  venue?: string;
}

const read = (desk: Desk, kind: EditableKind): Promise<Item[]> =>
  kind === 'meeting' ? desk.listMeetings() : kind === 'thought' ? desk.listThoughts() : kind === 'draft' ? desk.listDrafts() : desk.listWork();

function update(desk: Desk, kind: EditableKind, id: NoteId, patch: object): Promise<Result<Item>> {
  if (kind === 'meeting') return desk.updateMeeting(id, patch);
  if (kind === 'thought') return desk.updateThought(id, patch);
  if (kind === 'draft') return desk.updateDraft(id, patch);
  return desk.updateWork(id, patch);
}

const fieldText = (item: Item, field: FieldName): string =>
  field === 'with' ? (item.with ?? []).join(', ') : (item[field] ?? '');

/** The draft of a note's body (no `field`) or of one of its one-line properties. */
export function noteDraft(desk: Desk, kind: EditableKind, id: NoteId, title: string, field?: FieldName): DraftSpec {
  const saved = (item: Item): Saved =>
    field ? { text: fieldText(item, field), version: item.version } : { text: item.body, version: item.version };
  return {
    draftId: currentDraftKey(field ? `${kind}:${id}:${field}` : `${kind}:${id}`),
    title,
    property: !!field,
    route: noteRoute(kind, id),
    load: async () => {
      const item = (await read(desk, kind)).find((i) => i.id === id);
      return item ? saved(item) : null;
    },
    save: async (edit, base) => {
      if (field === 'title' && !edit.text.trim()) {
        return { ok: false, problem: { code: 'invalid', message: 'A title is needed.' } };
      }
      const patch = !field
        ? { body: edit }
        : field === 'with'
          ? { with: edit.text.split(',').map((n) => n.trim()).filter(Boolean), version: edit.version, expected: base.text, deskId: edit.deskId }
          : { [field]: edit.text.trim(), version: edit.version, expected: base.text, deskId: edit.deskId };
      const result = await update(desk, kind, id, patch);
      return result.ok ? { ok: true, value: saved(result.value) } : result;
    },
  };
}

/** For `connectDrafts`: unsaved words from an earlier run that can be saved right away. */
export function noteDraftFor(desk: Desk): DraftFinder {
  const find = (key: string): DraftSpec | null => {
    const [, kind, id, field] = /^(meeting|thought|work|draft):([^:]+)(?::(title|with|place|about|area|venue))?$/.exec(key) ?? [];
    return kind && id ? noteDraft(desk, kind as EditableKind, id, '', field as FieldName | undefined) : null;
  };
  return Object.assign(find, { desk });
}
