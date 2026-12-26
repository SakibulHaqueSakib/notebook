/** Drafts: the part of the desk service for the user's own papers and reports. */
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { deskIdForVersion } from '../shared/app';
import { pdfCopy } from '../shared/draftSource';
import { diffLines, hunks } from '../core/diff';
import { splitLines } from '../core/texFile';
import { captureSources, draftNotes, setDraftNotes } from '../core/drafts';
import { sharedPdf, sharedPdfPath, type SharedPdf } from '../core/draftPdf';
import { ownId, setBody, type ParsedNote, type Properties } from '../core/notes';
import { tasksIn } from '../core/tasks';
import { buildDir, draftsStateDir, editable, findMain, generated, hiddenPath, isFolder, KEPT, listProject, MAX_FILES, MAX_TEXT, readLinks, readProjectText, readStablePdf, Unreadable, writeLinks, type Link } from './draftFiles';
import { atomicWrite, dropGenerated, hashBytes, historyRoom, inside, readBytes, readVersion, removeFile, replaceFile, safePath, stateDir, validateRelative, withLock, type FileContext } from './files';
import { askSynctex, CannotBuild, makePdf, realpath, sandbox } from './latex';
import { checkNames, listFolder } from './remotes/folder';
import { readSettings } from './settings';
import { indexWorkspace, watchWorkspace, type WorkspaceIndex } from './workspace';
import type { BodyEdit, DraftBuild, DraftDesk, DraftNote, DraftPage, FileDiff, KeptVersion, NoteId, ProblemCode, PropertyEdit, Result } from '../shared/types';

const KEPT_LIMIT = 50 * 1024 * 1024;
const PDF_LIMIT = 100 * 1024 * 1024;
/** How long a sync goes by the main file it found, before it walks the LaTeX folder again. */
const WALK_AGAIN = 10 * 60_000;

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (code: ProblemCode, message: string): Result<never> => ({ ok: false, problem: { code, message } });
const gone = () => fail('notFound', 'That draft is no longer there.');
const noFolder = () => fail('notFound', 'The folder of this draft is not on this computer.');
const ONLY_TEXT = 'Only LaTeX and plain text files can be changed.';
const NOT_UTF8 = 'This file is not UTF-8 text, so it cannot be changed safely.';
const versionsPath = (twin: NoteId) => {
  const id = ownId(twin);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('The id of this draft cannot be used as a folder name.');
  return 'Drafts/versions/' + id;
};
const sharedDir = (twin: NoteId) => {
  const id = ownId(twin);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('The id of this draft cannot be used as a folder name.');
  return 'Drafts/pdf/' + id;
};

/** What the desk service gives this part of itself. */
export interface DraftDeps {
  who: 'user' | 'agent';
  context: () => Promise<FileContext | null>;
  index: () => Promise<WorkspaceIndex>;
  mutate: <T>(fn: (ctx: FileContext, idx: WorkspaceIndex) => Promise<Result<T>>, deskId?: string) => Promise<Result<T>>;
  write: (ctx: FileContext, path: string, raw: string, old: ParsedNote | null) => Promise<Result<ParsedNote>>;
  add: (ctx: FileContext, folder: string, title: string, props: Properties, body: string) => Promise<Result<ParsedNote>>;
  update: <T>(id: string, kind: 'draft', props: Properties, convert: (n: ParsedNote) => T, body?: BodyEdit, title?: string, edit?: PropertyEdit) => Promise<Result<T>>;
  matches: (ctx: FileContext, n: ParsedNote, version: string) => boolean;
  visible: (ctx: FileContext, n: ParsedNote) => ParsedNote;
  /** Note an agent's change of a file in a linked folder, so it can be undone. */
  linkedActivity: (ctx: FileContext, draft: ParsedNote, root: string, file: string, before: string, after: string) => Promise<void>;
  onShared?: () => void;
  notify: () => void;
}

export function draftNote(n: ParsedNote, pdfOnly = false): DraftNote {
  const text = (key: string) => typeof n.properties[key] === 'string' ? n.properties[key] : '';
  const tasks = tasksIn(n);
  return {
    id: n.id, twin: n.twin, title: n.title, kind: (text('kind') || 'other') as DraftNote['kind'], status: (text('status') || 'writing') as DraftNote['status'],
    venue: text('venue'), due: text('due') || null, work: text('work'), body: draftNotes(n.body), version: n.version,
    openEdits: tasks.filter(t => !t.done).length, doneEdits: tasks.filter(t => t.done).length,
    ...(pdfOnly && { pdfOnly: true }),
  };
}

/** Write a file of a linked folder, keeping its rights (a new file would get the default ones). */
export async function replaceLinked(ctx: FileContext, file: string, bytes: Buffer, expected: string) {
  const full = await safePath(ctx.root, file);
  const mode = (await fs.lstat(full).catch(() => null))?.mode;
  const result = await replaceFile({ ...ctx, unlisted: true }, file, bytes, expected);
  if (result.ok && mode !== undefined) await fs.chmod(full, mode & 0o777).catch(() => undefined);
  return result;
}

