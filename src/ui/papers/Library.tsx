/** The tree, and next to it the papers on your desk or in one collection. */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Desk, NoteId, PaperCard, PaperRef, PaperStatus, Twin, ZoteroPaper, ZoteroReading, ZoteroRef } from '../../shared/types';
import { Button, Empty, ErrorLine, Loading, MenuButton, onPhone, plural, report, Screen, Segmented, Splitter, StageGlyph, STATUS_LABEL, Tag, TwinMark, useApp, useData, usePane, WorkTags } from '../parts';
import { choices, myNotesDraft, useNewArea, useRowMenu } from '../screens/actions';
import { CheckZotero, ImportButton, StatusPicker, openZotero, ZoteroButton } from './bits';
import { zoteroKey } from '../../core/papers';
import { shortDate, today } from '../parts/format';
import { ALL_ZOTERO, collectionId, Tree } from './Tree';

const RECENT = 'notebook:papers:recent';
const OPEN = 'notebook:papers:open';
const VIEW = 'notebook:papers:view';
const TOGGLED = 'notebook:papers:tree';

const storedSet = (): ReadonlySet<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(TOGGLED) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
};

const loadLibrary = async (desk: Desk) => {
  const [cards, collections, zotero] = await Promise.all([
    desk.listPapers({}),
    desk.listZoteroCollections(),
    desk.getZoteroStatus(),
  ]);
  return { cards, collections, zotero };
};

const BATCH = 80;
const STEP = 120;

const searchHaystack = (title: string, authors: string[], tags: string[], citekey: string, venue: string, year: number | null) =>
  [title, ...authors, ...tags, citekey, venue, year ?? ''].join('\n').toLowerCase();

/** A row in either list. */
interface Item extends Twin {
  key: string;
  ref: PaperRef;
  /** Set when the paper has a file on the desk. */
  id: NoteId | null;
  zotero?: ZoteroRef;
  readingKeys: string[];
  search: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  citekey: string;
  tags: string[];
  status: PaperStatus | null;
  hasNotes: boolean;
  newNotes: boolean;
  aiWaiting: boolean;
  fromZotero: boolean;
  link: string | null;
}

const fromCard = (p: PaperCard): Item => ({
  key: p.id ?? p.title,
  twin: p.twin,
  ref: p.id ? { id: p.id } : { zotero: p.zoteroKeys[0]! },
  id: p.id,
  zotero: p.zoteroKeys[0],
  readingKeys: p.zoteroKeys.map(zoteroKey),
  search: searchHaystack(p.title, p.authors, p.tags.concat(p.zoteroTags ?? []), p.citekeys[0] ?? '', p.venue, p.year),
  title: p.title,
  authors: p.authors,
  year: p.year,
  venue: p.venue,
  citekey: p.citekeys[0] ?? '',
  tags: p.tags,
  status: p.status,
  hasNotes: p.hasNotes,
  newNotes: p.newNotes,
  aiWaiting: !!(p.aiNotes || p.aiFullText),
  fromZotero: p.zoteroKeys.length > 0,
  link: p.zoteroLink,
});

const fromZotero = (z: ZoteroPaper, card: PaperCard | undefined): Item => ({
  key: `${z.ref.groupId ?? 0}/${z.ref.key}`,
  twin: card?.twin,
  ref: { zotero: z.ref },
  id: card?.id ?? z.paperId ?? null,
  zotero: card?.zoteroKeys[0] ?? z.ref,
  readingKeys: [...new Set([zoteroKey(z.ref), ...(z.readingRef ? [zoteroKey(z.readingRef)] : []), ...(card?.zoteroKeys.map(zoteroKey) ?? [])])],
  search: searchHaystack(z.title, z.authors, (card?.tags ?? []).concat(z.zoteroTags ?? card?.zoteroTags ?? []), z.citekey ?? '', z.venue, z.year),
  title: z.title,
  authors: z.authors,
  year: z.year,
  venue: z.venue,
  citekey: z.citekey ?? '',
  tags: card?.tags ?? [],
  status: z.status,
  hasNotes: z.hasNotes,
  newNotes: z.newNotes,
  aiWaiting: !!(card?.aiNotes || card?.aiFullText),
  fromZotero: true,
  link: z.link,
});

