/**
 * One note out of two versions of it (a sync conflict). `proposeMerge` says what both have, what only one
 * has and what differs; `mergedText` writes the note with what the user chose. With nothing chosen it
 * holds every line of both: what cannot be told to be the same is kept twice, never dropped.
 *
 * Lines are compared under the heading they stand under, and indented ones under their parent line.
 * A code block is one piece. So is a table, unless both have it with the same head: then its rows are lines.
 */
import { diffLines } from './diff';
import { closeFence, lines, parseNote, setProperty, unsetProperty, type ParsedNote } from './notes';
import { linksIn } from './links';

export type Side = 'first' | 'second';
/** `both`: only for lists, the items of the one and then what only the other has. */
export type Take = Side | 'both';
export interface MergeProperty { key: string; first: unknown; second: unknown; list: boolean; preselected: Take }
export type MergePiece =
  | { kind: 'same'; text: string }
  /** `follows`: no choice of its own, it stays when one of these does (a heading, an empty line). */
  | { kind: 'only'; side: Side; text: string; follows?: number[] }
  /** One task in both, with another due date or other links: one of the two. */
  | { kind: 'task'; first: string; second: string; preselected: Side };
export interface Proposal {
  path: string;
  first: string;
  second: string;
  properties: MergeProperty[];
  pieces: MergePiece[];
}
export interface Choices {
  /** Pieces (by their place in the list) that are left out. */
  omit?: ReadonlySet<number>;
  tasks?: Record<number, Side>;
  properties?: Record<string, Take>;
}

interface Task { box: string; rest: string; done: boolean; doneOn: string | null; due: string | null; links: string }
interface Unit {
  /** The same in both versions: the same line, task or table. */
  key: string;
  text: string;
  indent: number;
  /** More indented lines follow it. */
  parent: boolean;
  task?: Task;
  table?: string[];
}
interface Section { key: string; level: number; heading: Unit | null; units: Unit[]; before: number; after: number }

