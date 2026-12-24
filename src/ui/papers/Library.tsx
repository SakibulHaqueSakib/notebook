/** The tree, and next to it the papers on your desk or in one collection. */
import { useCallback, useState, type ReactNode } from 'react';
import type { Desk, NoteId, PaperCard, PaperRef, PaperStatus, Twin, ZoteroPaper, ZoteroRef } from '../../shared/types';
import { Button, Empty, ErrorLine, Loading, MenuButton, onPhone, plural, report, Screen, Segmented, Splitter, StageGlyph, STATUS_LABEL, Tag, TwinMark, useApp, useData, usePane, WorkTags } from '../parts';
import { choices, myNotesDraft, useNewArea, useRowMenu } from '../screens/actions';
import { CheckZotero, ImportButton, StatusPicker, ZoteroButton } from './bits';
import { collectionId, Tree } from './Tree';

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

/** A row in either list. */
interface Item extends Twin {
  key: string;
  ref: PaperRef;
  /** Set when the paper has a file on the desk. */
  id: NoteId | null;
  zotero?: ZoteroRef;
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

function Row({ item, mine }: { item: Item; mine: boolean }) {
  const { desk, shell, go } = useApp();
  const { link, status } = item;
  const { menu, dialog } = useRowMenu('paper', item, {
    drafts: [myNotesDraft(item.zotero, item.id)],
    extra: [
      ...(link ? [{ label: 'Open in Zotero', run: () => void shell.openLink(link).then(report) }] : []),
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
        <ZoteroButton link={item.link} label={`Open ${item.title} in Zotero`} />
        <MenuButton name={item.title} menu={menu} />
      </div>
      {menu.menu}
      {dialog}
    </li>
  );
}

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

  const collection = data?.collections.find((c) => collectionId(c.ref) === view);
  const chosen = collection ? view : '';
  const groupId = collection?.ref.groupId ?? null;
  const key = collection?.ref.key ?? '';
  const loadPapers = useCallback(
    async (d: Desk) => {
      const ref: ZoteroRef = { groupId, key };
      return { of: collectionId(ref), papers: key ? await d.listZoteroPapers(ref) : [] };
    },
    [groupId, key],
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
  const byId = new Map(cards.map((c) => [c.id, c]));
  const items = !collection
    ? data && cards.map(fromCard)
    : inCollection && inCollection.of === chosen
      ? inCollection.papers.map((z) => fromZotero(z, byId.get(z.paperId)))
      : undefined;

  const needle = words.trim().toLowerCase();
  const shown = items?.filter(
    (i) =>
      (filter === 'all' || i.status === filter) &&
      (!needle || [i.title, ...i.authors, ...i.tags, i.citekey, i.venue, i.year ?? ''].join('\n').toLowerCase().includes(needle)),
  );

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
      title={collection?.name ?? 'My papers'}
      subtitle={
        collection ? `Zotero collection · ${collection.count} items` : 'Papers with imported notes or a status'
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
            />
            <Splitter pane={treePane} orientation="vertical" label="Resize collections sidebar" />
          </>
        )}
        <div className="papers-main">
          <div className="papers-toolbar">
            <Segmented as="filters" label="Show by status" options={FILTERS} value={filter} onChange={setFilter} />
            <input
              type="search"
              className="input papers-search"
              aria-label="Filter papers"
              placeholder="Filter by title, author, tag…"
              value={words}
              onChange={(e) => setWords(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setWords('')}
            />
            {(update?.running || stale.length > 0) && (
              <Button icon="refresh" disabled={update?.running} onClick={() => void updateAll()}>
                Update all ({stale.length})
              </Button>
            )}
          </div>
          {/* Always there, so the words are read out when they change. */}
          <p className="update-line" role="status">
            {update && (update.running || update.view === chosen) ? update.text : ''}
          </p>
          {/* Reachable by keyboard, so it can be scrolled. */}
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
          <div className="papers-list-scroll" tabIndex={0} onContextMenu={area.onContextMenu}>
            {!items && !failed && <Loading />}
            {failed && <ErrorLine>The papers could not be read.</ErrorLine>}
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
              {shown?.map((item) => (
                <Row key={item.key} item={item} mine={!collection} />
              ))}
            </ul>
            {shown?.length === 0 && (
              <Empty>
                {items?.length
                  ? 'No paper matches.'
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
