/** The graph of the work: what belongs to each work item, and what connects one with another. */
import { neighbours, type Graph, type GraphLink, type GraphNode } from './graph';
import { cleanLink, linkName } from './links';
import { ownId } from './notes';
import type { DeskDot, DeskGraph, DeskLine, NoteId, NoteKind, Task, TaskLink } from '../shared/types';

/** What the graph needs to know of a note. */
export interface NoteLinks {
  id: NoteId;
  kind: NoteKind;
  title: string;
  /** Of a work item. */
  finished?: boolean;
  links?: TaskLink[];
  /** Of a paper. */
  similar?: NoteId[];
  /** Of a draft: its work item, or ''. */
  work?: NoteId;
}

const NOTES = ['work', 'paper', 'draft', 'meeting', 'thought'] as const;
const isDrawn = (kind: NoteKind): kind is (typeof NOTES)[number] => (NOTES as readonly NoteKind[]).includes(kind);

/**
 * One graph of the whole desk. The same file is one dot, whatever line of it is linked and however its path is
 * written; so is a note that is in two files. Links to what is not on the desk are left out.
 */
export function deskGraph(notes: NoteLinks[], tasks: Task[], home: string): DeskGraph {
  const dots = new Map<string, DeskDot>();
  const lines = new Map<string, DeskLine>();
  const works = new Set<string>();
  for (const { id, kind, title, finished } of notes) {
    if (!isDrawn(kind) || dots.has(ownId(id))) continue;
    if (kind === 'work') works.add(ownId(id));
    dots.set(ownId(id), { id: ownId(id), kind, label: title || 'Untitled', ...(finished && { done: true }) });
  }

  // The first line between two dots stays: the ones that say more are drawn first.
  // Two work items may each belong to the other: keep both directions for the words.
  const draw = (from: string, to: string, kind: DeskLine['kind']) => {
    if (from === to || !dots.has(from) || !dots.has(to)) return;
    const key = kind === 'belongs' && works.has(from) && works.has(to) ? `${from}\n${to}` : (from < to ? [from, to] : [to, from]).join('\n');
    if (!lines.has(key)) lines.set(key, { from, to, kind });
  };
  /** The dot a link points at. A file gets one when it is first linked. */
  const target = (link: TaskLink): string => {
    if ('note' in link) return ownId(link.note);
    const clean = cleanLink(link, home);
    const file = clean && 'file' in clean ? clean.file : link.file;
    // Windows does not tell capitals apart.
    const id = 'file:' + (/^[A-Za-z]:/.test(file) ? file.toLowerCase() : file);
    if (!dots.has(id)) dots.set(id, { id, kind: 'file', label: linkName(file), file });
    return id;
  };

  for (const note of notes) {
    const id = ownId(note.id);
    if (note.kind === 'work') for (const link of note.links ?? []) draw(target(link), id, 'belongs');
    if (note.kind === 'draft' && note.work && works.has(ownId(note.work))) draw(id, ownId(note.work), 'belongs');
  }
  for (const task of tasks) {
    const note = ownId(task.source.noteId);
    const same = `task:${note}:${task.text}`;
    let id = same;
    for (let n = 2; dots.has(id); n++) id = `${same}:${n}`;
    dots.set(id, { id, kind: 'task', label: task.text || 'Task without words', source: task.source, ...(task.done && { done: true }) });
    draw(id, note, works.has(note) ? 'belongs' : 'writtenIn');
    for (const link of task.links ?? []) {
      const to = target(link);
      draw(id, to, works.has(to) ? 'belongs' : 'links');
    }
  }
  for (const { id, similar } of notes) for (const other of similar ?? []) draw(ownId(id), ownId(other), 'similar');
  // Two files of one name also say their folder.
  const files = [...dots.values()].filter((d) => d.kind === 'file');
  const names = new Map<string, number>();
  for (const { label } of files) names.set(label, (names.get(label) ?? 0) + 1);
  for (const dot of files) if (names.get(dot.label)! > 1) dot.label = dot.file!.split('/').slice(-2).join('/');
  return { dots: [...dots.values()], lines: [...lines.values()] };
}

