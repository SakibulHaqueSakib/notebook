/** Notes as they were before a change or removal: find one, read it, put it back. */
import { useCallback, useState } from 'react';
import type { Desk, NoteId, NoteKind, OldVersion } from '../../shared/types';
import { Button, Empty, ErrorLine, flushAll, moment, noteRoute, notify, report, Screen, useApp, useData } from '../parts';
import { NoteText } from '../parts/NoteText';

const KIND: Record<NoteKind, string> = {
  thought: 'Thought',
  meeting: 'Meeting',
  work: 'Work',
  paper: 'Paper',
  aiLog: 'AI log',
  tasks: 'Task list',
};
const WHY: Record<OldVersion['why'], string> = {
  changed: 'Changed',
  removed: 'Removed',
  sync: 'Replaced by sync',
  agent: 'Changed by an agent',
};

function Preview({ id }: { id: string }) {
  const { desk, go } = useApp();
  const load = useCallback((d: Desk) => d.readOldVersion(id), [id]);
  const { data } = useData(load);
  if (data === undefined) return null;
  if (!data) return <Empty>That older version is no longer kept.</Empty>;
  const restore = async () => {
    await flushAll();
    const result = await desk.restoreVersion(data.id);
    if (!report(result)) return;
    notify('Restored.');
    go(noteRoute(result.value.kind, result.value.id));
  };
  return (
    <>
      <div className="old-head">
        <h2 className="settings-heading">{data.title}</h2>
        <Button variant="primary" onClick={() => void restore()}>
          Restore
        </Button>
      </div>
      <p className="setting-help">
        {data.gone ? 'This note is not on your desk now. Restore brings it back.' : 'Restore replaces the note with this. What it says now is kept here.'}
      </p>
      {/* Reachable by keyboard, so a long version can be scrolled. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <div className="diff-body old-text" tabIndex={0}>
        {data.text.trim() ? <NoteText text={data.text} /> : <Empty>No text.</Empty>}
      </div>
    </>
  );
}

/** `noteId`: only that note's versions. */
export function History({ noteId }: { noteId: NoteId | null }) {
  const { go } = useApp();
  const load = useCallback((d: Desk) => d.listHistory(noteId), [noteId]);
  const { data, failed } = useData(load);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(100);
  const [open, setOpen] = useState<string | null>(null);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (data ?? []).filter((v) => {
    const all = `${v.title} ${KIND[v.kind]} ${WHY[v.why]}`.toLowerCase();
    return words.every((word) => all.includes(word));
  });

  return (
    <Screen
      title="Older versions"
      subtitle="Kept for 90 days on this computer"
      actions={
        <>
          {noteId && <Button onClick={() => go({ screen: 'settings', section: 'history' })}>All notes</Button>}
          <Button icon="back" onClick={() => go({ screen: 'settings' })}>
            Settings
          </Button>
        </>
      }
    >
      {failed && <ErrorLine>The older versions could not be read.</ErrorLine>}
      <input
        type="search"
        className="input"
        aria-label="Search older versions"
        placeholder="Search by title, kind or reason"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {data && !found.length && <Empty>{data.length ? 'Nothing matches.' : 'No older versions yet.'}</Empty>}
      <div className="old-grid">
        <div>
          <ul className="rows" aria-label="Versions">
            {found.slice(0, shown).map((v) => (
              <li key={v.id}>
                <button type="button" className="link-choice" aria-current={v.id === open || undefined} onClick={() => setOpen(v.id)}>
                  <span>{v.title}</span>
                  <span className="section-meta">
                    {KIND[v.kind]} · {WHY[v.why]} · {moment(v.at)}
                    {v.gone && ' · Not on your desk'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {found.length > shown && <Button onClick={() => setShown(shown + 100)}>Show more</Button>}
        </div>
        <section aria-label="Preview">{open && <Preview key={open} id={open} />}</section>
      </div>
    </Screen>
  );
}
