import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { reminderSettings } from '../../core/reminders';
import type { CalendarEntry, Desk, IsoDate, LinkedCalendar, PaperCard, ReminderSettings, Task, WorkItem } from '../../shared/types';
import { addDays, entriesOnDay, entryIcon, entryKindName, formatTimeRange, parseIso } from '../calendar/dates';
import {
  Button,
  formatClock,
  GroupHead,
  Icon,
  KindIcon,
  List,
  Loading,
  longDate,
  MOD,
  noteRoute,
  notify,
  onPhone,
  report,
  Screen,
  SectionHead,
  shortDate,
  Splitter,
  StageGlyph,
  TaskRow,
  twinWords,
  useApp,
  useData,
  useOnce,
  usePane,
  useToday,
  WorkTags,
  type IconName,
  type Route,
} from '../parts';

const loadToday = async (desk: Desk, now: IsoDate) => {
  const tomorrow = addDays(now, 1);
  const [overview, broken, tasks, work, papers, calendar, linkedCalendars, settings] = await Promise.all([
    desk.overview(),
    desk.listBrokenFiles(),
    desk.listTasks({ includeDone: true }),
    desk.listWork(),
    desk.listPapers({}),
    desk.listCalendar(now, tomorrow),
    desk.listCalendars(),
    desk.getSettings(),
  ]);
  const { meetings, thoughts, aiDid, reading, planned, toExplore } = overview;
  const nonTasks = calendar.filter((e) => e.kind !== 'task');
  const todayCal = entriesOnDay(nonTasks, now);
  const tomorrowCal = entriesOnDay(nonTasks, tomorrow);
  const shown = [tasks, work, meetings, thoughts, aiDid, papers, reading, planned, toExplore, todayCal, tomorrowCal];
  const undated = tasks.filter((task) => !task.done && !task.due);
  const reminders = reminderSettings(settings.reminders);
  let askReminders = false;
  if (reminders.on === null) {
    const hasDueTask = tasks.some((t) => !t.done && !!t.due);
    const hasTimedNow = nonTasks.some((e) => !!e.time);
    if (hasDueTask || hasTimedNow) {
      askReminders = true;
    } else {
      const month = await desk.listCalendar(now, addDays(now, 30));
      askReminders = month.some((e) => (e.kind !== 'task' && !!e.time) || (e.kind === 'task' && !e.done));
    }
  }
  return { overview, broken, undated, todayCal, tomorrowCal, linkedCalendars, reminders, askReminders, anyPapers: papers.length > 0, nothingYet: shown.every((list) => !list.length) };
};

/** `tag`: the id whose work items are shown beside the row. */
function Row({ title, sub, right, to, icon, tag }: { icon?: IconName; title: string; sub?: ReactNode; right?: ReactNode; to: Route; tag?: string | null }) {
  const { go } = useApp();
  return (
    <li className="today-row">
      <button type="button" className="list-row" data-row title={title} onClick={() => go(to)}>
        <span className="list-row-main">
          {icon && <KindIcon name={icon} />}
          <span className="list-row-title">{title}</span>
          {sub && <span className="list-row-sub">{sub}</span>}
        </span>
        {right && <span className="list-row-right num">{right}</span>}
      </button>
      <WorkTags id={tag} />
    </li>
  );
}

/** The first few, and a link that shows the rest in place. */
function useShort<T>(items: T[], limit: number, what: string): [T[], ReactNode] {
  const [all, setAll] = useState(false);
  const more = items.length > limit && (
    <button type="button" className="link" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? 'Show fewer' : `Show all ${items.length}`}
      <span className="sr-only"> {what}</span>
    </button>
  );
  return [all ? items : items.slice(0, limit), more];
}

function Section({ title, icon, count, meta, empty, children }: { title: string; icon: IconName; count?: number; meta?: ReactNode; empty?: ReactNode; children: ReactNode }) {
  return (
    <section className="sheet" data-kind={icon} aria-label={title}>
      <SectionHead title={title} icon={icon} count={count || undefined}>
        {meta}
      </SectionHead>
      {empty ? <p className="empty-line">{empty}</p> : children}
    </section>
  );
}

function Tasks({ tasks }: { tasks: Task[] }) {
  return (
    <List>
      {tasks.map((task) => (
        <li key={`${task.ref.noteId}:${task.ref.line}`}>
          <TaskRow task={task} date="label" />
        </li>
      ))}
    </List>
  );
}

