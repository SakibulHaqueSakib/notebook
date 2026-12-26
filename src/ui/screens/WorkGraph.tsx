/**
 * The graph of the work: every work item and what connects them, or one thing in the middle with what is around it.
 * Whatever is chosen shows its links in words, and any of them can go into the middle in turn.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { allWork, around, hideDone, KIND_WORDS, KINDS, linkWords, onlyKind, type KindFilter } from '../../core/deskGraph';
import { searchNodes } from '../../core/graph';
import { ownId } from '../../core/notes';
import type { Desk, DeskDot } from '../../shared/types';
import { GraphCanvas } from '../papers/GraphCanvas';
import { GraphList, GraphRow, Picked, type LinkGroup } from '../papers/GraphParts';
import { HUES, SHAPES } from '../papers/shapes';
import '../papers/graph.css';
import { Button, Empty, ErrorLine, Loading, MissingFile, noteRoute, onPhone, plural, Screen, Segmented, sourceRoute, useApp, useData, useLinkedFile, type Route } from '../parts';

const load = (desk: Desk) => desk.getWorkGraph();

const FILTERS: [KindFilter, string][] = [
  ['all', 'All'],
  ['task', 'Tasks'],
  ['paper', 'Papers'],
  ['file', 'Files'],
  ['draft', 'Drafts'],
  ['note', 'Notes'],
];

/** Kept while the window lives, for every graph of the work alike. */
const kept: { kind: KindFilter; done: boolean; finished: boolean; list: boolean } = { kind: 'all', done: false, finished: false, list: false };
function useKept<K extends keyof typeof kept>(key: K) {
  const [value, setValue] = useState(kept[key]);
  const set = (next: (typeof kept)[K]) => {
    kept[key] = next;
    setValue(next);
  };
  return [value, set] as const;
}

/** The dot's shape, as the canvas draws it. */
function KindShape({ kind }: { kind: DeskDot['kind'] }) {
  return (
    <svg className="graph-shape" data-kind={HUES[kind]} data-shape={kind} viewBox="-1.5 -1.5 3 3" aria-hidden="true">
      <path d={SHAPES[kind]} />
    </svg>
  );
}

const kindWord = ({ kind, done }: DeskDot) => KIND_WORDS[kind][0] + (!done ? '' : kind === 'work' ? ', finished' : ', done');

function routeOf(dot: DeskDot): Route {
  if (dot.kind === 'task') return (dot.source && sourceRoute(dot.source)) ?? { screen: 'tasks' };
  return noteRoute(dot.kind as Exclude<DeskDot['kind'], 'file' | 'task'>, dot.id);
}

interface PanelProps {
  dot: DeskDot;
  groups: LinkGroup<DeskDot>[];
  /** null for what is in the middle already. */
  toMiddle: (() => void) | null;
  pick: (dot: DeskDot) => void;
  close: () => void;
}

function Panel({ dot, groups, toMiddle, pick, close, open, about }: PanelProps & { open: ReactNode; about?: ReactNode }) {
  return (
    <Picked
      className="graph-side"
      takesFocus
      node={dot}
      about={
        <>
          <p className="graph-picked-about">
            <KindShape kind={dot.kind} />
            {kindWord(dot)}
            {about}
          </p>
          <div className="graph-picked-actions">
            {open}
            {toMiddle && (
              <Button small onClick={toMiddle}>
                Show its links
              </Button>
            )}
          </div>
          {!groups.length && <p className="empty-line">Not linked to anything.</p>}
        </>
      }
      actions={null}
      groups={groups}
      pick={pick}
      close={close}
    />
  );
}

function NotePanel(props: PanelProps) {
  const { go } = useApp();
  return (
    <Panel
      {...props}
      open={
        <Button small variant="primary" onClick={() => go({ ...routeOf(props.dot), fromGraph: true })}>
          Open
        </Button>
      }
    />
  );
}

