import { useState } from 'react';
import type { Task, TaskSourceKind } from '../../shared/types';
import { Button } from './bits';
import { noteRoute, useApp, type Route } from './context';
import { notify, report } from './data';
import { DateInput } from './DateInput';
import { Dialog } from './Dialog';
import { flushAll } from './drafts';
import { shortDate, today } from './format';
import { focusRow } from './keys';
import { MenuButton, useMenu } from './Menu';
import { onPhone } from './phone';

export const SOURCE_LABEL: Record<TaskSourceKind, string> = {
  loose: 'No note',
  thought: 'Thought',
  meeting: 'Meeting',
  work: 'Work',
  paper: 'Paper',
  ai: 'AI check',
  draft: 'Draft',
};

export function sourceRoute({ kind, noteId }: Task['source']): Route | null {
  if (kind === 'loose') return null;
  return noteRoute(kind === 'ai' ? 'aiLog' : kind, noteId);
}

/** `intro.tex, line 4`: the file without its folders; the whole path is in the tooltip. */
const placeText = ({ file, line }: NonNullable<Task['at']>) => file.slice(file.lastIndexOf('/') + 1) + (line ? `, line ${line}` : '');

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
}: {
  task: Task;
  date?: 'input' | 'label';
  source?: boolean;
  staysWhenDone?: boolean;
}) {
  const { desk, go, quickAdd } = useApp();
  const [dating, setDating] = useState(false);
  const route = sourceRoute(task.source);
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

  const remove = async (row: HTMLElement | null) => {
    await flushAll();
    const box = row?.querySelector<HTMLElement>('[data-row]');
    if (box) void (focusRow(box, 1) || focusRow(box, -1));
    const result = await desk.removeTask(task.ref);
    if (!report(result)) return;
    notify('Task deleted.', { label: 'Undo', run: () => void flushAll().then(() => desk.restoreTask(result.value).then(report)) });
  };

  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const menu = useMenu(`Actions for ${task.text}`, [
    { label: 'Set a date…', run: () => setDating(true) },
    ...(source && route ? [{ label: 'Go to its note', run: () => go(route) }] : []),
    { line: '' },
    { label: 'New task', run: () => quickAdd('task') },
    { label: 'Delete task', danger: true, run: () => void remove(row) },
  ]);

  return (
    <div ref={setRow} className={task.done ? 'task-row has-menu is-done' : 'task-row has-menu'} onContextMenu={menu.onContextMenu}>
      <input
        type="checkbox"
        className="task-check"
        data-row
        checked={task.done}
        aria-label={task.text}
        onChange={(e) => tick(e.currentTarget, e.currentTarget.checked)}
      />
      <span className="task-text">{task.text}</span>
      <span className="task-meta">
        {task.at && onPhone && <span className="section-meta" title={task.at.file}>{placeText(task.at)}</span>}
        {task.at && !onPhone && (
          <button type="button" className="source-link place-link" title={`Show ${placeText(task.at)}`} onClick={() => go({ screen: 'drafts', id: task.source.noteId, place: task.at })}>
            <span className="source-name">{placeText(task.at)}</span>
          </button>
        )}
        {source && route && (
          <button type="button" className="source-link" title={`Open ${task.source.title}`} onClick={() => go(route)}>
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
      {menu.menu}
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