function OnYourCalendar({
  todayIso,
  todayItems,
  tomorrowItems,
  calendars,
}: {
  todayIso: IsoDate;
  todayItems: CalendarEntry[];
  tomorrowItems: CalendarEntry[];
  calendars: LinkedCalendar[];
}) {
  const { go } = useApp();
  if (!todayItems.length && !tomorrowItems.length) return null;
  const tomorrowIso = addDays(todayIso, 1);
  const calName = (id?: string) => (id ? calendars.find((c) => c.id === id)?.name : undefined);
  const routeFor = (entry: CalendarEntry): Route => {
    if (entry.kind === 'meeting' && entry.noteId) return { screen: 'meetings', id: entry.noteId };
    if (entry.kind === 'draft' && entry.noteId) return { screen: 'drafts', id: entry.noteId };
    return { screen: 'calendar', date: entry.date, ...(entry.noteId ? { id: entry.noteId } : {}) };
  };
  const tomorrowLine = (() => {
    if (!tomorrowItems.length) return null;
    const first = tomorrowItems[0]!;
    const startTime = first.time && first.date === tomorrowIso ? first.time : first.time ? '00:00' : undefined;
    const label = startTime ? `${first.title} at ${formatClock(startTime)}` : first.title;
    const rest = tomorrowItems.length - 1;
    return rest > 0 ? `Tomorrow: ${label}, +${rest} more` : `Tomorrow: ${label}`;
  })();

  const now = new Date();
  const nowHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const isOver = (entry: CalendarEntry) => {
    if (!entry.time) return false;
    if (entry.endDate && entry.endDate > todayIso) return false;
    if (entry.date < todayIso && entry.endDate === todayIso) return !!entry.end && entry.end <= nowHHMM;
    if (entry.end) return entry.end > entry.time && entry.end <= nowHHMM;
    return entry.time < nowHHMM;
  };
  let shown = todayItems;
  if (shown.length > 3) {
    const upcoming = shown.filter((e) => !isOver(e));
    shown = upcoming.length >= 3 ? upcoming.slice(0, 3) : [...shown.filter(isOver).slice(-(3 - upcoming.length)), ...upcoming];
  }
  const extra = todayItems.length - shown.length;

  return (
    <Section
      title="On your calendar"
      icon="calendar"
      count={todayItems.length || undefined}
      meta={
        <>
          {extra > 0 && <>and {extra} more · </>}
          <button type="button" className="link" onClick={() => go({ screen: 'calendar' })}>
            Open calendar
          </button>
        </>
      }
    >
      <div className="today-cal">
        {shown.length ? (
          <List>
            {shown.map((entry) => (
              <Row
                key={entry.key}
                to={routeFor(entry)}
                icon={entryIcon(entry.kind)}
                title={entry.title}
                sub={[entry.place, calName(entry.calendar) ?? (entry.kind === 'linked' ? entryKindName(entry.kind) : '')].filter(Boolean).join(' · ')}
                right={formatTimeRange(entry, todayIso)}
              />
            ))}
          </List>
        ) : (
          <p className="empty-line">Nothing scheduled today.</p>
        )}
        {tomorrowLine && (
          <p className="today-cal-tomorrow">
            <button type="button" className="link" onClick={() => go({ screen: 'calendar', date: tomorrowIso })}>
              {tomorrowLine}
            </button>
          </p>
        )}
      </div>
    </Section>
  );
}

function DoNow({ tasks, undated }: { tasks: Task[]; undated: Task[] }) {
  const [shown, more] = useShort(tasks, 6, 'tasks to do now');
  const [rest, moreRest] = useShort(undated, 5, 'tasks with no date');
  return (
    <Section
      title="Do now"
      icon="tasks"
      count={tasks.length}
      meta={
        <>
          Overdue & next 7 days{more && <> · {more}</>}
        </>
      }
    >
      {tasks.length ? <Tasks tasks={shown} /> : <p className="empty-line">Nothing is due this week.</p>}
      {undated.length > 0 && (
        // Laid out like the groups under Papers.
        <div className="paper-group">
          <GroupHead title="No date yet" mark={<Icon name="calendar" small />} count={undated.length}>
            {moreRest}
          </GroupHead>
          <Tasks tasks={rest} />
        </div>
      )}
    </Section>
  );
}

function Work({ title, items, limit, empty, sub }: { title: string; items: WorkItem[]; limit: number; empty: string; sub: (item: WorkItem) => string }) {
  const [shown, more] = useShort(items, limit, `work, ${title.toLowerCase()}`);
  return (
    <Section title={title} icon="work" count={items.length} meta={more} empty={!items.length && empty}>
      <List>
        {shown.map((item) => (
          <Row
            key={item.id}
            tag={item.id}
            to={noteRoute('work', item.id)}
            title={item.title}
            sub={[item.area, sub(item), twinWords(item)].filter(Boolean).join(' · ')}
            right={workTasks(item)}
          />
        ))}
      </List>
    </Section>
  );
}