const DATE = (word: string) => new RegExp('(?:^|\\s)' + word + ':(\\d{4}-\\d{2}-\\d{2})(?=\\s|$)');
const DATES = /(?:^|\s)(?:due|done):\d{4}-\d{2}-\d{2}(?=\s|$)/g;
const HEADING = /^ {0,3}(#{1,6})(?:\s|$)/;

function readTask(text: string): Task | undefined {
  const match = /^(\s*[-*+] \[)([ xX])(\] .*)$/.exec(text);
  if (!match) return;
  const words = match[3]!.slice(2);
  const { links, rest } = linksIn(words);
  return {
    box: match[1]!, rest: rest.replace(DATES, '').replace(/\s+/g, ' ').trim(), done: match[2] !== ' ',
    doneOn: DATE('done').exec(words)?.[1] ?? null, due: DATE('due').exec(words)?.[1] ?? null,
    links: JSON.stringify(links.map(link => JSON.stringify(link)).sort()),
  };
}

function units(body: string): { unit: Unit; heading: number }[] {
  const all = lines(body);
  if (/(?:^|\n)$/.test(body)) all.pop();
  const found: { unit: Unit; heading: number }[] = [];
  const parents: Unit[] = [];
  for (let i = 0; i < all.length; i++) {
    let { text } = all[i]!;
    const { fenced } = all[i]!;
    let key = text, table: string[] | undefined;
    if (fenced) {
      // To the line that closes it: a second block that starts right after is one of its own.
      const block = [text];
      while (all[i + 1]?.fenced && closeFence(block.join('\n')) !== block.join('\n')) block.push(all[++i]!.text);
      text = key = block.join('\n');
    } else if (/^\s*\|/.test(text) && /^\s*\|[\s:|-]*-[\s:|-]*$/.test(all[i + 1]?.text ?? '')) {
      table = [text, all[++i]!.text];
      while (/^\s*\|/.test(all[i + 1]?.text ?? '') && !all[i + 1]!.fenced) table.push(all[++i]!.text);
      text = table.join('\n');
      key = '\0table\n' + table[0] + '\n' + table[1];
    }
    const heading = fenced ? 0 : HEADING.exec(text)?.[1]!.length ?? 0;
    const indent = /^[ \t]*/.exec(text)![0].length;
    const task = fenced ? undefined : readTask(text);
    if (task) key = '\0task\n' + task.box + task.rest;
    const unit: Unit = { key, text, indent, parent: false, task, table };
    if (text.trim()) {
      while (parents.length && parents.at(-1)!.indent >= indent) parents.pop();
      const parent = parents.at(-1);
      if (parent) {
        parent.parent = true;
        unit.key = parent.key + '\n>' + key;
      }
      if (heading) parents.length = 0;
      else parents.push(unit);
    }
    found.push({ unit, heading });
  }
  return found;
}

/** Under each heading, without the empty lines around it: those are counted. */
function sections(body: string): Section[] {
  const found: Section[] = [{ key: '', level: 0, heading: null, units: [], before: 0, after: 0 }];
  const path: { level: number; text: string }[] = [];
  const seen = new Map<string, number>();
  for (const { unit, heading } of units(body)) {
    if (!heading) { found.at(-1)!.units.push(unit); continue; }
    while (path.length && path.at(-1)!.level >= heading) path.pop();
    path.push({ level: heading, text: unit.text.trim() });
    const name = JSON.stringify(path.map(p => p.text));
    seen.set(name, (seen.get(name) ?? 0) + 1);
    found.push({ key: name + seen.get(name), level: heading, heading: unit, units: [], before: 0, after: 0 });
  }
  for (const section of found) {
    const list = section.units;
    while (list.length && !list[0]!.text.trim()) { list.shift(); section.before++; }
    while (list.length && !list.at(-1)!.text.trim()) { list.pop(); section.after++; }
  }
  return found;
}

/** The order of the first; what only the second has comes after the one it follows there. */
function paired(first: Section[], second: Section[]): [Section | undefined, Section | undefined][] {
  const out: [Section | undefined, Section | undefined][] = first.map(a => [a, second.find(b => b.key === a.key)]);
  let last = 0;
  for (const b of second) {
    const at = out.findIndex(([a, other]) => (a ?? other)!.key === b.key);
    if (at >= 0) { last = at; continue; }
    // Behind the headings that are under that one.
    while (out[last + 1] && (out[last + 1]![0] ?? out[last + 1]![1])!.level > b.level) last++;
    out.splice(++last, 0, [undefined, b]);
  }
  return out;
}

const ticked = (text: string, task: Task, other: Task) =>
  task.done || !other.done ? text : text.replace(/\[ \]/, '[x]') + (other.doneOn && !task.doneOn ? ' done:' + other.doneOn : '');

/** One unit that both have. */
function matched(a: Unit, b: Unit, out: MergePiece[]): void {
  if (a.text === b.text) { out.push({ kind: 'same', text: a.text }); return; }
  if (a.table && b.table) {
    for (const text of a.table.slice(0, 2)) out.push({ kind: 'same', text });
    const rows = (list: string[]) => list.slice(2).map(text => ({ key: text, text, indent: 0, parent: false }));
    compare(rows(a.table), rows(b.table), out);
    return;
  }
  if (a.task && b.task) {
    const first = ticked(a.text, a.task, b.task), second = ticked(b.text, b.task, a.task);
    if (a.task.due === b.task.due && a.task.links === b.task.links) {
      out.push({ kind: 'same', text: b.task.done && !a.task.done ? second : a.text });
      return;
    }
    const more = (task: Task) => Number(!!task.due) + Number(task.links !== '[]');
    out.push({ kind: 'task', first, second, preselected: more(b.task) > more(a.task) ? 'second' : 'first' });
    return;
  }
  // The same line with other spaces at its ends, or the same head of a table.
  out.push({ kind: 'same', text: a.text });
}

/** The units of two versions of one section. */
function compare(a: Unit[], b: Unit[], out: MergePiece[]): void {
  const diff = diffLines(a.map(u => u.key), b.map(u => u.key))
    ?? [...a.map(u => ({ kind: 'remove', text: u.key })), ...b.map(u => ({ kind: 'add', text: u.key }))];
  let i = 0, j = 0;
  const steps = diff.map(line => line.kind === 'same' ? [i++, j++] as const : line.kind === 'remove' ? [i++, null] as const : [null, j++] as const);
  // A line or task that stands on its own and was moved is shown once.
  const alone = (u: Unit) => !u.indent && !u.parent && !!u.text.trim();
  const spare = new Map<string, number[]>();
  for (const [from, to] of steps) if (from === null && alone(b[to]!)) spare.set(b[to]!.key, [...spare.get(b[to]!.key) ?? [], to]);
  const moved = new Map<number, number>();
  for (const [from, to] of steps) {
    const found = to === null && alone(a[from]!) ? spare.get(a[from]!.key)?.shift() : undefined;
    if (found !== undefined) moved.set(from!, found);
  }
  const gone = new Set(moved.values());

  let firsts: Unit[] = [], seconds: Unit[] = [], indent = -1;
  const only = (side: Side) => (u: Unit) => out.push({ kind: 'only', side, text: u.text });
  const flush = () => {
    // Lines that hang under the last line of both come before what starts anew.
    const split = (list: Unit[]) => {
      let n = 0;
      while (indent >= 0 && n < list.length && list[n]!.indent > indent) n++;
      return [list.slice(0, n), list.slice(n)] as const;
    };
    const [[underA, restA], [underB, restB]] = [split(firsts), split(seconds)];
    underA.forEach(only('first'));
    underB.forEach(only('second'));
    restA.forEach(only('first'));
    restB.forEach(only('second'));
    firsts = [];
    seconds = [];
  };
  for (const [from, to] of steps) {
    const other = from === null ? undefined : to ?? moved.get(from);
    if (other !== undefined && from !== null) {
      flush();
      matched(a[from]!, b[other]!, out);
      indent = a[from]!.indent;
    } else if (from !== null) firsts.push(a[from]!);
    else if (!gone.has(to)) seconds.push(b[to]!);
  }
  flush();
}

const written = (piece: MergePiece | undefined, side: Side) => piece?.kind === 'only' && piece.side === side && !!piece.text.trim();
/**
 * An empty line that only one version has is no choice: it goes with the line of that version next to it,
 * else with any of that version under the same heading, and where there is none it is just there.
 */
function settleBlanks(pieces: MergePiece[], from: number): void {
  for (let i = from; i < pieces.length; i++) {
    const piece = pieces[i]!;
    if (piece.kind !== 'only' || piece.text.trim()) continue;
    const beside = [i - 1, i + 1].find(n => written(pieces[n], piece.side));
    const follows = beside !== undefined ? [beside] : pieces.flatMap((other, n) => n >= from && written(other, piece.side) ? [n] : []);
    if (follows.length) piece.follows = follows;
    else pieces[i] = { kind: 'same', text: '' };
  }
}

function mergeBodies(first: string, second: string): MergePiece[] {
  const out: MergePiece[] = [];
  /** The empty lines both have, and those only one has more. */
  const blank = (x: number | undefined, y: number | undefined) => {
    const [first, second] = [x ?? 0, y ?? 0];
    for (let i = 0; i < Math.max(first, second); i++) {
      // A heading of the first alone keeps its own: the first is what stays.
      const both = i < Math.min(first, second) || y === undefined;
      out.push(both ? { kind: 'same', text: '' } : { kind: 'only', side: first > second ? 'first' : 'second', text: '' });
    }
  };
  for (const [a, b] of paired(sections(first), sections(second))) {
    const start = out.length;
    const side: Side | null = !b ? 'first' : !a ? 'second' : null;
    const heading = (a ?? b)!.heading;
    if (heading) out.push(side ? { kind: 'only', side, text: heading.text } : { kind: 'same', text: heading.text });
    blank(a?.before, b?.before);
    compare(a?.units ?? [], b?.units ?? [], out);
    blank(a?.after, b?.after);
    settleBlanks(out, start);
    // A heading that only one side has is there as long as something under it is.
    const head = out[start];
    if (side && heading && head?.kind === 'only') {
      const under = out.flatMap((p, i) => i > start && p.kind === 'only' && p.text.trim() ? [i] : []);
      if (under.length) head.follows = under;
    }
  }
  return out;
}

const empty = (value: unknown) => value == null || value === '' || (Array.isArray(value) && !value.length);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function differing(first: ParsedNote, second: ParsedNote): MergeProperty[] {
  return [...new Set([...Object.keys(first.properties), ...Object.keys(second.properties)])].flatMap(key => {
    const [a, b] = [first.properties[key], second.properties[key]];
    if (key === 'id' || same(a, b) || empty(a) && empty(b)) return [];
    const list = (Array.isArray(a) || empty(a)) && (Array.isArray(b) || empty(b));
    return [{ key, first: a, second: b, list, preselected: list ? 'both' : empty(a) ? 'second' : 'first' } satisfies MergeProperty];
  });
}

/** `path`: of the note both are versions of. null: one of them cannot be read as that note, or they are two notes. */
export function proposeMerge(path: string, first: string, second: string): Proposal | null {
  const a = parseNote(path, first, ''), b = parseNote(path, second, '');
  if (!a || !b || a.id !== b.id) return null;
  return { path, first, second, properties: differing(a, b), pieces: mergeBodies(a.body, b.body) };
}

/** A list line or a row of a table may follow another one directly. Other text of two versions would run together. */
const close = (text: string) => !text.includes('\n') && /^(\s*([-*+]|\d+[.)])\s|\s*\||[ \t]+\S)/.test(text);

