/** What agents did, what to check, and undo. */
import { useEffect } from 'react';
import type { Activity, AiLogEntry, Desk, NoteId, Task } from '../../shared/types';
import {
  Button,
  Empty,
  ErrorLine,
  Loading,
  flushAll,
  moment,
  noteRoute,
  notify,
  onPhone,
  report,
  Screen,
  Tag,
  TwinMark,
  useApp,
  useData,
} from '../parts';
import { AGENT_CHOICES } from '../settings/words';
import './ailog.css';

const loadLog = async (desk: Desk) => {
  const [entries, changes, checks, settings] = await Promise.all([
    desk.listAiLog(),
    desk.listActivity(),
    desk.listTasks({ sources: ['ai'], includeDone: true }),
    desk.getSettings(),
  ]);
  return { entries, changes, checks, access: settings.agentAccess };
};

function Entry({ entry, checks, shown }: { entry: AiLogEntry; checks: Task[]; shown: boolean }) {
  const { desk } = useApp();
  useEffect(() => {
    if (shown) document.querySelector(`[data-entry="${CSS.escape(entry.id)}"]`)?.scrollIntoView({ block: 'center' });
  }, [shown, entry.id]);
  return (
    <li className={shown ? 'ai-log-row is-shown-entry' : 'ai-log-row'} data-entry={entry.id}>
      <time className="ai-log-time" dateTime={entry.when}>
        {moment(entry.when)}
      </time>
      <div>
        {entry.project && <Tag>{entry.project}</Tag>}
        <TwinMark of={entry} />
        <p className="ai-log-summary">{entry.done}</p>
        {checks.map((task) => (
          <label key={task.ref.line} className="ai-check-item">
            <input
              type="checkbox"
              className="task-check"
              checked={task.done}
              onChange={(e) => {
                const done = e.target.checked;
                void flushAll().then(() => desk.setTaskDone(task.ref, done).then(report));
              }}
            />
            {task.done ? 'Checked' : 'To check'}: {task.text}
          </label>
        ))}
      </div>
    </li>
  );
}

function Change({ change }: { change: Activity }) {
  const { desk, go } = useApp();
  const open = async (id: NoteId) => {
    const note = await desk.readNote(id);
    if (note) go(noteRoute(note.kind, note.id));
    else notify('That is no longer there.');
  };
  return (
    <li className={change.undone ? 'ai-log-row is-undone' : 'ai-log-row'}>
      <time className="ai-log-time" dateTime={change.at}>
        {moment(change.at)}
      </time>
      <div>
        <p className="ai-log-summary">{change.summary}</p>
        {change.noteId && (
          <button type="button" className="link" aria-label={`Open the note: ${change.summary}`} onClick={() => void open(change.noteId!)}>
            Open the note
          </button>
        )}
      </div>
      {change.canUndo ? (
        <Button
          small
          aria-label={`Undo: ${change.summary}`}
          onClick={() =>
            void flushAll().then(() => desk.undoActivity(change.id).then((r) => report(r) && notify('Undone.')))
          }
        >
          Undo
        </Button>
      ) : (
        <span className="section-meta">{change.undone ? 'Undone' : 'Changed since'}</span>
      )}
    </li>
  );
}

export default function AiLog() {
  const { go, back, route } = useApp();
  const { data, failed } = useData(loadLog);
  const rows = data && [
    ...data.entries.map((entry) => ({ at: entry.when, entry, change: null })),
    ...data.changes.map((change) => ({ at: change.at, entry: null, change })),
  ];
  rows?.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return (
    <Screen
      title="AI log"
      subtitle="What agents did on your desk"
      actions={
        <>
          {route.fromGraph && (
            <Button icon="back" onClick={back}>
              Back to graph
            </Button>
          )}
          {data && !onPhone && (
            <Button onClick={() => go({ screen: 'settings' })}>
              Agents: {AGENT_CHOICES.find(([value]) => value === data.access)![1]}
            </Button>
          )}
        </>
      }
    >
      {!data && !failed && <Loading />}
      {failed && <ErrorLine>The log could not be read.</ErrorLine>}
      {data && (
        <p className="ai-notice">
          {data.access === 'full'
            ? 'Full access is on: agents can also remove notes. You can undo a change while the note is still as the agent left it.'
            : 'Agents cannot delete. You can undo a change while the note is still as the agent left it.'}
        </p>
      )}
      <ul className="ai-list">
        {rows?.map(({ entry, change }) =>
          entry ? (
            <Entry
              key={entry.id}
              entry={entry}
              shown={route.id === entry.id}
              checks={data!.checks.filter((t) => t.ref.noteId === entry.id)}
            />
          ) : (
            <Change key={change.id} change={change} />
          ),
        )}
      </ul>
      {rows?.length === 0 && <Empty>No agent has done anything yet.</Empty>}
    </Screen>
  );
}
