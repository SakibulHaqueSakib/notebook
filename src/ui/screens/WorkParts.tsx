/** "Belongs to this work": the tasks, papers, drafts, notes and files of one work item. */
import { useCallback, useState, type ReactNode } from 'react';
import { linksTo, writeLink } from '../../core/links';
import { ownId } from '../../core/notes';
import type { Desk, NoteId, TaskLink, WorkItem, WorkPart } from '../../shared/types';
import { Button, Empty, FileChip, GroupHead, LinkDialog, List, NoteChip, report, SectionHead, setWorkLink, TaskRow, undoable, useApp, useData } from '../parts';

const REMOVE = 'Remove from this work';

export function BelongsToWork({ item }: { item: WorkItem }) {
  const { desk } = useApp();
  const [adding, setAdding] = useState(false);
  const id = item.id;
  const load = useCallback(
    async (d: Desk) => {
      const [work, tasks, drafts] = await Promise.all([d.listWork(), d.listTasks({ includeDone: true }), d.listDrafts()]);
      const links = work.find((w) => w.id === id)?.links ?? [];
      const linked = await Promise.all(links.map(async (link) => ({ link, kind: 'note' in link ? (await d.readNote(link.note))?.kind : undefined })));
      // A task or draft of this work says so itself; the work note's own tasks are listed above.
      const elsewhere = tasks.filter((t) => ownId(t.ref.noteId) !== ownId(id));
      const named = drafts.filter((draft) => draft.work && ownId(draft.work) === ownId(id) && !linksTo(links, draft.id));
      return { links, linked, named, mine: elsewhere.filter((t) => linksTo(t.links, id)), others: elsewhere.filter((t) => !t.done && !linksTo(t.links, id)) };
    },
    [id],
  );
  const data = useData(load).data;
  const change = (part: WorkPart, on: boolean) =>
    void (on ? setWorkLink(desk, id, part, on).then(report) : undoable(desk, 'Removed from this work.', () => setWorkLink(desk, id, part, on)));

  const chip = (link: TaskLink): ReactNode => {
    const remove = () => change(link, false);
    return (
      <li key={'note' in link ? `n:${link.note}` : writeLink(link)}>
        {'note' in link ? <NoteChip id={link.note} removeLabel={REMOVE} onRemove={remove} /> : <FileChip link={link} removeLabel={REMOVE} onRemove={remove} />}
      </li>
    );
  };
  const of = (kind: 'paper' | 'draft') => (data?.linked ?? []).filter((l) => l.kind === kind).map((l) => chip(l.link));
  const groups: [string, ReactNode[]][] = [
    ['Papers', of('paper')],
    ['Drafts', [...of('draft'), ...(data?.named ?? []).map((draft) => chip({ note: draft.id }))]],
    ['Notes', (data?.linked ?? []).filter((l) => 'note' in l.link && l.kind !== 'paper' && l.kind !== 'draft').map((l) => chip(l.link))],
    ['Files', (data?.linked ?? []).filter((l) => 'file' in l.link).map((l) => chip(l.link))],
  ];
  const has = (note: NoteId) => ownId(note) === ownId(id) || linksTo(data?.links, note) || !!data?.named.some((d) => ownId(d.id) === ownId(note));

  return (
    <section className="task-section work-parts" data-kind="work" aria-label="Belongs to this work">
      <SectionHead title="Belongs to this work" icon="work">
        <Button small icon="plus" onClick={() => setAdding(true)}>
          Add…
        </Button>
      </SectionHead>
      {data && !data.mine.length && groups.every(([, chips]) => !chips.length) && <Empty>Nothing yet. Press Add… to put tasks, papers, notes or files here.</Empty>}
      {!!data?.mine.length && (
        <div>
          <GroupHead title="Tasks" count={data.mine.length} />
          <List>
            {data.mine.map((task) => (
              <li key={`${task.ref.noteId}:${task.ref.line}:${task.text}`}>
                <TaskRow task={task} hideWork={id} staysWhenDone extra={[{ label: REMOVE, run: () => change({ task: task.ref }, false) }]} />
              </li>
            ))}
          </List>
        </div>
      )}
      {groups.map(
        ([title, chips]) =>
          !!chips.length && (
            <div key={title}>
              <GroupHead title={title} count={chips.length} />
              <ul className="work-chips">{chips}</ul>
            </div>
          ),
      )}
      {adding && data && (
        <LinkDialog
          adding={{ tasks: data.others, addTask: (task) => change({ task: task.ref }, true), has }}
          onLink={(link) => change(link, true)}
          onClose={() => setAdding(false)}
        />
      )}
    </section>
  );
}
