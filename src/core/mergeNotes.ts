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
import { Parser } from 'yaml';

export type Side = 'first' | 'second';
/** `both`: only for lists, the items of the one and then what only the other has. */
export type Take = Side | 'both';
/** `takes`: the choices that can be written into the note without harm to it. */
export interface MergeProperty { key: string; first: unknown; second: unknown; list: boolean; preselected: Take; takes: Take[] }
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
  /** The empty lines before it, which are no lines of their own here. */
  space: string[];
  task?: Task;
  table?: string[];
}
/** `previous`: the key of the heading of the same words before it, under the same headings. */
interface Section { key: string; previous?: string; level: number; heading: Unit | null; units: Unit[]; after: string[] }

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
      text = block.join('\n');
      // The merged note closes a block that was left open: it is still the same one.
      key = closeFence(text);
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
    const unit: Unit = { key, text, indent, parent: false, space: [], task, table };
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

/** What is under each heading; `after`: the empty lines behind the last of it. */
function sections(body: string): Section[] {
  const found: Section[] = [{ key: '', level: 0, heading: null, units: [], after: [] }];
  const path: { level: number; key: string }[] = [];
  const seen = new Map<string, number>();
  let space: string[] = [];
  for (const { unit, heading } of units(body)) {
    if (!unit.text.trim()) { space.push(unit.text); continue; }
    if (!heading) { unit.space = space; found.at(-1)!.units.push(unit); space = []; continue; }
    found.at(-1)!.after = space;
    space = [];
    while (path.length && path.at(-1)!.level >= heading) path.pop();
    // Under which of two headings of the same words is part of the key.
    const name = (path.at(-1)?.key ?? '') + '\n' + unit.text.trim();
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    const key = name + '\0' + count;
    path.push({ level: heading, key });
    found.push({ key, previous: count > 1 ? name + '\0' + (count - 1) : undefined, level: heading, heading: unit, units: [], after: [] });
  }
  found.at(-1)!.after = space;
  return found;
}

/** The order of the first; what only the second has comes after the one it follows there. */
function paired(first: Section[], second: Section[]): [Section | undefined, Section | undefined][] {
  const out: [Section | undefined, Section | undefined][] = first.map(a => [a, second.find(b => b.key === a.key)]);
  let last = 0;
  for (const b of second) {
    const at = out.findIndex(([a, other]) => (a ?? other)!.key === b.key);
    if (at >= 0) { last = at; continue; }
    // A heading that is there a second time stays behind the first, also where the order of the two differs.
    last = Math.max(last, out.findIndex(([a, other]) => (a ?? other)!.key === b.previous));
    // Behind the headings that are under that one.
    while (out[last + 1] && (out[last + 1]![0] ?? out[last + 1]![1])!.level > b.level) last++;
    out.splice(++last, 0, [undefined, b]);
  }
  return out;
}

/** As the other has it: ticked, and with the day it was done. */
function ticked(text: string, task: Task, other: Task): string {
  if (!other.done) return text;
  const box = task.done ? text : text.replace(/\[ \]/, '[x]');
  return other.doneOn && !task.doneOn ? box + ' done:' + other.doneOn : box;
}

/** The empty lines before a unit. A table right behind a table would be rows of that one. */
const spaceOf = (unit: Unit, out: MergePiece[]) => {
  const last = out.at(-1);
  return unit.table && !unit.space.length && last && last.kind !== 'task' && /(?:^|\n)\s*\|[^\n]*$/.test(last.text) ? [''] : unit.space;
};

/** A line of one version only, with the empty lines before it, which go where it goes. */
function lone(unit: Unit, side: Side, out: MergePiece[]): void {
  const last = out.at(-1);
  // The look of the first stays: behind a line of the first, the second brings no empty line of its own.
  const space = side === 'second' && last?.kind === 'only' && last.side === 'first' ? [] : spaceOf(unit, out);
  const at = out.length + space.length;
  for (const text of space) out.push({ kind: 'only', side, text, follows: [at] });
  out.push({ kind: 'only', side, text: unit.text });
}

