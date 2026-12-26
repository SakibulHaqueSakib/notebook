import { lazy, Suspense, useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ownId } from '../../core/notes';
import type { Desk, WorkItem, WorkStatus } from '../../shared/types';
import {
  Button,
  DateInput,
  Empty,
  ErrorLine,
  Icon,
  Loading,
  Field,
  List,
  MenuButton,
  noteDraft,
  onPhone,
  report,
  Screen,
  Segmented,
  shortDate,
  StageGlyph,
  Tag,
  today,
  TwinMark,
  useApp,
  useData,
  WorkTags,
  type FieldName,
} from '../parts';
import { choices, useNewArea, useRowMenu } from './actions';
import { NoteEditor, NoteMenu, NoteTasks } from './NoteParts';
import { BelongsToWork } from './WorkParts';

const WorkGraph = lazy(() => import('./WorkGraph'));

const load = (desk: Desk) => desk.listWork();

const SHOW = 'notebook:work:show';
const SHOWS = [
  ['board', 'Board', <Icon key="i" name="list" />],
  ['graph', 'Graph', <Icon key="i" name="graph" />],
] as const;

const COLUMNS: [WorkStatus, string][] = [
  ['now', 'Now'],
  ['next', 'Next'],
  ['later', 'Later'],
  ['done', 'Done'],
];

/** A status change also keeps the started and finished dates true. */
const move = (desk: Desk, item: WorkItem, status: WorkStatus) =>
  desk
    .updateWork(item.id, {
      status,
      version: item.version,
      ...(status === 'now' && !item.started && { started: today() }),
      ...(status === 'done' && !item.finished && { finished: today() }),
      ...(status !== 'done' && item.finished && { finished: null }),
    })
    .then(report);

function StatusMenu({ item, onMove }: { item: WorkItem; onMove: (status: WorkStatus) => void }) {
  return (
    <select
      className="select"
      aria-label={`Status of ${item.title}`}
      value={item.status}
      onChange={(e) => onMove(e.target.value as WorkStatus)}
    >
      {COLUMNS.map(([status, label]) => (
        <option key={status} value={status}>
          {label}
        </option>
      ))}
    </select>
  );
}

const when = (item: WorkItem) =>
  item.finished ? `Finished ${shortDate(item.finished)}` : item.started ? `Started ${shortDate(item.started)}` : '';

function Card({
  item,
  dragging,
  onDrag,
  onDragEnd,
  onKey,
  moveTo,
}: {
  item: WorkItem;
  dragging: boolean;
  onDrag: (id: string) => void;
  onDragEnd: () => void;
  onKey: (event: KeyboardEvent, item: WorkItem) => void;
  moveTo: (item: WorkItem, status: WorkStatus) => void;
}) {
  const { go } = useApp();
  const { menu, dialog } = useRowMenu('work', item, {
    extra: [{ label: 'Graph', run: () => go({ screen: 'work', graph: ownId(item.id) }) }, ...choices('Status', COLUMNS, item.status, (next) => moveTo(item, next))],
  });
  return (
    <li
      className={dragging ? 'work-slip has-menu has-menu--corner is-dragging' : 'work-slip has-menu has-menu--corner'}
      draggable={!onPhone}
      onContextMenu={menu.onContextMenu}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', item.title);
        onDrag(item.id);
      }}
      onDragEnd={onDragEnd}
    >
      <h3 className="work-slip-title">
        <button
          type="button"
          data-row
          data-work={item.id}
          aria-keyshortcuts="ArrowLeft ArrowRight"
          onClick={() => go({ screen: 'work', id: item.id })}
          onKeyDown={(e) => onKey(e, item)}
        >
          {item.title}
        </button>
      </h3>
      <MenuButton name={item.title} menu={menu} />
      <div className="work-slip-meta">
        {item.area && <Tag>{item.area}</Tag>}
        <TwinMark of={item} />
        <WorkTags id={item.id} />
        {item.openTasks + item.doneTasks > 0 && (
          <span className="num">
            {item.doneTasks} / {item.openTasks + item.doneTasks} tasks
          </span>
        )}
      </div>
      <div className="work-slip-foot">
        <span>{when(item)}</span>
        <StatusMenu item={item} onMove={(next) => moveTo(item, next)} />
      </div>
      {menu.menu}
      {dialog}
    </li>
  );
}