/** Is this piece in the note? */
export function taken(pieces: MergePiece[], index: number, omit: ReadonlySet<number> = new Set()): boolean {
  const piece = pieces[index]!;
  if (piece.kind !== 'only') return true;
  return piece.follows ? piece.follows.some(i => !omit.has(i)) : !omit.has(index);
}

export function mergedText(proposal: Proposal, choices: Choices = {}): string {
  const { path, pieces } = proposal;
  let note = parseNote(path, proposal.first, '')!;
  const eolOf = (text: string) => text.includes('\r\n') ? '\r\n' : text.includes('\n') ? '\n' : null;
  const eol = eolOf(proposal.first) ?? eolOf(proposal.second) ?? '\n';
  for (const { key, first, second, preselected } of proposal.properties) {
    const take = choices.properties?.[key] ?? preselected;
    let value = take === 'second' ? second : first;
    if (take === 'both') {
      const items = (first ?? []) as unknown[];
      value = [...items, ...((second ?? []) as unknown[]).filter(item => !items.some(one => same(one, item)))];
    }
    note = parseNote(path, value === undefined ? unsetProperty(note, key) : setProperty(note, key, value), '')!;
  }

  const out: { text: string; side: Side | null }[] = [];
  pieces.forEach((piece, i) => {
    if (!taken(pieces, i, choices.omit)) return;
    const side = piece.kind === 'only' ? piece.side : null;
    const text = piece.kind === 'task' ? piece[choices.tasks?.[i] ?? piece.preselected] : piece.text;
    const last = out.at(-1);
    if (last) {
      // A code block that was left open would swallow what follows.
      const closed = closeFence(last.text);
      last.text = closed;
      if (last.side && side && last.side !== side && last.text.trim() && text.trim() && !(close(last.text) && close(text))) out.push({ text: '', side: null });
    }
    out.push({ text, side });
  });

  const head = note.raw.slice(0, note.bodyStart);
  if (!out.length) return head;
  // As the version that the last line is from ends.
  const ends = /\n$/.test(out.at(-1)!.side === 'second' ? proposal.second : proposal.first);
  const body = out.map(line => line.text.replace(/\n/g, eol)).join(eol) + (ends ? eol : '');
  return (head && !head.endsWith('\n') && head !== '\uFEFF' ? head + eol : head) + body;
}
