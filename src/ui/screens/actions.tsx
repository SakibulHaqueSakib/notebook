/** What the menus on rows and in the left bar can do with a note: delete, rename, make a new one. */
import { useCallback, useState, type ReactNode } from 'react';
import { ONLY_THIS_DATE, removeWithDate, seriesDateOf, type SeriesDate } from '../calendar/removeDate';
import type { Desk, IsoDate, NoteId, PaperRef, Result, ZoteroRef } from '../../shared/types';
import {
  AddToWork,
  Button,
  currentDraftKey,
  Dialog,
  discardDraft,
  flushAll,
  noteDraft,
  noteRoute,
  notify,
  onPhone,
  report,
  today,
  shortDate,
  undoable,
  useApp,
  useMenu,
  useStuckDrafts,
  type MenuItem,
} from '../parts';
import { neighbour } from '../parts/route';
import { STATUSES } from '../drafts/words';

export type MenuKind = 'meeting' | 'thought' | 'work' | 'paper' | 'draft';

const WHAT = {
  meeting: ['meeting', 'The meeting and the tasks in it leave your desk.'],
  thought: ['thought', 'The thought and the tasks in it leave your desk.'],
  work: ['work', 'The work item and the tasks in it leave your desk.'],
  paper: ['paper', 'The paper, your notes on it and its highlights leave your desk. Zotero is not changed.'],
  draft: ['draft', 'The draft, its notes and edits leave your desk. Your LaTeX folder and kept versions stay.'],
} as const;
/** Its screen, which is also its icon and hue. */
export const SCREEN = { task: 'tasks', meeting: 'meetings', thought: 'thoughts', work: 'work', paper: 'papers', draft: 'drafts', event: 'calendar' } as const;
const FIELDS = { meeting: [undefined, 'title', 'with', 'place'], thought: [undefined, 'title'], work: [undefined, 'title', 'about', 'area'], draft: [undefined, 'title', 'venue'] } as const;

/** The name under which a paper's typed "My notes" are kept. */
export const myNotesDraft = (zotero: ZoteroRef | undefined, id: NoteId | null | undefined) =>
  `mynotes:${zotero ? `${zotero.groupId ?? 0}/${zotero.key}` : id}`;

/** The ids of a kind, in the order the screen lists them. */
async function order(desk: Desk, kind: MenuKind): Promise<NoteId[]> {
  const by = <T extends { id: NoteId; status: string }>(items: T[], statuses: string[]) =>
    [...items].sort((a, b) => statuses.indexOf(a.status) - statuses.indexOf(b.status)).map((i) => i.id);
  if (kind === 'meeting') return (await desk.listMeetings()).map((i) => i.id);
  if (kind === 'thought') return (await desk.listThoughts()).map((i) => i.id);
  if (kind === 'work') return by(await desk.listWork(), ['now', 'next', 'later', 'done']);
  if (kind === 'draft') return by(await desk.listDrafts(), STATUSES.map(([status]) => status));
  return (await desk.listPapers({})).flatMap((p) => p.id ?? []);
}

/** Wait for a screen that was just asked for. By the clock: a window in the background gets its turns late. */
function whenShown(selector: string, then: (found: HTMLElement) => void, otherwise?: () => void, until = Date.now() + 3000): void {
  setTimeout(() => {
    const found = document.querySelector<HTMLElement>(selector);
    if (found) then(found);
    else if (Date.now() < until) whenShown(selector, then, otherwise, until);
    else otherwise?.();
  }, 30);
}

const toTitle = (id: NoteId) =>
  whenShown(`input[data-draft$="${CSS.escape(`:${id}:title`)}"]`, (box) => {
    box.focus();
    (box as HTMLInputElement).select();
  });

export const NEW_LABEL = {
  task: 'New task',
  thought: 'New thought',
  meeting: 'New meeting',
  work: 'New work',
  draft: 'New draft',
  paper: 'Add papers from Zotero',
  event: 'New calendar entry',
} as const;

/** Make a new one and put the cursor in its title. Papers come from Zotero's collections. */
export function useNew() {
  const { desk, go, quickAdd, openEntry } = useApp();
  return useCallback(
    async (kind: keyof typeof NEW_LABEL) => {
      if (kind === 'task') return quickAdd('task');
      if (kind === 'event') return openEntry();
      if (kind === 'paper') {
        localStorage.setItem('notebook:papers:show', 'list');
        go({ screen: 'papers' });
        // The first button of the tree is "My papers".
        return whenShown(
          '.collection-tree ul [data-row]',
          (row) => row.focus(),
          () => notify('No Zotero collections yet. Connect Zotero in Settings.'),
        );
      }
      const result: Result<{ id: NoteId }> = await (kind === 'thought'
        ? desk.addThought({ body: '', title: 'Untitled thought' })
        : kind === 'meeting'
          ? desk.addMeeting({ title: `Meeting ${shortDate(today())}` })
          : kind === 'draft'
            ? desk.addDraft({ title: 'Untitled draft' })
            : desk.addWork({ title: 'Untitled work' }));
      if (!report(result)) return;
      go(noteRoute(kind, result.value.id));
      toTitle(result.value.id);
    },
    [desk, go, quickAdd, openEntry],
  );
}

