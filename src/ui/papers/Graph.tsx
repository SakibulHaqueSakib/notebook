/** Papers as dots with their tags and similar papers: drawn, or as a plain list of the same links. */
import { useMemo, useState, type ReactNode } from 'react';
import { buildGraph, neighbours, searchNodes, tagId, visibleNodes, type Graph, type GraphNode } from '../../core/graph';
import type { Desk, PaperStatus } from '../../shared/types';
import { Button, Empty, ErrorLine, Loading, onPhone, plural, Screen, Segmented, StatusMark, useApp, useData } from '../parts';
import { GraphCanvas } from './GraphCanvas';
import './graph.css';

const loadGraph = (desk: Desk) => desk.getPaperGraph();
const ZOTERO_TAGS = 'notebook:papers:zoteroTags';

type Status = 'all' | PaperStatus;
const FILTERS = [
  ['all', 'All'],
  ['reading', 'Reading'],
  ['planned', 'Planned'],
  ['read', 'Read'],
] as const;

/** Kept while the window lives, so coming back from a paper finds the graph as it was. */
const kept: { status: Status; tag: string | null; words: string; list: boolean; picked: string | null } = { status: 'all', tag: null, words: '', list: false, picked: null };
function useKept<K extends keyof typeof kept>(key: K) {
  const [value, setValue] = useState(kept[key]);
  const set = (next: (typeof kept)[K]) => {
    kept[key] = next;
    setValue(next);
  };
  return [value, set] as const;
}