interface Update {
  /** Which list the button was pressed on. */
  view: string;
  running: boolean;
  text: string;
}

function openedLabel(at: string) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  if (day === today()) return `Opened today ${two(date.getHours())}:${two(date.getMinutes())}`;
  return day === today(-1) ? 'Opened yesterday' : 'Opened ' + shortDate(day);
}

const Row = memo(function Row({ item, mine, at, open }: { item: Item; mine: boolean; at?: string; open: boolean }) {
  const { desk, shell, go } = useApp();
  const { link, status } = item;
  const { menu, dialog } = useRowMenu('paper', item, {
    drafts: [myNotesDraft(item.zotero, item.id)],
    extra: [
      ...(link ? [{ label: 'Open in Zotero', run: () => openZotero(link, item.title, shell) }] : []),
      ...choices<PaperStatus | 'none'>(
        'Status',
        [...(['planned', 'reading', 'read'] as const).map((s) => [s, STATUS_LABEL[s]] as const), ['none', 'No status']],
        status ?? 'none',
        (next) => void desk.updatePaper(item.ref, { status: next === 'none' ? null : next, expected: status ?? '' }).then(report),
      ),
    ],
  });
  return (
    <li className="paper-row has-menu" onContextMenu={menu.onContextMenu}>
      <div>
        <h2 className="paper-row-title">
          <button type="button" data-row onClick={() => go({ screen: 'papers', paper: item.ref })}>
            {item.title}
          </button>
        </h2>
        <div className="paper-row-meta">
          {open && <Tag accent>Open in Zotero</Tag>}
          {at && <time className="num" dateTime={at}>{openedLabel(at)}</time>}
          {item.authors.length > 0 && <span>{item.authors.join(', ')}</span>}
          {item.year && <span className="num">{item.year}</span>}
          {item.venue && <span className="venue">{item.venue}</span>}
          {item.citekey && <span className="mono citekey">{item.citekey}</span>}
          {item.tags.map((tag) => (
            <Tag key={tag} hash>{tag}</Tag>
          ))}
          <TwinMark of={item} />
          <WorkTags id={item.id} />
        </div>
      </div>
      <div className="paper-row-actions">
        {item.aiWaiting && <Tag>AI waiting</Tag>}
        {item.newNotes && <Tag accent>New highlights</Tag>}
        {/* On your own list most have notes: only the ones without are worth a word. */}
        {!(mine && item.hasNotes) && (
          <span className={item.hasNotes ? 'notes-indicator' : 'notes-indicator notes-indicator--none'}>
            {item.hasNotes ? 'Has notes' : 'No notes yet'}
          </span>
        )}
        <StatusPicker paperRef={item.ref} status={item.status} title={item.title} />
        {item.fromZotero && <ImportButton paperRef={item.ref} hasNotes={item.hasNotes} />}
        <ZoteroButton title={item.title} link={item.link} label={`Open ${item.title} in Zotero`} />
        <MenuButton name={item.title} menu={menu} />
      </div>
      {menu.menu}
      {dialog}
    </li>
  );
});

type Filter = 'all' | PaperStatus;
const FILTERS = [
  ['all', 'All'],
  ['reading', 'Reading', <StageGlyph key="i" stage="reading" />],
  ['planned', 'Planned', <StageGlyph key="i" stage="planned" />],
  ['read', 'Read', <StageGlyph key="i" stage="read" />],
] as const;