function Board({ items }: { items: WorkItem[] }) {
  const { desk } = useApp();
  const [dragging, setDragging] = useState('');
  const [over, setOver] = useState<WorkStatus>();
  const board = useRef<HTMLDivElement>(null);
  const area = useNewArea('work');
  /** The card to focus again once it shows up in its new column. */
  const follow = useRef<{ id: string; status: WorkStatus }>(null);

  useEffect(() => {
    const wanted = follow.current;
    if (!wanted || !items.some((i) => i.id === wanted.id && i.status === wanted.status)) return;
    board.current?.querySelector<HTMLElement>(`[data-work="${CSS.escape(wanted.id)}"]`)?.focus();
    follow.current = null;
  }, [items]);

  const moveTo = (item: WorkItem, status: WorkStatus) => {
    if (status === item.status) return;
    follow.current = { id: item.id, status };
    void move(desk, item, status);
  };

  const onKey = (event: KeyboardEvent, item: WorkItem) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const next = COLUMNS[COLUMNS.findIndex(([s]) => s === item.status) + step];
    if (next) moveTo(item, next[0]);
  };

  const drop = (event: DragEvent, status: WorkStatus) => {
    event.preventDefault();
    setOver(undefined);
    const item = items.find((i) => i.id === dragging);
    if (item) moveTo(item, status);
  };

  return (
    <div className="board-wrap" ref={board} onContextMenu={area.onContextMenu}>
      <div className="board-grid">
        {COLUMNS.map(([status, label]) => {
          const cards = items.filter((i) => i.status === status);
          return (
            <section
              key={status}
              className={over === status ? 'board-col is-over' : 'board-col'}
              data-col={status}
              aria-label={label}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                setOver(status);
              }}
              onDrop={(e) => drop(e, status)}
            >
              <div className="board-col-head">
                <StageGlyph stage={status} />
                <h2 className="board-col-title">{label}</h2>
                <span className="section-count num">{cards.length}</span>
              </div>
              <List>
                {cards.map((item) => (
                  <Card
                    key={item.id}
                    item={item}
                    dragging={dragging === item.id}
                    onDrag={setDragging}
                    onDragEnd={() => {
                      setDragging('');
                      setOver(undefined);
                    }}
                    onKey={onKey}
                    moveTo={moveTo}
                  />
                ))}
              </List>
            </section>
          );
        })}
      </div>
      {area.menu}
    </div>
  );
}

function Detail({ item }: { item: WorkItem }) {
  const { desk } = useApp();
  const field = (name: FieldName, label: string, value: string, className: string) => (
    <Field {...noteDraft(desk, 'work', item.id, item.title, name)} label={label} value={value} className={className} />
  );
  return (
    <div className="editor-inner note-layout">
      <div className="note-head">
        <div className="title-row">
          {field('title', 'Title', item.title, 'editor-title-input')}
          <NoteMenu kind="work" note={item} />
        </div>
        <WorkTags id={item.id} />
      </div>
      <div className="note-props">
        <div className="props-strip">
          <div className="prop-field">
            <span className="prop-label">Status</span>
            <StatusMenu item={item} onMove={(status) => void move(desk, item, status)} />
          </div>
          <div className="prop-field prop-field--wide">
            <span className="prop-label">About</span>
            {field('about', 'About', item.about, 'input')}
          </div>
          <div className="prop-field">
            <span className="prop-label">Area</span>
            {field('area', 'Area', item.area, 'input')}
          </div>
          {(['started', 'finished'] as const).map((name) => {
            if (name === 'finished' && !item.finished && item.status !== 'done') return null;
            const label = name === 'started' ? 'Started' : 'Finished';
            return (
              <div key={name} className="prop-field">
                <span className="prop-label">{label}</span>
                <DateInput
                  value={item[name] ?? ''}
                  label={label}
                  onCommit={(date) =>
                    void desk.updateWork(item.id, { [name]: date || null, version: item.version }).then(report)
                  }
                />
              </div>
            );
          })}
        </div>
      </div>
      <div className="note-body">
        <NoteEditor kind="work" note={item} />
      </div>
      <div className="note-extra">
        <NoteTasks noteId={item.id} />
        <BelongsToWork item={item} />
      </div>
    </div>
  );
}

export function Work() {
  const { route, go } = useApp();
  const show = localStorage.getItem(SHOW) === 'graph' ? 'graph' : 'board';
  const switcher = (
    <Segmented
      as="tabs"
      iconOnly
      label="View"
      options={SHOWS}
      value={show}
      onChange={(next) => {
        localStorage.setItem(SHOW, next);
        go({ screen: 'work' });
      }}
    />
  );
  if (!route.graph && (route.id || show === 'board')) return <WorkBoard switcher={switcher} back={`Back to ${show}`} />;
  return (
    <Suspense fallback={<Loading />}>
      {/* Another one in the middle is another graph: nothing chosen or searched goes along. */}
      <WorkGraph key={route.graph ?? ''} centre={route.graph} switcher={switcher} />
    </Suspense>
  );
}

function WorkBoard({ switcher, back: backLabel }: { switcher: ReactNode; back: string }) {
  const { route, go, back, quickAdd } = useApp();
  const { data, failed } = useData(load);
  const open = data?.find((i) => i.id === route.id);

  return (
    <Screen
      title="Work"
      bare
      subtitle={!onPhone && !route.id && `${data ? `${data.length} items · ` : ''}drag, or use ← → on one to move it`}
      back={
        route.id && (
          <Button variant="ghost" icon="back" onClick={() => (route.fromGraph ? back() : go({ screen: 'work' }))}>
            {route.fromGraph ? 'Back to graph' : backLabel}
          </Button>
        )
      }
      actions={
        <>
          {route.id ? (
            open && (
              <Button variant="ghost" icon="graph" iconOnly onClick={() => go({ screen: 'work', graph: ownId(open.id) })}>
                Graph
              </Button>
            )
          ) : (
            switcher
          )}
          <Button variant="primary" icon="plus" iconOnly onClick={() => quickAdd('work')}>
            New work
          </Button>
        </>
      }
    >
      {!data && (failed ? <ErrorLine>The work could not be read.</ErrorLine> : <Loading />)}
      {!route.id ? (
        data && <Board items={data} />
      ) : (
        <div className="editor-pane">
          {open ? <Detail key={open.id} item={open} /> : data && <Empty>That item is no longer there.</Empty>}
        </div>
      )}
    </Screen>
  );
}