/** Every link of the graph in words, for the keyboard and screen readers. */
function GraphList({ graph, shown, found, open }: { graph: Graph; shown: Set<string>; found: Set<string> | null; open: (node: GraphNode) => void }) {
  const near = neighbours(graph.links);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const listed = graph.nodes.filter((n) => shown.has(n.id) && (!found || found.has(n.id)));
  const similar = neighbours(graph.links.filter((l) => l.similar));
  const names = (label: string, ids: Iterable<string>) => {
    const nodes = [...ids].flatMap((id) => (shown.has(id) ? [byId.get(id)!] : []));
    return (
      nodes.length > 0 && (
        <div className="graph-links">
          <span>{label}</span>
          {nodes.map((n) => (
            <button key={n.id} type="button" className="link" onClick={() => open(n)}>
              {n.label}
            </button>
          ))}
        </div>
      )
    );
  };
  const tags = listed.filter((n) => !n.paper);
  return (
    // Reachable by keyboard, so it can be scrolled.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className="graph-list" tabIndex={0}>
      <section aria-label="Papers and their links">
        <h2 className="section-label">Papers</h2>
        <ul className="rows">
          {listed.map(
            (node) =>
              node.paper && (
                <li key={node.id} className="graph-row">
                  <div className="graph-row-head">
                    <button type="button" className="graph-row-title" onClick={() => open(node)}>
                      {node.label}
                    </button>
                    <StatusMark status={node.paper.status} />
                  </div>
                  {names('Tags:', [...(near.get(node.id) ?? [])].filter((id) => !byId.get(id)!.paper))}
                  {names('Similar:', similar.get(node.id) ?? [])}
                </li>
              ),
          )}
        </ul>
      </section>
      {tags.length > 0 && (
        <section aria-label="Tags">
          <h2 className="section-label">Tags</h2>
          <ul className="rows">
            {tags.map((node) => (
              <li key={node.id} className="graph-row">
                <button type="button" className="link" onClick={() => open(node)}>
                  {node.label}
                </button>{' '}
                <span className="section-meta">{plural([...(near.get(node.id) ?? [])].filter((id) => shown.has(id)).length, 'paper')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** What was tapped, in words: a finger has no hover, and a name on the canvas may be cut or left out. */
function Picked({ node, graph, shown, open, pick, close }: { node: GraphNode; graph: Graph; shown: Set<string>; open: string; pick: (node: GraphNode, look?: boolean) => void; close: () => void }) {
  const ids = neighbours(graph.links).get(node.id);
  const near = graph.nodes.filter((n) => ids?.has(n.id) && shown.has(n.id));
  return (
    <section className="graph-picked" aria-label="Picked">
      <div className="graph-row-head">
        <h2 className="graph-picked-name">{node.label}</h2>
        <Button small variant="primary" onClick={() => pick(node)}>
          {open}
        </Button>
        <Button small variant="ghost" data-back aria-label="Close" onClick={close}>
          ×
        </Button>
      </div>
      {near.length > 0 && (
        <div className="graph-picked-links">
          {near.map((n) => (
            <Button key={n.id} small onClick={() => pick(n, true)}>
              {n.label}
            </Button>
          ))}
        </div>
      )}
    </section>
  );
}

export function GraphScreen({ switcher }: { switcher: ReactNode }) {
  const { route, go } = useApp();
  const { data, failed } = useData(loadGraph);
  const focus = route.graph ?? null;
  // "Show in graph" asks for one paper: no filter may hide it. Once, before the filters are read.
  useState(() => focus && Object.assign(kept, { status: 'all', tag: null, words: '', list: false, picked: null }));
  const [status, setStatus] = useKept('status');
  const [tag, setTag] = useKept('tag');
  const [words, setWords] = useKept('words');
  const [list, setList] = useKept('list');
  const [picked, setPicked] = useKept('picked');
  const [look, setLook] = useState<string | null>(null);
  const [zoteroTags, setZoteroTags] = useState(() => localStorage.getItem(ZOTERO_TAGS) !== 'off');

  const graph = useMemo(() => data && buildGraph(data, zoteroTags), [data, zoteroTags]);
  // A tag that is gone (renamed, or a Zotero tag switched off) filters nothing.
  const chosen = tag !== null && graph?.nodes.some((n) => n.id === tagId(tag)) ? tag : null;
  const shown = useMemo(() => graph && visibleNodes(graph, status === 'all' ? null : status, chosen), [graph, status, chosen]);
  const found = useMemo(() => (graph ? searchNodes(graph, words) : null), [graph, words]);

  const open = (node: GraphNode) => {
    if (node.paper) go({ screen: 'papers', paper: { id: node.id } });
    else setTag(chosen === node.label ? null : node.label);
  };

  // "Show in graph" picks its paper too, where there is no pointer to hold over it.
  const chosenNode = graph?.nodes.find((n) => n.id === (picked ?? (onPhone ? focus : null)) && shown?.has(n.id));
  const letGo = () => {
    setPicked(null);
    if (focus) go({ screen: 'papers' });
  };

  const papers = data?.papers.length ?? 0;
  const tags = graph ? graph.nodes.length - papers : 0;
  const hits = graph && shown && found ? graph.nodes.filter((n) => shown.has(n.id) && found.has(n.id)).length : 0;

  return (
    <Screen bare title="My papers" subtitle={papers > 0 && `${plural(papers, 'paper')} · ${plural(tags, 'tag')}`} actions={switcher}>
      {!data && !failed && <Loading />}
      {failed && <ErrorLine>The papers could not be read.</ErrorLine>}
      {data && !papers && (
        <div className="screen-scroll">
          <Empty>No papers on your desk yet: set a status or import notes on a paper, and it appears here.</Empty>
        </div>
      )}
      {graph && shown && papers > 0 && (
        <div className="graph-main">
          <div className="papers-toolbar graph-toolbar">
            <div className="graph-filters">
              <Segmented as="filters" label="Show by status" options={FILTERS} value={status} onChange={setStatus} />
              {chosen !== null && (
                <Button small onClick={() => setTag(null)} aria-label={`Show all tags, not only ${chosen}`}>
                  Tag: {chosen} ×
                </Button>
              )}
              <label className="graph-switch">
                <input
                  type="checkbox"
                  checked={zoteroTags}
                  onChange={(e) => {
                    localStorage.setItem(ZOTERO_TAGS, e.target.checked ? 'on' : 'off');
                    setZoteroTags(e.target.checked);
                  }}
                />
                Zotero tags
              </label>
            </div>
            <input
              type="search"
              className="input papers-search"
              aria-label="Search the graph"
              placeholder="Search title, author, tag…"
              value={words}
              onChange={(e) => setWords(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setWords('')}
            />
            <Button small aria-pressed={list} className="graph-as-list" onClick={() => setList(!list)}>
              As a list
            </Button>
          </div>
          {/* Always there, so the words are read out when they change. */}
          <p className="sr-only" role="status">
            {found ? (hits ? `${hits} found` : 'Nothing matches.') : ''}
          </p>
          {list ? (
            <GraphList graph={graph} shown={shown} found={found} open={open} />
          ) : (
            <>
              <GraphCanvas graph={graph} shown={shown} found={found} focus={look ?? focus} picked={chosenNode?.id ?? null} onPick={(node) => setPicked(node.id)} onOpen={open} onAway={letGo} />
              {chosenNode && (
                <Picked
                  node={chosenNode}
                  graph={graph}
                  shown={shown}
                  open={chosenNode.paper ? 'Open' : chosen === chosenNode.label ? 'All tags' : 'Only this tag'}
                  pick={(node, next) => {
                    if (!next) return open(node);
                    setPicked(node.id);
                    setLook(node.id);
                  }}
                  close={letGo}
                />
              )}
              <div className="graph-key">
                <StatusMark status="planned" />
                <StatusMark status="reading" />
                <StatusMark status="read" />
                <span className="graph-key-item"><i className="graph-key-ring" />No status</span>
                <span className="graph-key-item"><i className="graph-key-tag" />Tag</span>
                <span className="graph-key-item"><i className="graph-key-similar" />Similar papers</span>
                {found && !hits && <span>Nothing matches.</span>}
              </div>
            </>
          )}
        </div>
      )}
    </Screen>
  );
}
