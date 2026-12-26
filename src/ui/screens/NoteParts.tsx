/** What a meeting, thought and work item share: the text, and the tasks in it. */
import { useCallback, useState } from 'react';
import type { Desk, IsoDate, NoteId } from '../../shared/types';
import {
  AddToWork,
  Editor,
  List,
  noteDraft,
  notify,
  report,
  SectionHead,
  TaskRow,
  useApp,
  useData,
  useMenu,
  type EditableKind,
  type EditorLine,
  type MenuItem,
} from '../parts';
import { SCREEN, useNoteActions, type MenuKind } from './actions';

/** "Older versions", and "Delete", which asks once. */
export function NoteMenu({
  kind,
  note,
  drafts,
  extra = [],
}: {
  kind: MenuKind;
  note: { id: NoteId; title: string; work?: NoteId; due?: IsoDate | null; repeat?: string | null };
  /** The paper page's own text; the others are worked out. */
  drafts?: string[];
  extra?: MenuItem[];
}) {
  const { openEntry } = useApp();
  const actions = useNoteActions(kind, note, { open: true, drafts });
  const [filing, setFiling] = useState(false);
  const add = kind === 'work' ? [] : [{ label: 'Add to work…', run: () => setFiling(true) }];
  const toCalendar: MenuItem = {
    label: 'Add to calendar…',
    run: () =>
      openEntry({
        kind: 'event',
        title: note.title,
        ...(note.due ? { date: note.due } : {}),
        madeFrom: note.id,
        madeFromTitle: note.title,
      }),
  };
  const menu = useMenu('More', [...add, toCalendar, ...extra, actions.older, { line: '' }, actions.remove], SCREEN[kind]);
  return (
    <div className="note-menu">
      <button
        type="button"
        className="btn btn-ghost btn-sm btn-icon note-menu-btn"
        aria-label="More"
        title="More"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={menu.toggle}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {menu.menu}
      {actions.dialog}
      {filing && <AddToWork item={{ note: note.id, also: note.work }} onClose={() => setFiling(false)} />}
    </div>
  );
}

export function NoteTasks({ noteId }: { noteId: NoteId }) {
  const { desk } = useApp();
  const [text, setText] = useState('');
  const load = useCallback(
    (d: Desk) => d.listTasks({ noteId, includeDone: true }),
    [noteId],
  );
  const tasks = useData(load).data ?? [];
  return (
    <div className="task-section" data-kind="tasks">
      <SectionHead title="Tasks in this note" icon="tasks" count={`${tasks.filter((t) => !t.done).length} open`} />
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
