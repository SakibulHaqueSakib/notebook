/** One paper: what came from Zotero on the left, the user's own words and links beside it. */
import { useCallback, useEffect, useId, useState } from 'react';
import type { Desk, PaperCard as Card, PaperPage as Page, PaperRef, ZoteroRef } from '../../shared/types';
import {
  ago,
  arrowList,
  Button,
  copyText,
  currentDraftKey,
  Editor,
  Empty,
  ErrorLine,
  GroupHead,
  Loading,
  Icon,
  KindIcon,
  onPhone,
  plural,
  report,
  SectionHead,
  shortDate,
  Segmented,
  Splitter,
  StatusMark,
  Tag,
  TaskRow,
  WorkTags,
  AddToWork,
  undoable,
  useApp,
  useData,
  usePane,
  type Saved,
} from '../parts';
import { NoteText } from '../parts/NoteText';
import { myNotesDraft } from '../screens/actions';
import { NoteMenu } from '../screens/NoteParts';
import { AddLine, CheckZotero, ImportButton, StatusPicker, ZoteroButton } from './bits';
import { Highlights } from './Highlights';

const loadSettings = (desk: Desk) => desk.getSettings();
const loadDeskPapers = (desk: Desk) => desk.listPapers({});

const notes = (page: Page): Saved => ({ text: page.myNotes, version: page.myNotesVersion });

const MAX_ZOTERO_TAGS = 8;