export function Library({ switcher }: { switcher?: ReactNode }) {
  const { desk, go } = useApp();
  const { data, failed } = useData(loadLibrary);
  const area = useNewArea('paper');
  const treePane = usePane('papers:tree', { mode: 'px', defaultSize: 244, min: 160, max: 440, otherMin: 360 });
  const [view, setView] = useState(() => localStorage.getItem(VIEW) ?? '');
  const [toggled, setToggled] = useState(storedSet);
  const [filter, setFilter] = useState<Filter>('all');
  const [words, setWords] = useState('');
  const [update, setUpdate] = useState<Update | null>(null);

  const [recent, setRecent] = useState(() => !onPhone && localStorage.getItem(RECENT) === 'true');
  const [openOnly, setOpenOnly] = useState(() => !onPhone && localStorage.getItem(OPEN) === 'true');
  const [readingState, setReadingState] = useState<{ folder: string; value?: ZoteroReading; error: string } | null>(null);
  const folder = data?.zotero.folder ?? null;
  const checked = data?.zotero.checkedAt;
  const hasZotero = !onPhone && Boolean(folder);
  const showZoteroControls = !onPhone && (!data || Boolean(folder));
  const filterOpen = hasZotero && openOnly;
  const sortRecent = hasZotero && recent;
  const active = filterOpen || sortRecent;
  const currentReading = active && folder && readingState?.folder === folder ? readingState : null;
  const reading = currentReading?.value;
  const error = currentReading?.error ?? '';
  useEffect(() => {
    if (!active || !folder) return;
    let cancelled = false;
    let inFlight = false;
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await desk.getZoteroReading().catch(() => null);
        if (cancelled) return;
        setReadingState({
          folder,
          value: result?.ok ? result.value : undefined,
          error: result?.ok ? '' : result?.problem.message ?? 'Could not read Zotero.',
        });
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    const focus = () => void refresh();
    window.addEventListener('focus', focus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', focus);
    };
  }, [desk, folder, checked, active]);

  const allLibraries = hasZotero && view === ALL_ZOTERO;
  const collection = data?.collections.find((c) => collectionId(c.ref) === view);
  const chosen = collection || allLibraries ? view : '';
  const groupId = collection?.ref.groupId ?? null;
  const key = collection?.ref.key ?? '';
  const loadPapers = useCallback(
    async (d: Desk) => {
      const ref: ZoteroRef = { groupId, key };
      return { of: chosen, papers: chosen ? await d.listZoteroPapers(allLibraries ? null : ref) : [] };
    },
    [groupId, key, chosen, allLibraries],
  );
  const inCollection = useData(loadPapers).data;

  const choose = (id: string) => {
    setView(id);
    localStorage.setItem(VIEW, id);
  };
  const toggle = (id: string) =>
    setToggled((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      localStorage.setItem(TOGGLED, JSON.stringify([...next]));
      return next;
    });

  const cards = data?.cards ?? [];
  const items = useMemo(() => {
    if (!chosen) return data?.cards.map(fromCard);
    if (!data || inCollection?.of !== chosen) return;
    const byId = new Map(data.cards.map((c) => [c.id, c]));
    return inCollection.papers.map((z) => fromZotero(z, byId.get(z.paperId)));
  }, [chosen, data, inCollection]);

  const { times, tabs, groups } = useMemo(() => {
    const times = new Map<string, string>();
    const tabs = new Set<string>();
    const groups = new Map<string, ZoteroRef[]>();
    if (!reading) return { times, tabs, groups };
    for (const group of reading.copies ?? []) groups.set(zoteroKey(group[0]!), group);
    for (const { ref, at } of reading.opened) {
      const lead = zoteroKey(ref);
      for (const copy of groups.get(lead) ?? [ref]) {
        const k = zoteroKey(copy);
        if (!((times.get(k) ?? '') > at)) times.set(k, at);
      }
    }
    for (const ref of reading.open) {
      const lead = zoteroKey(ref);
      for (const copy of groups.get(lead) ?? [ref]) tabs.add(zoteroKey(copy));
    }
    return { times, tabs, groups };
  }, [reading]);

  const opened = useCallback(
    (i: Item) => i.readingKeys.reduce((latest, k) => {
      const at = times.get(k);
      return at && at > latest ? at : latest;
    }, ''),
    [times],
  );
  const isOpen = useCallback((i: Item) => i.readingKeys.some((k) => tabs.has(k)), [tabs]);

  const waitingReading = filterOpen && !reading && !error;
  const readingBlocked = filterOpen && !reading;
  const needle = words.trim().toLowerCase();
  const shown = useMemo(() => {
    if (!items || readingBlocked) return undefined;
    const filtered = items.filter(
      (i) =>
        (!filterOpen || isOpen(i)) &&
        (filter === 'all' || i.status === filter) &&
        (!needle || i.search.includes(needle)),
    );
    if (sortRecent && reading?.recorded) {
      const stamp = new Map(filtered.map((i) => [i, opened(i)]));
      filtered.sort((a, b) => {
        const sa = stamp.get(a)!;
        const sb = stamp.get(b)!;
        return sb > sa ? 1 : sb < sa ? -1 : 0;
      });
    }
    return filtered;
  }, [items, readingBlocked, filterOpen, isOpen, filter, needle, sortRecent, reading?.recorded, opened]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  // Another list, filter or search starts at the top; a refresh of the same one keeps what was scrolled to.
  const listed = JSON.stringify([chosen, filter, filterOpen, sortRecent, needle]);
  const [paging, setPaging] = useState({ of: listed, count: BATCH });
  const visibleCount = paging.of === listed ? paging.count : BATCH;
  const visible = shown ? (shown.length > visibleCount ? shown.slice(0, visibleCount) : shown) : undefined;
  const remaining = shown && shown.length > visibleCount ? shown.length - visibleCount : 0;
  const showMore = useCallback(() => {
    setPaging((old) => ({ of: listed, count: (old.of === listed ? old.count : BATCH) + STEP }));
  }, [listed]);
  useEffect(() => {
    const sentinel = moreRef.current;
    if (!sentinel || !remaining) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) showMore();
      },
      { root: scrollRef.current, rootMargin: '400px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [remaining, showMore]);

  const { missingOpen, missingRecent } = useMemo(() => {
    if (!reading) return { missingOpen: 0, missingRecent: false };
    let missingOpen = reading.unseenOpen ?? 0;
    let missingRecent = false;
    if (allLibraries && data?.zotero.checkedAt && items) {
      const present = new Set<string>();
      for (const i of items) for (const k of i.readingKeys) present.add(k);
      const hasPaper = (ref: ZoteroRef) => (groups.get(zoteroKey(ref)) ?? [ref]).some((c) => present.has(zoteroKey(c)));
      const missingInAll = reading.open.filter((ref) => !hasPaper(ref)).length;
      if (missingInAll > missingOpen) missingOpen = missingInAll;
      if (sortRecent && !filterOpen && reading.recorded) missingRecent = reading.opened.some(({ ref }) => !hasPaper(ref));
    }
    return { missingOpen, missingRecent };
  }, [reading, allLibraries, data?.zotero.checkedAt, items, groups, sortRecent, filterOpen]);

  const unseenOpenText = missingOpen
    ? `${plural(missingOpen, 'open paper')} ${missingOpen === 1 ? 'was' : 'were'} added in Zotero since the last check. Press Check Zotero to include ${missingOpen === 1 ? 'it' : 'them'}.`
    : '';

  const stale = items?.filter((i) => i.newNotes) ?? [];
  const updateAll = async () => {
    const todo = stale;
    setUpdate({ view: chosen, running: true, text: `Checking Zotero and updating ${plural(todo.length, 'paper')}…` });
    const all = await desk.updatePaperNotes(todo.map((item) => item.ref)).catch(() => null);
    if (!all?.ok) {
      setUpdate({ view: chosen, running: false, text: all?.problem.message ?? 'Could not read the notes.' });
      return;
    }
    let done = 0;
    let added = 0;
    let why = '';
    for (const result of all.value) {
      if (result.ok) {
        done++;
        added += result.value.added;
      } else why = result.problem.message;
    }
    const failed = todo.length - done;
    const text = `Zotero checked. Updated ${plural(done, 'paper')}: ${plural(added, 'new highlight')}.`;
    setUpdate({ view: chosen, running: false, text: failed ? `${text} ${failed} not updated. ${why}` : text });
  };

  const zotero = data?.zotero;

  return (
    <Screen
      bare
      title={allLibraries ? 'All of Zotero' : collection?.name ?? 'My papers'}
      subtitle={
        allLibraries ? 'All libraries' : collection ? `Zotero collection · ${collection.count} items` : 'Papers with imported notes or a status'
      }
      actions={(
        <>
          {switcher}
          {!onPhone && <CheckZotero />}
          {!onPhone && collection && <ZoteroButton text link={collection.link} />}
        </>
      )}
    >
      <div className="papers-split" style={treePane.varStyle('--tree-width')}>
        {/* The collections are in Zotero, on the computer. */}
        {!onPhone && (
          <>
            <Tree
              collections={data?.collections ?? []}
              chosen={chosen}
              toggled={toggled}
              toggle={toggle}
              choose={choose}
              deskCount={cards.length}
              hasZotero={showZoteroControls}
            />
            <Splitter pane={treePane} orientation="vertical" label="Resize collections sidebar" />
          </>
        )}
        <div className="papers-main">
          <div className="papers-toolbar">
            <div className="papers-toolbar-filters">
              <Segmented as="filters" label="Show by status" options={FILTERS} value={filter} onChange={setFilter} />
              {showZoteroControls && (
                <>
                  <span className="papers-toolbar-sep" aria-hidden="true" />
                  <span className="segmented segmented--filters">
                    <button
                      type="button"
                      className="seg-btn"
                      aria-pressed={openOnly}
                      onClick={() => {
                        const next = !openOnly;
                        setOpenOnly(next);
                        localStorage.setItem(OPEN, String(next));
                      }}
                    >
                      Open in Zotero
                    </button>
                  </span>
                </>
              )}
            </div>
            <div className="papers-toolbar-tools">
              <input
                type="search"
                className="input papers-search"
                aria-label="Filter papers"
                placeholder="Filter by title, author, tag…"
                value={words}
                onChange={(e) => setWords(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setWords('')}
              />
              {showZoteroControls && (
                <label className="papers-sort">
                  Sort
                  <select className="select" value={recent ? 'recent' : 'list'} onChange={(e) => {
                    const next = e.target.value === 'recent';
                    setRecent(next);
                    localStorage.setItem(RECENT, String(next));
                  }}>
                    <option value="list">As in the list</option>
                    <option value="recent">Recently opened in Zotero</option>
                  </select>
                </label>
              )}
              {(update?.running || stale.length > 0) && (
                <Button small icon="refresh" disabled={update?.running} onClick={() => void updateAll()}>
                  Update all ({stale.length})
                </Button>
              )}
            </div>
          </div>
          {/* Always there, so the words are read out when they change. */}
          <p className="update-line" role="status">
            {update && (update.running || update.view === chosen) ? update.text : ''}
          </p>
          {/* Reachable by keyboard, so it can be scrolled. */}
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
          <div ref={scrollRef} className="papers-list-scroll" tabIndex={0} onContextMenu={area.onContextMenu}>
            {((!items && !failed) || waitingReading) && <Loading />}
            {failed && <ErrorLine>The papers could not be read.</ErrorLine>}
            {active && error && <ErrorLine>{error}</ErrorLine>}
            {sortRecent && reading && !reading.recorded && <p className="update-line" role="status">This Zotero does not record it.</p>}
            {filterOpen && reading && !reading.running && (
              <p className="update-line" role="status">Zotero is closed. These were open when it closed.</p>
            )}
            {filterOpen && unseenOpenText && (shown?.length !== 0 || filter !== 'all' || Boolean(needle)) && (
              <p className="update-line" role="status">{unseenOpenText}</p>
            )}
            {missingRecent && (
              <p className="update-line" role="status">Newer papers were added in Zotero since the last check. Press Check Zotero to include them.</p>
            )}
            {zotero?.problem && <ErrorLine>{zotero.problem.message}</ErrorLine>}
            {!onPhone && zotero && !zotero.folder && (
              <p className="empty-line">
                Zotero is not connected.{' '}
                <Button small onClick={() => go({ screen: 'settings' })}>
                  Open settings
                </Button>
              </p>
            )}
            <ul className="rows">
              {visible?.map((item) => (
                <Row key={item.key} item={item} mine={!chosen} at={sortRecent ? opened(item) : undefined} open={active && isOpen(item)} />
              ))}
            </ul>
            {remaining > 0 && (
              <div ref={moreRef} className="papers-more">
                <Button variant="ghost" small onClick={showMore}>
                  Show more ({remaining} left)
                </Button>
              </div>
            )}
            {shown?.length === 0 && (
              <Empty>
                {items?.length
                  ? filterOpen && unseenOpenText && filter === 'all' && !needle
                    ? unseenOpenText
                    : 'No paper matches.'
                  : allLibraries
                    ? zotero?.checkedAt ? 'No papers in Zotero.' : 'Press Check Zotero to see all papers.'
                    : collection
                    ? 'No papers in this collection.'
                    : onPhone
                      ? 'No papers on this desk yet. They come from Zotero on your computer.'
                      : 'No papers on your desk yet. Choose a collection, then set a status or import notes.'}
              </Empty>
            )}
            {area.menu}
          </div>
        </div>
      </div>
    </Screen>
  );
}
