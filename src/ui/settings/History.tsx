/** Notes as they were before a change or removal: find one, read it, put it back. */
import { useCallback, useState } from 'react';
import type { Desk, NoteId, NoteKind, OldVersion } from '../../shared/types';
import { Button, Empty, ErrorLine, Loading, flushAll, moment, noteRoute, notify, report, Screen, Splitter, THIS_DEVICE, useApp, useData, usePane } from '../parts';
import { NoteText } from '../parts/NoteText';

const KIND: Record<NoteKind, string> = {
  thought: 'Thought',
  meeting: 'Meeting',
  work: 'Work',
  paper: 'Paper',
  summary: 'Summary',
  aiLog: 'AI log',
  tasks: 'Task list',
  draft: 'Draft',
};
const WHY: Record<OldVersion['why'], string> = {
  changed: 'Changed',
  removed: 'Removed',
  sync: 'Replaced by sync',
  agent: 'Changed by an agent',
};

const CLOSE = 10 * 60_000;
/**
 * Saves of one note, for one reason, within ten minutes of the latest of them are one line. Takes
 * and gives newest first.
 */
function together(versions: OldVersion[]): OldVersion[][] {
  const latest = new Map<string, OldVersion[]>();
  const groups: OldVersion[][] = [];
  for (const version of versions) {
    const key = `${version.noteId}:${version.why}`;
    const group = latest.get(key);
    if (group && Date.parse(group[0]!.at) - Date.parse(version.at) <= CLOSE) group.push(version);
    else {
      const next = [version];
      latest.set(key, next);
      groups.push(next);
    }
  }
  return groups;
}

const wordsOf = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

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
    go(noteRoute(result.value.kind, result.value.id, result.value.paperId));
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
        {data.text.trim() ? <NoteText text={data.text} path={data.path} /> : <Empty>No text.</Empty>}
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
  const cols = usePane('history:cols', { mode: 'ratio', defaultSize: 0.417, min: 220, otherMin: 280 });
  const words = wordsOf(query);
  // Which kept versions hold each word in their own text.
  const search = useCallback(async (d: Desk) => {
    const asked = wordsOf(query);
    return asked.length ? (await d.searchHistory(asked)).map((ids) => new Set(ids)) : [];
  }, [query]);
  const inside = useData(search).data;
  const found = together(
    (data ?? []).filter((v) => {
      const label = `${v.title} ${KIND[v.kind]} ${WHY[v.why]}`.toLowerCase();
      return words.every((word, i) => label.includes(word) || inside?.[i]?.has(v.id));
    }),
  );

  return (
    <Screen
      title="Older versions"
      subtitle={`Kept for 90 days on ${THIS_DEVICE}`}
      actions={
        <>
          {noteId && <Button onClick={() => go({ screen: 'settings', section: 'history' })}>All notes</Button>}
          <Button icon="back" onClick={() => go({ screen: 'settings' })}>
            Settings
          </Button>
        </>
      }
    >
      {!data && !failed && <Loading />}
      {failed && <ErrorLine>The older versions could not be read.</ErrorLine>}
      <input
        type="search"
        className="input"
        aria-label="Search older versions"
        placeholder="Search words, titles, kinds or reasons"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {data && inside && !found.length && <Empty>{data.length ? 'Nothing matches.' : 'No older versions yet.'}</Empty>}
      <div className="old-grid" style={cols.varStyle('--old-split')}>
        <div>
          <ul className="rows" aria-label="Versions">
            {found.slice(0, shown).map((group) => {
              const v = group[0]!;
              const inside = group.some((x) => x.id === open);
              const many = group.length > 1;
              return (
                <li key={group.at(-1)!.id}>
                  <button
                    type="button"
                    className="link-choice"
                    aria-current={inside || undefined}
                    aria-expanded={many ? inside : undefined}
                    onClick={() => setOpen(v.id)}
                  >
                    <span>{v.title}</span>
                    <span className="section-meta">
                      {KIND[v.kind]} · {WHY[v.why]} · {moment(v.at)}
                      {many && ` · ${group.length} versions`}
                      {v.gone && ' · Not on your desk'}
                    </span>
                  </button>
                  {many && inside && (
                    <ul className="old-times" aria-label={`Versions of ${v.title}`}>
                      {group.map((x) => (
                        <li key={x.id}>
                          <button type="button" className="link num" aria-current={x.id === open || undefined} onClick={() => setOpen(x.id)}>
                            {new Date(x.at).toLocaleTimeString('en-GB')}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          {found.length > shown && <Button onClick={() => setShown(shown + 100)}>Show more</Button>}
        </div>
        <Splitter pane={cols} orientation="vertical" label="Resize older versions list and preview" />
        <section aria-label="Preview">{open && <Preview key={open} id={open} />}</section>
      </div>
    </Screen>
  );
}
