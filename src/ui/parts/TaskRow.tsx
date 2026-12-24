import { useState, type DragEvent } from 'react';
import type { Task, TaskLink, TaskSourceKind } from '../../shared/types';
import { sourceLabel } from '../../core/drafts';
import { Icon, KindIcon, type IconName } from './bits';
import { noteRoute, sourceRouteForDraft, useApp, type Route } from './context';
import { report } from './data';
import { DateInput } from './DateInput';
import { flushAll } from './drafts';
import { shortDate, today } from './format';
import { focusRow } from './keys';
import { onPhone } from './phone';
import { LinkDialog, TaskLinks } from './TaskLinks';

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

  const [linking, setLinking] = useState(false);
  const [dropping, setDropping] = useState(false);
  const linkFile = () => setLinking(true);
  const setLinks = async (links: TaskLink[]) => {
    await flushAll();
    report(await desk.setTaskLinks(task.ref, links));
  };
  const takesFiles = (e: DragEvent) => !!window.pathOf && e.dataTransfer.types.includes('Files');
  const drop = (e: DragEvent) => {
    if (!takesFiles(e)) return;
    e.preventDefault();
    setDropping(false);
    const files = [...e.dataTransfer.files].map((file) => window.pathOf!(file)).filter(Boolean);
    if (files.length) void setLinks([...(task.links ?? []), ...files.map((file) => ({ file, line: null }))]);
  };

  return (
    // Dropping a file is one way; the button does the same by keyboard.
    <div
      className={`task-row${task.done ? ' is-done' : ''}${dropping ? ' is-drop' : ''}`}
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
        <button type="button" className="task-link-btn" title="Link a file…" aria-label={`Link a file to ${task.text}`} onClick={linkFile}>
          <Icon name="link" small />
        </button>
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
      </span>
      {task.links && <TaskLinks links={task.links} onChange={(links) => void setLinks(links)} />}
      {linking && <LinkDialog onClose={() => setLinking(false)} onLink={(link) => void setLinks([...(task.links ?? []), link])} />}
    </div>
  );
}
