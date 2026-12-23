/** What a meeting, thought and work item share: the text, and the tasks in it. */
import { useCallback, useId, useState } from 'react';
import type { Desk, NoteId } from '../../shared/types';
import {
  Button,
  Dialog,
  discardDraft,
  Editor,
  flushAll,
  List,
  noteDraft,
  notify,
  report,
  SectionHead,
  TaskRow,
  useApp,
  useData,
  useStuckDrafts,
  type EditableKind,
  type EditorLine,
} from '../parts';

const WHAT = {
  meeting: ['meeting', 'The meeting and the tasks in it leave your desk.'],
  thought: ['thought', 'The thought and the tasks in it leave your desk.'],
  work: ['work', 'The work item and the tasks in it leave your desk.'],
  paper: ['paper', 'The paper, your notes on it and its highlights leave your desk. Zotero is not changed.'],
  draft: ['draft', 'The draft, its notes and edits leave your desk. Your LaTeX folder and kept versions stay.'],
} as const;
const SCREEN = { meeting: 'meetings', thought: 'thoughts', work: 'work', paper: 'papers', draft: 'drafts' } as const;
const FIELDS = { meeting: [undefined, 'title', 'with'], thought: [undefined, 'title'], work: [undefined, 'title', 'about', 'area'], draft: [undefined, 'title', 'venue'] } as const;

/** "Older versions", and "Remove", which asks once. */
export function NoteMenu({
  kind,
  note,
  drafts: given,
}: {
  kind: keyof typeof SCREEN;
  note: { id: NoteId; title: string };
  /** The paper page's own text; the others are worked out here. */
  drafts?: string[];
}) {
  const { desk, go } = useApp();
  const menu = useId();
  const stuck = useStuckDrafts();
  /** The version being asked about: a note that changes meanwhile is not removed. */
  const [asking, setAsking] = useState<string | null>(null);
  const drafts = given ?? (kind === 'paper' ? [] : FIELDS[kind].map((field) => noteDraft(desk, kind, note.id, note.title, field).draftId));
  const [name, leaves] = WHAT[kind];

  const older = async () => {
    await flushAll();
    go({ screen: 'settings', section: 'history', id: note.id });
  };
  const ask = async () => {
    await flushAll();
    const now = await desk.readNote(note.id);
    if (now) setAsking(now.version);
  };
  const remove = async (version: string) => {
    setAsking(null);
    if (!report(await desk.removeNote(note.id, version))) return;
    drafts.forEach(discardDraft);
    notify('Removed.');
    go({ screen: SCREEN[kind] });
  };

  return (
    <div className="note-menu">
      <button type="button" className="btn btn-ghost btn-sm" popoverTarget={menu}>
        More
      </button>
      <div id={menu} popover="auto" className="menu-popover">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void older()}>
          Older versions
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          popoverTarget={menu}
          popoverTargetAction="hide"
          onClick={() => {
            // Words that could not be saved would be lost with the note.
            if (stuck.some((d) => drafts.includes(d.key))) notify('Some words in this note are not saved yet. Save them first.');
            else void ask();
          }}
        >
          Remove {name}…
        </button>
      </div>
      {asking !== null && (
        <Dialog label={`Remove ${name}`} onClose={() => setAsking(null)}>
          <div className="modal-header">
            <h2 className="modal-title">Remove “{note.title}”?</h2>
          </div>
          <div className="modal-body">
            <p>{leaves} You can bring it back for 90 days: Settings, Older versions.</p>
          </div>
          <div className="modal-footer">
            <span />
            <span className="empty-actions">
              <Button data-autofocus onClick={() => setAsking(null)}>
                Keep it
              </Button>
              <Button variant="danger" onClick={() => void remove(asking)}>
                Remove
              </Button>
            </span>
          </div>
        </Dialog>
      )}
    </div>
  );
}

export function NoteTasks({ noteId }: { noteId: NoteId }) {
  const { desk } = useApp();
  const [text, setText] = useState('');
  const load = useCallback(
    async (d: Desk) => (await d.listTasks({ includeDone: true })).filter((t) => t.source.noteId === noteId),
    [noteId],
  );
  const tasks = useData(load).data ?? [];
  return (
    <div className="task-section">
      <SectionHead title="Tasks in this note">{tasks.filter((t) => !t.done).length} open</SectionHead>
      <List>
        {tasks.map((task) => (
          <li key={`${task.ref.line}:${task.text}`}>
            <TaskRow task={task} source={false} staysWhenDone />
          </li>
        ))}
      </List>
      <form
        className="quick-capture-bar"
        onSubmit={(event) => {
          event.preventDefault();
          if (!text.trim()) return;
          void desk.addTask({ text: text.trim(), noteId }).then((result) => {
            if (report(result)) setText((now) => (now === text ? '' : now));
          });
        }}
      >
        <input
          className="quick-capture-input"
          aria-label="Add a task to this note"
          placeholder="Add a task to this note"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </form>
    </div>
  );
}

export function NoteEditor({
  kind,
  note,
}: {
  kind: EditableKind;
  note: { id: NoteId; title: string; body: string; version: string };
}) {
  const { desk } = useApp();
  const spec = noteDraft(desk, kind, note.id, note.title);

  const makeTask = ({ line, text }: EditorLine) => {
    if (/^\s*[-*+]\s+\[[ xX]\]/.test(text)) return notify('That line is already a task.');
    if (/^\s*#/.test(text)) return notify('A heading cannot be a task.');
    void desk.makeTask({ noteId: note.id, line, text }).then((result) => {
      if (report(result)) notify('Task made.');
    });
  };

  return (
    <Editor
      {...spec}
      key={spec.draftId}
      label="Note text"
      saved={{ text: note.body, version: note.version }}
      onMakeTask={makeTask}
    />
  );
}