/** "Older versions", and "Delete", which asks once. `dialog` is that question. */
export function useNoteActions(
  kind: MenuKind,
  note: { id: NoteId; title: string; repeat?: string | null },
  {
    open,
    drafts: given,
  }: {
    /** It is the one on screen: its neighbour takes its place. */
    open: boolean;
    /** The typed words that would go with it. The paper's are given; the others are worked out here. */
    drafts?: string[];
  },
): { older: MenuItem; remove: MenuItem; dialog: ReactNode } {
  const { desk, go } = useApp();
  const stuck = useStuckDrafts();
  /** The version being asked about: a note that changes meanwhile is not removed. */
  const [asking, setAsking] = useState<{ version: string; from: Element | null; date: SeriesDate | null } | null>(null);
  const drafts = given ?? (kind === 'paper' ? [] : FIELDS[kind].map((field) => noteDraft(desk, kind, note.id, note.title, field).draftId));
  const [name, leaves] = WHAT[kind];

  const older = async () => {
    await flushAll();
    go({ screen: 'settings', section: 'history', id: note.id });
  };
  const ask = async () => {
    const from = document.activeElement;
    await flushAll();
    const now = await desk.readNote(note.id);
    if (now) setAsking({ version: now.version, from, date: kind === 'meeting' ? await seriesDateOf(desk, await desk.getMeeting(note.id)) : null });
  };
  const remove = async ({ version, from, date }: NonNullable<typeof asking>) => {
    setAsking(null);
    const next = open ? neighbour(await order(desk, kind), note.id) : undefined;
    // Where the keyboard goes when the row it was on leaves.
    const row = from?.closest('li')?.querySelector<HTMLElement>('[data-row]');
    const near = row ? neighbour([...row.closest('[data-list]')?.querySelectorAll<HTMLElement>('[data-row]') ?? []], row) : undefined;
    if (!(await undoable(desk, 'Deleted.', () => removeWithDate(desk, note.id, version, date)))) return;
    drafts.forEach(discardDraft);
    if (!open) return near?.focus();
    go({ screen: SCREEN[kind] });
    if (next) go(noteRoute(kind, next));
  };

  return {
    older: { label: 'Older versions', run: () => void older() },
    remove: {
      label: `Delete ${name}…`,
      danger: true,
      run: () => {
        // Words that could not be saved would be lost with the note.
        if (stuck.some((d) => drafts.includes(d.key))) notify('Some words in this note are not saved yet. Save them first.');
        else void ask();
      },
    },
    dialog: asking && (
      <Dialog label={`Delete ${name}`} onClose={() => setAsking(null)}>
        <div className="modal-header">
          <h2 className="modal-title">Delete “{note.title}”?</h2>
        </div>
        <div className="modal-body">
          <p>
            {asking.date
              ? ONLY_THIS_DATE
              : kind === 'meeting' && note.repeat
                ? 'Later dates of this repeating meeting will be removed. Notes you already wrote stay on your desk.'
                : leaves}{' '}
            You can bring it back for 90 days: Settings, Older versions.
          </p>
        </div>
        <div className="modal-footer">
          <span />
          <span className="empty-actions">
            <Button data-autofocus onClick={() => setAsking(null)}>
              Keep it
            </Button>
            <Button variant="danger" onClick={() => void remove(asking)}>
              Delete
            </Button>
          </span>
        </div>
      </Dialog>
    ),
  };
}

/** A set of choices in a menu, with the chosen one marked. */
export const choices = <T extends string>(heading: string, options: readonly (readonly [T, string])[], value: T | null, set: (next: T) => void): MenuItem[] => [
  { line: heading },
  ...options.map(([key, label]) => ({ label, checked: key === value, run: () => set(key) })),
  { line: '' },
];

/** The menu of one row. Put `menu.onContextMenu` on the row, and `menu.menu` and `dialog` in it. */
export function useRowMenu(
  kind: MenuKind,
  /** `work`: a draft's own work item. `ref`: how a paper with no file yet is named. */
  note: { id: NoteId | null | undefined; title: string; work?: NoteId; ref?: PaperRef; due?: IsoDate | null; repeat?: string | null },
  { open = false, extra = [], drafts }: { open?: boolean; extra?: MenuItem[]; drafts?: string[] } = {},
) {
  const { go, openEntry } = useApp();
  const make = useNew();
  const actions = useNoteActions(kind, { id: note.id ?? '', title: note.title, repeat: note.repeat }, { open, drafts: drafts?.map(currentDraftKey) });
  const [filing, setFiling] = useState(false);
  const rename = async () => {
    await flushAll();
    go(noteRoute(kind, note.id!));
    toTitle(note.id!);
  };
  const addToCalendar = () =>
    openEntry({
      kind: 'event',
      title: note.title,
      ...(note.due ? { date: note.due } : {}),
      ...(note.id ? { madeFrom: note.id, madeFromTitle: note.title } : {}),
    });
  const items: MenuItem[] = [
    ...(kind === 'paper' ? [] : [{ label: 'Rename', run: () => void rename() }]),
    ...extra,
    ...(kind === 'work' ? [] : [{ label: 'Add to work…', run: () => setFiling(true) }]),
    { label: 'Add to calendar…', run: addToCalendar },
    // A paper that is only in Zotero has no file of its own yet.
    ...(note.id ? [actions.older, { line: '' }] : []),
    ...(kind === 'paper' && onPhone ? [] : [{ label: NEW_LABEL[kind], icon: SCREEN[kind], run: () => void make(kind) }]),
    ...(note.id ? [actions.remove] : []),
  ];
  const dialog = (
    <>
      {actions.dialog}
      {filing && <AddToWork item={note.id ? { note: note.id, also: note.work } : { paper: note.ref! }} onClose={() => setFiling(false)} />}
    </>
  );
  return { menu: useMenu(`Actions for ${note.title}`, items, SCREEN[kind]), dialog };
}

/** A right click on the empty part of a list: `onContextMenu` goes on the list's own element. */
export function useNewArea(kind: keyof typeof NEW_LABEL) {
  const make = useNew();
  const none = kind === 'paper' && onPhone;
  return useMenu(NEW_LABEL[kind], none ? [] : [{ label: NEW_LABEL[kind], icon: SCREEN[kind], run: () => void make(kind) }], SCREEN[kind]);
}