/** One unit that both have. */
function matched(a: Unit, b: Unit, out: MergePiece[]): void {
  for (const text of spaceOf(a, out)) out.push({ kind: 'same', text });
  if (a.text === b.text) { out.push({ kind: 'same', text: a.text }); return; }
  if (a.table && b.table) {
    for (const text of a.table.slice(0, 2)) out.push({ kind: 'same', text });
    const rows = (list: string[]) => list.slice(2).map(text => ({ key: text, text, indent: 0, parent: false, space: [] }));
    compare(rows(a.table), rows(b.table), out);
    return;
  }
  if (a.task && b.task) {
    const first = ticked(a.text, a.task, b.task), second = ticked(b.text, b.task, a.task);
    if (a.task.due === b.task.due && a.task.links === b.task.links) {
      out.push({ kind: 'same', text: first });
      return;
    }
    const more = (task: Task) => Number(!!task.due) + Number(task.links !== '[]');
    out.push({ kind: 'task', first, second, preselected: more(b.task) > more(a.task) ? 'second' : 'first' });
    return;
  }
  // The same line with other spaces at its ends, or the same head of a table.
  out.push({ kind: 'same', text: a.text });
}

/**
 * Which lines of the two stand for each other, in order, by the common run of them that is worth most. The
 * very same line is worth most, then a task that is as far done: of two tasks of the same words each finds its
 * own, and so does what is already in a merged note. A table counts by the rows the two share.
 */
function pairs(a: Unit[], b: Unit[]): [number, number][] {
  const worth = (x: Unit, y: Unit) => x.key !== y.key ? 0 : x.table ? 1 + y.table!.slice(2).filter(row => x.table!.includes(row)).length
    : x.text === y.text ? (x.parent === y.parent ? 6 : 5) : x.task?.done === y.task?.done ? 2 : 1;
  const equal = (x: Unit, y: Unit) => x.key === y.key && x.text === y.text;
  let start = 0, end = 0;
  while (start < a.length && start < b.length && equal(a[start]!, b[start]!)) start++;
  while (end < a.length - start && end < b.length - start && equal(a.at(-1 - end)!, b.at(-1 - end)!)) end++;
  const n = a.length - start - end, m = b.length - start - end, width = m + 1;
  const found = Array.from({ length: start }, (_, i): [number, number] => [i, i]);
  // ponytail: a table of n × m. Past that, the diff by the words alone, which may give a repeated line the wrong partner.
  if (n * m > 4_000_000) {
    let i = start, j = start;
    for (const { kind } of diffLines(a.slice(start, start + n).map(u => u.key), b.slice(start, start + m).map(u => u.key)) ?? []) {
      if (kind === 'same') found.push([i, j]);
      if (kind !== 'add') i++;
      if (kind !== 'remove') j++;
    }
  } else {
    // best[i * width + j]: the most that the lines from i and from j on can be worth.
    const best = new Int32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        const value = worth(a[start + i]!, b[start + j]!);
        best[i * width + j] = Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!, value && value + best[(i + 1) * width + j + 1]!);
      }
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      const value = worth(a[start + i]!, b[start + j]!);
      if (value && best[i * width + j] === value + best[(i + 1) * width + j + 1]!) found.push([start + i++, start + j++]);
      else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++;
      else j++;
    }
  }
  for (let k = end; k > 0; k--) found.push([a.length - k, b.length - k]);
  return found;
}

