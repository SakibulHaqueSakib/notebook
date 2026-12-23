/** Papers, tags and the lines between them, and what of it to show. */
import type { GraphPaper, NoteId, PaperGraph, PaperStatus } from '../shared/types';

export interface GraphNode {
  /** A paper's note id, or `tag:<name>`. */
  id: string;
  label: string;
  /** null for a tag. */
  paper: GraphPaper | null;
}
export interface GraphLink {
  source: string;
  target: string;
  /** Similar papers; otherwise "has this tag". */
  similar: boolean;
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
    nodes.push({ id: paper.id, label: paper.title, paper });
    for (const tag of new Set([...paper.tags, ...(zoteroTags ? paper.zoteroTags : [])])) {
      tags.add(tag);
      links.push({ source: paper.id, target: tagId(tag), similar: false });
    }
  }
  for (const tag of [...tags].sort((a, b) => a.localeCompare(b))) nodes.push({ id: tagId(tag), label: tag, paper: null });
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

/** What the search words find: matching papers and tags, and the papers of matching tags. null = no search. */
export function searchNodes({ nodes, links }: Graph, words: string): Set<string> | null {
  const needles = words.toLowerCase().split(/\s+/).filter(Boolean);
  if (!needles.length) return null;
  const near = neighbours(links);
  const found = new Set<string>();
  for (const { id, label, paper } of nodes) {
    const text = (paper ? [label, ...paper.authors, paper.year ?? ''].join('\n') : label).toLowerCase();
    if (!needles.every((needle) => text.includes(needle))) continue;
    found.add(id);
    if (!paper) near.get(id)?.forEach((other) => found.add(other));
  }
  return found;
}
