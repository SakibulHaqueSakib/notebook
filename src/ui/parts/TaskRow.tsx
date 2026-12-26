import { useState, type DragEvent } from 'react';
import type { NoteId, Task, TaskLink, TaskSourceKind } from '../../shared/types';
import { sourceLabel } from '../../core/drafts';
import { Button, KindIcon, type IconName } from './bits';
import { noteRoute, sourceRouteForDraft, useApp, type Route } from './context';
import { report } from './data';
import { DateInput } from './DateInput';
import { Dialog } from './Dialog';
import { flushAll } from './drafts';
import { shortDate, today } from './format';
import { focusRow } from './keys';
import { MenuButton, useMenu, type MenuItem } from './Menu';
import { onPhone } from './phone';
import { LinkDialog, TaskLinks } from './TaskLinks';
import { undoable } from './undo';
import { AddToWork } from './WorkTags';

export const SOURCE_LABEL: Record<TaskSourceKind, string> = {
  loose: 'No note',
  thought: 'Thought',
  meeting: 'Meeting',
  work: 'Work',
  paper: 'Paper',
  ai: 'AI check',
  draft: 'Draft',
};

/** Its icon, and with it its hue. */
export const SOURCE_ICON = { loose: 'tasks', thought: 'thoughts', meeting: 'meetings', work: 'work', paper: 'papers', ai: 'ailog', draft: 'drafts' } satisfies Record<TaskSourceKind, IconName>;

export function sourceRoute({ kind, noteId }: Task['source']): Route | null {
  if (kind === 'loose') return null;
  return noteRoute(kind === 'ai' ? 'aiLog' : kind, noteId);
}

export function DueLabel({ due }: { due: string | null }) {
  if (!due) return null;
  const now = today();
  if (due === now) return <span className="due-badge due-badge--today">Today</span>;
  return <span className={due < now ? 'due-badge due-badge--overdue' : 'due-badge'}>{shortDate(due)}</span>;
}

/**
 * One task: tick, date, open its note. Put inside `<li>` in a list marked `data-list`.
 * `staysWhenDone` false: the row will leave the list, so focus moves on.
 */
