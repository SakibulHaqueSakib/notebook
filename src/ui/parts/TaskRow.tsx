import type { Task, TaskSourceKind } from '../../shared/types';
import { sourceLabel } from '../../core/drafts';
import { noteRoute, sourceRouteForDraft, useApp, type Route } from './context';
import { report } from './data';
import { DateInput } from './DateInput';
import { flushAll } from './drafts';
import { shortDate, today } from './format';
import { focusRow } from './keys';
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
  const { desk, go } = useApp();
  const route = sourceRoute(task.source);
  const at = task.at;
  const place = at && sourceLabel(at, true);
  const canOpen = at && (!onPhone || at.kind === 'paper' || (at.kind === 'pdf' && at.kept));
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

  return (
    <div className={task.done ? 'task-row is-done' : 'task-row'}>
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
      </span>
    </div>
  );
}
