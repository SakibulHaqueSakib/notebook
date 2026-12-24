/** What belongs to a work item: the chip that says so, and the box that puts it there. */
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { linksIn, linksTo, withLinks } from '../../core/links';
import { ownId } from '../../core/notes';
import type { Desk, NoteId, PaperRef, Result, Task, WorkItem, WorkPart, WorkStatus } from '../../shared/types';
import { AddLine } from '../papers/bits';
import { Button, KindIcon } from './bits';
import { noteRoute, useApp } from './context';
import { report, useData } from './data';
import { Dialog } from './Dialog';
import { flushAll } from './drafts';
import { undoable } from './undo';

const load = (desk: Desk) => desk.listWork();
const WorkContext = createContext<WorkItem[]>([]);

/** The work items, read once for all the rows of a screen. */
export function WorkProvider({ children }: { children: ReactNode }) {
  return <WorkContext.Provider value={useData(load).data ?? []}>{children}</WorkContext.Provider>;
}

/** Words being typed are saved first, so that the change does not meet them. */
export async function setWorkLink(desk: Desk, workId: NoteId, item: WorkPart, on: boolean) {
  await flushAll();
  return desk.setWorkLink(workId, item, on);
}

/** A chip for each work item a note or paper belongs to; it opens that one. `also`: a draft's own `work`. */
export function WorkTags({ id, also }: { id: NoteId | null | undefined; also?: NoteId }) {
  const { go } = useApp();
  const mine = useContext(WorkContext).filter(
    (w) => (id && ownId(w.id) !== ownId(id) && linksTo(w.links, id)) || (also && ownId(w.id) === ownId(also)),
  );
  if (!mine.length) return null;
  return (
    <span className="work-tags">
      {mine.map((w) => (
        <button key={w.id} type="button" className="link-chip work-tag" title={w.title} aria-label={`Work: ${w.title}`} onClick={() => go(noteRoute('work', w.id))}>
          <KindIcon name="work" />
          <span className="source-name">{w.title}</span>
        </button>
      ))}
    </span>
  );
}

/** What can be added to work from its own row. */
export type Belonging = { task: Task } | { note: NoteId; also?: NoteId } | { paper: PaperRef };

const STAGES: [WorkStatus, string][] = [['now', 'Now'], ['next', 'Next'], ['later', 'Later'], ['done', 'Done']];
const order = (w: WorkItem) => STAGES.findIndex(([s]) => s === w.status);

/** Tick the work items this belongs to, or make a new one. */
export function AddToWork({ item, onClose }: { item: Belonging; onClose: () => void }) {
  const { desk } = useApp();
  const self = 'task' in item ? item.task.source.noteId : 'note' in item ? item.note : null;
  // Its own note, or itself: nothing to choose there.
  const works = useContext(WorkContext)
    .filter((w) => !self || ownId(w.id) !== ownId(self))
    .sort((a, b) => order(a) - order(b));
  const part: WorkPart = 'task' in item ? { task: item.task.ref } : 'note' in item ? { note: item.note } : { paper: item.paper };
  // Two quick clicks on a task's checkboxes run in order, carrying the line the first click wrote.
  const task = 'task' in item ? item.task : null;
  const taskRef = useRef(task?.ref ?? null);
  const pending = useRef(0);
  const queue = useRef(Promise.resolve());
  useEffect(() => {
    if (task && !pending.current) taskRef.current = task.ref;
  }, [task]);
  const toggle = (workId: NoteId, on: boolean): Promise<Result> => {
    pending.current++;
    const run = async (): Promise<Result> => {
      try {
        const current = task ? { task: taskRef.current! } : part;
        const result = await setWorkLink(desk, workId, current, on);
        if (result.ok && 'task' in current && ownId(current.task.noteId) !== ownId(workId)) {
          const { links } = linksIn(current.task.text);
          const nextLinks = on ? [...links, { note: ownId(workId) }] : links.filter((l) => !linksTo([l], workId));
          taskRef.current = { ...current.task, text: withLinks(current.task.text, nextLinks) };
        }
        return result;
      } finally {
        pending.current--;
      }
    };
    const next = queue.current.then(run);
    queue.current = next.then(() => undefined, () => undefined);
    return next;
  };
  const has = (w: WorkItem) =>
    'task' in item
      ? linksTo(item.task.links, w.id)
      : 'note' in item && (linksTo(w.links, item.note) || (!!item.also && ownId(item.also) === ownId(w.id)));

  return (
    <Dialog label="Add to work" onClose={onClose}>
      <div className="modal-header">
        <h2 className="modal-title">Add to work</h2>
      </div>
      <div className="modal-body">
        <ul className="rows work-choices">
          {works.map((w) => (
            <li key={w.id}>
              <label className="work-choice" title={w.title}>
                <input
                  type="checkbox"
                  className="task-check"
                  checked={has(w)}
                  onChange={(e) => void (e.target.checked ? toggle(w.id, true).then(report) : undoable(desk, 'Removed from the work.', () => toggle(w.id, false)))}
                />
                <span className="work-choice-title">{w.title}</span>
                <span className="section-meta">{STAGES[order(w)]![1]}</span>
              </label>
            </li>
          ))}
        </ul>
        <AddLine
          label="New work item"
          add={async (title) => {
            const made = await desk.addWork({ title });
            return made.ok ? toggle(made.value.id, true) : made;
          }}
        />
      </div>
      <div className="modal-footer">
        <span />
        <Button onClick={onClose}>Done</Button>
      </div>
    </Dialog>
  );
}
