import { useState, type ReactNode } from 'react';
import type { Desk, PaperCard, WorkItem } from '../../shared/types';
import {
  Button,
  Icon,
  List,
  longDate,
  noteRoute,
  notify,
  report,
  Screen,
  SectionHead,
  shortDate,
  StatusMark,
  Tag,
  TaskRow,
  today,
  useApp,
  useData,
  type Route,
} from '../parts';

const load = async (desk: Desk) => {
  const [overview, broken, tasks, work] = await Promise.all([
    desk.overview(),
    desk.listBrokenFiles(),
    desk.listTasks({ includeDone: true }),
    desk.listWork(),
  ]);
  const { meetings, thoughts, aiDid, reading, planned, toExplore } = overview;
  const shown = [tasks, work, meetings, thoughts, aiDid, reading, planned, toExplore];
  return { overview, broken, nothingYet: shown.every((list) => !list.length) };
};

function Row({ title, sub, right, to }: { title: ReactNode; sub?: ReactNode; right?: ReactNode; to: Route }) {
  const { go } = useApp();
  return (
    <li>
      <button type="button" className="list-row" data-row onClick={() => go(to)}>
        <span className="list-row-main">
          <span className="list-row-title">{title}</span>
          {sub && <span className="list-row-sub">{sub}</span>}
        </span>
        {right && <span className="list-row-right num">{right}</span>}
      </button>
    </li>
  );
}

function Section({ title, meta, empty, children }: { title: string; meta?: ReactNode; empty: string | false; children: ReactNode }) {
  return (
    <div>
      <SectionHead title={title}>{meta}</SectionHead>
      {empty ? (
        <p className="empty-line">{empty}</p>
      ) : (
        <List>{children}</List>
      )}
    </div>
  );
}

function QuickTask() {
  const { desk } = useApp();
  const [text, setText] = useState('');
  return (
    <form
      className="quick-capture-bar"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        void desk.addTask({ text: text.trim() }).then((result) => {
          if (!report(result)) return;
          // Only clear what was sent, not words typed since.
          setText((now) => (now === text ? '' : now));
          notify('Task added.');
        });
      }}
    >
      <Icon name="plus" small />
      <input
        className="quick-capture-input"
        aria-label="Add a task"
        placeholder="Add a task"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <span className="kbd" aria-hidden="true">
        Enter
      </span>
    </form>
  );
}

const workSub = (item: WorkItem, extra: string) => [item.area, extra].filter(Boolean).join(' · ');
const workTasks = (item: WorkItem) =>
  item.openTasks + item.doneTasks ? `${item.doneTasks} / ${item.openTasks + item.doneTasks} tasks` : '';
const paperSub = (paper: PaperCard) =>
  [paper.authors.slice(0, 2).join(' & '), paper.year, paper.hasNotes ? '' : 'no notes yet'].filter(Boolean).join(' · ');