const dotId = (ids: { has(id: string): boolean }, id: string) => (ids.has(id) ? id : ownId(id));

/** Without the done tasks and the finished work, where they are not wanted. `keep` stays whatever it is. */
export function hideDone({ dots, lines }: DeskGraph, show: { tasks: boolean; work: boolean }, keep?: string | readonly (string | null | undefined)[]): DeskGraph {
  const allIds = new Set(dots.map((d) => d.id));
  const kept = new Set((typeof keep === 'string' ? [keep] : (keep ?? [])).flatMap((id) => (id ? [dotId(allIds, id)] : [])));
  const left = dots.filter((d) => !d.done || kept.has(d.id) || (d.kind === 'task' ? show.tasks : show.work));
  const ids = new Set(left.map((d) => d.id));
  return { dots: left, lines: lines.filter((l) => ids.has(l.from) && ids.has(l.to)) };
}

const toLinks = (lines: DeskLine[]): GraphLink[] => {
  const seen = new Set<string>();
  return lines.flatMap(({ from, to, kind }) => {
    const key = from < to ? `${from}\n${to}` : `${to}\n${from}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ source: from, target: to, similar: kind === 'similar', loose: kind === 'links' || kind === 'writtenIn' }];
  });
};
const toNode = ({ id, kind, label, done }: DeskDot): GraphNode => ({ id, kind, label, ...(done && { faint: true }) });
const between = (links: GraphLink[], ids: { has(id: string): boolean }) => links.filter((l) => ids.has(l.source) && ids.has(l.target));

/**
 * One dot and what is two steps from it. A task is a stepping stone and no step of its own: otherwise the work item
 * at the other end of a shared file (work, task, file, task, work) would be out of sight. What belongs to another
 * work item is shown only if that work item is linked straight to the one in the middle. null = no such dot.
 */
export function around({ dots, lines }: DeskGraph, centre: string): Graph | null {
  const byId = new Map(dots.map((d) => [d.id, d]));
  const start = dotId(byId, centre);
  if (!byId.has(start)) return null;
  const all = toLinks(lines);
  const near = neighbours(all);
  const cost = new Map([[start, 0]]);
  const waiting = [start];
  for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
    const here = cost.get(id)!;
    if (here >= 2 || (byId.get(id)!.kind === 'work' && id !== start && !near.get(start)?.has(id))) continue;
    for (const next of near.get(id) ?? []) {
      const there = here + (byId.get(next)!.kind === 'task' ? 0 : 1);
      if (there >= (cost.get(next) ?? Infinity)) continue;
      cost.set(next, there);
      waiting.push(next);
    }
  }
  const links = between(all, cost);
  // How far out each is drawn: lines from the middle, tasks counted.
  const seen = neighbours(links);
  const step = new Map([[start, 0]]);
  for (const [id, at] of step) for (const next of seen.get(id) ?? []) if (!step.has(next)) step.set(next, at + 1);
  return { nodes: dots.filter((d) => cost.has(d.id)).map((d) => ({ ...toNode(d), step: step.get(d.id)! })), links };
}

/**
 * Every work item with what belongs to it (also what its tasks link to), and whatever connects two of them.
 * What hangs on one work item only is faint.
 */
export function allWork({ dots, lines }: DeskGraph): Graph {
  const all = toLinks(lines);
  const near = neighbours(all);
  const byId = new Map(dots.map((d) => [d.id, d]));
  const owners = new Map<string, Set<string>>();
  const own = (id: string, work: string) => byId.get(id)!.kind !== 'work' && (owners.get(id)?.add(work) ?? owners.set(id, new Set([work])));
  for (const { id: work, kind } of dots) {
    if (kind !== 'work') continue;
    for (const id of near.get(work) ?? []) {
      own(id, work);
      if (byId.get(id)!.kind === 'task') near.get(id)!.forEach((other) => own(other, work));
    }
  }
  const nodes = dots.flatMap((dot): GraphNode[] => {
    if (dot.kind === 'work') return [toNode(dot)];
    const reached = new Set(owners.get(dot.id));
    for (const other of near.get(dot.id) ?? []) owners.get(other)?.forEach((work) => reached.add(work));
    if (reached.size > 1) return [toNode(dot)];
    return owners.has(dot.id) ? [{ ...toNode(dot), faint: true }] : [];
  });
  return { nodes, links: between(all, new Set(nodes.map((n) => n.id))) };
}

export type KindFilter = 'all' | 'task' | 'paper' | 'file' | 'draft' | 'note';

/**
 * Only the work items and this kind of thing. Where the tasks are away, what they join is joined directly, so a file
 * still hangs on the work item whose task links to it.
 */
export function onlyKind({ nodes, links }: Graph, filter: KindFilter, centre?: string): { graph: Graph; shown: Set<string> } {
  const wanted = ({ id, kind }: GraphNode) => filter === 'all' || kind === 'work' || id === centre || kind === filter || (filter === 'note' && (kind === 'meeting' || kind === 'thought'));
  const shown = new Set(nodes.filter(wanted).map((n) => n.id));
  const extra = new Map<string, GraphLink>();
  if (filter !== 'all' && filter !== 'task') {
    const near = neighbours(links);
    for (const { id, kind } of nodes) {
      if (kind !== 'task' || shown.has(id)) continue;
      const ends = [...(near.get(id) ?? [])].filter((end) => shown.has(end)).sort();
      ends.forEach((source, i) => ends.slice(i + 1).forEach((target) => {
        if (!near.get(source)!.has(target)) extra.set(source + '\n' + target, { source, target, similar: false, loose: true });
      }));
    }
  }
  return { graph: extra.size ? { nodes, links: [...links, ...extra.values()] } : { nodes, links }, shown };
}

export const KIND_WORDS = {
  work: ['Work item', 'Work items'],
  task: ['Task', 'Tasks'],
  paper: ['Paper', 'Papers'],
  file: ['File', 'Files'],
  draft: ['Draft', 'Drafts'],
  meeting: ['Meeting', 'Meetings'],
  thought: ['Thought', 'Thoughts'],
} as const satisfies Record<DeskDot['kind'], readonly [string, string]>;
export const KINDS = Object.keys(KIND_WORDS) as DeskDot['kind'][];

/** Every link of every dot in words: what it is to the dot, and the dots at the other end. */
export function linkWords({ dots, lines }: DeskGraph): (id: string) => [string, DeskDot[]][] {
  const byId = new Map(dots.map((d) => [d.id, d]));
  const words = new Map<string, Map<string, DeskDot[]>>();
  const say = (id: string, label: string, other: string) => {
    const of = words.get(id) ?? words.set(id, new Map()).get(id)!;
    (of.get(label) ?? of.set(label, []).get(label)!).push(byId.get(other)!);
  };
  for (const { from, to, kind } of lines) {
    if (kind === 'belongs') {
      say(from, 'Belongs to', to);
      say(to, KIND_WORDS[byId.get(from)!.kind][1], from);
    } else if (kind === 'similar') {
      say(from, 'Similar papers', to);
      say(to, 'Similar papers', from);
    } else {
      say(from, kind === 'links' ? 'Links to' : 'Written in', to);
      say(to, kind === 'links' ? 'Linked from' : 'Tasks in it', from);
    }
  }
  const order = ['Belongs to', 'Written in', ...KINDS.map((kind) => KIND_WORDS[kind][1]), 'Links to', 'Linked from', 'Tasks in it', 'Similar papers'];
  return (id) => [...(words.get(id) ?? [])].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
}