function Tags({ page, paperRef }: { page: Page; paperRef: PaperRef }) {
  const { desk } = useApp();
  const [adding, setAdding] = useState(false);
  const [allZotero, setAllZotero] = useState(false);
  const zoteroLabelId = useId();
  const { tags } = page.paper;
  const own = new Set(tags.map((t) => t.toLowerCase()));
  const seen = new Set<string>();
  const zoteroTags = (page.paper.zoteroTags ?? []).filter((tag) => {
    const key = tag.toLowerCase();
    if (own.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const visibleZotero = allZotero ? zoteroTags : zoteroTags.slice(0, MAX_ZOTERO_TAGS);
  return (
    <>
      {tags.map((tag) => (
        <Tag key={tag} hash>
          {tag}
          <button
            type="button"
            className="tag-remove"
            aria-label={`Remove tag ${tag}`}
            onClick={() => void undoable(desk, `Tag “${tag}” removed.`, () => desk.updatePaper(paperRef, { tags: tags.filter((t) => t !== tag), expected: tags.join(', ') }))}
          >
            ×
          </button>
        </Tag>
      ))}
      {adding ? (
        <AddLine
          label="New tag"
          focus
          onDone={() => setAdding(false)}
          add={(tag) => desk.updatePaper(paperRef, { tags: [...new Set([...tags, tag])], expected: tags.join(', ') })}
        />
      ) : (
        <Button small variant="ghost" onClick={() => setAdding(true)}>
          + Tag
        </Button>
      )}
      {zoteroTags.length > 0 && (
        <span className="zotero-tags" role="group" aria-labelledby={zoteroLabelId}>
          <span id={zoteroLabelId} className="zotero-tags-label">From Zotero</span>
          {visibleZotero.map((tag) => (
            <span key={tag} className="tag tag-zotero">{tag}</span>
          ))}
          {zoteroTags.length > MAX_ZOTERO_TAGS && (
            <button
              type="button"
              className="link"
              aria-expanded={allZotero}
              onClick={() => setAllZotero(!allZotero)}
            >
              {allZotero ? 'Show fewer' : `+${zoteroTags.length - MAX_ZOTERO_TAGS} more`}
              <span className="sr-only"> Zotero tags</span>
            </button>
          )}
        </span>
      )}
    </>
  );
}

/** Type a title, author or year; pick from what matches. */
function LinkPaper({ choices, link }: { choices: Card[]; link: (id: string) => Promise<boolean> }) {
  const [query, setQuery] = useState('');
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length
    ? choices.filter((p) => {
        const all = `${p.title} ${p.authors.join(' ')} ${p.year ?? ''}`.toLowerCase();
        return words.every((word) => all.includes(word));
      })
    : [];
  return (
    // The keys only move the focus between the field and what it found.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      className="link-paper"
      data-list
      onKeyDown={(e) => {
        const to = e.target as HTMLElement;
        if (e.key === 'Escape') {
          setQuery('');
          to.closest('.link-paper')?.querySelector('input')?.focus();
        } else if (to.tagName === 'INPUT' && (e.key === 'ArrowDown' || e.key === 'Enter')) {
          e.preventDefault();
          to.closest('.link-paper')?.querySelector<HTMLElement>('button')?.focus();
        } else arrowList(e);
      }}
    >
      <input
        type="search"
        className="input"
        data-row
        aria-label="Find a paper to link"
        placeholder="Link a paper: title, author or year"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <p className="section-meta" role="status">
        {!words.length ? '' : found.length ? `${plural(found.length, 'paper')} found` : 'No paper matches.'}
      </p>
      <ul className="rows">
        {found.slice(0, 6).map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className="link-choice"
              data-row
              onClick={() => void link(p.id!).then((done) => done && setQuery(''))}
            >
              <span>{p.title}</span>
              <span className="section-meta">{[p.authors.join(', '), p.year].filter(Boolean).join(' · ')}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const sameZotero = (a: ZoteroRef, b: ZoteroRef) => a.groupId === b.groupId && a.key === b.key;

function Similar({ page, paperRef }: { page: Page; paperRef: PaperRef }) {
  const { desk, go } = useApp();
  const { data: all } = useData(loadDeskPapers);
  const linked = new Set([page.paper.id, ...page.similar.map((p) => p.id)]);
  const linkedZotero = [...page.paper.zoteroKeys, ...page.similar.flatMap((p) => p.zoteroKeys)];
  const related = (page.zotero?.related ?? []).filter(
    (r) => !(r.id && linked.has(r.id)) && !linkedZotero.some((k) => sameZotero(k, r.ref)),
  );
  const choices = (all ?? []).filter((p) => p.id && !linked.has(p.id));
  return (
    <section className="sheet" aria-label="Similar papers">
      <SectionHead title="Similar papers" icon="link" count={page.similar.length || undefined}>Linked on both sides</SectionHead>
      {page.similar.length > 0 && (
        <ul className="rows">
          {page.similar.map((p) => (
            <li key={p.id} className="side-row">
              <div>
                <button type="button" className="side-row-title" onClick={() => go({ screen: 'papers', paper: { id: p.id! } })}>
                  {p.title}
                </button>
                <div className="section-meta">{[p.authors.join(', '), p.year].filter(Boolean).join(' · ')}</div>
              </div>
              {p.status && <StatusMark status={p.status} />}
              <Button
                small
                variant="ghost"
                aria-label={`Unlink ${p.title}`}
                onClick={() => void undoable(desk, 'Unlinked.', () => desk.setSimilar(paperRef, { id: p.id! }, false))}
              >
                Unlink
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!page.similar.length && !related.length && <Empty>No similar papers yet.</Empty>}
      {related.length > 0 && (
        <div className="zotero-related" role="group" aria-label="Related in Zotero">
          <GroupHead title="Related in Zotero" count={related.length} />
          <ul className="rows">
            {related.map((r) => {
              const target: PaperRef = r.id ? { id: r.id } : { zotero: r.ref };
              const title = r.title || 'Untitled paper';
              return (
                <li key={`${r.ref.groupId ?? ''}/${r.ref.key}`} className="side-row">
                  <div>
                    <button type="button" className="side-row-title" onClick={() => go({ screen: 'papers', paper: target })}>
                      {title}
                    </button>
                    <div className="section-meta">{[r.authors.join(', '), r.year].filter(Boolean).join(' · ')}</div>
                  </div>
                  {r.status && <StatusMark status={r.status} />}
                  <Button
                    small
                    variant="ghost"
                    aria-label={`Add ${title} to similar`}
                    onClick={() => void desk.setSimilar(paperRef, target, true).then(report)}
                  >
                    Add to similar
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {choices.length > 0 && (
        <LinkPaper choices={choices} link={(id) => desk.setSimilar(paperRef, { id }, true).then(report)} />
      )}
    </section>
  );
}

function Bibtex({ bibtex, fromZotero }: { bibtex: string; fromZotero: boolean }) {
  if (!bibtex && (!fromZotero || onPhone)) return null;
  return (
    <section className="sheet" aria-label="BibTeX">
      <SectionHead title="BibTeX" icon="summaries">
        {bibtex && (
          <Button small variant="ghost" onClick={() => copyText(bibtex)}>
            Copy
          </Button>
        )}
      </SectionHead>
      {bibtex ? (
        // Keyboard users can focus the scrollable block to scroll it.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        <pre className="bibtex-block mono" tabIndex={0}>
          <code>{bibtex}</code>
        </pre>
      ) : (
        <Empty>Press Check Zotero to get it.</Empty>
      )}
    </section>
  );
}

/** Below 1200 px only one half shows. The choice is remembered on this computer. */
const TABS = [
  ['highlights', 'Highlights'],
  ['notes', 'My notes'],
] as const;
type Tab = (typeof TABS)[number][0];

export function PaperPage({ paperRef }: { paperRef: PaperRef }) {
  const { desk, shell, route, go, back: goBack } = useApp();
  const load = useCallback(
    async (d: Desk) => ({ page: await d.getPaper(paperRef), textFile: onPhone ? null : await d.getPaperTextFile(paperRef) }),
    [paperRef],
  );
  const { data, failed } = useData(load);
  const { data: settings } = useData(loadSettings);
  const cols = usePane('paper:cols', { mode: 'ratio', defaultSize: 0.604, min: 300, otherMin: 280 });
  const notesHeight = usePane('paper:notesHeight', { mode: 'px', defaultSize: 260, min: 140, max: 720 });
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem('paperTab') === 'notes' ? 'notes' : 'highlights'));
  const [noDocling, setNoDocling] = useState(false);
  const [filing, setFiling] = useState(false);
  const wantsFullText = !onPhone && data?.page?.paper.aiFullText === 'wanted';
  useEffect(() => {
    if (!wantsFullText) return;
    let alive = true;
    const refresh = () => void desk.doclingStatus().then((status) => alive && setNoDocling(!status.installed));
    refresh();
    const stop = desk.subscribe(refresh);
    return () => {
      alive = false;
      stop();
    };
  }, [desk, wantsFullText]);
  const back = route.fromGraph ? (
    <Button variant="ghost" small icon="back" onClick={goBack}>
      Back to graph
    </Button>
  ) : (
    <Button variant="ghost" small icon="back" onClick={() => go({ screen: 'papers' })}>
      Papers
    </Button>
  );
  const page = data?.page;

  if (!page) {
    return (
      <section className="screen" aria-label="Paper">
        <header className="screen-topbar">{back}</header>
        <div className="screen-scroll">
          {!data && !failed && <Loading />}
          {failed && <ErrorLine>This paper could not be read.</ErrorLine>}
          {data && <Empty>That paper is no longer there.</Empty>}
        </div>
      </section>
    );
  }

  const { paper, imported } = page;
  const fromZotero = paper.zoteroKeys.length > 0;
  // Stays the same when the first save creates the paper's file.
  const zotero = paper.zoteroKeys[0];
  const draftId = myNotesDraft(zotero, paper.id);

  return (
    <section className="screen" aria-label="Paper">
      <header className="screen-topbar paper-topbar">
        <div className="screen-title-group">
          <KindIcon name="papers" />
          {back}
          <span className="mono citekey section-meta">{paper.citekeys[0]}</span>
        </div>
        <div className="topbar-actions">
          {imported && <span className="section-meta">Updated {ago(imported.importedAt)}</span>}
          {paper.newNotes && <Tag accent>New highlights</Tag>}
          {paper.id && (
            <Button variant="ghost" onClick={() => go({ screen: 'papers', graph: paper.id! })}>
              {onPhone ? 'Graph' : 'Show in graph'}
            </Button>
          )}
          {fromZotero && !onPhone && <CheckZotero quiet />}
          {fromZotero && <ImportButton paperRef={paperRef} hasNotes={paper.hasNotes} small={false} />}
          <ZoteroButton text title={paper.title} link={paper.zoteroLink} />
          {paper.id ? (
            <NoteMenu kind="paper" note={{ id: paper.id, title: paper.title }} drafts={[currentDraftKey(draftId)]} />
          ) : (
            <Button variant="ghost" onClick={() => setFiling(true)}>
              Add to work…
            </Button>
          )}
          {filing && <AddToWork item={paper.id ? { note: paper.id } : { paper: paperRef }} onClose={() => setFiling(false)} />}
        </div>
      </header>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <div className="screen-scroll paper-scroll" tabIndex={0}>
        <div className="paper-header">
          <h1 className="paper-title-serif">{paper.title}</h1>
          <div className="paper-bib-line">
            {paper.authors.length > 0 && <span>{paper.authors.join(', ')}</span>}
            {paper.year && <span className="num">{paper.year}</span>}
            {paper.venue && <span className="venue">{paper.venue}</span>}
            {paper.doi && <span className="mono">doi:{paper.doi}</span>}
          </div>
          {paper.why && <p className="paper-why">{paper.why}</p>}
          <div className="paper-controls-row">
            <StatusPicker paperRef={paperRef} status={paper.status} title={paper.title} />
            <Tags page={page} paperRef={paperRef} />
            <WorkTags id={paper.id} />
          </div>
        </div>
        <section className="sheet paper-ai" data-kind="ailog" aria-label="For AI">
          <SectionHead title="For AI" icon="ailog" />
          {(['notes', 'fullText'] as const).map(of => {
            const key = of === 'notes' ? 'aiNotes' : 'aiFullText';
            const summary = page.summaries?.[of];
            const waiting = paper[key] === 'wanted';
            return <div key={of} className="ai-summary">
              <label><input type="checkbox" checked={waiting} onChange={e => void desk.updatePaper(paperRef, { [key]: e.target.checked ? 'wanted' : null, expected: waiting ? 'wanted' : '' }).then(report)} /> {of === 'notes' ? 'Summarise my notes' : 'Read and summarise the full paper'}</label>
              {waiting && <Tag accent>Waiting</Tag>}
              {waiting && of === 'fullText' && noDocling && (
                <p className="section-meta">
                  Docling is not installed. Press Install Docling in Settings, under Extras.{' '}
                  <button type="button" className="link" onClick={() => go({ screen: 'settings' })}>Open Settings</button>
                </p>
              )}
              {(summary || (of === 'fullText' && data.textFile)) && (
                <div className="ai-summary-actions">
                  {summary && <Button small onClick={() => go({ screen: 'summaries', id: summary.id })}>Open summary</Button>}
                  {of === 'fullText' && data.textFile && <Button small variant="ghost" icon="external" title="The whole paper as Markdown, made by Docling" onClick={() => void shell.openPaperText(paperRef, 'file').then(report)}>Open paper text</Button>}
                  {of === 'fullText' && data.textFile && <Button small variant="ghost" onClick={() => void shell.openPaperText(paperRef, 'folder').then(report)}>Show in folder</Button>}
                </div>
              )}
              {summary && (
                <details>
                  <summary>
                    {of === 'notes' ? 'Summary of my notes' : 'Summary of the full paper'}
                    <span className="section-meta">Done {shortDate(summary.at.slice(0, 10))}{summary.outOfDate && (of === 'notes' ? ' · Your notes changed since' : ' · Full paper changed since')}</span>
                  </summary>
                  <NoteText text={summary.text} />
                </details>
              )}
            </div>;
          })}
        </section>
        <div className="paper-tabs">
          <Segmented
            as="tabs"
            label="Part of the paper"
            options={TABS}
            value={tab}
            onChange={(next) => {
              localStorage.setItem('paperTab', next);
              setTab(next);
            }}
          />
        </div>
        <div className="paper-body-grid" data-tab={tab} style={cols.varStyle('--paper-split')}>
          <section className="sheet" aria-label="Imported notes">
            <SectionHead title="Imported notes" icon="papers" count={imported && plural(imported.annotations.length, 'highlight')} />
            {imported ? (
              <>
                <p className="readonly-strip">
                  <span className="readonly-words">
                    <Icon name="lock" small /> From Zotero, read only. Updating never touches My notes.
                  </span>
                </p>
                {settings && <Highlights annotations={imported.annotations} legend={settings.legend} paperRef={paperRef} />}
              </>
            ) : (
              <Empty>
                {fromZotero ? (onPhone ? 'Nothing imported yet. Import notes on your computer.' : 'Nothing imported yet. Use Import notes above.') : 'This paper is not from Zotero.'}
              </Empty>
            )}
          </section>
          <Splitter pane={cols} orientation="vertical" label="Resize imported notes and My notes" />
          <div className="paper-side-col">
            <section className="sheet paper-notes-section" aria-label="My notes" style={notesHeight.varStyle('--paper-notes-h')}>
              <SectionHead title="My notes" icon="more" />
              <div className="paper-notes-body">
                <Editor
                  key={draftId}
                  draftId={draftId}
                  title={paper.title}
                  route={{ screen: 'papers', paper: paperRef }}
                  label="My notes"
                  saved={notes(page)}
                  save={async (edit) => {
                    const result = await desk.saveMyNotes(paperRef, edit);
                    return result.ok ? { ok: true, value: notes(result.value) } : result;
                  }}
                  load={async () => {
                    const now = await desk.getPaper(paperRef);
                    return now && notes(now);
                  }}
                />
              </div>
              <Splitter pane={notesHeight} orientation="horizontal" label="Resize My notes" />
            </section>
            <section className="sheet" data-kind="tasks" aria-label="To do">
              <SectionHead title="To do" icon="tasks" count={page.tasks.filter((t) => !t.done).length || undefined} />
              {/* The arrow keys move between the tick boxes inside. */}
              {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
              <ul className="rows" data-list onKeyDown={arrowList}>
                {page.tasks.map((task) => (
                  <li key={`${task.ref.line}:${task.text}`}>
                    <TaskRow task={task} source={false} staysWhenDone />
                  </li>
                ))}
              </ul>
              <AddLine label="Add a task" add={(text) => desk.addTask({ text, paper: paperRef })} />
            </section>
            <Similar page={page} paperRef={paperRef} />
            <section className="sheet" aria-label="References to explore">
              <SectionHead title="References to explore" icon="search" count={page.toExplore.length || undefined} />
              <ul className="rows">
                {page.toExplore.map((item) => (
                  <li key={`${item.ref.line}:${item.ref.text}`} className="side-row">
                    <span className="side-row-title">{item.text}</span>
                    <Button
                      small
                      variant="ghost"
                      aria-label={`Remove ${item.text}`}
                      onClick={() => void undoable(desk, 'Reference removed.', () => desk.removeToExplore(item.ref))}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
              {page.exploreCode && <NoteText text={page.exploreCode} />}
              <AddLine label="Add a reference" add={(text) => desk.addToExplore(paperRef, text)} />
            </section>
            <Bibtex bibtex={page.zotero?.bibtex?.trim() ?? ''} fromZotero={fromZotero} />
          </div>
        </div>
      </div>
    </section>
  );
}