export function Today() {
  const { desk, go, quickAdd } = useApp();
  const { data, failed } = useData(load);
  const overview = data?.overview;

  const checkZotero = () =>
    void desk.checkZotero().then((result) => {
      if (report(result)) notify('Zotero checked.');
    });

  return (
    <Screen
      title="Today"
      subtitle={longDate()}
      actions={
        <>
          <Button onClick={checkZotero}>Check Zotero</Button>
          <Button variant="primary" icon="plus" onClick={() => quickAdd()}>
            Quick add
          </Button>
        </>
      }
    >
      {failed && <p className="error-line">Could not read the desk.</p>}
      {data?.broken.map((file) => (
        <div key={file.path} className="broken-file-box" role="alert">
          <h2 className="broken-file-title">A note could not be read</h2>
          <p className="broken-file-desc">
            <span className="mono">{file.path}</span>: {file.message} It was not changed.
          </p>
        </div>
      ))}

      {data?.nothingYet && (
        <div className="empty-state">
          <h2 className="empty-title">Your desk is ready</h2>
          <p className="empty-desc">Add a task or a quick thought, or connect Zotero to bring in your highlights.</p>
          <div className="empty-actions">
            <Button variant="primary" onClick={() => quickAdd('task')}>
              Add first task
            </Button>
            <Button onClick={() => go({ screen: 'settings' })}>Connect Zotero or bring in notes</Button>
          </div>
        </div>
      )}

      {overview && !data.nothingYet && (
        <>
          <QuickTask />
          <div className="today-grid">
            <div className="today-col">
              <Section
                title="Do now"
                meta={`Overdue & next 7 days · ${overview.doNow.length}`}
                empty={!overview.doNow.length && 'Nothing is due this week.'}
              >
                {overview.doNow.map((task) => (
                  <li key={`${task.ref.noteId}:${task.ref.line}`}>
                    <TaskRow task={task} date="label" />
                  </li>
                ))}
              </Section>

              <Section
                title="Working on"
                meta={overview.workingOn.length ? `${overview.workingOn.length} active` : ''}
                empty={!overview.workingOn.length && 'Nothing in Now.'}
              >
                {overview.workingOn.map((item) => (
                  <Row
                    key={item.id}
                    to={noteRoute('work', item.id)}
                    title={item.title}
                    sub={workSub(item, item.started ? `started ${shortDate(item.started)}` : '')}
                    right={workTasks(item)}
                  />
                ))}
              </Section>

              <Section title="Coming up" empty={!overview.comingUp.length && 'Nothing waiting.'}>
                {overview.comingUp.slice(0, 6).map((item) => (
                  <Row
                    key={item.id}
                    to={noteRoute('work', item.id)}
                    title={item.title}
                    sub={workSub(item, item.status === 'next' ? 'Next' : 'Later')}
                    right={workTasks(item)}
                  />
                ))}
              </Section>
            </div>

            <div className="today-col today-col--side">
              <Section
                title="Papers"
                meta={`${overview.reading.length} reading · ${overview.planned.length} planned`}
                empty={
                  !overview.reading.length && !overview.planned.length && !overview.toExplore.length && 'No papers yet.'
                }
              >
                {[...overview.reading.slice(0, 4), ...overview.planned.slice(0, 3)].map((paper) => (
                  <Row
                    key={paper.id}
                    to={paper.id ? { screen: 'papers', paper: { id: paper.id } } : { screen: 'papers' }}
                    title={paper.title}
                    sub={paperSub(paper)}
                    right={<StatusMark status={paper.status} />}
                  />
                ))}
                {overview.toExplore.slice(0, 3).map((ref) => (
                  <Row
                    key={`${ref.ref.noteId}:${ref.ref.line}`}
                    to={{ screen: 'papers', paper: { id: ref.paperId } }}
                    title={`To explore: ${ref.text}`}
                    sub={`From ${ref.paperTitle}`}
                    right={<Tag>Explore</Tag>}
                  />
                ))}
              </Section>

              <Section
                title="AI did this"
                meta={
                  <button type="button" className="link" onClick={() => go({ screen: 'ailog' })}>
                    View log
                  </button>
                }
                empty={!overview.aiDid.length && 'Nothing yet.'}
              >
                {overview.aiDid.map((entry) => (
                  <Row
                    key={entry.id}
                    to={noteRoute('aiLog', entry.id)}
                    title={entry.done}
                    sub={entry.check && <span className="ai-mini-check">Check: {entry.check}</span>}
                  />
                ))}
              </Section>

              <Section
                title="Latest meetings & thoughts"
                empty={!overview.meetings.length && !overview.thoughts.length && 'Nothing written yet.'}
              >
                {[
                  ...overview.meetings.map((m) => ({
                    ...m,
                    to: noteRoute('meeting', m.id),
                    sub: m.with.length ? `Meeting · with ${m.with.join(', ')}` : 'Meeting',
                  })),
                  ...overview.thoughts.map((t) => ({ ...t, to: noteRoute('thought', t.id), sub: 'Thought' })),
                ]
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .slice(0, 5)
                  .map((note) => (
                    <Row
                      key={note.id}
                      to={note.to}
                      title={note.title}
                      sub={note.sub}
                      right={note.date === today() ? 'Today' : shortDate(note.date)}
                    />
                  ))}
              </Section>
            </div>
          </div>
        </>
      )}
    </Screen>
  );
}