/** The units of two versions of one section. */
function compare(a: Unit[], b: Unit[], out: MergePiece[]): void {
  const steps: (readonly [number, number] | readonly [number, null] | readonly [null, number])[] = [];
  let i = 0, j = 0;
  for (const [m, n] of [...pairs(a, b), [a.length, b.length] as const]) {
    while (i < m) steps.push([i++, null]);
    while (j < n) steps.push([null, j++]);
    if (i < a.length && j < b.length) steps.push([i++, j++]);
  }
  // A line or task that was moved is shown once, where the first has it. Not one that the second has lines
  // under: those would lose it.
  const spare = new Map<string, number[]>();
  for (const [from, to] of steps) if (from === null && !b[to]!.parent) spare.set(b[to]!.key, [...spare.get(b[to]!.key) ?? [], to]);
  const moved = new Map<number, number>();
  // The very same line first, then one with the same words.
  for (const fits of [(x: Unit, y: Unit) => x.text === y.text, () => true]) {
    for (const [from, to] of steps) {
      const list = to === null && !moved.has(from) ? spare.get(a[from]!.key) : undefined;
      const at = list?.findIndex(n => fits(a[from!]!, b[n]!)) ?? -1;
      if (at >= 0) moved.set(from!, list!.splice(at, 1)[0]!);
    }
  }
  const gone = new Set(moved.values());

  // What stands between two lines that both have. A line of the first can bring the same one of the second.
  let firsts: { unit: Unit; other?: Unit }[] = [], seconds: Unit[] = [];
  const flush = () => {
    let i = 0, j = 0;
    while (i < firsts.length || j < seconds.length) {
      // The more indented one comes first: behind a less indented line of the other version it would hang under that.
      if (j === seconds.length || i < firsts.length && firsts[i]!.unit.indent >= seconds[j]!.indent) {
        const { unit, other } = firsts[i++]!;
        if (other) matched(unit, other, out);
        else lone(unit, 'first', out);
      } else lone(seconds[j++]!, 'second', out);
    }
    firsts = [];
    seconds = [];
  };
  for (const [from, to] of steps) {
    if (from !== null && to !== null) {
      flush();
      matched(a[from]!, b[to]!, out);
    } else if (from !== null) {
      const found = moved.get(from);
      firsts.push({ unit: a[from]!, other: found === undefined ? undefined : b[found]! });
    } else if (!gone.has(to)) seconds.push(b[to]!);
  }
  flush();
}

function mergeBodies(first: string, second: string): MergePiece[] {
  const out: MergePiece[] = [];
  for (const [a, b] of paired(sections(first), sections(second))) {
    const start = out.length;
    const side: Side | null = !b ? 'first' : !a ? 'second' : null;
    const heading = (a ?? b)!.heading;
    if (heading) out.push(side ? { kind: 'only', side, text: heading.text } : { kind: 'same', text: heading.text });
    compare(a?.units ?? [], b?.units ?? [], out);
    if (!side) {
      const more: Side = a!.after.length >= b!.after.length ? 'first' : 'second';
      const theirs = out.flatMap((p, i) => i >= start && p.kind === 'only' && p.side === more && !p.follows ? [i] : []);
      for (const [i, text] of (more === 'first' ? a! : b!).after.entries()) {
        // The ones only one version has more go with its lines here. Without any, the first keeps its look.
        if (i < Math.min(a!.after.length, b!.after.length)) out.push({ kind: 'same', text: a!.after[i]! });
        else if (theirs.length) out.push({ kind: 'only', side: more, text, follows: theirs });
        else if (more === 'first') out.push({ kind: 'same', text });
      }
      continue;
    }
    // A heading that only one side has is there as long as something under it is.
    const under = out.flatMap((p, i) => i > start && p.kind === 'only' && !p.follows ? [i] : []);
    const head = out[start]!;
    if (head.kind === 'only' && under.length) head.follows = under;
    for (const text of (a ?? b)!.after) out.push({ kind: 'only', side, text, follows: under.length ? under : [start] });
  }
  return out;
}