/** A file opens as a linked file of a task does. */
function FilePanel(props: PanelProps) {
  const { state, open, show, find, viewer } = useLinkedFile({ file: props.dot.file!, line: null });
  return (
    <Panel
      {...props}
      about={<span className="graph-path">{props.dot.file}</span>}
      open={
        <>
          {open && (
            <Button small variant="primary" onClick={open}>
              Open
            </Button>
          )}
          {show && (
            <Button small variant={open ? undefined : 'primary'} onClick={show}>
              Show in folder
            </Button>
          )}
          <MissingFile state={state} find={find} />
          {viewer}
        </>
      }
    />
  );
}

/** `centre`: the id of the dot in the middle; without it, all work. */
export default function WorkGraph({ centre, switcher }: { centre?: string; switcher?: ReactNode }) {
  const { go, back, quickAdd } = useApp();
  const { data, failed } = useData(load);
  const [kind, setKind] = useKept('kind');
  const [done, setDone] = useKept('done');
  const [finished, setFinished] = useKept('finished');
  const [list, setList] = useKept('list');
  const [words, setWords] = useState('');
  /** Undefined: nothing was chosen yet, so what is in the middle is. */
  const [chosen, setChosen] = useState<string | null>();
  const [look, setLook] = useState<string | null>(null);

  // A second file of a note (?file=) shares the note's dot.
  const middleId = centre && data && !data.dots.some((d) => d.id === centre) ? ownId(centre) : centre;
  // Around one thing finished work is shown too: that a paper was used before is worth knowing.
  // Keep what is picked even if it was just ticked elsewhere, so the panel does not vanish under the user.
  const desk = useMemo(() => data && hideDone(data, { tasks: done, work: finished || !!middleId }, [middleId, chosen]), [data, done, finished, middleId, chosen]);
  const byId = useMemo(() => new Map(desk?.dots.map((d) => [d.id, d])), [desk]);
  const wordsOf = useMemo(() => desk && linkWords(desk), [desk]);
  const all = useMemo(() => desk && (middleId ? around(desk, middleId) : allWork(desk)), [desk, middleId]);
  const view = useMemo(() => all && onlyKind(all, kind, middleId), [all, kind, middleId]);
  const found = useMemo(() => (view ? searchNodes(view.graph, words) : null), [view, words]);

  const middle = middleId ? byId.get(middleId) : undefined;
  const pickedId = chosen === undefined ? middleId : chosen;
  const picked = pickedId && view?.shown.has(pickedId) ? byId.get(pickedId) : undefined;
  const listed = view?.graph.nodes.filter((n) => view.shown.has(n.id) && (!found || found.has(n.id))).map((n) => byId.get(n.id)!) ?? [];
  const works = desk?.dots.filter((d) => d.kind === 'work').length ?? 0;
  const lonely = !!middleId && all?.nodes.length === 1;

  const show = (id: string) => go({ screen: 'work', graph: id });
  /** From the words or the list: what is not in this picture gets its own. */
  const pick = ({ id }: { id: string }) => {
    if (!view?.shown.has(id)) return show(id);
    setChosen(id);
    setLook(id);
  };
  const close = () => {
    setChosen(null);
    setLook(null);
    if (pickedId) document.querySelector<HTMLElement>(`[data-dot="${CSS.escape(pickedId)}"]`)?.focus();
  };
  // Escape closes the panel, as it does a menu.
  useEffect(() => {
    if (!picked) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], [popover]:popover-open') && (event.target as Element).closest('.graph-picked')) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const panel = picked && {
    dot: picked,
    groups: wordsOf!(picked.id),
    toMiddle: picked.id === middleId ? null : () => show(picked.id),
    pick,
    close,
  };

  return (
    <Screen
      bare
      title={centre ? (middle?.label ?? 'Graph') : 'Work'}
      subtitle={centre ? middle && `${kindWord(middle)} and its links` : works > 0 && plural(works, 'work item')}
      back={
        centre && (
          <Button variant="ghost" icon="back" onClick={back}>
            Back
          </Button>
        )
      }
      actions={
        !centre && (
          <>
            {switcher}
            <Button variant="primary" icon="plus" iconOnly onClick={() => quickAdd('work')}>
              New work
            </Button>
          </>
        )
      }
    >
      {!data && (failed ? <ErrorLine>The work could not be read.</ErrorLine> : <Loading />)}
      {data && centre && !middle && (
        <div className="screen-scroll">
          <Empty>That is no longer there.</Empty>
        </div>
      )}
      {data && !centre && !data.dots.some((d) => d.kind === 'work') && (
        <div className="screen-scroll">
          <Empty>No work items yet. Make one with New work, and add tasks, papers and files to it.</Empty>
        </div>
      )}
      {view && (centre ? middle : data?.dots.some((d) => d.kind === 'work')) && (
        <div className="graph-main">
          <div className="papers-toolbar graph-toolbar">
            <div className="graph-filters">
              <Segmented as="filters" label="Show" options={FILTERS} value={kind} onChange={setKind} />
              <label className="graph-switch">
                <input
                  type="checkbox"
                  checked={done}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setDone(on);
                    if (!on && picked?.done && picked.kind === 'task' && picked.id !== middleId) {
                      setChosen(null);
                      setLook(null);
                    }
                  }}
                />
                Done tasks
              </label>
              {!centre && (
                <label className="graph-switch">
                  <input
                    type="checkbox"
                    checked={finished}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setFinished(on);
                      if (!on && picked?.done && picked.kind === 'work' && picked.id !== middleId) {
                        setChosen(null);
                        setLook(null);
                      }
                    }}
                  />
                  Finished work
                </label>
              )}
            </div>
            <input
              type="search"
              className="input papers-search"
              aria-label="Search the graph"
              placeholder="Search by name…"
              value={words}
              onChange={(e) => setWords(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setWords('')}
            />
            <Button small aria-pressed={list} className="graph-as-list" onClick={() => setList(!list)}>
              As a list
            </Button>
          </div>
          <p className="sr-only" role="status">
            {found ? (listed.length ? `${listed.length} found` : 'Nothing matches.') : ''}
          </p>
          <div className="graph-body">
            <div className="graph-left">
              {lonely && <p className="graph-hint">{middle?.kind === 'work' ? 'Add tasks, papers and files to this work item, and they appear here.' : 'Nothing is linked to this yet.'}</p>}
              {list ? (
                <GraphList
                  sections={KINDS.flatMap((of) => {
                    const dots = listed.filter((d) => d.kind === of);
                    const title = KIND_WORDS[of][1];
                    return dots.length
                      ? [{ label: `${title} and their links`, title, rows: dots.map((d): [string, ReactNode] => [d.id, <GraphRow key={d.id} node={d} open={pick} mark={d.done && <span className="section-meta">{d.kind === 'work' ? 'Finished' : 'Done'}</span>} groups={wordsOf!(d.id)} />]) }]
                      : [];
                  })}
                />
              ) : (
                <GraphCanvas
                  name={`work:${middleId ?? ''}`}
                  label={`Graph of ${middle ? middle.label : 'all work'} and what is linked. The same links are under As a list.`}
                  graph={view.graph}
                  shown={view.shown}
                  found={found}
                  focus={look}
                  centre={middleId}
                  picked={picked?.id ?? null}
                  pickFirst
                  onPick={(node) => {
                    setChosen(node.id);
                    setLook(null);
                  }}
                  // A second click or tap does what the panel's first button does.
                  onOpen={() => document.querySelector<HTMLElement>('.graph-picked .btn-primary')?.click()}
                  onAway={() => {
                    setChosen(null);
                    setLook(null);
                  }}
                />
              )}
            </div>
            {panel ? panel.dot.kind === 'file' ? <FilePanel key={panel.dot.id} {...panel} /> : <NotePanel {...panel} /> : !onPhone && <p className="graph-side graph-side-hint">Choose something to see what it is linked to.</p>}
          </div>
          {!list && (
            <div className="graph-key">
              {KINDS.map((of) => (
                <span key={of} className="graph-key-item">
                  <KindShape kind={of} />
                  {KIND_WORDS[of][0]}
                </span>
              ))}
              <span className="graph-key-item"><i className="graph-key-line" />Belongs to it</span>
              <span className="graph-key-item"><i className="graph-key-line graph-key-line--loose" />Linked</span>
              <span className="graph-key-item"><i className="graph-key-similar" />Similar papers</span>
              {found && !listed.length && <span>Nothing matches.</span>}
            </div>
          )}
        </div>
      )}
    </Screen>
  );
}