export function draftService(deps: DraftDeps) {
  const { who, context, mutate, notify } = deps;
  const building = new Map<string, AbortController>();
  const note = (idx: WorkspaceIndex, id: NoteId) => idx.notes.find(n => n.id === id && n.kind === 'draft');
  const userOnly = () => fail('notAllowed', 'Only the user can do this, in the app.');

  // Two projects can start with identical main.tex files. Bind the edit to the one that was opened.
  const fileVersion = (ctx: FileContext, id: NoteId, folder: string, file: string, hash: string) =>
    'desk:' + ctx.deskId + ':' + hashBytes(Buffer.from(JSON.stringify([id, folder, file, hash])));

  async function linkOf(ctx: FileContext, id: NoteId): Promise<Link | undefined> {
    return (await readLinks(ctx.deskId))[ownId(id)];
  }
  /** The linked folder if it is there; null if none or missing. */
  async function folderOf(ctx: FileContext, id: NoteId): Promise<string | null> {
    const folder = (await linkOf(ctx, id))?.folder;
    return folder && await isFolder(folder) ? folder : null;
  }
  async function open(id: NoteId) {
    const ctx = await context();
    if (!ctx) return null;
    const n = note(await deps.index(), id);
    return n ? { ctx, n, link: await linkOf(ctx, id) } : null;
  }
  async function mainOf(folder: string, link: Link, files: DraftPage['files']): Promise<string | null> {
    return link.main && files.some(f => f.file === link.main) ? link.main : findMain(folder, files);
  }
  const stamp = async (file: string) => {
    const stat = await fs.lstat(file).catch(() => null);
    return stat?.isFile() ? { at: new Date(stat.mtimeMs).toISOString(), time: stat.mtimeMs, size: stat.size, version: stat.mtimeMs + ':' + stat.size } : null;
  };
  /** The draft's PDF: the one the user chose, else the newer of the made one and the one beside the main file. */
  async function currentPdf(ctx: FileContext, id: NoteId, folder: string | null, link: Link | undefined, main: string | null) {
    const chosen = link?.pdf ?? (main ? main.replace(/\.(tex|ltx)$/i, '.pdf') : null);
    const theirs = folder && chosen && !hiddenPath(chosen) && /\.pdf$/i.test(chosen)
      ? await safePath(folder, chosen).then(async full => ({ file: chosen, full, ...await stamp(full) }), () => null) : null;
    const madeFile = path.join(buildDir(ctx.deskId, link?.buildKey ?? ownId(id)), 'draft.pdf');
    const made = await stamp(madeFile);
    if (theirs?.version && (link?.pdf || !made || theirs.time! > made.time)) return { root: folder!, rel: theirs.file, at: theirs.at!, size: theirs.size!, version: theirs.version, made: false };
    return made ? { root: path.dirname(madeFile), rel: 'draft.pdf', at: made.at, size: made.size, version: made.version, made: true } : null;
  }

  type SharedEntry = { rel: string; info: SharedPdf };
  type Shared = { full: string; time: number; size: number; newest: string | null; shared?: string };
  const wholeCache = new Map<string, { time: number; size: number; whole: boolean }>();
  const shareCache = new Map<string, Shared>();
  /** The main file as last found, and the PDF that went with it. */
  const walkCache = new Map<string, { link: string; main: string | null; at: number; pdf: string | null }>();
  /** PDFs of LaTeX folders as last read: the hash, or false for a file that is not a whole PDF. */
  const readCache = new Map<string, { time: number; size: number; hash: string | false }>();
  const hashSeen = (full: string, stat: { mtimeMs: number; size: number }) => {
    const c = readCache.get(full);
    return c && c.time === stat.mtimeMs && c.size === stat.size ? c.hash : undefined;
  };
  async function readOwn(pdf: { root: string; rel: string }, full: string, before: { mtimeMs: number; size: number }) {
    const data = await readStablePdf(pdf.root, pdf.rel, before, KEPT_LIMIT);
    if (data !== null) {
      if (readCache.size > 2048) readCache.clear();
      readCache.set(full, { time: before.mtimeMs, size: before.size, hash: data && data.version.slice(0, 12) });
    }
    return data;
  }
  /** A PDF of this time goes out over the newest shared one: it is later, or that one is ours under another computer's time. */
  const goesOut = (newest: SharedEntry | null, time: number, prev: Shared | undefined) =>
    !newest || Math.floor(time / 1000) * 1000 > Date.parse(newest.info.at) || (prev?.shared === newest.rel && time > prev.time);
  /** Valid shared PDF files for this draft, newest by name first. Unreadable names are ignored. */
  async function listShared(ctx: FileContext, id: NoteId): Promise<SharedEntry[]> {
    let dir: string;
    try { dir = sharedDir(id); } catch { return []; }
    const names = await fs.readdir(await safePath(ctx.root, dir)).catch(() => []);
    const own = ownId(id);
    const found: SharedEntry[] = [];
    for (const name of names) {
      const rel = dir + '/' + name;
      const info = sharedPdf(rel);
      if (info && info.draft === own) found.push({ rel, info });
    }
    return found.sort((a, b) => a.rel < b.rel ? 1 : a.rel > b.rel ? -1 : 0);
  }
  async function isWholeShared(ctx: FileContext, entry: SharedEntry): Promise<boolean> {
    try {
      const full = await safePath(ctx.root, entry.rel);
      const stat = await fs.lstat(full);
      if (!stat.isFile() || stat.size > PDF_LIMIT) return false;
      const cached = wholeCache.get(full);
      if (cached && cached.time === stat.mtimeMs && cached.size === stat.size) return cached.whole;
      const version = await readVersion(ctx.root, entry.rel);
      if (!version) return false;
      const whole = version.startsWith(entry.info.hash);
      if (wholeCache.size > 2048) wholeCache.clear();
      wholeCache.set(full, { time: stat.mtimeMs, size: stat.size, whole });
      return whole;
    } catch { return false; }
  }
  async function latestWholeShared(ctx: FileContext, id: NoteId): Promise<SharedEntry | null> {
    for (const entry of await listShared(ctx, id)) {
      if (await isWholeShared(ctx, entry)) return entry;
    }
    return null;
  }
  async function withPdfOnly(ctx: FileContext, d: DraftNote, links?: Record<NoteId, Link>): Promise<DraftNote> {
    const folder = links ? links[ownId(d.id)]?.folder : (await linkOf(ctx, d.id))?.folder;
    if (folder && await isFolder(folder)) return d;
    // Also one that is not all here yet: the page says so. No file is read for a list.
    return (await listShared(ctx, d.id)).length ? { ...d, pdfOnly: true } : d;
  }
  /** `built`: the PDF was just made here, so it is the newest whatever the clocks say. */
  async function shareDraft(ctx: FileContext, id: NoteId, givenLink?: Link, givenDevice?: string, fromSync = false, built = false): Promise<void> {
    const own = ownId(id);
    const link = givenLink ?? await linkOf(ctx, id);
    const folder = link?.folder && await isFolder(link.folder) ? link.folder : null;
    if (!folder) return;
    let dir: string;
    try { dir = sharedDir(id); } catch { return; }
    const key = ctx.deskId + '\0' + own;
    let walk = walkCache.get(key);
    // Walking a large folder on every sync is slow: look first whether the PDF of last time is still there.
    if (!link!.pdf && (!walk || walk.link !== JSON.stringify(link) || Date.now() - walk.at > WALK_AGAIN
      || (walk.pdf && !await fs.lstat(walk.pdf).catch(() => null)))) {
      const listed = await listProject(folder, { stat: false }).catch(() => null);
      walk = { link: JSON.stringify(link), main: listed ? await mainOf(folder, link!, listed.files) : null, at: Date.now(), pdf: null };
      if (walkCache.size > 2048) walkCache.clear();
      if (listed) walkCache.set(key, walk);
    }
    const pdf = await currentPdf(ctx, id, folder, link, link!.pdf ? null : walk!.main);
    if (walk) walk.pdf = pdf ? path.join(pdf.root, pdf.rel) : null;
    if (!pdf) return;

    const full = await safePath(pdf.root, pdf.rel);
    const before = await fs.lstat(full).catch(() => null);
    if (!before?.isFile()) return;

    const existing = await listShared(ctx, id);
    const newest = await latestWholeShared(ctx, id);
    const prev = shareCache.get(key);

    // Tidy older shared PDFs left behind if an earlier run stopped between writing the new one and dropping them.
    const tidy = async () => {
      if (existing.length <= 1 || !newest || newest.rel !== existing[0]!.rel) return;
      await withLock(ctx.deskId, async () => {
        const now = await listShared(ctx, id);
        if (now.length <= 1 || !await isWholeShared(ctx, now[0]!)) return;
        const plain: FileContext = { root: ctx.root, deskId: ctx.deskId };
        for (const old of now.slice(1)) await dropGenerated(plain, old.rel).catch(() => undefined);
      });
    };
    const remember = (shared?: string, newestRel: string | null = newest?.rel ?? null) => {
      if (shareCache.size > 2048) shareCache.clear();
      shareCache.set(key, { full, time: before.mtimeMs, size: before.size, newest: newestRel, shared });
    };

    if (before.size > KEPT_LIMIT) {
      remember(prev?.shared);
      await tidy();
      return;
    }
    const made = built && pdf.made;
    if (!made && existing.length <= 1 && prev && prev.full === full && prev.time === before.mtimeMs && prev.size === before.size && prev.newest === (newest?.rel ?? null)) {
      return;
    }

    const newestAt = newest ? Date.parse(newest.info.at) : -Infinity;
    const pdfSec = Math.floor(before.mtimeMs / 1000) * 1000;
    if (!made && !goesOut(newest, before.mtimeMs, prev)) {
      remember(prev?.shared);
      await tidy();
      return;
    }

    // Known not to be a PDF: not read again until its time or size changes.
    const data = hashSeen(full, before) === false ? false : await readOwn(pdf, full, before);
    if (!data) {
      if (data === false) await tidy();
      return;
    }

    const hash12 = data.version.slice(0, 12);
    if (newest && newest.info.hash === hash12) {
      remember(prev?.shared);
      await tidy();
      return;
    }

    const at = newest && pdfSec <= newestAt ? new Date(newestAt + 1000) : new Date(before.mtimeMs);
    const device = givenDevice ?? (await readSettings()).deviceName;
    const rel = sharedPdfPath(own, at, device, data.version);
    validateRelative(rel);

    let wrote = false;
    await withLock(ctx.deskId, async () => {
      const active = await context();
      if (!active || active.deskId !== ctx.deskId || active.root !== ctx.root) return;
      if (!(await indexWorkspace(ctx)).notes.some(n => n.kind === 'draft' && ownId(n.id) === own)) return;
      const now = await listShared(ctx, id);
      const currentNewest = await latestWholeShared(ctx, id);
      const nowAt = currentNewest ? Date.parse(currentNewest.info.at) : -Infinity;
      const nowSec = Math.floor(at.getTime() / 1000) * 1000;
      if (currentNewest && (nowSec <= nowAt || currentNewest.info.hash === hash12)) return;
      const allNames = (await fs.readdir(await safePath(ctx.root, dir)).catch(() => [])).map(name => dir + '/' + name);
      checkNames([...allNames, rel]);
      const plain: FileContext = { root: ctx.root, deskId: ctx.deskId };
      const saved = await replaceFile(plain, rel, data.bytes, null);
      if (!saved.ok) return;
      wrote = true;
      for (const old of now) {
        if (old.rel < rel) await dropGenerated(plain, old.rel).catch(() => undefined);
      }
    });
    if (wrote) {
      remember(rel, rel);
      notify();
      if (!fromSync) deps.onShared?.();
    }
  }
  async function shareAll(): Promise<void> {
    const ctx = await context();
    if (!ctx) return;
    const [links, { deviceName }, idx] = await Promise.all([readLinks(ctx.deskId), readSettings(), indexWorkspace(ctx)]);
    const seen = new Set<string>();
    for (const n of idx.notes) {
      if (n.kind !== 'draft') continue;
      const own = ownId(n.id);
      if (seen.has(own) || !links[own]) continue;
      seen.add(own);
      await shareDraft(ctx, n.id, links[own], deviceName, true).catch(() => undefined);
    }
  }
  /**
   * Remove the shared PDFs of drafts that are gone: a sync or a crash can leave them behind. Gives whether any went.
   * Only right after a sync that left nothing: before it, a draft that is not here may still be on its way.
   */
  async function dropOrphans(ctx: FileContext): Promise<boolean> {
    const dirs = await fs.readdir(await safePath(ctx.root, 'Drafts/pdf')).catch(() => []);
    const orphans = ({ notes, broken }: WorkspaceIndex) => {
      // A draft that cannot be read now is not gone.
      if (broken.some(b => b.path.startsWith('Drafts/'))) return [];
      const there = new Set(notes.filter(n => n.kind === 'draft').map(n => ownId(n.id)));
      return dirs.filter(dir => !there.has(dir));
    };
    if (!dirs.length || !orphans(await indexWorkspace(ctx)).length) return false;
    return withLock(ctx.deskId, async () => {
      let dropped = false;
      for (const id of orphans(await indexWorkspace(ctx))) dropped = await dropShared(ctx, id) || dropped;
      return dropped;
    });
  }
  /** What other devices have, next to the PDF shown here. Says what `shareDraft` will do. */
  async function sharedState(ctx: FileContext, id: NoteId, pdf: { root: string; rel: string; size: number } | null, newest: SharedEntry | null): Promise<NonNullable<DraftPage['shared']>> {
    const theirs = { at: newest?.info.at ?? null, ...(newest && { from: newest.info.device }), tooBig: !!pdf && pdf.size > KEPT_LIMIT };
    const full = pdf && !theirs.tooBig ? await safePath(pdf.root, pdf.rel).catch(() => null) : null;
    const stat = full ? await fs.lstat(full).catch(() => null) : null;
    if (!pdf || !full || !stat) return { ...theirs, state: newest ? 'other' : 'waiting' };
    let hash = hashSeen(full, stat);
    if (hash === undefined) {
      const data = await readOwn(pdf, full, stat).catch(() => null);
      if (data !== null) hash = data && data.version.slice(0, 12);
    }
    if (hash === false) return { ...theirs, notWhole: true, state: 'other' };
    if (newest && hash === newest.info.hash) return { ...theirs, state: 'same' };
    return { ...theirs, state: goesOut(newest, stat.mtimeMs, shareCache.get(ctx.deskId + '\0' + ownId(id))) ? 'waiting' : 'other' };
  }
  async function dropShared(ctx: FileContext, id: NoteId): Promise<boolean> {
    shareCache.delete(ctx.deskId + '\0' + ownId(id));
    const entries = await listShared(ctx, id);
    if (!entries.length) return false;
    const plain: FileContext = { root: ctx.root, deskId: ctx.deskId };
    let dropped = false;
    for (const entry of entries) dropped = !!(await dropGenerated(plain, entry.rel).catch(() => null))?.ok || dropped;
    await fs.rmdir(await safePath(ctx.root, sharedDir(id))).catch(() => undefined);
    return dropped;
  }
  /** The SyncTeX data of a PDF, if it is not from an earlier run. The newer one, should there be two. */
  async function synctexOf({ root, rel }: { root: string; rel: string }) {
    const full = await safePath(root, rel);
    const pdf = await fs.lstat(full);
    const base = rel.replace(/\.pdf$/i, '');
    const found = await Promise.all(['.synctex.gz', '.synctex'].map(async end => {
      const stat = await safePath(root, base + end).then(name => fs.lstat(name)).catch(() => null);
      return stat?.isFile() && stat.size <= PDF_LIMIT ? { root, rel: base + end, time: stat.mtimeMs } : null;
    }));
    // ponytail: XeTeX writes the PDF some time after its data, so up to 2 minutes older is taken for the same run.
    return found.filter(f => f !== null).filter(f => f.time >= pdf.mtimeMs - 120_000).sort((a, b) => b.time - a.time)[0] ?? null;
  }
  async function lastBuild(ctx: FileContext, id: NoteId, link: Link | undefined): Promise<DraftBuild | null> {
    try { return JSON.parse(await fs.readFile(path.join(buildDir(ctx.deskId, link?.buildKey ?? ownId(id)), 'result.json'), 'utf8')) as DraftBuild; }
    catch { return null; }
  }
  async function manifest(ctx: FileContext, id: NoteId, name: string): Promise<KeptVersion | null> {
    if (name.includes('/')) return null;
    try {
      const data = await readBytes(ctx.root, versionsPath(id) + '/' + name + '/version.json');
      const value = data && JSON.parse(data.bytes.toString('utf8')) as KeptVersion;
      return value && Array.isArray(value.files) ? { ...value, name } : null;
    } catch { return null; }
  }
  async function versionNames(ctx: FileContext, id: NoteId): Promise<string[]> {
    return fs.readdir(await safePath(ctx.root, versionsPath(id))).catch(() => []);
  }
  async function versions(ctx: FileContext, id: NoteId): Promise<KeptVersion[]> {
    const all = await Promise.all((await versionNames(ctx, id).catch(() => [])).map(name => manifest(ctx, id, name)));
    return all.filter(v => v !== null).sort((a, b) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name));
  }
  const keptBytes = async (ctx: FileContext, id: NoteId, name: string, file: string) =>
    (await readBytes(ctx.root, versionsPath(id) + '/' + name + '/' + file))?.bytes ?? null;

  const desk: DraftDesk = {
    async listDrafts() {
      const ctx = await context();
      if (!ctx) return [];
      const [idx, links] = await Promise.all([deps.index(), readLinks(ctx.deskId)]);
      const list = await Promise.all(idx.notes.filter(n => n.kind === 'draft').map(n => withPdfOnly(ctx, draftNote(n), links)));
      return list.sort((a, b) => a.title.localeCompare(b.title));
    },
    async addDraft({ title }) {
      return mutate(async ctx => {
        const r = await deps.add(ctx, 'Drafts', title, { kind: 'paper', status: 'writing', venue: '', due: null, work: '' }, '## Notes\n\n## Edits\n');
        return r.ok ? ok(draftNote(deps.visible(ctx, r.value))) : r;
      });
    },
    async updateDraft(id, { title, body, version, expected, deskId, ...props }) {
      if (props.work) props.work = ownId(props.work);
      if (!body) {
        const r = await deps.update(id, 'draft', props, draftNote, undefined, title, { version, expected, deskId });
        const ctx = r.ok ? await context() : null;
        return r.ok && ctx ? ok(await withPdfOnly(ctx, r.value)) : r;
      }
      return mutate(async (ctx, idx) => {
        const n = note(idx, id);
        if (!n) return gone();
        if (!deps.matches(ctx, n, body.version)) return fail('changed', 'The note changed. Reload and try again.');
        const r = await deps.write(ctx, n.path, setBody(n, setDraftNotes(n.body, body.text)), n);
        return r.ok ? ok(await withPdfOnly(ctx, draftNote(deps.visible(ctx, r.value)))) : r;
      }, body.deskId);
    },
    async getDraft(id) {
      const found = await open(id);
      if (!found) return null;
      const { ctx, n, link } = found;
      const folder = link && await folderOf(ctx, id);
      const listed = folder ? await listProject(folder).catch(() => null) : null;
      const main = folder && listed ? await mainOf(folder, link, listed.files) : null;
      const sharedEntry = await latestWholeShared(ctx, id);
      if (listed) {
        const pdf = await currentPdf(ctx, id, folder ?? null, link, main);
        // A sync goes by the same main file as the page.
        walkCache.set(ctx.deskId + '\0' + ownId(id), { link: JSON.stringify(link), main, at: Date.now(), pdf: pdf && path.join(pdf.root, pdf.rel) });
        return {
          draft: draftNote(n), edits: tasksIn(n), folder: link?.folder ?? null, found: true, files: listed.files, moreFiles: !!listed.more,
          main, engine: link?.engine ?? 'pdflatex', pdfFile: link?.pdf ?? null, pdf: pdf && { version: pdf.version, at: pdf.at, made: pdf.made },
          shared: await sharedState(ctx, id, pdf, sharedEntry),
          build: await lastBuild(ctx, id, link), building: building.has(ownId(id)), boxed: !!await sandbox(), versions: await versions(ctx, id),
        };
      }
      return {
        draft: draftNote(n, !!(await listShared(ctx, id)).length), edits: tasksIn(n), folder: link?.folder ?? null, found: false, files: [], moreFiles: false,
        main: null, engine: link?.engine ?? 'pdflatex', pdfFile: link?.pdf ?? null,
        pdf: sharedEntry && { version: sharedEntry.info.hash, at: sharedEntry.info.at, made: false, from: sharedEntry.info.device },
        build: await lastBuild(ctx, id, link), building: building.has(ownId(id)), boxed: !!await sandbox(), versions: await versions(ctx, id),
      };
    },
    async linkDraftFolder(id, chosen) {
      if (who === 'agent' && !path.isAbsolute(chosen)) return fail('invalid', 'Give the full path to the draft folder.');
      return mutate(async (ctx, idx) => {
        if (!note(idx, id)) return gone();
        const real = (file: string) => realpath(file).catch(() => who === 'agent' ? null : path.resolve(file));
        const folder = await real(chosen);
        if (!folder || !await isFolder(folder)) return fail('notFound', 'That folder is not there.');
        const home = await real(homedir());
        if (!home || (who === 'agent' && (!inside(folder, home) || hiddenPath(path.relative(home, folder).split(path.sep).join('/'))))) {
          return fail('invalid', 'Choose a visible folder inside your home folder.');
        }
        if (folder === path.parse(folder).root || inside(home, folder)) return fail('invalid', 'Choose the folder of this one paper, not your whole home folder.');
        const storage = (await readSettings()).storage;
        for (const own of [ctx.root, stateDir(), ...(storage?.kind === 'folder' ? [storage.path] : [])]) {
          const other = await realpath(own).catch(() => path.resolve(own));
          if (inside(folder, other) || inside(other, folder)) return fail('invalid', 'Choose a folder outside your desk, its storage and the app’s own files.');
        }
        const links = await readLinks(ctx.deskId);
        const own = ownId(id);
        const previous = links[own];
        if (previous?.folder !== folder) {
          const buildKey = previous && hashBytes(Buffer.from(JSON.stringify([own, folder])));
          links[own] = { folder, engine: previous?.engine, buildKey };
        }
        await writeLinks(ctx.deskId, links);
        return ok(null);
      });
    },
    async setDraftFiles(id, { main, pdf, engine }) {
      return mutate(async ctx => {
        const links = await readLinks(ctx.deskId), link = links[ownId(id)];
        const folder = await folderOf(ctx, id);
        if (!link || !folder) return noFolder();
        const files = main || pdf ? (await listProject(folder)).files : [];
        const listed = (file: string, type: RegExp) => type.test(file) && files.some(f => f.file === file);
        if (main && !listed(main, /\.(tex|ltx)$/i) || pdf && !listed(pdf, /\.pdf$/i)) return fail('notFound', 'That file is not in the folder.');
        links[ownId(id)] = { ...link, ...(main && { main }), ...(pdf !== undefined && { pdf }), ...(engine && { engine }) };
        await writeLinks(ctx.deskId, links);
        return ok(null);
      });
    },
    async listDraftFiles() {
      const ctx = await context();
      if (!ctx) return [];
      const seen = new Set<string>();
      const drafts = (await deps.index()).notes.filter(n => n.kind === 'draft' && !seen.has(ownId(n.id)) && !!seen.add(ownId(n.id)));
      return (await Promise.all(drafts.map(async ({ id, title }) => {
        const folder = await folderOf(ctx, id);
        const listed = folder ? await listProject(folder, { stat: false }).catch(() => null) : null;
        return { id, title, files: listed?.files.map(f => f.file) ?? [] };
      }))).filter(draft => draft.files.length);
    },
    async readDraftFile(id, file, kept) {
      const found = await open(id);
      if (!found) return gone();
      const { ctx } = found;
      try {
        if (kept !== null) {
          const version = await manifest(ctx, id, kept);
          const bytes = version?.files.includes(file) ? await keptBytes(ctx, id, kept, file) : null;
          return bytes ? ok({ file, text: bytes.toString('utf8'), version: '' }) : fail('notFound', 'That file is not in this version.');
        }
        const folder = await folderOf(ctx, id);
        if (!folder) return noFolder();
        const { text, version, utf8 } = await readProjectText(folder, file);
        const fixed = !editable(file) ? ONLY_TEXT : !utf8 ? NOT_UTF8 : undefined;
        return ok({ file, text, version: fileVersion(ctx, id, folder, file, version), ...(fixed && { fixed }) });
      } catch (error) { return fail(error instanceof Unreadable ? 'invalid' : 'storage', error instanceof Error ? error.message : 'Could not read the file.'); }
    },
    async editDraftFile(id, { file, oldText, newText, version }) {
      return mutate(async (ctx, idx) => {
        const n = note(idx, id);
        if (!n) return gone();
        const folder = await folderOf(ctx, id);
        if (!folder) return noFolder();
        if (!editable(file)) return fail('notAllowed', ONLY_TEXT);
        const current = await readProjectText(folder, file);
        if (fileVersion(ctx, id, folder, file, current.version) !== version) return fail('changed', 'The file changed. Read it again.');
        if (!current.utf8) return fail('invalid', NOT_UTF8);
        // Text sent with plain line ends also matches a file with Windows ones.
        const windows = !current.text.includes(oldText) && current.text.includes('\r\n');
        const [before, after] = [oldText, newText].map(t => windows ? t.replace(/\r?\n/g, '\r\n') : t) as [string, string];
        const at = before ? current.text.indexOf(before) : current.text ? -1 : 0;
        if (at < 0) return fail('changed', 'That text is not in the file.');
        if (before && current.text.indexOf(before, at + 1) >= 0) return fail('invalid', 'That text occurs more than once. Include more of the lines around it.');
        const bytes = Buffer.from(current.text.slice(0, at) + after + current.text.slice(at + before.length));
        if (bytes.length > MAX_TEXT) return fail('invalid', 'This file would be too large to open again. Keep it within 1 MB.');
        const root: FileContext = { root: folder, deskId: ctx.deskId };
        const saved = await replaceLinked(root, file, bytes, current.version);
        if (!saved.ok) return saved;
        await deps.linkedActivity(ctx, n, folder, file, current.version, saved.value);
        return ok({ version: fileVersion(ctx, id, folder, file, saved.value) });
      });
    },
    async makeDraftPdf(id) {
      // Without the walls a file could read this computer; an agent may have written that file.
      if (who === 'agent' && !await sandbox()) return fail('notAllowed', 'This computer cannot wall LaTeX off, so only the user can make the PDF, in the app.');
      const found = await open(id);
      if (!found) return gone();
      const { ctx, link } = found;
      if (building.has(ownId(id))) return fail('busy', 'This PDF is already being made.');
      const controller = new AbortController();
      building.set(ownId(id), controller);
      try {
        const folder = link && await folderOf(ctx, id);
        if (!folder) return noFolder();
        const { files } = await listProject(folder);
        const main = await mainOf(folder, link, files);
        if (!main) return fail('notFound', 'No main .tex file: none has a \\documentclass line.');
        const prefix = path.posix.dirname(main) === '.' ? '' : path.posix.dirname(main) + '/';
        const subfolders = [...new Set(files.filter(f => f.file.startsWith(prefix)).map(f => path.posix.dirname(f.file.slice(prefix.length))).filter(d => d !== '.'))];
        const dir = buildDir(ctx.deskId, link?.buildKey ?? ownId(id));
        notify();
        // The app and an agent may build at once, so each has its own working folder.
        const build = await makePdf({ folder, desk: ctx.root, main, engine: link.engine ?? 'pdflatex', subfolders, dir: path.join(dir, who), pdf: path.join(dir, 'draft.pdf'), signal: controller.signal });
        await atomicWrite(path.join(dir, 'result.json'), Buffer.from(JSON.stringify(build)));
        if (build.ok) await shareDraft(ctx, id, link, undefined, false, true).catch(() => undefined);
        return ok(build);
      } catch (error) {
        return fail(error instanceof CannotBuild ? 'invalid' : 'storage', error instanceof Error ? error.message : 'Could not make the PDF.');
      } finally {
        building.delete(ownId(id));
        notify();
      }
    },
    async cancelDraftPdf(id) {
      building.get(ownId(id))?.abort();
      return ok(null);
    },
    async addDraftSources(id, entries, version) {
      return mutate(async (ctx, idx) => {
        const n = note(idx, id);
        if (!n) return gone();
        if (!deps.matches(ctx, n, version)) return fail('changed', 'The draft changed. Try again.');
        const captured = captureSources(n.body, entries);
        if (!captured.added) return ok(0);
        const saved = await deps.write(ctx, n.path, setBody(n, captured.body), n);
        return saved.ok ? ok(captured.added) : saved;
      }, deskIdForVersion(version) ?? undefined);
    },
    async keepDraftPdf(id, bytes) {
      if (who === 'agent') return userOnly();
      const found = await open(id);
      if (!found) return gone();
      if (bytes.byteLength > PDF_LIMIT) return fail('invalid', 'The PDF is larger than 100 MB.');
      const data = Buffer.from(bytes);
      if (!data.subarray(0, 1024).toString('latin1').includes('%PDF-')) return fail('invalid', 'Choose a PDF file.');
      const key = hashBytes(data);
      const root = path.join(draftsStateDir(found.ctx.deskId), 'pdf-copies');
      const rel = key + '.pdf';
      try {
        await fs.mkdir(root, { recursive: true });
        if (!await readBytes(root, rel)) await atomicWrite(await safePath(root, rel), data);
        return ok(key);
      } catch { return fail('storage', 'Could not keep a copy of this PDF.'); }
    },
    async getDraftPdf(id, kept, file, copy) {
      const found = await open(id);
      if (!found) return null;
      const { ctx, link } = found;
      try {
        if (copy !== undefined) return pdfCopy.safeParse(copy).success ? (await readBytes(path.join(draftsStateDir(ctx.deskId), 'pdf-copies'), copy + '.pdf'))?.bytes ?? null : null;
        if (kept !== null) return (await manifest(ctx, id, kept))?.hasPdf ? keptBytes(ctx, id, kept, 'draft.pdf') : null;
        const folder = link ? await folderOf(ctx, id) : null;
        // A folder that cannot be read counts as not there, as on the page.
        const listed = folder && file === null ? await listProject(folder).catch(() => null) : null;
        if (!listed && file === null) {
          for (const entry of await listShared(ctx, id)) {
            const full = await safePath(ctx.root, entry.rel).catch(() => null);
            const stat = full ? await fs.lstat(full).catch(() => null) : null;
            if (!stat?.isFile() || stat.size > PDF_LIMIT) continue;
            const data = await readBytes(ctx.root, entry.rel).catch(() => null);
            if (data && data.version.startsWith(entry.info.hash)) return data.bytes;
          }
          return null;
        }
        let from: { root: string; rel: string } | null = null;
        if (file !== null) from = folder && /\.pdf$/i.test(file) && !hiddenPath(file) ? { root: folder, rel: file } : null;
        else {
          const main = folder && link && listed ? await mainOf(folder, link, listed.files) : null;
          from = await currentPdf(ctx, id, folder, link, main);
        }
        if (!from || (await fs.lstat(await safePath(from.root, from.rel))).size > PDF_LIMIT) return null;
        return (await readBytes(from.root, from.rel))?.bytes ?? null;
      } catch { return null; }
    },
    async findDraftLine(id, file, page, x, y, displayed) {
      if (who === 'agent') return userOnly();
      const found = await open(id);
      if (!found) return gone();
      const { ctx, link } = found;
      try {
        const folder = link ? await folderOf(ctx, id) : null;
        if (!folder) return noFolder();
        const { files } = await listProject(folder);
        const main = await mainOf(folder, link!, files);
        const pdf = file === null ? await currentPdf(ctx, id, folder, link, main)
          : /\.pdf$/i.test(file) && !hiddenPath(file) ? { root: folder, rel: file, made: false } : null;
        const beside = pdf && await synctexOf(pdf);
        const data = beside && (await readBytes(beside.root, beside.rel))?.bytes;
        if (!pdf || !beside || !data) return fail('notFound', file === null && !link?.pdf ? 'This PDF does not know its LaTeX yet. Make the PDF once more, then try again.'
          : 'There is no up-to-date SyncTeX file next to this PDF, so its LaTeX cannot be found.');
        // Read the data first. A build removes the old data before replacing the PDF.
        if (displayed && (await readBytes(pdf.root, pdf.rel))?.version !== displayed) {
          return fail('changed', 'The PDF changed. Try again on the new page.');
        }
        const answers = await askSynctex({ data, packed: beside.rel.endsWith('.gz'), desk: ctx.root, dir: buildDir(ctx.deskId, link?.buildKey ?? ownId(id)), page, x, y });

        const root = await realpath(folder);
        // A PDF from elsewhere may name its files from where it, or its main file, is.
        const bases = [folder, ...[pdf.made ? null : pdf.rel, main].filter(f => f !== null).map(f => path.dirname(path.join(folder, f)))].reverse();
        const same = (a: string, b: string) => process.platform === 'linux' ? a === b : a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
        for (const answer of answers) {
          for (const base of bases) {
            const real = await realpath(path.resolve(base, answer.file)).catch(() => null);
            const rel = real && path.relative(root, real).split(path.sep).join('/');
            const listed = rel && files.find(f => f.text && same(f.file, rel));
            if (!listed) continue;
            const lines = splitLines((await readProjectText(folder, listed.file)).text).length;
            return ok({ file: listed.file, line: Math.min(answer.line, lines) });
          }
        }
        const made = answers.map(answer => answer.file.split(/[\\/]/).at(-1)!).find(generated);
        if (made) return fail('notFound', /\.bbl$/i.test(made) ? 'LaTeX makes this part from your bibliography. Change it in the .bib file.' : `LaTeX makes this part by itself (${made}), so there is no line to show.`);
        return fail('notFound', answers.length ? 'This part does not come from a file in the folder of this draft.' : 'No LaTeX was found for this place. Try a word near it.');
      } catch (error) { return fail(error instanceof CannotBuild ? 'invalid' : 'storage', error instanceof Error ? error.message : 'Could not find the LaTeX.'); }
    },
    async keepDraftVersion(id, label) {
      const page = await desk.getDraft(id);
      if (!page) return gone();
      const found = await open(id);
      if (!found || !page.found) return noFolder();
      const { ctx } = found;
      if (page.moreFiles) return fail('invalid', `The folder has more than ${MAX_FILES} files, so a version would not be complete.`);
      const files = page.files.filter(f => KEPT.test(f.file));
      if (!files.length) return fail('notFound', 'There are no LaTeX files to keep.');
      for (const { file } of files) {
        try { validateRelative(file); }
        catch { return fail('invalid', `Rename “${file}” first: other computers cannot have a file with that name.`); }
      }
      try { checkNames(files.map(f => f.file)); }
      catch (error) { return fail('invalid', (error as Error).message + '. Rename one first.'); }
      const tooBig = (bytes: number) => fail('invalid', `This version would be ${Math.ceil(bytes / 1024 / 1024)} MB. A kept version can be at most 50 MB.`);
      const size = files.reduce((sum, f) => sum + f.size, 0);
      if (size > KEPT_LIMIT) return tooBig(size);
      const pdf = await desk.getDraftPdf(id, null, null);
      if (size + (pdf?.length ?? 0) > KEPT_LIMIT) return tooBig(size + (pdf?.length ?? 0));
      return mutate(async (ctx2) => {
        if (ctx2.deskId !== ctx.deskId) return fail('changed', 'Another desk is open now.');
        const folder = await folderOf(ctx2, id);
        if (!folder) return noFolder();
        const contents: [string, Buffer][] = [];
        for (const { file } of files) {
          const data = await readBytes(folder, file);
          if (data) contents.push([file, data.bytes]);
        }
        if (pdf) contents.push(['draft.pdf', Buffer.from(pdf)]);
        const total = contents.reduce((sum, [, bytes]) => sum + bytes.length, 0);
        if (total > KEPT_LIMIT) return tooBig(total);

        const at = new Date();
        const two = (value: number) => String(value).padStart(2, '0');
        const clean = label.replace(/[<>:"/\\|?*()\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).replace(/[. ]+$/, '') || 'Version';
        const base = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())} ${clean}`.normalize('NFC');
        const taken = new Set((await versionNames(ctx2, id)).map(name => name.normalize('NFC').toLowerCase()));
        let name = base;
        for (let i = 2; taken.has(name.toLowerCase()); i++) name = base + ' ' + i;
        const version: KeptVersion = { name, label: label.trim() || 'Version', at: at.toISOString(), files: contents.map(([file]) => file).filter(file => KEPT.test(file)), hasPdf: !!pdf };
        // The list is written last: a half-made version is not shown.
        contents.push(['version.json', Buffer.from(JSON.stringify(version, null, 2))]);
        for (const [file, bytes] of contents) {
          const result = await replaceFile(ctx2, versionsPath(id) + '/' + name + '/' + file, bytes, null);
          if (!result.ok) return result;
        }
        return ok(version);
      }, ctx.deskId);
    },
    async removeDraftVersion(id, name, forGood) {
      if (who === 'agent') return userOnly();
      return mutate<{ removed: boolean }>(async ctx => {
        if (!await manifest(ctx, id, name)) return fail('notFound', 'That version is no longer there.');
        const folder = versionsPath(id) + '/' + name + '/';
        const files = (await listFolder(ctx.root)).filter(rel => rel.startsWith(folder));
        const sizes = await Promise.all(files.map(async rel => (await fs.lstat(await safePath(ctx.root, rel))).size));
        const fits = sizes.reduce((sum, size) => sum + size, 0) <= await historyRoom(ctx);
        if (!fits && !forGood) return ok({ removed: false });
        // The list goes last: until then the version is shown, and can be removed again.
        const list = folder + 'version.json';
        for (const rel of [...files.filter(f => f !== list), list]) {
          if (!fits) { await fs.rm(await safePath(ctx.root, rel)); continue; }
          const data = await readBytes(ctx.root, rel);
          const result = data && await removeFile(ctx, rel, data.version);
          if (result && !result.ok) return result;
        }
        return ok({ removed: true });
      });
    },
    async compareDraftVersions(id, from, to) {
      if (who === 'agent') return userOnly();
      const found = await open(id);
      if (!found) return gone();
      const { ctx } = found;
      const [a, b] = await Promise.all([manifest(ctx, id, from), manifest(ctx, id, to)]);
      if (!a || !b) return fail('notFound', 'That version is no longer there.');
      const diffs: FileDiff[] = [];
      try {
        for (const file of [...new Set([...a.files, ...b.files])].sort()) {
          const [before, after] = await Promise.all([a.files.includes(file) ? keptBytes(ctx, id, from, file) : null, b.files.includes(file) ? keptBytes(ctx, id, to, file) : null]);
          if (before && after && before.equals(after)) continue;
          const split = (bytes: Buffer | null) => bytes?.length ? bytes.toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/) : [];
          const lines = diffLines(split(before), split(after)) ?? [{ kind: 'gap' as const, text: '' }];
          diffs.push({ file, change: !before ? 'added' : !after ? 'removed' : 'changed', lines: hunks(lines).slice(0, 2000) });
        }
      } catch (error) { return fail('storage', (error as Error).message); }
      return ok(diffs);
    },
  };

  /** Watch the linked folders and what a build (also an agent's) leaves in the state folder. */
  function watch(listener: () => void): () => void {
    let stopped = false;
    let stops: (() => void)[] = [];
    let state: (() => void) | undefined;
    let latest = 0;
    const folders = async () => {
      const mine = ++latest;
      const ctx = await context();
      if (!ctx) return;
      const links = Object.values(await readLinks(ctx.deskId));
      const present = await Promise.all(links.map(async link => await isFolder(link.folder) ? link.folder : null));
      if (stopped || mine !== latest) return;
      stops.forEach(stop => stop());
      stops = [...new Set(present)].flatMap(root => {
        if (!root) return [];
        try { return [watchWorkspace({ root }, listener, name => !hiddenPath(name.split(path.sep).join('/')))]; }
        catch { return []; }
      });
    };
    void (async () => {
      const ctx = await context();
      if (!ctx || stopped) return;
      const dir = draftsStateDir(ctx.deskId);
      await withLock(ctx.deskId, () => fs.mkdir(dir, { recursive: true }));
      if (stopped) return;
      state = watchWorkspace({ root: dir }, () => { void folders(); listener(); }, name => /(links\.json|result\.json|draft\.pdf)$/.test(name));
      await folders();
    })().catch(() => undefined);
    return () => { stopped = true; state?.(); stops.forEach(stop => stop()); };
  }

  return { desk, folderOf, watch, shareAll, dropOrphans, dropShared };
}
