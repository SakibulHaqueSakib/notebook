/**
 * Files told apart by the id inside them, never by their name: a note may be renamed on one computer
 * while another changes or removes it.
 */
import { lstat } from 'node:fs/promises';
import { mediaUsed } from '../core/media';
import { kindOf, ownId, parseNote, setProperty, type ParsedNote } from '../core/notes';
import { syncPlan } from '../core/syncPlan';
import { hashBytes, readBytes, removeFile, replaceFile, safePath, type FileContext } from './files';
import { listFolder } from './remotes/folder';
import type { Plan } from './sync';
import { indexWorkspace } from './workspace';
import type { ConflictChoice, Result, SyncConflict } from '../shared/types';

const stem = (rel: string) => rel.split('/').at(-1)!.replace(/\.(md|json)$/, '');

// ---------- What belongs to a paper ----------

/** The paper a file is, or belongs to. `name` only counts where a file cannot be read. */
export interface OfPaper { id: string | null; name: string }
export const isPaper = (rel: string) => kindOf(rel) === 'paper';
/** Highlights and summaries. */
export const isPart = (rel: string) => /^Highlights\/[^/]+\.json$/.test(rel) && rel !== 'Highlights/legend.json' || kindOf(rel) === 'summary';
export function ofPaper(rel: string, bytes: Buffer | null | undefined): OfPaper {
  const text = bytes?.toString('utf8') ?? '';
  const name = isPaper(rel) ? stem(rel) : stem(rel).replace(/ \((?:notes|full text)\)$/, '');
  let id: unknown;
  if (rel.endsWith('.json')) try { id = (JSON.parse(text) as { paperId?: unknown } | null)?.paperId; } catch { /* By its name, then. */ }
  else {
    const note = parseNote(rel, text, '');
    id = isPaper(rel) ? note?.id : note?.properties['paper'];
  }
  return { id: typeof id === 'string' && id ? id : null, name };
}
export const samePaper = (a: OfPaper, b: OfPaper) => a.id && b.id ? a.id === b.id : a.name === b.name;

// ---------- Before a sync removes anything ----------

export type Side = 'local' | 'remote';
export type ReadSide = (plan: Plan, side: Side) => Promise<Buffer | null>;
/** The side that still has a file that is about to be removed; null: it stays. */
function leaving(p: Plan): Side | null {
  const action = syncPlan(p.rel, p.base, p.local?.version ?? null, p.remote?.version ?? null);
  return action === 'removeLocal' ? 'local' : action === 'removeRemote' ? 'remote' : null;
}
const idOf = async (p: Plan, side: Side, read: ReadSide) => parseNote(p.rel, (await read(p, side))?.toString('utf8') ?? '', '')?.id;

/** What would be removed, but must stay: the sync then takes it as never agreed. */
export async function stillWanted(list: Plan[], read: ReadSide): Promise<string[]> {
  const wanted: string[] = [];
  const going = list.filter(p => leaving(p));
  const parts = going.filter(p => isPart(p.rel));
  if (parts.length) {
    // A paper removed on one side, and changed or renamed on the other, is kept; so is what belongs to it.
    const papers: Record<Side, { of: OfPaper; stays: boolean }[]> = { local: [], remote: [] };
    for (const p of list.filter(p => isPaper(p.rel))) {
      for (const side of ['local', 'remote'] as const) {
        if (p[side]) papers[side].push({ of: ofPaper(p.rel, await read(p, side)), stays: !leaving(p) });
      }
    }
    for (const p of parts) {
      const here = leaving(p)!, there = here === 'local' ? 'remote' : 'local';
      const paper = ofPaper(p.rel, await read(p, here));
      if (!papers[there].some(x => samePaper(x.of, paper)) && papers[here].some(x => x.stays && samePaper(x.of, paper))) wanted.push(p.rel);
    }
  }
  // Of two files of one note, each computer kept another: neither meant to remove the note.
  const notes = going.filter(p => kindOf(p.rel));
  if (new Set(notes.map(leaving)).size === 2) {
    const ids = await Promise.all(notes.map(p => idOf(p, leaving(p)!, read)));
    notes.forEach((p, i) => {
      if (notes.some((q, j) => ids[i] && ids[i] === ids[j] && leaving(p) !== leaving(q))) wanted.push(p.rel);
    });
  }
  // "Unused" is judged by the notes of one computer: a note on the other side may use the file.
  const media = going.filter(p => p.rel.startsWith('Media/'));
  for (const side of new Set(media.map(leaving))) {
    const used = new Set<string>();
    for (const p of list) {
      if (p.rel.endsWith('.md') && p[side!] && !leaving(p)) for (const rel of mediaUsed((await read(p, side!))?.toString('utf8') ?? '', p.rel)) used.add(rel);
    }
    for (const p of media) if (leaving(p) === side && used.has(p.rel)) wanted.push(p.rel);
  }
  return wanted;
}
/** Without the old names of notes that go on under another one. */
export async function withoutRenames(going: Plan[], list: Plan[], read: ReadSide): Promise<Plan[]> {
  const stay = new Set<string | undefined>();
  for (const p of list) if (kindOf(p.rel) && !leaving(p) && (p.local || p.remote)) stay.add(await idOf(p, p.local ? 'local' : 'remote', read));
  stay.delete(undefined);
  const real: Plan[] = [];
  for (const p of going) if (!kindOf(p.rel) || !stay.has(await idOf(p, leaving(p)!, read))) real.push(p);
  return real;
}