function PaperGroup<T>({ title, mark, items, limit = 3, row }: { title: string; mark: ReactNode; items: T[]; limit?: number; row: (item: T) => ReactNode }) {
  const [shown, more] = useShort(items, limit, `papers, ${title.toLowerCase()}`);
  if (!items.length) return null;
  return (
    <div className="paper-group">
      <GroupHead title={title} mark={mark} count={items.length}>
        {more}
      </GroupHead>
      <List>{shown.map(row)}</List>
    </div>
  );
}

function QuickTask() {
  const { desk } = useApp();
  const [text, setText] = useState('');
  const once = useOnce();
  return (
    <form
      className="quick-capture-bar"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        once(async () => {
          const result = await desk.addTask({ text: text.trim() });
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

const workTasks = (item: WorkItem) =>
  item.openTasks + item.doneTasks ? `${item.doneTasks} / ${item.openTasks + item.doneTasks} tasks` : '';
const paperRow = (paper: PaperCard) => (
  <Row
    key={paper.id}
    tag={paper.id}
    to={paper.id ? { screen: 'papers', paper: { id: paper.id } } : { screen: 'papers' }}
    title={paper.title}
    sub={[paper.authors.slice(0, 2).join(' & '), paper.year, paper.hasNotes ? '' : 'no notes yet', twinWords(paper)].filter(Boolean).join(' · ')}
  />
);

const WIDE_TODAY = '(min-width: 1700px)';

function useThreeCols() {
  const [wide, setWide] = useState(() => !onPhone && typeof window !== 'undefined' && window.matchMedia?.(WIDE_TODAY).matches);
  useEffect(() => {
    if (onPhone || !window.matchMedia) return;
    const mq = window.matchMedia(WIDE_TODAY);
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return wide;
}

export function Today() {
  const { desk, go, quickAdd } = useApp();
  const todayIso = useToday();
  const load = useCallback((d: Desk) => loadToday(d, todayIso), [todayIso]);
  const { data, failed } = useData(load, { keepPrevious: true });
  const cols = usePane('today:cols', { mode: 'ratio', defaultSize: 0.574, min: 300, otherMin: 240 });
  const threeCols = useThreeCols();
  const overview = data?.overview;

  const checkZotero = () =>
    void desk.checkZotero().then((result) => {
      if (report(result)) notify('Zotero checked.');
    });

  const hasCalendar = !!(data && (data.todayCal.length || data.tomorrowCal.length));
  const sideLimit = hasCalendar ? 2 : 3;

  const chooseReminders = (rem: ReminderSettings, on: boolean) =>
    void desk.updateSettings({ reminders: { ...rem, on } }).then((result) => {
      if (report(result) && on) notify('Reminders turned on.');
    });

  return (
    <Screen
      title="Today"
      subtitle={longDate(parseIso(todayIso))}
      actions={
        <>
          {!onPhone && <Button onClick={checkZotero}>Check Zotero</Button>}
          <Button variant="primary" icon="plus" iconOnly title={onPhone ? 'Quick add' : `Quick add (${MOD}N)`} onClick={() => quickAdd()}>
            Quick add
          </Button>
        </>
      }
    >
      {!data && !failed && <Loading />}
      {failed && <p className="error-line">Could not read the desk.</p>}
      {!!data?.broken.length && (
        <details className="broken-line">
          <summary>
            {data.broken.length === 1 ? 'A note could not be read.' : `${data.broken.length} notes could not be read.`}{' '}
            <span className="broken-more">Show details</span>
          </summary>
          <ul>
            {data.broken.map((file) => (
              <li key={file.path}>
                <span className="mono">{file.path}</span>: {file.message} It was not changed.
              </li>
            ))}
          </ul>
        </details>
      )}

      {data?.nothingYet && (
        <div className="empty-state">
          <h2 className="empty-title">Your desk is ready</h2>
          <p className="empty-desc">{onPhone ? 'Add a task or a quick thought.' : 'Add a task or a quick thought, or connect Zotero to bring in your highlights.'}</p>
          <div className="empty-actions">
            <Button variant="primary" onClick={() => quickAdd('task')}>
              Add first task
            </Button>
            {!onPhone && <Button onClick={() => go({ screen: 'settings' })}>Connect Zotero or bring in notes</Button>}
          </div>
        </div>
      )}

      {overview && !data.nothingYet && data.askReminders && (
        <div className="reminder-prompt" role="region" aria-label="Reminders">
          <span className="reminder-prompt-text">
            <Icon name="bell" small />
            Reminders for meetings and due tasks?
          </span>
          <span className="reminder-prompt-actions">
            <button type="button" className="link reminder-prompt-on" onClick={() => chooseReminders(data.reminders, true)}>
              Turn on
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" className="link" onClick={() => chooseReminders(data.reminders, false)}>
              Not now
            </button>
          </span>
        </div>
      )}
      {overview && !data.nothingYet && (() => {
        const doNow = <DoNow tasks={overview.doNow} undated={data.undated} />;
        const workingOn = (
          <Work
            title="Working on"
            items={overview.workingOn}
            limit={4}
            empty="Nothing in Now."
            sub={(item) => (item.started ? `started ${shortDate(item.started)}` : '')}
          />
        );
        const comingUp = (
          <Work
            title="Coming up"
            items={overview.comingUp}
            limit={3}
            empty="Nothing waiting."
            sub={(item) => (item.status === 'next' ? 'Next' : 'Later')}
          />
        );
        const calendar = <OnYourCalendar todayIso={todayIso} todayItems={data.todayCal} tomorrowItems={data.tomorrowCal} calendars={data.linkedCalendars} />;
        const papers = (
          <Section
            title="Papers"
            icon="papers"
            count={overview.reading.length + overview.planned.length + overview.toExplore.length}
            empty={
              !overview.reading.length &&
              !overview.planned.length &&
              !overview.toExplore.length &&
              (data.anyPapers ? (
                <>
                  Nothing marked Reading or Planned.{' '}
                  <button type="button" className="link" onClick={() => go({ screen: 'papers' })}>
                    Open Papers
                  </button>
                </>
              ) : (
                'No papers yet.'
              ))
            }
          >
            <PaperGroup title="Reading" mark={<StageGlyph stage="reading" />} items={overview.reading} limit={sideLimit} row={paperRow} />
            <PaperGroup title="Planned" mark={<StageGlyph stage="planned" />} items={overview.planned} limit={sideLimit} row={paperRow} />
            <PaperGroup
              title="To explore"
              mark={<Icon name="search" small />}
              items={overview.toExplore}
              limit={hasCalendar ? 1 : 3}
              row={(ref) => (
                <Row
                  key={`${ref.ref.noteId}:${ref.ref.line}`}
                  to={{ screen: 'papers', paper: { id: ref.paperId } }}
                  title={ref.text}
                  sub={`From ${ref.paperTitle}`}
                />
              )}
            />
          </Section>
        );
        const aiDid = (
          <Section
            title="AI did this"
            icon="ailog"
            count={overview.aiDid.length}
            meta={
              <button type="button" className="link" onClick={() => go({ screen: 'ailog' })}>
                View log
              </button>
            }
            empty={!overview.aiDid.length && 'Nothing yet.'}
          >
            <List>
              {overview.aiDid.slice(0, sideLimit).map((entry) => (
                <Row
                  key={entry.id}
                  to={noteRoute('aiLog', entry.id)}
                  title={entry.done}
                  sub={entry.check && <span className="ai-mini-check">Check: {entry.check}</span>}
                />
              ))}
            </List>
          </Section>
        );
        const latest = (
          <Section
            title="Latest meetings & thoughts"
            icon="meetings"
            empty={!overview.meetings.length && !overview.thoughts.length && 'Nothing written yet.'}
          >
            <List>
              {[
                ...overview.meetings.map((m) => ({
                  ...m,
                  icon: 'meetings' as const,
                  to: noteRoute('meeting', m.id),
                  sub: m.with.length ? `Meeting · with ${m.with.join(', ')}` : 'Meeting',
                })),
                ...overview.thoughts.map((t) => ({ ...t, icon: 'thoughts' as const, to: noteRoute('thought', t.id), sub: 'Thought' })),
              ]
                .sort((a, b) => b.date.localeCompare(a.date))
                .slice(0, sideLimit)
                .map((note) => (
                  <Row
                    key={note.id}
                    tag={note.id}
                    to={note.to}
                    icon={note.icon}
                    title={note.title}
                    sub={[note.sub, twinWords(note)].filter(Boolean).join(' · ')}
                    right={note.date === todayIso ? 'Today' : shortDate(note.date)}
                  />
                ))}
            </List>
          </Section>
        );
        return (
          <>
            <QuickTask />
            {threeCols ? (
              <div className="today-grid today-grid--3">
                <div className="today-col">{doNow}</div>
                <div className="today-col">
                  {calendar}
                  {workingOn}
                  {comingUp}
                </div>
                <div className="today-col today-col--side">
                  {papers}
                  {aiDid}
                  {latest}
                </div>
              </div>
            ) : (
              <div className="today-grid" style={cols.varStyle('--today-split')}>
                <div className="today-col">
                  {doNow}
                  {workingOn}
                  {comingUp}
                </div>
                <Splitter pane={cols} orientation="vertical" label="Resize Today columns" />
                <div className="today-col today-col--side">
                  {calendar}
                  {papers}
                  {aiDid}
                  {latest}
                </div>
              </div>
            )}
          </>
        );
      })()}
    </Screen>
  );
}
