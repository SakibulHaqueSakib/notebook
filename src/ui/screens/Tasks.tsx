import { useState } from 'react';
import type { Desk, Task, TaskSourceKind } from '../../shared/types';
import { arrowList, Button, Empty, ErrorLine, KindIcon, Loading, Screen, SectionHead, Segmented, SOURCE_ICON, SOURCE_LABEL, StageGlyph, TaskRow, today, useApp, useData, type IconName } from '../parts';
import { useNewArea } from './actions';

const load = (desk: Desk) => desk.listTasks({ includeDone: true });

type Filter = 'all' | TaskSourceKind;
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['work', 'Work'],
  ['meeting', 'Meetings'],
  ['paper', 'Papers'],
  ['ai', 'AI checks'],
  ['thought', 'Thoughts'],
  ['draft', 'Drafts'],
  ['loose', SOURCE_LABEL.loose],
];

const OPTIONS = FILTERS.map(([key, text]) => (key === 'all' || key === 'loose' ? ([key, text] as const) : ([key, text, <KindIcon key="i" name={SOURCE_ICON[key]} />] as const)));
/** What is late is red, what is near has the hue of tasks, the rest is quiet. */
const NEAR: Record<string, [kind: string, icon: IconName]> = { Overdue: ['late', 'alert'], Today: ['tasks', 'today'], 'Next 7 days': ['tasks', 'calendar'] };

function groups(tasks: Task[]): [title: string, tasks: Task[]][] {
  const now = today();
  const week = today(7);
  const open = tasks.filter((t) => !t.done);
  const dated = (test: (due: string) => boolean) => open.filter((t) => t.due !== null && test(t.due));
  return [
    ['Overdue', dated((d) => d < now)],
    ['Today', dated((d) => d === now)],
    ['Next 7 days', dated((d) => d > now && d <= week)],
    ['Later', dated((d) => d > week)],
    ['No date', open.filter((t) => t.due === null)],
    ['Done', tasks.filter((t) => t.done)],
  ];
}

export function Tasks() {
  const { route, back, quickAdd } = useApp();
  const { data, failed } = useData(load);
  const area = useNewArea('task');
  const [filter, setFilter] = useState<Filter>('all');
  const [showDone, setShowDone] = useState(false);
  const mine = (data ?? []).filter((t) => filter === 'all' || t.source.kind === filter);
  const open = mine.filter((t) => !t.done).length;
  const shown = groups(showDone ? mine : mine.filter((t) => !t.done)).filter(([, tasks]) => tasks.length);

  return (
    <Screen
      title="Tasks"
      subtitle={data && `${open} open`}
      bare
      back={
        route.fromGraph && (
          <Button variant="ghost" icon="back" onClick={back}>
            Back to graph
          </Button>
        )
      }
      actions={
        <Button variant="primary" icon="plus" iconOnly onClick={() => quickAdd('task')}>
          Add task
        </Button>
      }
    >
      <div className="filter-strip">
        <Segmented as="filters" label="Show tasks from" options={OPTIONS} value={filter} onChange={setFilter} />
        <label className="ai-check-item">
          <input type="checkbox" className="task-check" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
          Show completed ({mine.length - open})
        </label>
      </div>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <div className="screen-scroll" tabIndex={0} onContextMenu={area.onContextMenu}>
        <div className="content-wrap" data-list role="presentation" onKeyDown={arrowList}>
          {!data && (failed ? <ErrorLine>The tasks could not be read.</ErrorLine> : <Loading />)}
          {data && !shown.length && <Empty>No tasks here.</Empty>}
          {shown.length > 0 && (
            <div className="tasks-grid">
              {shown.map(([title, tasks]) => (
                <div key={title} className="sheet" data-kind={NEAR[title]?.[0] ?? 'none'}>
                  <SectionHead title={title} icon={NEAR[title]?.[1] ?? (title === 'Done' ? undefined : 'calendar')} mark={title === 'Done' && <StageGlyph stage="done" />} count={tasks.length} />
                  <ul className="rows">
                    {tasks.map((task) => (
                      <li key={`${task.ref.noteId}:${task.ref.line}:${task.text}`}>
                        <TaskRow task={task} staysWhenDone={showDone} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
        {area.menu}
      </div>
    </Screen>
  );
}