// ---------- Two files of one note ----------

export async function listTwins(ctx: FileContext): Promise<SyncConflict[]> {
  const notes = (await indexWorkspace(ctx)).notes.filter(n => n.twin && !n.settling);
  const at = async (n: ParsedNote) => new Date((await lstat(await safePath(ctx.root, n.path))).mtimeMs).toISOString();
  return Promise.all(notes.filter(n => n.id !== ownId(n.id)).map(async n => {
    const first = notes.find(other => other.id === ownId(n.id))!;
    return {
      id: 'twin:' + n.path, path: first.path, copyPath: n.path, device: '', at: await at(n), text: first.raw, copyText: n.raw,
      version: first.version, copyVersion: n.version, twin: { at: await at(first) },
    };
  }));
}

/** Under the desk's lock. The one that is not kept goes to local history. */
export async function resolveTwin(ctx: FileContext, conflict: SyncConflict, choice: ConflictChoice, merged?: string): Promise<Result<unknown>> {
  const { path, copyPath, version, copyVersion } = conflict;
  if (choice === 'merge') {
    // The merged one keeps the first name. Stopped in between, the two are still listed as one.
    const saved = await replaceFile(ctx, path, Buffer.from(merged!), version);
    return saved.ok ? removeFile(ctx, copyPath, copyVersion) : saved;
  }
  if (choice === 'original') return removeFile(ctx, copyPath, copyVersion);
  if (choice === 'copy') return removeFile(ctx, path, version!);
  const first = parseNote(path, conflict.text, version!)!, second = parseNote(copyPath, conflict.copyText, copyVersion)!;
  const parts: { rel: string; bytes: Buffer; version: string; name: string }[] = [];
  if (first.kind === 'paper') {
    for (const rel of (await listFolder(ctx.root)).filter(isPart)) {
      const file = await readBytes(ctx.root, rel);
      const paper = ofPaper(rel, file?.bytes);
      if (file && paper.id === first.id) parts.push({ ...file, rel, name: paper.name });
    }
  }
  const named = (n: ParsedNote) => parts.filter(p => p.name === stem(n.path));
  // Links hold the id. It stays with the file that the highlights and summaries are named after.
  const [stays, gets] = named(second).length && !named(first).length ? [second, first] : [first, second];
  // The same on every computer: chosen on two of them, it is no new conflict.
  const id = hashBytes(Buffer.from([gets.id, gets.path, gets.version].join('\n'))).slice(0, 32);
  // The note goes last: until then the two are still listed as one, and the choice can be made again.
  for (const part of named(gets)) {
    const text = part.bytes.toString('utf8');
    const next = part.rel.endsWith('.json') ? JSON.stringify({ ...JSON.parse(text) as object, paperId: id }, null, 2)
      : setProperty(parseNote(part.rel, text, part.version)!, 'paper', id);
    const saved = await replaceFile(ctx, part.rel, Buffer.from(next), part.version);
    if (!saved.ok) return saved;
  }
  const text = asOwnNote(gets, gets.path, id, gets.title === stays.title ? gets.title + ' (copy)' : gets.title);
  return replaceFile(ctx, gets.path, Buffer.from(text), gets.version);
}

/** The text of a note that becomes a note of its own at `path`. Zotero stays with the other one. `title` null: as it is. */
export function asOwnNote(note: ParsedNote, path: string, id: string, title: string | null): string {
  let now = parseNote(path, setProperty(note, 'id', id), '')!;
  if (now.kind === 'paper' && now.properties['zoteroKeys'] !== undefined) now = parseNote(path, setProperty(now, 'zoteroKeys', []), '')!;
  return title === null || now.title === title || now.kind === 'summary' || now.kind === 'aiLog' ? now.raw : setProperty(now, 'title', title);
}