export function TaskRow({
  task,
  date = 'input',
  source = true,
  staysWhenDone = false,
  hideWork,
  extra = [],
}: {
  task: Task;
  date?: 'input' | 'label';
  source?: boolean;
  staysWhenDone?: boolean;
  /** Leave this work item's own link chip out (when shown on that work item's page). */
  hideWork?: NoteId;
  /** More for the menu of this row. */
  extra?: MenuItem[];
}) {
  const { desk, go, quickAdd, openEntry } = useApp();
  const [dating, setDating] = useState(false);
  const route = sourceRoute(task.source);
  const at = task.at;
  const place = at && sourceLabel(at, true);
  // The phone shows the draft's PDF and kept versions; another PDF of the folder or a marked-up copy it has not.
  const canOpen = at && (!onPhone || at.kind === 'paper' || (at.kind === 'pdf' && !at.copy && !at.file));
  const overdue = !task.done && !!task.due && task.due < today();

  const tick = (box: HTMLInputElement, done: boolean) => {
    if (!staysWhenDone && document.activeElement === box) void (focusRow(box, 1) || focusRow(box, -1));
    void flushAll().then(() => desk.setTaskDone(task.ref, done).then(report));
  };

  const setDue = async (due: string) => {
    await flushAll();
    report(await desk.setTaskDue(task.ref, due || null));
    // On the Tasks screen the row moves to another group: take the keyboard with it.
    setTimeout(() => {
      if (document.activeElement !== document.body) return;
      document.querySelector<HTMLElement>(`[data-date="${CSS.escape(`Due date for ${task.text}`)}"]`)?.focus();
    }, 100);
  };

  const [linking, setLinking] = useState(false);
  const [filing, setFiling] = useState(false);
  const [dropping, setDropping] = useState(false);
  const setLinks = async (links: TaskLink[]) => {
    await flushAll();
    report(await desk.setTaskLinks(task.ref, links));
  };
  const unlink = async (links: TaskLink[]) => {
    await flushAll();
    await undoable(desk, 'Link removed.', () => desk.setTaskLinks(task.ref, links));
  };
  const takesFiles = (e: DragEvent) => !!window.pathOf && e.dataTransfer.types.includes('Files');
  const drop = (e: DragEvent) => {
    if (!takesFiles(e)) return;
    e.preventDefault();
    setDropping(false);
    const files = [...e.dataTransfer.files].map((file) => window.pathOf!(file)).filter(Boolean);
    if (files.length) void setLinks([...(task.links ?? []), ...files.map((file) => ({ file, line: null }))]);
  };

  const remove = async (row: HTMLElement | null) => {
    await flushAll();
    const box = row?.querySelector<HTMLElement>('[data-row]');
    if (box) void (focusRow(box, 1) || focusRow(box, -1));
    await undoable(desk, 'Task deleted.', () => desk.removeTask(task.ref));
  };

  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const menu = useMenu(`Actions for ${task.text}`, [
    { label: 'Link a file…', run: () => setLinking(true) },
    { label: 'Set a date…', run: () => setDating(true) },
    { label: 'Add to work…', run: () => setFiling(true) },
    {
      label: 'Add to calendar…',
      run: () =>
        openEntry({
          kind: 'event',
          title: task.text,
          ...(task.due ? { date: task.due } : {}),
          ...(task.source.kind !== 'loose' ? { madeFrom: task.source.noteId, madeFromTitle: task.source.title } : {}),
        }),
    },
    ...extra,
    ...(source && route ? [{ label: 'Go to its note', run: () => go(route) }] : []),
    { line: '' },
    { label: 'New task', icon: 'tasks', run: () => quickAdd('task') },
    { label: 'Delete task', danger: true, run: () => void remove(row) },
  ], 'tasks');

  return (
    // Dropping a file is one way; the button does the same by keyboard.
    <div
      ref={setRow}
      className={`task-row has-menu${task.done ? ' is-done' : ''}${dropping ? ' is-drop' : ''}`}
      onContextMenu={menu.onContextMenu}
      onDragOver={(e) => {
        if (!takesFiles(e)) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
      onDrop={drop}
    >
      <input
        type="checkbox"
        className="task-check"
        data-row
        checked={task.done}
        aria-label={task.text}
        onChange={(e) => tick(e.currentTarget, e.currentTarget.checked)}
      />
      <span className="task-text">
        {task.text}
        {[task.citation, task.quote && `“${task.quote}”`, task.comment && `Comment: ${task.comment}`].filter(Boolean).map((text, i) => (
          <span className="task-excerpt section-meta" key={i} title={text}>{text}</span>
        ))}
      </span>
      <span className="task-meta">
        {at && !canOpen && <span className="section-meta" title={sourceLabel(at)}>{place}</span>}
        {at && canOpen && (
          <button type="button" className="source-link place-link" title={`Show ${sourceLabel(at)}`} onClick={() => go(sourceRouteForDraft(task.source.noteId, { at, quote: task.quote }))}>
            <span className="source-name">{place}</span>
          </button>
        )}
        {source && route && (
          <button type="button" className="source-link" data-kind={SOURCE_ICON[task.source.kind]} title={`Open ${task.source.title}`} onClick={() => go(route)}>
            <KindIcon name={SOURCE_ICON[task.source.kind]} />
            <span className="source-name">{date === 'input' ? task.source.title : SOURCE_LABEL[task.source.kind]}</span> ↗
          </button>
        )}
        {date === 'input' ? (
          <DateInput
            value={task.due ?? ''}
            label={`Due date for ${task.text}`}
            className={overdue ? 'input input-date date-btn due-badge--overdue' : 'input input-date date-btn'}
            onCommit={(due) => void setDue(due)}
          />
        ) : (
          <DueLabel due={task.due} />
        )}
        <MenuButton name={task.text} menu={menu} />
      </span>
      {task.links && <TaskLinks links={task.links} hideWork={hideWork} onChange={(links) => void unlink(links)} />}
      {linking && <LinkDialog onClose={() => setLinking(false)} onLink={(link) => void setLinks([...(task.links ?? []), link])} />}
      {menu.menu}
      {filing && <AddToWork item={{ task }} onClose={() => setFiling(false)} />}
      {dating && (
        <Dialog label="Set a date" onClose={() => setDating(false)}>
          <div className="modal-header">
            <h2 className="modal-title">Date for “{task.text}”</h2>
          </div>
          <div className="modal-body">
            <DateInput
              value={task.due ?? ''}
              label="Due date"
              className="input date-btn date-btn--form"
              onCommit={(due) => {
                setDating(false);
                void setDue(due);
              }}
            />
          </div>
          <div className="modal-footer">
            <span />
            <Button onClick={() => setDating(false)}>Close</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