const empty = (value: unknown) => value == null || value === '' || (Array.isArray(value) && !value.length);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const items = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
/** The items of the one and then what only the other has. */
export function joined(first: unknown, second: unknown): unknown[] {
  const list = items(first);
  return [...list, ...items(second).filter(item => !list.some(one => same(one, item)))];
}
const valueOf = (p: Pick<MergeProperty, 'first' | 'second'>, take: Take) => take === 'both' ? joined(p.first, p.second) : p[take];

function comments(note: ParsedNote): string[] {
  const found: string[] = [];
  const walk = (token: unknown) => {
    if (!token || typeof token !== 'object') return;
    const t = token as { type?: string; source?: string };
    if (t.type === 'comment') found.push(t.source!);
    else Object.values(token).forEach(walk);
  };
  walk([...new Parser().parse(note.raw.slice(note.yamlStart, note.yamlEnd))]);
  return found.sort();
}

/**
 * The note with this one property changed; null where that cannot be done without harm: every other property
 * and every comment stays. What cannot be changed where it stands is taken out and written at the end.
 */
function withProperty(path: string, note: ParsedNote, key: string, value: unknown): ParsedNote | null {
  const others = (n: ParsedNote) => JSON.stringify(Object.entries(n.properties).filter(([k]) => k !== key).sort(([a], [b]) => a < b ? -1 : 1));
  const tried = (write: () => string) => {
    try {
      const next = parseNote(path, write(), '');
      if (!next || !same(next.properties[key], value) || others(next) !== others(note)) return null;
      const left = comments(next);
      return comments(note).every(one => left.includes(one) && left.splice(left.indexOf(one), 1)) ? next : null;
    } catch { return null; }
  };
  if (value === undefined) return tried(() => unsetProperty(note, key));
  return tried(() => setProperty(note, key, value)) ?? tried(() => {
    const raw = unsetProperty(note, key);
    const properties = { ...note.properties, [key]: undefined };
    return setProperty({ ...note, raw, yamlEnd: note.yamlEnd + raw.length - note.raw.length, properties }, key, value);
  });
}

function differing(path: string, first: ParsedNote, second: ParsedNote): MergeProperty[] {
  return [...new Set([...Object.keys(first.properties), ...Object.keys(second.properties)])].flatMap(key => {
    const [a, b] = [first.properties[key], second.properties[key]];
    if (key === 'id' || same(a, b) || empty(a) && empty(b)) return [];
    const list = (Array.isArray(a) || empty(a)) && (Array.isArray(b) || empty(b));
    const takes = (list ? ['both', 'first', 'second'] as const : ['first', 'second'] as const)
      .filter(take => take === 'first' || !!withProperty(path, first, key, valueOf({ first: a, second: b }, take)));
    const wanted: Take = list ? 'both' : empty(a) ? 'second' : 'first';
    return [{ key, first: a, second: b, list, takes, preselected: takes.includes(wanted) ? wanted : 'first' } satisfies MergeProperty];
  });
}

/** `path`: of the note both are versions of. null: one of them cannot be read as that note, or they are two notes. */
export function proposeMerge(path: string, first: string, second: string): Proposal | null {
  const a = parseNote(path, first, ''), b = parseNote(path, second, '');
  if (!a || !b || a.id !== b.id) return null;
  return { path, first, second, properties: differing(path, a, b), pieces: mergeBodies(a.body, b.body) };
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
  for (const property of proposal.properties) {
    const take = choices.properties?.[property.key] ?? property.preselected;
    const next = withProperty(path, note, property.key, valueOf(property, take));
    if (!next) throw new Error('Cannot write this property.');
    note = next;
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
  // As the version that the last line is from ends. An empty last line is only there with a newline behind it.
  const ends = !out.at(-1)!.text || /\n$/.test(out.at(-1)!.side === 'second' ? proposal.second : proposal.first);
  const body = out.map(line => line.text.replace(/\n/g, eol)).join(eol) + (ends ? eol : '');
  return (head && !head.endsWith('\n') && head !== '\uFEFF' ? head + eol : head) + body;
}
