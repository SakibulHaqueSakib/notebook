/** What a graph is made of; papers, tags and the lines between them, and what of it to show. The work's graph: `deskGraph.ts`. */
import type { DeskDot, GraphPaper, NoteId, PaperGraph, PaperStatus } from '../shared/types';

export interface GraphNode {
  /** A paper's note id, or `tag:<name>`; in the work's graph as in `DeskDot`. */
  id: string;
  label: string;
  kind: DeskDot['kind'] | 'tag';
  /** In the graph of papers: the paper, with the status to draw. */
  paper?: GraphPaper;
  /** Steps back: it connects nothing, or is done. */
  faint?: boolean;
  /** How far from the dot in the middle, where there is one. */
  step?: number;
}
export interface GraphLink {
  source: string;
  target: string;
  /** Similar papers; otherwise "has this tag". */
  similar: boolean;
  /** Drawn broken: linked, but not a part of it. */
  loose?: boolean;
}
export interface Graph {
  nodes: GraphNode[];
  links: GraphLink[];
}

export const tagId = (tag: string) => 'tag:' + tag;

/** `similar` counts from either side, once. Links to papers that are gone are left out. */
export function similarPairs(papers: { id: NoteId; similar: string[] }[]): [NoteId, NoteId][] {
  const ids = new Set(papers.map((p) => p.id));
  const pairs = new Map<string, [NoteId, NoteId]>();
  for (const { id, similar } of papers) {
    for (const other of similar) {
      if (other === id || !ids.has(other)) continue;
      const pair: [NoteId, NoteId] = id < other ? [id, other] : [other, id];
      pairs.set(pair.join('\n'), pair);
    }
  }
  return [...pairs.values()];
}

export function buildGraph({ papers, similar }: PaperGraph, zoteroTags: boolean): Graph {
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const tags = new Set<string>();
  for (const paper of papers) {
    nodes.push({ id: paper.id, label: paper.title, kind: 'paper', paper });
    for (const tag of new Set([...paper.tags, ...(zoteroTags ? paper.zoteroTags : [])])) {
      tags.add(tag);
      links.push({ source: paper.id, target: tagId(tag), similar: false });
    }
  }
  for (const tag of [...tags].sort((a, b) => a.localeCompare(b))) nodes.push({ id: tagId(tag), label: tag, kind: 'tag' });
  for (const [source, target] of similar) links.push({ source, target, similar: true });
  return { nodes, links };
}

export function neighbours(links: GraphLink[]): Map<string, Set<string>> {
  const near = new Map<string, Set<string>>();
  const add = (a: string, b: string) => near.get(a)?.add(b) ?? near.set(a, new Set([b]));
  for (const { source, target } of links) {
    add(source, target);
    add(target, source);
  }
  return near;
}

/** Papers of this status that have this tag, and the tags those papers have. */
export function visibleNodes({ nodes, links }: Graph, status: PaperStatus | null, tag: string | null): Set<string> {
  const near = neighbours(links);
  const shown = new Set<string>();
  for (const { id, paper } of nodes) {
    if (!paper || (status && paper.status !== status) || (tag !== null && !near.get(id)?.has(tagId(tag)))) continue;
    shown.add(id);
  }
  for (const { source, target, similar } of links) if (!similar && shown.has(source)) shown.add(target);
  return shown;
}

/** What the search words find: matching dots, and what hangs on a matching tag or work item. null = no search. */
export function searchNodes({ nodes, links }: Graph, words: string): Set<string> | null {
  const needles = words.toLowerCase().split(/\s+/).filter(Boolean);
  if (!needles.length) return null;
  const near = neighbours(links);
  const found = new Set<string>();
  for (const { id, label, kind, paper } of nodes) {
    const text = (paper ? [label, ...paper.authors, paper.year ?? ''].join('\n') : label).toLowerCase();
    if (!needles.every((needle) => text.includes(needle))) continue;
    found.add(id);
    if (kind === 'tag' || kind === 'work') near.get(id)?.forEach((other) => found.add(other));
  }
  return found;
}
