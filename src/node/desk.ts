import { mediaInNote } from '../core/media';
import { clearUploads } from './media';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { appendFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { appendPaperSection, appendSection, createNote, fileTitle, lines, newline, originalPath, ownId, paperSection, paperSectionText, parseNote, setBody, setProperty, unsetProperty } from '../core/notes';
import type { ParsedNote, Properties } from '../core/notes';
import { changeLine, changeTask, tasksIn, removeLine } from '../core/tasks';
import { cleanLink, linksIn, linksTo, parseLink, withLinks, writeLink } from '../core/links';
import { mergePapers, parseZoteroKey, zoteroKey, zoteroLink } from '../core/papers';
import { searchNotes } from '../core/search';
import { similarPairs } from '../core/graph';
import { calendarEntries, calendarRange, validDay, validRule, validTime } from '../core/calendar';
import { localIso, reminderSettings, remindersFrom, shiftLocalDay } from '../core/reminders';
import { calendarIdOf, parseCalendarFile, type CalendarFile } from '../core/calendarFile';
import { repeatDates } from '../core/repeat';
import { icsText } from '../core/icsText';
import { deskGraph } from '../core/deskGraph';
import { annotationLink } from '../core/highlights';
import { deskIdForVersion, LOOSE_TASKS_ID } from '../shared/app';
import type { Summary, SummaryKind, PaperNotesSource, Activity, AiLogEntry, BodyEdit, Desk, ImportedNote, LineRef, TaskLink, Meeting, Note, NotesImport, OldVersion, PaperCard, PaperPage, PaperRef, ProblemCode, PropertyEdit, ReferenceToExplore, Result, Task, Thought, WorkItem, WorkspaceSettings } from '../shared/types';
import { atomicWrite, deskStateDir, hashBytes, historyEntries, isMissing, readBytes, readHistory, removeFile, replaceFile, safePath, withLock, safeName as name } from './files';
import type { FileContext, HistoryEntry } from './files';
import { mcpSetup } from '../agent/setup';
import { addEditLine, editEntry } from '../core/drafts';
import { draftNote, draftService, replaceLinked } from './drafts';
import { calendarService } from './calendars';
import type { LinkLimits } from './calendarLink';
import type { TokenStorage } from './tokenStorage';
import * as place from './place';
import { phoneRevision, indexWorkspace, newWorkspace, openWorkspace, watchWorkspace } from './workspace';
import type { WorkspaceIndex } from './workspace';
import { readSettings, saveSettings } from './settings';
import { currentLegend, readLegend, writeLegend } from './legend';
import { downloadDesk, SyncService } from './sync';
import type { OneDriveAccount } from './auth';
import type { GoogleDriveAuth } from './googledriveAuth';
import { FolderRemote, type Remote } from './remotes/folder';
import * as extras from './extras';
import * as fulltext from './fulltext';
import { ComputerBox, type PhoneBox } from './box';
import { bringCopy, countRestore, previewCopy, saveCopy } from './copies';
import * as zotero from './zotero';
import * as vaultImport from './vaultImport';
import { UndoList, type Way, type Written } from './undo';
import type { ZoteroSnapshot } from './zotero';
import type { StorageTarget, SyncState, ZoteroReading, ZoteroStatus } from '../shared/types';

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (code: ProblemCode, message: string): Result<never> => ({ ok: false, problem: { code, message } });
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
const missing = () => fail('notFound', 'That note is no longer there.');
const changed = () => fail('changed', 'The note changed. Reload and try again.');
const unavailable = () => fail('unexpected', 'This feature is not ready yet.');
const day = (offset = 0) => {
  const d = new Date(); d.setDate(d.getDate() + offset);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};
const str = (n: ParsedNote, key: string): string => { const value = n.properties[key]; return typeof value === 'string' ? value : ''; };
const arr = (n: ParsedNote, key: string) => (n.properties[key] ?? []) as string[];
const nullable = (n: ParsedNote, key: string) => str(n, key) || null;
/** Two files that become one by themselves are not marked. */
const shownTwin = (n: ParsedNote) => n.settling ? undefined : n.twin;
const noteView = ({ id, twin, kind, title, path, body, version, properties }: ParsedNote): Note => ({
  id, twin, kind, title, path, body, version, ...(kind === 'summary' ? { paperId: String(properties['paper']) } : {}),
});
/** Every task of these notes. The same task in the second file of a note is not a second task. */
function tasksAcross(notes: ParsedNote[]): Task[] {
  const seconds = new Set(notes.filter(n => n.id !== ownId(n.id)).map(n => ownId(n.id)));
  const first = new Map(notes.filter(n => seconds.has(n.id)).map(n => [n.id, new Set(tasksIn(n).map(t => t.text))]));
  return notes.flatMap(n => n.id === ownId(n.id) ? tasksIn(n) : tasksIn(n).filter(t => !first.get(ownId(n.id))?.has(t.text)));
}
/** `all`: the desk's tasks, so that those elsewhere that belong to this work are counted too. */
const work = (n: ParsedNote, all: Task[] = []): WorkItem => {
  const tasks = tasksIn(n).concat(all.filter(t => ownId(t.ref.noteId) !== ownId(n.id) && linksTo(t.links, n.id)));
  const links = [...new Map(arr(n, 'links').map(parseLink).filter((l): l is TaskLink => l !== null).map(l => [writeLink(l), l])).values()];
  return { id: n.id, twin: n.twin, title: n.title, status: str(n, 'status') as WorkItem['status'], about: str(n, 'about'), area: str(n, 'area'), started: nullable(n, 'started'), finished: nullable(n, 'finished'), body: n.body, version: n.version, openTasks: tasks.filter(t => !t.done).length, doneTasks: tasks.filter(t => t.done).length, links };
};
const thought = (n: ParsedNote): Thought => ({ id: n.id, twin: n.twin, title: n.title, date: str(n, 'date'), body: n.body, version: n.version });
const meetingBody = '## Notes\n\n## Decided\n\n## To do\n';
function meeting(n: ParsedNote): Meeting {
  const m: Meeting = { ...thought(n), with: arr(n, 'with') };
  const { time, end, place, repeat, skip, series, occurrence, event, madeFrom } = n.properties;
  if (validTime(time)) {
    m.time = time;
    if (validTime(end)) m.end = end;
  }
  if (typeof place === 'string') m.place = place;
  if (typeof series === 'string' && series) m.series = ownId(series);
  if (validDay(occurrence)) m.occurrence = occurrence;
  if (!m.series && validRule(repeat)) m.repeat = repeat;
  if (Array.isArray(skip)) {
    const days = skip.filter(validDay);
    if (days.length) m.skip = days;
  }
  if (event === true) m.event = true;
  if (typeof madeFrom === 'string' && madeFrom) m.madeFrom = ownId(madeFrom);
  return m;
}

function meetingProblem(p: Properties, current?: Meeting) {
  const time = p['time'] === undefined ? current?.time : p['time'];
  const end = p['end'] === undefined ? current?.end : p['end'];
  if ((time && !validTime(time)) || (end && !validTime(end))) return fail('invalid', 'Use a time like 14:30.');
  if (end && !time) return fail('invalid', 'Choose a start time first.');
  if (p['repeat'] != null && p['repeat'] !== '' && !validRule(p['repeat'])) return fail('invalid', 'Choose how often to repeat.');
  if (p['repeat'] && current?.series) return fail('invalid', 'Change how often it repeats on the first meeting.');
  const date = p['date'] ?? current?.date;
  if (p['date'] !== undefined && !validDay(p['date'])) return fail('invalid', 'Choose a valid date.');
  const rule = p['repeat'] === undefined ? current?.repeat : p['repeat'];
  if ((p['date'] !== undefined || p['repeat'] !== undefined) && typeof date === 'string' && typeof rule === 'string'
    && rule.includes(';UNTIL=') && rule.slice(-8) < date.replaceAll('-', '')) {
    return fail('invalid', 'The end is before the first date.');
  }
  return null;
}

const meetingsIn = (notes: ParsedNote[]) => notes.filter(n => n.kind === 'meeting').map(meeting);
const isOccurrence = (m: Meeting, date: string) => m.repeat && validDay(m.date) && validDay(date)
  && repeatDates(m.repeat, m.date, date, date).includes(date);
const ai = (n: ParsedNote): AiLogEntry => ({ id: n.id, twin: n.twin, when: str(n, 'when'), done: str(n, 'done'), check: str(n, 'check'), project: str(n, 'project') });
const fold = (value: string) => value.normalize('NFC').toLowerCase();
/** Existing entry in the same folder matching `rel` regardless of capitals or Unicode form. */
async function matchInFolder(root: string, rel: string): Promise<string | null> {
  const slash = rel.lastIndexOf('/');
  const dir = slash < 0 ? '' : rel.slice(0, slash);
  const wanted = fold(slash < 0 ? rel : rel.slice(slash + 1));
  const folder = dir ? await safePath(root, dir) : root;
  const entries = await readdir(folder).catch(error => { if (isMissing(error)) return []; throw error; });
  const hit = entries.find(entry => fold(entry) === wanted);
  return hit ? (dir ? dir + '/' + hit : hit) : null;
}
const byNewest = <T>(items: T[], date: (item: T) => string) => items.sort((a,b) => date(b).localeCompare(date(a)));
/** A property as the one-line field on a screen shows it. */
const asShown = (value: unknown) => Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : '';
/** `linked`: `path` is inside a draft's folder outside the desk, not inside the desk. `also`: extra files removed with a paper. */
interface ActivityRecord extends Activity { before: string | null; after: string | null; renamedFrom?: string; linked?: { draft: string; root: string }; also?: { path: string; before: string }[] }
const isRemoval = (r: ActivityRecord) => r.after === null && !!r.before && !r.linked && !r.renamedFrom;
const removalFiles = (r: ActivityRecord) => [{ path: r.path, before: r.before! }, ...(r.also ?? [])];

export function createDesk({ who, oneDrive, googleDrive, phoneBox, onSyncChange, onLifecycle, trash, secrets, calendarWorker = '', calendarLimits }: {
  who: 'user' | 'agent';
  oneDrive?: OneDriveAccount;
  googleDrive?: GoogleDriveAuth;
  /** On a phone: the three files that were chosen, if any (box.ts). */
  phoneBox?: PhoneBox;
  onSyncChange?: (active: boolean) => void;
  /** Phone lifecycle hooks for automatic sync (resume, leave, network back). */
  onLifecycle?: (triggers: { resume(): Promise<void>; leave(): Promise<void>; online(): Promise<void> }) => void;
  /** Put a folder in the system's bin. */
  trash?: (folder: string) => Promise<void>;
  /** Encrypts the private links of calendars; without it they are kept as they are. */
  secrets?: TokenStorage;
  /** The built icsWorker.ts, which reads a calendar beside the app. The app gives it; agents never read one. */
  calendarWorker?: string;
  /** For tests. */
  calendarLimits?: LinkLimits;
}): Desk {
  const listeners = new Set<() => void>();
  // Keep the versions actually read by a screen so external edits can be compared property by property.
  const observed = new Map<string, ParsedNote>();
  const versionOf = (ctx: FileContext, n?: ParsedNote) => `desk:${ctx.deskId}:${n?.version ?? ''}:${encodeURIComponent(n?.path ?? '')}`;
  function visible(ctx: FileContext, n: ParsedNote): ParsedNote {
    const version = versionOf(ctx, n);
    observed.set(version, n);
    if (observed.size > 4096) observed.delete(observed.keys().next().value!);
    return { ...n, twin: shownTwin(n), version };
  }
  const matches = (ctx: FileContext, n: ParsedNote, version: string) => version === versionOf(ctx, n) || version === n.version;
  let watchedRoot: string | null = null;
  let stopWatch: (() => void) | undefined;
  let snapshot: ZoteroSnapshot | null = null;
  let zoteroGeneration = 0;
  let zoteroFolder: string | null = null;
  let zoteroProblem: ZoteroStatus['problem'] = null;
  let reading: { folder: string; result: Promise<Result<ZoteroStatus>> } | null = null;
  let lightRead: { folder: string; generation: number; result: Promise<Result<ZoteroReading>> } | null = null;
  // Imports go one at a time, each with its own fresh read of Zotero.
  let imports: Promise<unknown> = Promise.resolve();
  function inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const next = imports.then(fn);
    imports = next.catch(() => undefined);
    return next;
  }
  function invalidateZotero(folder: string | null) {
    if (folder !== zoteroFolder) {
      zoteroFolder = folder;
      snapshot = null;
      zoteroProblem = null;
      zoteroGeneration++;
    }
  }
  let sync: SyncService | undefined;
  let box: ComputerBox | null = null;
  let downloadAbort: AbortController | null = null;
  let downloadProgress: SyncState['progress'];
  const activeSyncs = new Set<SyncService>();
  let syncKey = '';
  const syncIdentity = (ctx: FileContext | null, settings: WorkspaceSettings) =>
    JSON.stringify([ctx, settings.storage, settings.deviceName, settings.syncMode]);
  async function syncService(settings?: WorkspaceSettings): Promise<SyncService> {
    settings ??= await readSettings();
    const ctx = settings.folder ? await openWorkspace(settings.folder) : null;
    await oneDrive?.accountName();
    await googleDrive?.accountName();
    const key = syncIdentity(ctx, settings);
    if (!sync || key !== syncKey) {
      const samePlace = syncKey.startsWith(JSON.stringify([ctx, settings.storage]).slice(0, -1) + ',');
      const lastSyncAt = samePlace ? sync?.lastSyncAt : null;
      sync?.stop();
      syncKey = key;
      box = ctx && !phoneBox ? new ComputerBox(ctx) : null;
      let lastProgress = -Infinity;
      const service = new SyncService(ctx && { ...ctx, why: 'sync' }, {
        beforeRun: ctx && !phoneBox ? () => drafts.shareAll() : undefined,
        afterRun: ctx && !phoneBox ? () => drafts.dropOrphans(ctx) : undefined,
        box: box ?? undefined,
        phoneFiles: phoneBox && (() => phoneBox.remote(ctx, settings.deviceName)),
        deviceName: settings.deviceName, manual: settings.syncMode === 'manual', target: settings.storage, lastSyncAt,
        onChange: state => {
          if (state.status === 'syncing') activeSyncs.add(service);
          else activeSyncs.delete(service);
          onSyncChange?.(activeSyncs.size > 0);
          // Each listener reloads its screen. Show progress at most four times a
          // second on the phone, and always send the final state immediately.
          if (phoneRevision && state.status === 'syncing') {
            const now = performance.now();
            if (now - lastProgress < 250) return;
            lastProgress = now;
          } else lastProgress = -Infinity;
          notify();
        },
        oneDrive: oneDrive ? target => oneDrive.remote(target.path) : undefined,
        googleDrive: googleDrive ? target => googleDrive.remote(target.path) : undefined,
      });
      sync = service;
      if (who === 'user' && settings.storage) sync.start();
    }
    return sync;
  }
  const notify = () => { for (const listener of listeners) listener(); };
  async function context(): Promise<FileContext | null> {
    const settings = await readSettings();
    if (!settings.folder) return null;
    return openWorkspace(settings.folder);
  }
  const calendars = calendarService({
    context, secrets, worker: calendarWorker, limits: calendarLimits,
    device: async () => (await readSettings()).deviceName,
    changed: wrote => { notify(); if (wrote) sync?.localChanged(); },
  });
  async function watchCurrent() {
    const ctx = await context();
    if (ctx?.root === watchedRoot && stopWatch) return;
    // Calendars are looked at only while the user has the app open.
    if (who === 'user' && ctx && listeners.size) calendars.start();
    else calendars.stop();
    stopWatch?.();
    watchedRoot = listeners.size ? ctx?.root ?? null : null;
    if (ctx) await clearUploads(ctx.root);
    const stopDesk = ctx && listeners.size ? watchWorkspace(ctx, () => { notify(); sync?.localChanged(); }) : undefined;
    // Changes in a linked LaTeX folder are not desk changes: nothing to sync.
    const stopDrafts = stopDesk && drafts.watch(notify);
    stopWatch = stopDesk && (() => { stopDesk(); stopDrafts?.(); });
  }
  async function index(): Promise<WorkspaceIndex> {
    const ctx = await context();
    if (!ctx) return { notes: [], broken: [] };
    const idx = await indexWorkspace(ctx);
    return { ...idx, notes: idx.notes.map(n => visible(ctx, n)) };
  }
  const steps = new UndoList();
  /** Saved while they are typed: their own field undoes them. */
  const TYPED = new Set(['about', 'area', 'venue', 'with', 'place']);
  /** `undoable`: done with a click, so the user can take it back. Typed words are not: their editor does that. */
  async function mutate<T>(fn: (ctx: FileContext, idx: WorkspaceIndex) => Promise<Result<T>>, deskId?: string, undoable = false): Promise<Result<T>> {
    try {
      const ctx = await context();
      if (!ctx) return fail('noDesk', 'Open a desk first.');
      if (deskId && ctx.deskId !== deskId) return changed();
      return await withLock(ctx.deskId, async () => {
        const active = await context();
        if (active?.deskId !== ctx.deskId || active.root !== ctx.root) return changed();
        owners = null;
        const wrote: Written[] = [];
        const kept: FileContext = undoable ? { ...ctx, wrote: (path, before, after) => { wrote.push({ path, before, after }); } } : ctx;
        const idx = await indexWorkspace(ctx);
        const result = await fn(who === 'agent' ? { ...ctx, why: 'agent' } : kept, idx);
        owners = null;
        if (result.ok) { steps.add(ctx.root, idx, wrote); notify(); sync?.localChanged(); }
        return result;
      });
    } catch (error) { return fail('storage', error instanceof Error ? error.message : 'Could not save.'); }
  }
  const turn = (way: Way, id: string | null) => mutate((ctx, idx) => steps.turn(ctx, idx, way, id, async path => !await existsCaseInsensitive(ctx, path)));
  /** Undo and redo go one after the other, in the order asked: the lock does not keep it. */
  let turning: Promise<unknown> = Promise.resolve();
  const activityFile = (ctx: FileContext) => join(deskStateDir(ctx.deskId), 'activity.jsonl');
  async function activity(ctx: FileContext, path: string, id: string | null, before: string | null, after: string | null, renamedFrom?: string, extra?: Partial<Pick<ActivityRecord, 'summary' | 'linked' | 'also'>>): Promise<string | null> {
    if (who !== 'agent') return null;
    const record: ActivityRecord = { id: randomUUID(), at: new Date().toISOString(), summary: 'Changed ' + path, path, noteId: id, before, after, undone: false, canUndo: true, renamedFrom, ...extra };
    await mkdir(deskStateDir(ctx.deskId), { recursive: true });
    // The leading newline ends any line a crash cut off.
    await appendFile(activityFile(ctx), '\n' + JSON.stringify(record) + '\n');
    return record.id;
  }
  async function planRemovalUndo(ctx: FileContext, idx: WorkspaceIndex, r: ActivityRecord): Promise<Result<{ path: string; bytes: Buffer }[]>> {
    if (r.noteId && idx.notes.some(n => ownId(n.id) === ownId(r.noteId!) && n.path !== r.path)) return changed();
    const toWrite: { path: string; bytes: Buffer }[] = [];
    for (const f of removalFiles(r)) {
      const matched = await matchInFolder(ctx.root, f.path).catch(() => undefined);
      if (matched === undefined || (matched && matched !== f.path)) return changed();
      const current = await readBytes(ctx.root, f.path).catch(() => undefined);
      if (current === undefined) return changed();
      if (current) {
        if (current.version !== f.before) return changed();
        continue;
      }
      const bytes = await readHistory(ctx, f.before).catch(() => null);
      if (!bytes || hashBytes(bytes) !== f.before) return missing();
      toWrite.push({ path: f.path, bytes });
    }
    return toWrite.length ? ok(toWrite) : changed();
  }
  async function records(ctx: FileContext): Promise<ActivityRecord[]> {
    try {
      return (await readFile(activityFile(ctx), 'utf8')).split('\n').flatMap(line => {
        try { return line ? [JSON.parse(line) as ActivityRecord] : []; } catch { return []; }
      });
    }
    catch (error) { if (isMissing(error)) return []; throw error; }
  }
  /** Where the file of a change is now: the desk, or a draft's folder while it is still linked and there. */
  async function placeOf(ctx: FileContext, r: ActivityRecord): Promise<FileContext | null> {
    if (!r.linked) return ctx;
    return await drafts.folderOf(ctx, r.linked.draft) === r.linked.root ? { ...ctx, root: r.linked.root, unlisted: true } : null;
  }
  async function write(ctx: FileContext, path: string, raw: string, old: ParsedNote | null): Promise<Result<ParsedNote>> {
    if (!parseNote(path, raw, '')) return fail('invalid', 'Invalid note properties.');
    const result = await replaceFile(ctx, path, Buffer.from(raw), old?.version ?? null);
    if (!result.ok) return result;
    const note = parseNote(path, raw, result.value)!;
    await activity(ctx, path, note.id, old?.version ?? null, result.value);
    return ok(old ? { ...note, id: old.id, twin: old.twin } : note);
  }
  async function existsCaseInsensitive(ctx: FileContext, path: string): Promise<boolean> {
    return !!(await matchInFolder(ctx.root, path) || await readBytes(ctx.root, path));
  }
  async function add(ctx: FileContext, folder: string, title: string, props: Properties, body: string): Promise<Result<ParsedNote>> {
    const id = randomUUID();
    let path = folder + '/' + name(title) + '.md';
    // A paper called "legend" would get the colour meanings' file as its highlights.
    if (await existsCaseInsensitive(ctx, path) || (folder === 'Papers' && (fold(name(title)) === 'legend' || await existsCaseInsensitive(ctx, highlightsPath(path)) || (await Promise.all(summaryKinds.map(of => existsCaseInsensitive(ctx, summaryPath(path, of))))).some(Boolean)))) path = folder + '/' + name(title) + ' ' + id.slice(0, 8) + '.md';
    return write(ctx, path, createNote({ id, ...(name(title) !== title ? { title } : {}), ...props }, body), null);
  }
  async function patch(ctx: FileContext, n: ParsedNote, p: Properties, body?: BodyEdit, title?: string): Promise<Result<ParsedNote>> {
    if (body && !matches(ctx, n, body.version)) return changed();
    let current = n;
    for (const [key, value] of Object.entries(p)) {
      if (value === undefined) continue;
      const clear = current.kind === 'meeting' ? value === null || value === ''
        : current.kind === 'paper' && (key === 'aiNotes' || key === 'aiFullText') && value === null;
      const raw = clear ? unsetProperty(current, key) : setProperty(current, key, value);
      const parsed = parseNote(n.path, raw, n.version);
      if (!parsed) return fail('invalid', 'Invalid note properties.');
      current = parsed;
    }
    let path = n.path;
    if (title !== undefined && title !== n.title) {
      const clean = name(title);
      const wanted = n.path.slice(0, n.path.lastIndexOf('/') + 1) + clean + '.md';
      const base = fileTitle(n.path, n.id);
      // Only capitals or Unicode form differ: keep the file name so macOS/Windows and sync never clash.
      if (fold(wanted) !== fold(n.path) && fold(clean) !== fold(base)) path = wanted;
      if (current.kind !== 'paper') {
        const next = title === fileTitle(path, n.id)
          ? (typeof current.properties['title'] === 'string' ? unsetProperty(current, 'title') : current.raw)
          : setProperty(current, 'title', title);
        const parsed = parseNote(path, next, n.version);
        if (!parsed) return fail('invalid', 'Invalid note properties.');
        current = parsed;
      }
    }
    const raw = body ? setBody(current, body.text) : current.raw;
    if (!parseNote(path, raw, n.version)) return fail('invalid', 'Choose a valid note name.');
    if (path === n.path) return write(ctx, path, raw, n);
    if (n.settling) return fail('invalid', 'A sync is still renaming this note. Sync once more, then try again.');
    if (n.twin) return fail('invalid', 'This note is in two files. First choose which one to keep, in Settings → Sync conflicts.');
    if (await existsCaseInsensitive(ctx, path)) return fail('exists', 'A note already has that name.');
    const version = await replaceFile(ctx, path, Buffer.from(raw), null);
    if (!version.ok) return version;
    // A rename is a change of this note, not a removal.
    const removed = await removeFile({ ...ctx, why: ctx.why ?? 'changed' }, n.path, n.version);
    if (!removed.ok) { await removeFile(ctx,path,version.value); return removed; }
    await activity(ctx,path,n.id,n.version,version.value,n.path);
    return ok(parseNote(path,raw,version.value)!);
  }
  const find = (idx: WorkspaceIndex, id: string, kind?: Note['kind']) => idx.notes.find(n => n.id === id && (!kind || n.kind === kind));
  const changedKeys = (props: Properties) => Object.keys(props).filter(key => props[key] !== undefined);
  async function update<T>(id: string, kind: Note['kind'], props: Properties, convert: (n: ParsedNote, idx: WorkspaceIndex) => T, body?: BodyEdit, title?: string, edit?: PropertyEdit): Promise<Result<T>> {
    const fields = changedKeys(props);
    return mutate(async (ctx, idx) => {
      const n = find(idx, id, kind);
      if (!n) return missing();
      if ([edit?.version, body?.version].some(version => version && deskIdForVersion(version) && deskIdForVersion(version) !== ctx.deskId)) return changed();
      const keys = title === undefined ? fields : fields.concat('title');
      if (!keys.length && !body) return ok(convert(visible(ctx, n), idx));
      const value = (note: ParsedNote, key: string) => key === 'title' ? note.title : note.properties[key];
      if (edit?.expected !== undefined) {
        if (keys.length !== 1) return fail('invalid', 'Choose one property.');
        if (asShown(value(n, keys[0]!)) !== edit.expected) return changed();
      }
      if (edit?.version && !matches(ctx, n, edit.version)) {
        const [, , hash, path] = edit.version.split(':');
        const bytes = /^[a-f0-9]{64}$/.test(hash ?? edit.version) ? await readHistory(ctx, hash ?? edit.version) : null;
        const before = observed.get(edit.version) ?? (bytes && parseNote(path ? decodeURIComponent(path) : n.path, bytes.toString('utf8'), hash ?? edit.version));
        if (before ? before.id !== id || keys.some(key => JSON.stringify(value(before, key)) !== JSON.stringify(value(n, key))) : edit.expected === undefined) return changed();
      }
      if (kind === 'meeting') {
        const problem = meetingProblem(props, meeting(n));
        if (problem) return problem;
      }
      const result = await patch(ctx, n, props, body, title);
      return result.ok ? ok(convert(visible(ctx, result.value), idx)) : result;
    }, body?.deskId ?? edit?.deskId ?? deskIdForVersion(body?.version ?? edit?.version ?? '') ?? undefined, !body && title === undefined && !fields.some(key => TYPED.has(key)));
  }
  const summaryPath = (path: string, of: SummaryKind) => 'Summaries/' + path.split('/').at(-1)!.replace(/\.md$/, of === 'notes' ? ' (notes).md' : ' (full text).md');
  const latexJob = async (act: () => unknown): Promise<Result> => {
    if (who === 'agent') return fail('notAllowed', 'Only the user can install or remove LaTeX, in the app.');
    try {
      const pending = act();
      notify();
      await pending;
      return ok(null);
    } catch (error) { return fail('storage', reason(error)); }
    finally { notify(); }
  };
  const summaryKinds = ['notes', 'fullText'] as const;
  const requestKey = (of: SummaryKind) => of === 'notes' ? 'aiNotes' : 'aiFullText';
  async function notesSource(ctx: FileContext, n: ParsedNote): Promise<PaperNotesSource> {
    const target = paperSection(n.body, 'My notes');
    const myNotes = target ? n.body.slice(target.start, target.end) : '';
    const importedNote = await imported(ctx, n);
    const legend = await currentLegend(ctx, (await readSettings()).legend);
    const data = { myNotes, legend, imported: importedNote && {
      paperId: importedNote.paperId, importedAt: importedNote.importedAt, tags: importedNote.tags, annotations: importedNote.annotations,
    } };
    // Not the time of the import: Update notes with nothing new must not make a summary old.
    const hashed = [myNotes, importedNote?.annotations ?? [], importedNote?.tags ?? [], legend];
    return { ...data, source: createHash('sha256').update(JSON.stringify(hashed)).digest('hex') };
  }
  const highlightsPath = (path: string) => 'Highlights/' + path.split('/').at(-1)!.replace(/\.md$/, '.json');
  // A phone reuses its buffers. On a computer a fresh buffer can still hold the same version.
  const parsedCalendars = new WeakMap<Buffer, CalendarFile | null>();
  const calendarVersions = new Map<string, { version: string; file: CalendarFile | null }>();
  async function calendarFiles(root: string): Promise<CalendarFile[]> {
    const names = await readdir(await safePath(root, 'Calendar')).catch((): string[] => []);
    const files: CalendarFile[] = [];
    for (const name of names) {
      const path = 'Calendar/' + name;
      const id = calendarIdOf(path);
      if (!id) continue;
      const data = await readBytes(root, path).catch(() => null);
      if (!data) continue;
      const previous = calendarVersions.get(name);
      let file = parsedCalendars.get(data.bytes);
      if (file === undefined) {
        file = previous?.version === data.version ? previous.file : parseCalendarFile(path, data.bytes.toString('utf8'));
        parsedCalendars.set(data.bytes, file);
        calendarVersions.set(name, { version: data.version, file });
      }
      if (file?.id === id) files.push(file);
    }
    for (const name of calendarVersions.keys()) if (!names.includes(name)) calendarVersions.delete(name);
    return files;
  }
  const highlights = new WeakMap<Buffer, ImportedNote | null>();
  function importedData(bytes: Buffer, id: string): ImportedNote | null {
    const note = savedHighlights(bytes);
    return note?.paperId === id ? note : null;
  }
  function savedHighlights(bytes: Buffer): ImportedNote | null {
    let note = highlights.get(bytes);
    if (note === undefined) {
      note = checkHighlights(bytes);
      highlights.set(bytes, note);
    }
    return note;
  }
  function checkHighlights(bytes: Buffer): ImportedNote | null {
    try {
      const note = JSON.parse(bytes.toString()) as ImportedNote | null;
      if (!note) return null;
      if (!Array.isArray(note.tags)) note.tags = [];
      if (!Array.isArray(note.related)) delete note.related;
      if (typeof note.bibtex !== 'string') delete note.bibtex;
      return { ...note, annotations: note.annotations.map(a => {
        // Older files store the page number in the generated link. Never reuse the URL itself.
        const page = a.page ?? Number(/\?page=([1-9]\d*)&annotation=/.exec(a.link)?.[1] ?? 1);
        let link = '';
        try { link = annotationLink(a.attachment, a.key, page); } catch { /* Invalid ids cannot open a link. */ }
        return { ...a, link };
      }) };
    }
    catch { return null; }
  }
  /** Which file holds which paper's highlights. One reading of the folder serves a whole list of papers. */
  let owners: { root: string; revision?: number; until: number; paths: Promise<Map<string, string>> } | null = null;
  function highlightOwners(ctx: FileContext): Promise<Map<string, string>> {
    const revision = phoneRevision?.();
    if (owners?.root === ctx.root && owners.revision === revision && Date.now() < owners.until) return owners.paths;
    const read = async () => {
      const found = new Map<string, string>();
      const names = await readdir(await safePath(ctx.root, 'Highlights')).catch(() => []);
      for (const name of names.sort()) {
        if (!name.endsWith('.json') || name.includes('(conflict ') || name === 'legend.json') continue;
        try {
          const data = await readBytes(ctx.root, 'Highlights/' + name);
          const id = data && savedHighlights(data.bytes)?.paperId;
          if (id && !found.has(id)) found.set(id, 'Highlights/' + name);
        } catch { /* A broken file belongs to no paper. */ }
      }
      return found;
    };
    owners = { root: ctx.root, revision, until: Date.now() + 1000, paths: read() };
    return owners.paths;
  }
  /** Under the paper's own file name, or wherever a renamed file left them. */
  async function ownedHighlights(ctx: FileContext, n: ParsedNote) {
    const preferred = highlightsPath(n.path);
    const matched = await matchInFolder(ctx.root, preferred).catch(() => null) ?? preferred;
    const first = await readBytes(ctx.root, matched).catch(() => null);
    if (first && importedData(first.bytes, ownId(n.id))) return { ...first, path: matched };
    const path = (await highlightOwners(ctx).catch(() => null))?.get(ownId(n.id));
    const data = path ? await readBytes(ctx.root, path).catch(() => null) : null;
    return path && data && importedData(data.bytes, ownId(n.id)) ? { ...data, path } : null;
  }
  /** Like `ownedHighlights`, but throws storage errors instead of hiding them. */
  async function strictHighlights(ctx: FileContext, n: ParsedNote) {
    const preferred = highlightsPath(n.path);
    const matched = await matchInFolder(ctx.root, preferred) ?? preferred;
    const first = await readBytes(ctx.root, matched);
    if (first && importedData(first.bytes, ownId(n.id))) return { ...first, path: matched };
    let names: string[];
    try { names = await readdir(await safePath(ctx.root, 'Highlights')); }
    catch (error) { if (isMissing(error)) return null; throw error; }
    for (const file of names.sort()) {
      if (!file.endsWith('.json') || file.includes('(conflict ') || file === 'legend.json') continue;
      const rel = 'Highlights/' + file;
      const data = await readBytes(ctx.root, rel);
      if (data && importedData(data.bytes, ownId(n.id))) return { ...data, path: rel };
    }
    return null;
  }
  async function imported(ctx: FileContext, n: ParsedNote): Promise<ImportedNote | null> {
    const data = await ownedHighlights(ctx, n);
    return data ? importedData(data.bytes, ownId(n.id)) : null;
  }
  const paperSummary = (idx: WorkspaceIndex, n: ParsedNote, of: SummaryKind) =>
    idx.notes.find(s => s.kind === 'summary' && s.properties['paper'] === ownId(n.id) && s.properties['of'] === of);
  async function card(ctx: FileContext, n: ParsedNote, saved?: ImportedNote | null): Promise<PaperCard> {
    const keys = arr(n, 'zoteroKeys').map(parseZoteroKey).filter(k => zoteroLink(k) !== null);
    const importedNote = saved === undefined ? await imported(ctx, n) : saved;
    const group = keys.map(k => snapshot?.copiesByKey.get(zoteroKey(k))).find(Boolean);
    const allKeys = [...new Map([...keys,...(group?.map(p=>p.ref) ?? [])].map(k=>[zoteroKey(k),k])).values()];
    return { aiNotes: nullable(n, 'aiNotes') as PaperCard['aiNotes'], aiFullText: nullable(n, 'aiFullText') as PaperCard['aiFullText'], id: n.id, twin: shownTwin(n), title: n.title, authors: arr(n, 'authors'), year: n.properties['year'] as number | null ?? null, venue: str(n, 'venue'), doi: str(n, 'doi'), zoteroKeys: allKeys, citekeys: arr(n, 'citekeys'), status: nullable(n, 'status') as PaperCard['status'], tags: arr(n, 'tags'), zoteroTags: group ? zotero.paperTags(group) : importedNote?.tags.slice() ?? [], why: str(n, 'why'), added: nullable(n, 'added'), hasNotes: !!importedNote, newNotes: !!group?.some(p => p.annotationCount > 0 && (!importedNote || Date.parse(p.modifiedAt) > Date.parse(importedNote.importedAt))), zoteroLink: keys[0] ? zoteroLink(keys[0]) : null };
  }
  function copies(ref: PaperRef) {
    return 'zotero' in ref ? snapshot?.copiesByKey.get(zoteroKey(ref.zotero)) : undefined;
  }
  const paperNote = (idx: WorkspaceIndex, ref: PaperRef) => idx.notes.find(n => n.kind === 'paper' && ('id' in ref ? n.id === ref.id : arr(n, 'zoteroKeys').some(k => k === zoteroKey(ref.zotero) || copies(ref)?.some(p => zoteroKey(p.ref) === k))));
  async function ensurePaper(ctx: FileContext, idx: WorkspaceIndex, ref: PaperRef): Promise<Result<ParsedNote>> {
    const n = paperNote(idx, ref);
    if (n) return ok(n);
    const group = copies(ref);
    const first = group?.[0];
    if (!first || !group) return missing();
    return add(ctx, 'Papers', first.citekey ?? first.ref.key, { title: first.title, authors: first.authors, year: first.year, venue: first.venue, doi: first.doi, zoteroKeys: group.map(p => zoteroKey(p.ref)), citekeys: group.flatMap(p => p.citekey ? [p.citekey] : []), status: null, tags: [], similar: [], why: '', added: day() }, '## My notes\n\n## To do\n\n## To explore\n');
  }
  const explore = (n: ParsedNote): ReferenceToExplore[] => {
    const target = paperSection(n.body, 'To explore');
    return target ? lines(n.body).filter(l => !l.fenced && l.start >= target.start && l.start < target.end && l.text.trim()).map(l => ({ ref: { noteId: n.id, line: l.line, text: l.text }, text: l.text.replace(/^\s*-\s+/, ''), paperId: n.id, paperTitle: n.title })) : [];
  };
  const exploreCode = (n: ParsedNote) => {
    const target = paperSection(n.body, 'To explore');
    return target ? lines(n.body).filter(l => l.fenced && l.start >= target.start && l.start < target.end).map(l => l.text).join('\n') : '';
  };
  async function pdfs(ctx: FileContext, n: ParsedNote, check = true) {
    const settings = await readSettings();
    if (!settings.zoteroFolder) return [];
    if (!snapshot && !check) return [];
    if (check) {
      const checked = await zotero.checkZotero(settings.zoteroFolder);
      if (!checked.ok) throw new Error(checked.problem.message);
      snapshot = checked.value;
    }
    return snapshot ? zotero.paperPdfs(snapshot, (await card(ctx, n)).zoteroKeys, settings.linkedPdfFolder) : [];
  }
  async function fullSourceMatches(ctx: FileContext, n: ParsedNote, source: string, check = true) {
    for (const pdf of await pdfs(ctx, n, check)) {
      if (!pdf.path) continue;
      try { if (fulltext.pdfSource(await readFile(pdf.path)) === source) return true; } catch { /* Missing PDF. */ }
    }
    return false;
  }
  function papersByKey(idx: WorkspaceIndex, source: ZoteroSnapshot | null) {
    const notes = new Map<string, ParsedNote>();
    for (const n of idx.notes) {
      if (n.kind === 'paper') for (const key of arr(n, 'zoteroKeys')) if (!notes.has(key)) notes.set(key, n);
    }
    for (const group of source?.merged ?? []) {
      const note = group.map(p => notes.get(zoteroKey(p.ref))).find(Boolean);
      if (note) for (const p of group) notes.set(zoteroKey(p.ref), note);
    }
    return notes;
  }
  function zoteroInfo(idx: WorkspaceIndex, data: Pick<ImportedNote, 'related' | 'bibtex'> | null): PaperPage['zotero'] {
    if (!data || (!data.related && !data.bibtex)) return undefined;
    if (!data.related?.length) return { related: [], bibtex: data.bibtex ?? '' };
    const notes = papersByKey(idx, snapshot);
    const related = data.related.filter(p => p?.ref && zoteroLink(p.ref)).map(p => {
      const note = notes.get(zoteroKey(p.ref));
      return { ...p, ref: { ...p.ref }, authors: Array.isArray(p.authors) ? p.authors.slice() : [], id: note?.id ?? null, status: note ? nullable(note, 'status') as PaperCard['status'] : null };
    });
    return { related, bibtex: data.bibtex ?? '' };
  }
  async function page(ctx: FileContext, idx: WorkspaceIndex, n: ParsedNote): Promise<PaperPage> {
    const target = paperSection(n.body, 'My notes');
    const similar = idx.notes.filter(p => p.kind === 'paper' && p.id !== n.id && (arr(n, 'similar').includes(p.id) || arr(p, 'similar').includes(ownId(n.id))));
    const summaries: PaperPage['summaries'] = {};
    for (const of of summaryKinds) {
      const summary = paperSummary(idx, n, of);
      if (summary) summaries[of] = { id: summary.id, text: summary.body, at: str(summary, 'at'), source: str(summary, 'source'), outOfDate: of === 'notes' ? str(summary, 'source') !== (await notesSource(ctx, n)).source : !!snapshot && !await fullSourceMatches(ctx, n, str(summary, 'source'), false) };
    }
    const saved = await imported(ctx, n);
    const paper = await card(ctx, n, saved);
    const group = paper.zoteroKeys.map(k => snapshot?.copiesByKey.get(zoteroKey(k))).find(Boolean);
    const details = group ? zotero.paperDetails(group) : saved;
    return { summaries, paper, zotero: zoteroInfo(idx, details), myNotes: target ? n.body.slice(target.start, target.end) : '', myNotesVersion: versionOf(ctx, n), imported: structuredClone(saved), tasks: tasksIn(n), similar: await Promise.all(similar.map(p => card(ctx,p))), toExplore: explore(n), exploreCode: exploreCode(n) };
  }
  async function editPaper(ref: PaperRef, edit: (n: ParsedNote, ctx: FileContext) => string | null, deskId?: string, existingVersion?: string, undoable?: boolean): Promise<Result<PaperPage>> {
    return mutate(async (ctx, idx) => {
      if (existingVersion && existingVersion !== versionOf(ctx) && !paperNote(idx, ref)) return changed();
      const ensured = await ensurePaper(ctx, idx, ref);
      if (!ensured.ok) return ensured;
      const n = ensured.value;
      const raw = edit(n, ctx);
      if (raw === null) return changed();
      const result = await write(ctx, n.path, raw, n);
      return result.ok ? ok(await page(ctx, idx, result.value)) : result;
    }, deskId, undoable);
  }
  /** As they are written, or null if one may not be linked. */
  const cleanLinks = (links: TaskLink[]) => {
    const clean = links.map(link => cleanLink(link, homedir()));
    return clean.every(link => link !== null) ? clean : null;
  };
  const badLink = () => fail('invalid', 'That file cannot be linked. Choose one on this computer, not on a server.');
  async function taskEdit(ref: LineRef, replacement: string): Promise<Result<Task>> {
    return mutate(async (ctx, idx) => {
      const n = find(idx, ref.noteId);
      if (!n) return missing();
      const raw = changeLine(n, ref, replacement);
      if (raw === null) return changed();
      const parsed = parseNote(n.path, raw, n.version)!;
      if (!tasksIn(parsed).some(t => t.ref.line === ref.line)) return fail('invalid', 'Choose a task.');
      const result = await write(ctx, n.path, raw, n);
      return result.ok ? ok(tasksIn(result.value).find(t => t.ref.line === ref.line)!) : result;
    }, undefined, true);
  }
  // Which note a kept copy is, and its words. Its bytes never change, so each is read once.
  // ponytail: the words of every kept note stay in memory; read them per search if a desk's history grows huge.
  const kept = new Map<string, (Pick<ParsedNote, 'id' | 'kind' | 'title'> & { words: string }) | null>();
  /** A discarded conflict copy counts as an older version of the note it was a copy of. */
  const parseKept = (path: string, bytes: Buffer, version: string) => parseNote(originalPath(path), bytes.toString('utf8'), version);
  async function keptNote(ctx: FileContext, e: HistoryEntry) {
    const key = e.path + ':' + e.version;
    let note = kept.get(key);
    if (note === undefined) {
      const bytes = await readHistory(ctx, e.version);
      const parsed = bytes && parseKept(e.path, bytes, e.version);
      note = parsed ? { id: parsed.id, kind: parsed.kind, title: parsed.title, words: [parsed.title, ...Object.entries(parsed.properties).filter(([k]) => k !== 'id').flatMap(([, v]) => v), parsed.body].join('\n').toLowerCase() } : null;
      kept.set(key, note);
    }
    return note;
  }
  /** null for what is not a note, or no longer kept. */
  async function oldVersion(ctx: FileContext, e: HistoryEntry, idx: WorkspaceIndex): Promise<OldVersion | null> {
    const note = await keptNote(ctx, e);
    if (!note) return null;
    const current = find(idx, note.id);
    return { id: e.id, noteId: note.id, kind: note.kind, title: current?.title ?? note.title, at: e.at, why: e.why, gone: !current };
  }
  /** Highlights that are gone, with their paper or by a sync: bring the newest ones of that paper back. */
  async function restoreHighlights(ctx: FileContext, entries: HistoryEntry[], note: ParsedNote, to: string) {
    if (await ownedHighlights(ctx, note)) return;
    for (const entry of entries.filter(e => /^Highlights\/[^/]+\.json$/.test(e.path)).reverse()) {
      const bytes = await readHistory(ctx, entry.version);
      if (!bytes || !importedData(bytes, note.id)) continue;
      if (!await existsCaseInsensitive(ctx, highlightsPath(to))) await replaceFile(ctx, highlightsPath(to), bytes, null);
      return;
    }
  }
  /** Is this file name in use, by a note or by another paper's highlights? */
  async function taken(ctx: FileContext, note: ParsedNote, path: string) {
    if (await existsCaseInsensitive(ctx, path)) return true;
    if (note.kind !== 'paper') return false;
    if (fold(path.split('/').at(-1)!.slice(0, -3)) === 'legend') return true;
    const hPath = highlightsPath(path);
    const hHit = await matchInFolder(ctx.root, hPath);
    if (hHit && hHit !== hPath) return true;
    const data = await readBytes(ctx.root, hPath);
    if (data && !importedData(data.bytes, note.id)) return true;
    for (const of of summaryKinds) {
      const pathOfSummary = summaryPath(path, of);
      const sHit = await matchInFolder(ctx.root, pathOfSummary);
      if (sHit && sHit !== pathOfSummary) return true;
      const saved = await readBytes(ctx.root, pathOfSummary);
      if (saved && parseNote(pathOfSummary, saved.bytes.toString(), saved.version)?.properties['paper'] !== note.id) return true;
    }
    return false;
  }
  async function readZotero(folder: string | null): Promise<Result<ZoteroStatus>> {
    invalidateZotero(folder);
    const generation = ++zoteroGeneration;
    // The last copy stays until the new one is here, so lists do not empty meanwhile.
    zoteroProblem = null;
    if (!folder) return fail('zoteroMissing','Choose a Zotero folder.');
    const result = await zotero.checkZotero(folder);
    if (generation !== zoteroGeneration || (await readSettings()).zoteroFolder !== folder) return changed();
    if (!result.ok) { snapshot = null; zoteroProblem = result.problem; notify(); return result; }
    snapshot = result.value; zoteroProblem = null; notify();
    const status = await desk.getZoteroStatus();
    return generation === zoteroGeneration && (await readSettings()).zoteroFolder === folder ? ok(status) : changed();
  }
  /** Rewrites one paper's highlights from the copy of Zotero just read. */
  async function importNotes(ref: PaperRef): Promise<Result<NotesImport>> {
    if (!snapshot) return fail('zoteroMissing','Check Zotero first.');
    const source = snapshot;
    // A newer copy of the same folder is fine; another folder, or a failed read, is not.
    const stale = async () => snapshot?.folder !== source.folder || (await readSettings()).zoteroFolder !== source.folder;
    return mutate(async (ctx,idx) => {
      if (await stale()) return changed();
      const ensured = await ensurePaper(ctx,idx,ref); if (!ensured.ok) return ensured;
      const n = ensured.value;
      const owned = await ownedHighlights(ctx, n);
      let path = owned?.path ?? highlightsPath(n.path);
      const clash = owned ? null : await matchInFolder(ctx.root, path);
      if (!owned && !clash && fold(n.path.split('/').at(-1)!.slice(0, -3)) === 'legend') path = highlightsPath(n.path.replace(/\.md$/, ' ' + n.id.slice(0, 8) + '.md'));
      const old = owned ?? await readBytes(ctx.root, clash ?? path);
      const previous = old ? importedData(old.bytes, ownId(n.id)) : null;
      if (old && !previous) return fail('invalid', 'Highlights belong to another paper or cannot be read.');
      const prepared = await zotero.preparePaperNotes(source,arr(n, 'zoteroKeys').map(parseZoteroKey),ownId(n.id),previous);
      if (await stale()) return changed();
      for (const picture of prepared.pictures) {
        const path = 'Highlights/pictures/'+picture.name;
        const picClash = await matchInFolder(ctx.root, path);
        const old = await readBytes(ctx.root, picClash ?? path);
        if (old) {
          if ((picClash && picClash !== path) || !old.bytes.equals(picture.bytes)) return fail('exists', 'A picture with this name already exists.');
          continue;
        }
        const result = await replaceFile(ctx,path,picture.bytes,null);
        if (!result.ok) return result;
        await activity(ctx,path,n.id,null,result.value);
      }
      if (await stale()) return changed();
      const result = await replaceFile(ctx,path,Buffer.from(JSON.stringify(prepared.imported,null,2)),old?.version ?? null);
      if (!result.ok) return result;
      await activity(ctx,path,n.id,old?.version ?? null,result.value);
      return ok({ paper:await card(ctx,n),added:prepared.added,changed:prepared.changed,removed:prepared.removed,pictures:prepared.pictures.length });
    });
  }
  const drafts = draftService({
    who, context, index, mutate, write, add, update, matches, visible, notify,
    onShared: () => { sync?.localChanged(); },
    linkedActivity: async (ctx, n, root, file, before, after) => { await activity(ctx, file, n.id, before, after, undefined, { summary: `Changed ${file} in ${n.title}`, linked: { draft: n.id, root } }); },
  });
  const desk: Desk = {
    ...drafts.desk,
    async listHistory(noteId) {
      const ctx = await context(); if (!ctx) return [];
      const idx = await indexWorkspace(ctx);
      const found: OldVersion[] = [];
      for (const entry of (await historyEntries(ctx)).reverse()) {
        const version = await oldVersion(ctx, entry, idx);
        if (version && (!noteId || version.noteId === ownId(noteId))) found.push(version);
      }
      return found;
    },
    async searchHistory(words) {
      const ctx = await context();
      const found: string[][] = words.map(() => []);
      if (!ctx) return found;
      for (const entry of await historyEntries(ctx)) {
        const note = await keptNote(ctx, entry);
        if (note) words.forEach((word, i) => { if (note.words.includes(word.toLowerCase())) found[i]!.push(entry.id); });
      }
      return found;
    },
    async readOldVersion(id) {
      const ctx = await context(); if (!ctx) return null;
      const entry = (await historyEntries(ctx)).find(e => e.id === id);
      const view = entry && await oldVersion(ctx, entry, await indexWorkspace(ctx));
      const bytes = view && await readHistory(ctx, entry.version);
      const note = bytes && parseKept(entry.path, bytes, entry.version);
      return note ? { ...view, text: note.body, path: entry.path } : null;
    },
    async restoreVersion(id) {
      if (who === 'agent') return fail('notAllowed', 'Only the user can restore.');
      return mutate(async (ctx, idx) => {
        const gone = () => fail('notFound', 'That older version is no longer kept.');
        const entries = await historyEntries(ctx);
        const entry = entries.find(e => e.id === id);
        if (!entry) return gone();
        let bytes = await readHistory(ctx, entry.version);
        const old = bytes && parseKept(entry.path, bytes, entry.version);
        if (!bytes || !old) return gone();
        // Of two files of one note, the one it was in.
        const current = idx.notes.find(n => ownId(n.id) === old.id && n.path === originalPath(entry.path)) ?? find(idx, old.id);
        let path = current?.path ?? originalPath(entry.path);
        if (!current) {
          if (idx.broken.some(b => b.path === path)) return fail('brokenFile', 'The file of that note cannot be read. Fix it first.');
          if (await taken(ctx, old, path)) path = path.replace(/\.md$/, ' ' + old.id.slice(0, 8) + '.md');
        }
        if (old.kind === 'paper') {
          let restored = old;
          for (const key of ['aiNotes', 'aiFullText']) {
            const wanted = current?.properties[key] === 'wanted';
            const raw = wanted ? setProperty(restored, key, 'wanted') : unsetProperty(restored, key);
            restored = parseNote(path, raw, old.version)!;
          }
          bytes = Buffer.from(restored.raw);
        }
        const saved = await replaceFile(ctx, path, bytes, current?.version ?? null);
        if (!saved.ok) return saved;
        await countRestore(ctx, path, current?.version ?? null, saved.value);
        if (old.kind === 'paper') {
          await restoreHighlights(ctx, entries, old, path);
          for (const of of summaryKinds) {
            const destination = summaryPath(path, of);
            if (paperSummary(idx, old, of) || await existsCaseInsensitive(ctx, destination)) continue;
            for (const e of entries.filter(e => e.path.startsWith('Summaries/')).reverse()) {
              const bytes = await readHistory(ctx, e.version);
              const summary = bytes && parseNote(originalPath(e.path), bytes.toString(), e.version);
              if (bytes && summary && summary.properties['paper'] === old.id && summary.properties['of'] === of) {
                await replaceFile(ctx, destination, bytes, null); break;
              }
            }
          }
        }
        return ok(noteView(visible(ctx, parseNote(path, bytes.toString('utf8'), saved.value)!)));
      });
    },
    async getAgentSetup() {
      const { claudeCode, antigravity, claudeDesktop, codex } = mcpSetup();
      return { claudeCode, antigravity, claudeDesktop, codex };
    },
    async getSettings() {
      const settings = await readSettings();
      const ctx = settings.folder ? await openWorkspace(settings.folder).catch(() => null) : null;
      // Remembered, so that the same desk is known again when it is found elsewhere.
      if (ctx && settings.deskId !== ctx.deskId) await saveSettings({ deskId: ctx.deskId }, { ...settings, deskId: null }).catch(() => null);
      // An unreadable desk file must not stop the app from opening.
      const legend = ctx ? await readLegend(ctx, settings.legend).catch(() => settings.legend) : settings.legend;
      return { ...settings, legend, deskId: ctx?.deskId ?? null, deskMissing: !!settings.folder && !ctx, googleDriveAvailable: !!googleDrive, googleDriveAccount: await googleDrive?.accountName() ?? null, oneDriveAvailable: !!oneDrive, oneDriveAccount: await oneDrive?.accountName() ?? null };
    },
    async updateSettings({ legend, ...p }) {
      if (who === 'agent') return fail('notAllowed', 'Agents cannot change settings.');
      // The colour meanings belong to the desk; the rest to this computer.
      if (legend) { const saved = await mutate(ctx => writeLegend(ctx, legend)); if (!saved.ok) return saved; }
      try {
        const ctx = await context();
        const currentLegend = ctx ? await readLegend(ctx, (await readSettings()).legend) : undefined;
        const settings = (await saveSettings(p))!; invalidateZotero(settings.zoteroFolder);
        if (p.syncMode !== undefined) await syncService(settings);
        notify();
        return ok(currentLegend ? { ...settings, legend: currentLegend } : settings);
      } catch { return fail('storage', 'Could not save settings.'); }
    },
    async createDesk(folder) {
      if (who === 'agent') return fail('notAllowed', 'Agents cannot open desks.');
      try { const ctx = await newWorkspace(folder); return await open(ctx.root); } catch (error) { return fail('storage', reason(error)); }
    },
    openDesk: open,
    async checkPlace(folder, move) {
      try {
        if (move) {
          const ctx = await context(); if (!ctx) return fail('noDesk', 'Open a desk first.');
          const problem = await place.refuseMove(ctx.root, folder, { storage: (await readSettings()).storage });
          if (problem) return fail('invalid', problem);
        }
        return ok(await place.placeWarnings(folder));
      } catch (error) { return fail('storage', reason(error)); }
    },
    async moveDesk(folder) {
      try {
        const ctx = await context(); if (!ctx) return fail('noDesk', 'Open a desk first.');
        const { storage } = await readSettings();
        // Nothing may watch or sync the folder while it goes. The move waits for a run that has begun.
        sync?.stop(); sync = undefined;
        stopWatch?.(); stopWatch = undefined;
        try { return ok(await place.moveDesk(ctx, folder, { storage, trash })); }
        finally {
          await watchCurrent().then(() => syncService()).catch(() => undefined);
          notify();
        }
      } catch (error) { return fail('storage', reason(error)); }
    },
    async previewDesk(target) {
      return new SyncService(null, {
        deviceName: (await readSettings()).deviceName, target,
        oneDrive: oneDrive ? t => oneDrive.remote(t.path) : undefined,
        googleDrive: googleDrive ? t => googleDrive.remote(t.path) : undefined,
        phoneFiles: phoneBox && (() => phoneBox.remote(null)),
      }).previewStorage(target);
    },
    async compareDesk(target) { return (await syncService()).notThere(target); },
    async listBrokenFiles() { return (await index()).broken; },
    async readNote(id) { const n = find(await index(), id); return n ? { ...noteView(n), media: mediaInNote(n.body, n.path) } : null; },
    async search(query) {
      if (!query.trim()) return [];
      const idx = await index();
      const papers = new Set<string>();
      const summaryPaper = new Map<string, string>();
      for (const n of idx.notes) if (n.kind === 'paper') papers.add(n.id);
      for (const n of idx.notes) if (n.kind === 'summary' && papers.has(str(n, 'paper'))) summaryPaper.set(n.id, str(n, 'paper'));
      return searchNotes(idx.notes.filter(n => n.kind !== 'summary' || summaryPaper.has(n.id)), query)
        .map(hit => hit.kind === 'summary' ? { ...hit, paperId: summaryPaper.get(hit.id) } : hit);
    },
    async editNote(id, { version, title, oldText, newText }) {
      const hasOld = oldText !== undefined;
      if (hasOld !== (newText !== undefined)) return fail('invalid', 'Give both old_text and new_text, or neither.');
      if (title === undefined && !hasOld) return fail('invalid', 'Give a new title, text to replace, or both.');
      if (title !== undefined && !title.trim()) return fail('invalid', 'Give a title.');
      return mutate(async (ctx, idx) => {
        const n = find(idx, id);
        if (!n) return missing();
        if (!matches(ctx, n, version)) return changed();
        if (title !== undefined && (n.kind === 'tasks' || n.kind === 'summary' || n.kind === 'paper')) {
          return fail('invalid', n.kind === 'paper' ? 'A paper’s title comes from Zotero.' : 'This note cannot be renamed.');
        }
        let body: BodyEdit | undefined;
        if (hasOld) {
          const crlf = n.body.includes('\r\n');
          const before = crlf && !n.body.includes(oldText) ? oldText.replace(/\r?\n/g, '\r\n') : oldText;
          const after = crlf ? newText!.replace(/\r?\n/g, '\r\n') : newText!;
          const at = before ? n.body.indexOf(before) : n.body ? -1 : 0;
          if (at < 0) return fail('changed', 'That text is not in the note.');
          if (before && n.body.indexOf(before, at + 1) >= 0) return fail('invalid', 'That text occurs more than once. Include more of the lines around it.');
          body = { text: n.body.slice(0, at) + after + n.body.slice(at + before.length), version };
        }
        const result = await patch(ctx, n, {}, body, title);
        return result.ok ? ok(noteView(visible(ctx, result.value))) : result;
      }, deskIdForVersion(version) ?? undefined);
    },
    async removeNote(id, version) {
      if (ownId(id) === LOOSE_TASKS_ID) return fail('invalid', 'Tasks.md cannot be removed.');
      return mutate(async (ctx, idx) => {
        const n = find(idx, id);
        if (!n) return missing();
        if (who === 'agent' && n.twin) return fail('notAllowed', 'This note is in two files. The user chooses which one to keep, in Settings → Sync conflicts.');
        if (!matches(ctx, n, version)) return changed();
        // The other file of this note keeps what belongs to it.
        if (n.twin) return removeFile(ctx, n.path, n.version);
        const companions: { path: string; version: string }[] = [];
        if (n.kind === 'paper') {
          for (const of of summaryKinds) {
            const summary = paperSummary(idx, n, of);
            if (summary) companions.push({ path: summary.path, version: summary.version });
          }
          let hi: { path: string; version: string } | null;
          try { hi = await strictHighlights(ctx, n); }
          catch (error) { return fail('storage', reason(error)); }
          if (hi) companions.push({ path: hi.path, version: hi.version });
        }
        const also = companions.map(({ path, version: before }) => ({ path, before }));
        let recordId: string | null = null;
        try {
          recordId = await activity(ctx, n.path, n.id, n.version, null, undefined, { summary: 'Removed ' + n.title, ...(also.length ? { also } : {}) });
        } catch (error) { return fail('storage', reason(error)); }
        // Keep agent-removed files protected in history like the user's own removals.
        const removeCtx: FileContext = { ...ctx, why: 'removed' };
        const gone: { path: string; version: string }[] = [];
        for (const target of [...companions, { path: n.path, version: n.version }]) {
          const r = await removeFile(removeCtx, target.path, target.version);
          if (!r.ok) {
            let restoredAll = true;
            // It can fail after the file is already out of its place.
            const left = await readBytes(ctx.root, target.path).catch(() => undefined);
            if (left === null) gone.push(target);
            else if (!left) restoredAll = false;
            for (const prev of [...gone].reverse()) {
              const bytes = await readHistory(ctx, prev.version).catch(() => null);
              const put = bytes && hashBytes(bytes) === prev.version
                ? await replaceFile(ctx, prev.path, bytes, null).catch(() => fail('storage', ''))
                : fail('notFound', '');
              if (!put.ok) restoredAll = false;
            }
            if (recordId && restoredAll) {
              const kept = (await records(ctx)).filter(e => e.id !== recordId);
              await atomicWrite(activityFile(ctx), Buffer.from(kept.length ? kept.map(e => JSON.stringify(e)).join('\n') + '\n' : '')).catch(() => undefined);
            }
            return r;
          }
          gone.push(target);
        }
        if (n.kind === 'draft') await drafts.dropShared(ctx, n.id).catch(() => undefined);
        return ok(null);
      }, deskIdForVersion(version) ?? undefined, true);
    },
    async listTasks(filter) {
      const { notes: all } = await index();
      const notes = all.filter(n => !filter.noteId || n.id === filter.noteId);
      return tasksAcross(notes).filter(t => (filter.includeDone || !t.done) && (!filter.sources || filter.sources.includes(t.source.kind)));
    },
    async addTask(task) {
      if (/[\r\n]/.test(task.text) || !task.text.trim()) return fail('invalid', 'Enter one line.');
      const links = cleanLinks([...linksIn(task.text).links, ...task.links ?? []]);
      if (!links) return badLink();
      return mutate(async (ctx, idx) => {
        let n = find(idx, task.noteId ?? LOOSE_TASKS_ID);
        if (task.paper) { const r = await ensurePaper(ctx, idx, task.paper); if (!r.ok) return r; n = r.value; }
        if (!n && !task.paper && !task.noteId && !idx.broken.some(b => b.path === 'Tasks.md')) {
          const created = await write(ctx, 'Tasks.md', '', null);
          if (!created.ok) return created;
          n = created.value;
        }
        if (!n || n.kind === 'summary') return missing();
        if (task.at && n.kind !== 'draft') return fail('invalid', 'Only an edit of a draft has a place.');
        const { at, quote, comment, citation } = task;
        // The task's own line, and under it where its words came from.
        const [line = '', ...source] = editEntry(task.text, at ? { at, quote, comment, citation } : undefined, task.due).split('\n');
        const text = [withLinks(line, links), ...source].join('\n');
        const raw = setBody(n, n.kind === 'draft' ? addEditLine(n.body, text) : n.kind === 'paper' ? appendPaperSection(n.body, 'To do', text) : appendSection(n.body, n.kind === 'tasks' ? null : 'To do', text, n.kind === 'meeting' ? ['Notes', 'Decided', 'To do'] : ['To do']));
        const result = await write(ctx, n.path, raw, n);
        return result.ok ? ok(tasksIn(result.value).filter(t => t.ref.text === text.split('\n', 1)[0]).at(-1)!) : result;
      }, undefined, true);
    },
    async setTaskDone(ref, done) { return taskEdit(ref, changeTask(ref, 'done', done ? day() : null)); },
    async setTaskDue(ref, due) { return taskEdit(ref, changeTask(ref, 'due', due)); },
    async setTaskLinks(ref, links) {
      const clean = cleanLinks(links);
      return clean ? taskEdit(ref, withLinks(ref.text, clean)) : badLink();
    },
    async makeTask(ref) { return taskEdit(ref, '- [ ] ' + ref.text); },
    // Needs Full access for agents.
    async removeTask(ref) { return mutate(async (ctx, idx) => {
      const n = find(idx, ref.noteId);
      if (!n) return missing();
      const gone = tasksIn(n).some(t => t.ref.line === ref.line && t.ref.text === ref.text) ? removeLine(n, ref) : null;
      if (gone === null) return changed();
      const r = await write(ctx, n.path, gone, n);
      return r.ok ? ok(null) : r;
    }, undefined, true); },
    // User only.
    async undoState() {
      const ctx = await context(), all = ctx && steps.of(ctx.root);
      const newest = (way: Way) => { const step = all?.[way].at(-1); return step ? { id: step.id, name: step.name } : null; };
      return { undo: newest('undo'), redo: newest('redo') };
    },
    undo: id => turn('undo', id),
    redo: () => turn('redo', null),
    async listWork() {
      const { notes } = await index(), tasks = tasksAcross(notes);
      return notes.filter(n => n.kind === 'work').map(n => work(n, tasks));
    },
    async addWork(w) { return mutate(async ctx => { const r = await add(ctx, 'Work', w.title, { status: w.status ?? 'next', about: w.about ?? '', area: w.area ?? '', started: null, finished: null }, w.body ?? '## To do\n'); return r.ok ? ok(work(visible(ctx, r.value))) : r; }); },
    async updateWork(id, { title, body, version, expected, deskId, ...p }) { return update(id, 'work', p, (n, idx) => work(n, tasksAcross(idx.notes)), body, title, { version, expected, deskId }); },
    async setWorkLink(workId, item, on) {
      return mutate(async (ctx, idx) => {
        const to = find(idx, workId, 'work');
        if (!to) return missing();
        const id = ownId(to.id);
        // A task says so in its own line.
        if ('task' in item) {
          const n = find(idx, item.task.noteId);
          if (!n) return missing();
          const current = tasksIn(n).find(t => t.ref.line === item.task.line);
          if (!current) return changed();
          // In the work item's own note it belongs as it is.
          if (ownId(n.id) === id) return current.ref.text === item.task.text ? ok(null) : changed();
          const { links } = linksIn(item.task.text);
          const next = linksTo(links, id) === on
            ? item.task.text
            : withLinks(item.task.text, on ? [...links, { note: id }] : links.filter(l => !linksTo([l], id)));
          if (current.ref.text === next) return ok(null);
          if (current.ref.text !== item.task.text) return changed();
          const raw = changeLine(n, item.task, next);
          if (raw === null) return changed();
          const r = await write(ctx, n.path, raw, n);
          return r.ok ? ok(null) : r;
        }
        // The rest is written in the work note's `links`.
        let link: TaskLink;
        if ('paper' in item) {
          if (!on && !paperNote(idx, item.paper)) return ok(null);
          const paper = await ensurePaper(ctx, idx, item.paper);
          if (!paper.ok) return paper;
          link = { note: paper.value.id };
        } else if ('note' in item) {
          if (on && ownId(item.note) === id) return fail('invalid', 'A work item cannot belong to itself.');
          if (on && !['paper', 'draft', 'meeting', 'thought', 'work'].includes(find(idx, item.note)?.kind ?? '')) return missing();
          link = item;
        } else {
          const file = cleanLink(item, homedir());
          if (!file) return badLink();
          link = file;
        }
        const wanted = writeLink(link);
        const same = (entry: string) => {
          const found = parseLink(entry);
          return !!found && writeLink(cleanLink(found, homedir()) ?? found) === wanted;
        };
        const entries = arr(to, 'links');
        // A draft may also name one work item itself, in `work`.
        const drafts = 'note' in link ? idx.notes.filter(n => n.kind === 'draft' && ownId(n.id) === ownId(link.note)) : [];
        const namedDrafts = drafts.filter(d => ownId(str(d, 'work')) === id);
        if (on ? !namedDrafts.length && !entries.some(same) : entries.some(same)) {
          const r = await patch(ctx, to, { links: on ? [...entries, wanted.slice('link:'.length)] : entries.filter(e => !same(e)) });
          if (!r.ok) return r;
        }
        if (!on) for (const draft of namedDrafts) {
          const r = await patch(ctx, draft, { work: '' });
          if (!r.ok) return r;
        }
        return ok(null);
      }, undefined, true);
    },
    async getWorkGraph() {
      const notes = (await index()).notes.filter(n => n.kind !== 'meeting' || n.properties['event'] !== true);
      return deskGraph(notes.map(n => ({ id: n.id, kind: n.kind, title: n.title, finished: str(n, 'status') === 'done' && n.kind === 'work', links: n.kind === 'work' ? work(n).links : [], similar: n.kind === 'paper' ? arr(n, 'similar') : [], work: str(n, 'work') })), tasksAcross(notes), homedir());
    },
    async listMeetings() { return byNewest(meetingsIn((await index()).notes).filter(m => !m.event), m => m.date); },
    async getMeeting(id) {
      const n = find(await index(), id, 'meeting');
      return n ? meeting(n) : null;
    },
    async addMeeting({ title, body, date = day(), with: people = [], madeFrom, ...fields }) {
      const problem = meetingProblem({ date, ...fields });
      if (problem) return problem;
      const props = { date, with: people, ...(madeFrom && { madeFrom: ownId(madeFrom) }),
        ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null && v !== '' && v !== false)) };
      return mutate(async ctx => {
        const r = await add(ctx, 'Meetings', title, props, body ?? (fields.event ? '' : meetingBody));
        return r.ok ? ok(meeting(visible(ctx, r.value))) : r;
      });
    },
    async updateMeeting(id, { title, body, version, expected, deskId, ...p }) {
      if (p.madeFrom) p.madeFrom = ownId(p.madeFrom);
      return update(id, 'meeting', p, meeting, body, title, { version, expected, deskId });
    },
    async listSummaries() {
      const { notes } = await index(), papers = new Map(notes.filter(n => n.kind === 'paper').map(n => [n.id, n.title]));
      return byNewest(notes.filter(n => n.kind === 'summary' && papers.has(str(n, 'paper'))).map((n): Summary => ({
        id: n.id, twin: shownTwin(n), title: papers.get(str(n, 'paper'))!, paperId: str(n, 'paper'), of: str(n, 'of') as SummaryKind, at: str(n, 'at'), text: n.body,
      })), s => s.at);
    },
    async listCalendar(from, to) {
      if (!calendarRange(from, to)) return [];
      const ctx = await context();
      if (!ctx) return [];
      const [{ notes }, files] = await Promise.all([indexWorkspace(ctx), calendarFiles(ctx.root)]);
      const due = notes.filter(n => n.kind === 'draft' && n.properties['due'] && !['submitted', 'done'].includes(str(n, 'status')));
      return calendarEntries(from, to, meetingsIn(notes), tasksAcross(notes), due.map(n => draftNote(n)), files);
    },
    async listReminders() {
      if (who === 'agent') return [];
      const settings = reminderSettings((await readSettings()).reminders);
      if (settings.on !== true) return [];
      const ctx = await context();
      if (!ctx) return [];
      const now = new Date();
      const today = localIso(now);
      const to = shiftLocalDay(today, 31);
      const [{ notes }, files] = await Promise.all([indexWorkspace(ctx), calendarFiles(ctx.root)]);
      const tasks = tasksAcross(notes);
      const dueDrafts = notes.filter(n => n.kind === 'draft' && n.properties['due'] && !['submitted', 'done'].includes(str(n, 'status'))).map(n => draftNote(n));
      const entries = calendarEntries(today, to, meetingsIn(notes), tasks, dueDrafts, files);
      for (const { ref, text, due, done } of tasks) {
        if (!done && validDay(due) && due < today) {
          entries.push({ kind: 'task', key: 'task:' + ref.noteId + ':' + ref.line, ...(ref.noteId !== LOOSE_TASKS_ID && { noteId: ref.noteId }), title: text, date: due, task: ref, done: false });
        }
      }
      for (const { id, title, due } of dueDrafts) {
        if (validDay(due) && due < today) {
          entries.push({ kind: 'draft', key: 'draft:' + id, noteId: id, title, date: due });
        }
      }
      return remindersFrom(entries, settings, now);
    },
    async writeOccurrence(series, date) {
      return mutate(async (ctx, idx) => {
        const n = find(idx, series, 'meeting');
        if (!n) return missing();
        const m = meeting(n);
        if (date === m.date && m.repeat) return ok(meeting(visible(ctx, n)));
        const id = ownId(series);
        const existing = idx.notes.find(note => note.kind === 'meeting' && ownId(str(note, 'series')) === id && str(note, 'occurrence') === date);
        if (existing) return ok(meeting(visible(ctx, existing)));
        if (!isOccurrence(m, date) || m.skip?.includes(date)) return fail('invalid', 'There is no meeting that day.');
        const r = await add(ctx, 'Meetings', m.title, {
          date, series: id, occurrence: date, with: m.with, time: m.time, end: m.end, place: m.place, event: m.event,
        }, m.event ? '' : meetingBody);
        return r.ok ? ok(meeting(visible(ctx, r.value))) : r;
      }, undefined, true);
    },
    async skipOccurrence(series, date, skip) {
      return mutate(async (ctx, idx) => {
        const n = find(idx, series, 'meeting');
        if (!n) return missing();
        const m = meeting(n);
        if (skip && date === m.date) return fail('invalid', 'Change the date of the series, or remove it.');
        const dates = new Set(m.skip);
        if (skip) {
          if (!isOccurrence(m, date)) return fail('invalid', 'There is no meeting that day.');
          dates.add(date);
        } else dates.delete(date);
        if (dates.has(date) === !!m.skip?.includes(date)) return ok(meeting(visible(ctx, n)));
        const r = await patch(ctx, n, { skip: dates.size ? [...dates].sort() : null });
        return r.ok ? ok(meeting(visible(ctx, r.value))) : r;
      }, undefined, true);
    },
    async calendarFile(id) {
      const idx = await index();
      const n = find(idx, id, 'meeting');
      if (!n) return missing();
      const m = meeting(n);
      if (!validDay(m.date)) return fail('invalid', 'This meeting has no valid date.');
      return ok(icsText(m, meetingsIn(idx.notes), new Date()));
    },
    async listCalendars() { return calendars.list(); },
    async addCalendar(calendar) { return calendars.add(calendar); },
    async updateCalendar(id, patch) { return calendars.update(id, patch); },
    async removeCalendar(id) { return calendars.remove(id); },
    async refreshCalendars() { return calendars.refresh(); },
    async listThoughts() { return byNewest((await index()).notes.filter(n => n.kind === 'thought').map(thought), t => t.date); },
    async addThought(t) { return mutate(async ctx => { const r = await add(ctx, 'Thoughts', t.title ?? t.body.split(/\r?\n/)[0] ?? 'Untitled', { date: day() }, t.body); return r.ok ? ok(thought(visible(ctx, r.value))) : r; }); },
    async updateThought(id, p) { return update(id, 'thought', {}, thought, p.body, p.title, p); },
    async listPapers(filter) {
      const ctx = await context(); if (!ctx) return [];
      const idx = await indexWorkspace(ctx);
      const cards = await Promise.all(idx.notes.filter(n => n.kind === 'paper').map(n => card(ctx, n)));
      return mergePapers(cards).filter(p => (p.hasNotes || p.status || p.aiNotes || p.aiFullText || idx.notes.some(n => n.kind === 'summary' && n.properties['paper'] === ownId(p.id ?? ''))) && (!filter.status || p.status === filter.status));
    },
    async doclingStatus() { return fulltext.fullTextStatus((await readSettings()).doclingPath); },
    async installDocling() {
      if (who === 'agent') return fail('notAllowed', 'Only the user can install Docling.');
      try { const pending = fulltext.installDocling(); notify(); await pending; return ok(null); }
      catch (error) { return fail('storage', reason(error)); }
      finally { notify(); }
    },
    async removeDocling() {
      if (who === 'agent') return fail('notAllowed', 'Only the user can remove Docling.');
      try { await fulltext.removeDocling(); return ok(null); } catch (error) { return fail('storage', reason(error)); }
      finally { notify(); }
    },
    async cancelDocling() { if (who === 'agent') return fail('notAllowed', 'Only the user can cancel.'); await fulltext.cancelFullText(); notify(); return ok(null); },
    latexStatus: () => extras.latexStatus(),
    installLatex: () => latexJob(() => extras.installLatex()),
    installLatexPart: part => latexJob(() => extras.installLatexPart(part)),
    cancelLatex: () => latexJob(() => extras.cancelLatex()),
    removeLatex: () => latexJob(() => extras.removeLatex()),
    async getPaperTextFile(ref) {
      const ctx = await context(); if (!ctx) return null;
      const idx = await indexWorkspace(ctx), n = paperNote(idx, ref); if (!n) return null;
      const summary = paperSummary(idx, n, 'fullText');
      return fulltext.textFile(ctx.deskId, (await pdfs(ctx, n, false)).map(p => zoteroKey(p.attachment)), summary ? str(summary, 'source') : '');
    },
    async getPaperText(ref, attachment, offset) {
      const ctx = await context(); if (!ctx) return fail('noDesk', 'Open a desk first.');
      const n = paperNote(await indexWorkspace(ctx), ref); if (!n) return missing();
      try {
        const available = await pdfs(ctx, n);
        const selected = attachment ? available.find(p => zoteroKey(p.attachment) === attachment) : available[0];
        if (!selected?.path) return fail('notFound', 'PDF not found. Check Zotero and the linked PDF folder.');
        const bytes = await readFile(selected.path);
        if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) return fail('invalid', 'This file is not a PDF.');
        const result = await fulltext.paperText(ctx.deskId, zoteroKey(selected.attachment), bytes, (await readSettings()).doclingPath, offset);
        return ok({ ...result, attachments: available.map(p => ({ key: zoteroKey(p.attachment), annotations: p.annotations })) });
      } catch (error) { return fail('storage', reason(error)); }
    },
    async listAiRequests() {
      const ctx = await context();
      if (!ctx) return [];
      const cards = await Promise.all((await indexWorkspace(ctx)).notes.filter(n => n.kind === 'paper').map(n => card(ctx, n)));
      return cards.flatMap(paper => summaryKinds.filter(of => paper[requestKey(of)] === 'wanted').map(of => ({
        paper, of, steps: of === 'notes' ? [
          'Call get_paper_notes with paper {"id":"' + paper.id + '"}.',
          'Summarise what the user’s own notes and highlights say, using the meanings of the colours: main points, definitions, numbers, equations in LaTeX, disagreements and open questions. Add nothing that is not in them.',
          'Call save_paper_summary with of "notes", the source that get_paper_notes returned and your Markdown summary.'
        ] : [
          'Call get_paper_text with paper {"id":"' + paper.id + '"}. Read every part: call it again with offset set to nextOffset until that is null.',
          'Look at the pictures with get_paper_figure. Call get_paper_notes to see what the user marked.',
          'Summarise the question, method, key equations in LaTeX with symbol meanings, numerical results, limits and relevance to the user’s notes. Say what is missing; never fill gaps.',
          'Call save_paper_summary with of "fullText", the source that get_paper_text returned (not the one from get_paper_notes) and your Markdown summary.'
        ]
      })));
    },
    async getPaperNotes(ref) {
      const ctx = await context(); if (!ctx) return fail('noDesk', 'Open a desk first.');
      const n = paperNote(await indexWorkspace(ctx), ref);
      return n ? ok(structuredClone(await notesSource(ctx, n))) : missing();
    },
    async savePaperSummary(ref, of, source, text) {
      return mutate(async (ctx, idx) => {
        const n = paperNote(idx, ref); if (!n) return missing();
        const old = paperSummary(idx, n, of);
        let path = old?.path ?? summaryPath(n.path, of);
        if (!old) {
          const clash = await matchInFolder(ctx.root, path);
          if (clash === path || (!clash && await readBytes(ctx.root, path))) return fail('brokenFile', 'Cannot read the existing summary.');
          if (clash) {
            path = summaryPath(n.path.replace(/\.md$/, ' ' + n.id.slice(0, 8) + '.md'), of);
            if (await existsCaseInsensitive(ctx, path)) return fail('brokenFile', 'Cannot read the existing summary.');
          }
        }
        if (of === 'fullText' && source === (await notesSource(ctx, n)).source) return fail('invalid', 'That source is from get_paper_notes. For a full paper summary use the source that get_paper_text returned.');
        // Before anything is written: a Zotero that cannot be read is its own problem, not a changed paper.
        const fullMatches = of === 'fullText' && await fullSourceMatches(ctx, n, source);
        const raw = createNote({ id: ownId(old?.id ?? randomUUID()), paper: ownId(n.id), of, at: new Date().toISOString(), source }, text);
        const saved = await write(ctx, path, raw, old ?? null); if (!saved.ok) return saved;
        const current = paperNote(await indexWorkspace(ctx), ref);
        const waiting = !current || (of === 'notes' ? (await notesSource(ctx, current)).source !== source : !fullMatches);
        if (current && !waiting && current.properties[requestKey(of)] === 'wanted') {
          const cleared = await patch(ctx, current, { [requestKey(of)]: null }); if (!cleared.ok) return cleared;
        }
        return ok({ waiting });
      });
    },
    async getPaper(ref) {
      const ctx = await context(); if (!ctx) return null;
      const idx = await indexWorkspace(ctx), n = paperNote(idx, ref);
      if (n) return page(ctx,idx,n);
      const group=copies(ref), p=group?.[0];
      if(!p || !group) return null;
      const details = zotero.paperDetails(group);
      return { zotero: zoteroInfo(idx, details), paper:{id:null,title:p.title,authors:p.authors,year:p.year,venue:p.venue,doi:p.doi,zoteroKeys:group.map(c=>c.ref),citekeys:group.flatMap(c=>c.citekey?[c.citekey]:[]),status:null,tags:[],zoteroTags:details.tags,why:'',added:null,hasNotes:false,newNotes:group.some(c=>c.annotationCount>0),zoteroLink:p.link},myNotes:'',myNotesVersion:versionOf(ctx),imported:null,tasks:[],similar:[],toExplore:[],exploreCode:'' };
    },
    async getPaperGraph() {
      const ctx = await context(); if (!ctx) return { papers: [], similar: [] };
      const notes = (await indexWorkspace(ctx)).notes.filter(n => n.kind === 'paper');
      const papers = await Promise.all(notes.map(async n => {
        const tags = (await imported(ctx, n))?.tags;
        return { id: n.id, title: n.title, authors: arr(n, 'authors'), year: n.properties['year'] as number | null ?? null, status: nullable(n, 'status') as PaperCard['status'], tags: arr(n, 'tags'), zoteroTags: Array.isArray(tags) ? tags.slice() : [] };
      }));
      return { papers, similar: similarPairs(notes.map(n => ({ id: n.id, similar: arr(n, 'similar') }))) };
    },
    async updatePaper(ref, { expected, ...p }) { return mutate(async (ctx, idx) => {
      // The screen names the one value it showed: a newer one is not overwritten.
      const [key] = changedKeys(p);
      if (expected !== undefined && key && asShown(paperNote(idx, ref)?.properties[key]) !== expected) return changed();
      const ensured = await ensurePaper(ctx, idx, ref); if (!ensured.ok) return ensured; const r = await patch(ctx, ensured.value, { ...p }); return r.ok ? ok(await card(ctx, r.value)) : r; }, undefined, true); },
    async saveMyNotes(ref, edit) { return editPaper(ref, (n, ctx) => {
      if (deskIdForVersion(edit.version) && deskIdForVersion(edit.version) !== ctx.deskId) return null;
      if (!matches(ctx, n, edit.version) && !((edit.version === '' || edit.version === versionOf(ctx)) && paperSection(n.body,'My notes') && !n.body.slice(paperSection(n.body,'My notes')!.start,paperSection(n.body,'My notes')!.end).trim())) return null;
      const target = paperSection(n.body, 'My notes');
      const text = paperSectionText(edit.text);
      const head = target ? n.body.slice(0, target.start) : '';
      return setBody(n, target ? head + (head.endsWith('\n') ? '' : newline(n.body)) + text + (target.end < n.body.length && !text.endsWith('\n') ? newline(n.body) : '') + n.body.slice(target.end) : appendPaperSection(n.body, 'My notes', text));
    }, edit.deskId ?? deskIdForVersion(edit.version) ?? undefined, edit.version); },
    async addPaperNote(ref, text) { return editPaper(ref, n => setBody(n, appendPaperSection(n.body, 'My notes', text))); },
    async addToExplore(ref, text) { return editPaper(ref, n => setBody(n, appendPaperSection(n.body, 'To explore', '- ' + text)), undefined, undefined, true); },
    async removeToExplore(ref) { return mutate(async (ctx, idx) => {
      const n = find(idx, ref.noteId, 'paper'); if (!n) return missing();
      if (!explore(n).some(x => x.ref.line === ref.line && x.ref.text === ref.text)) return changed();
      const raw = changeLine(n, ref, ''); if (raw === null) return changed();
      const r = await write(ctx, n.path, raw, n); return r.ok ? ok(null) : r;
    }, undefined, true); },
    async setSimilar(a,b,similar) { return mutate(async (ctx, idx) => {
      const l = await ensurePaper(ctx,idx,a); if (!l.ok) return l; const rr = await ensurePaper(ctx,await indexWorkspace(ctx),b); if (!rr.ok) return rr; const left = l.value, right = rr.value, [leftId, rightId] = [ownId(left.id), ownId(right.id)]; if (leftId === rightId) return missing();
      const r = await patch(ctx,left,{ similar: similar ? [...new Set([...arr(left,'similar'),rightId])] : arr(left,'similar').filter(id => id !== rightId) });
      if (!r.ok) return r;
      if (!similar && arr(right,'similar').includes(leftId)) { const r2 = await patch(ctx,right,{ similar: arr(right,'similar').filter(id => id !== leftId) }); if (!r2.ok) return r2; }
      return ok(null);
    }, undefined, true); },
    async getHighlightPicture(file) { const ctx = await context(); if (!ctx || !/^[^/\\]+\.(png|jpe?g|webp)$/i.test(file)) return null; try { const data = await readBytes(ctx.root,'Highlights/pictures/'+file); return data ? 'data:image/'+(file.match(/\.jpe?g$/i) ? 'jpeg' : file.split('.').at(-1))+';base64,'+data.bytes.toString('base64') : null; } catch { return null; } },
    async getZoteroStatus() {
      const folder = (await readSettings()).zoteroFolder;
      // Only a paper in the last Zotero snapshot can have new notes.
      if (!snapshot || phoneBox) return { folder, checkedAt: null, papersWithNewNotes: 0, problem: zoteroProblem };
      const ctx = await context();
      const cards = ctx ? await Promise.all((await indexWorkspace(ctx)).notes.filter(n => n.kind === 'paper').map(n => card(ctx,n))) : [];
      return { folder, checkedAt: snapshot?.checkedAt ?? null, papersWithNewNotes: cards.filter(c => c.newNotes).length, problem: zoteroProblem };
    },
    async findZotero() {
      if (who === 'agent') return fail('notAllowed','Agents cannot change settings.');
      const expected = await readSettings();
      const folder = await zotero.findZotero();
      if (!folder) return fail('zoteroMissing','Zotero folder not found.');
      if (!await saveSettings({ zoteroFolder: folder }, expected)) return changed();
      invalidateZotero(folder);
      return desk.checkZotero();
    },
    async checkZotero() {
      const folder = (await readSettings()).zoteroFolder;
      // A press that comes while a copy is being read shares it.
      if (folder && reading?.folder === folder) return reading.result;
      const result = readZotero(folder).finally(() => { if (reading?.result === result) reading = null; });
      if (folder) reading = { folder, result };
      return result;
    },
    async getZoteroReading() {
      let folder = (await readSettings()).zoteroFolder;
      if (!folder) return fail('zoteroMissing', 'Choose a Zotero folder.');
      while (lightRead) {
        if (lightRead.folder === folder && lightRead.generation === zoteroGeneration) return lightRead.result;
        await lightRead.result.catch(() => null);
        folder = (await readSettings()).zoteroFolder;
        if (!folder) return fail('zoteroMissing', 'Choose a Zotero folder.');
      }
      const generation = zoteroGeneration;
      const run = (async (): Promise<Result<ZoteroReading>> => {
        const result = await zotero.getZoteroReading(folder);
        if ((await readSettings()).zoteroFolder !== folder) return changed();
        if (!result.ok || !snapshot || snapshot.folder !== folder) return result;
        const copyMap = new Map(result.value.copies?.map(group => [zoteroKey(group[0]!), group]) ?? []);
        const unseenOpen = result.value.open.filter(ref => {
          const group = copyMap.get(zoteroKey(ref)) ?? [ref];
          return !group.some(copy => snapshot!.copiesByKey.has(zoteroKey(copy)));
        }).length;
        return unseenOpen ? ok({ ...result.value, unseenOpen }) : result;
      })().finally(() => { if (lightRead?.result === run) lightRead = null; });
      lightRead = { folder, generation, result: run };
      return run;
    },
    async listZoteroCollections() { return snapshot ? zotero.listZoteroCollections(snapshot) : []; },
    async listZoteroPapers(collection) {
      if (!snapshot) return [];
      const source = snapshot;
      const idx = await index(), ctx = await context();
      if (source !== snapshot || (await readSettings()).zoteroFolder !== source.folder) return [];
      const notes = papersByKey(idx, source);
      return Promise.all(zotero.listZoteroPapers(source,collection).map(async p => {
        const n = notes.get(zoteroKey(p.ref));
        const c = n && ctx ? await card(ctx,n) : null;
        return { ...p,paperId:c?.id ?? null,status:c?.status ?? null,hasNotes:c?.hasNotes ?? false,newNotes:c?.newNotes ?? false };
      }));
    },
    async importPaperNotes(ref) {
      return inTurn(async () => {
        const checked = await desk.checkZotero();
        return checked.ok ? importNotes(ref) : checked;
      });
    },
    async updatePaperNotes(refs) {
      return inTurn(async () => {
        const checked = await desk.checkZotero();
        if (!checked.ok) return checked;
        const results: Result<NotesImport>[] = [];
        for (const ref of refs) results.push(await importNotes(ref));
        return ok(results);
      });
    },
    async previewVaultImport(source) {
      if (who === 'agent') return fail('notAllowed', 'Only the user can import a vault.');
      try { const ctx = await context(); return ctx ? ok(await vaultImport.previewVaultImport(ctx, source)) : fail('noDesk', 'Open a desk first.'); }
      catch (error) { return fail('storage', String(error)); }
    },
    async runVaultImport(source) {
      if (who === 'agent') return fail('notAllowed', 'Only the user can import a vault.');
      return mutate(async ctx => ok(await vaultImport.runVaultImport(ctx, source)));
    },
    async listAiLog() { return byNewest((await index()).notes.filter(n => n.kind === 'aiLog').map(ai), a => a.when); },
    async logDone(e) { return mutate(async ctx => { const r = await add(ctx,'AI log',e.done,{ when: new Date().toISOString(), done: e.done, check: e.check ?? '', project: e.project ?? '' }, e.check ? '- [ ] '+e.check+'\n' : ''); return r.ok ? ok(ai(r.value)) : r; }); },
    async listActivity() {
      const ctx = await context(); if (!ctx) return [];
      const list = await records(ctx);
      const idx = list.some(r => !r.undone && isRemoval(r)) ? await indexWorkspace(ctx) : null;
      return Promise.all(list.reverse().map(async r => {
        let canUndo = false;
        if (!r.undone) {
          if (isRemoval(r)) {
            canUndo = (await planRemovalUndo(ctx, idx!, r)).ok;
          } else {
            const place = await placeOf(ctx, r);
            canUndo = !!place && !!r.after && (!r.before || await readHistory(ctx,r.before) !== null) && ((await readBytes(place.root,r.path).catch(() => null))?.version ?? null) === r.after && (!r.renamedFrom || !await existsCaseInsensitive(ctx,r.renamedFrom));
          }
        }
        return { id:r.id, at:r.at, summary:r.summary,path:r.path,noteId:r.noteId,undone:r.undone,canUndo };
      }));
    },
    async undoActivity(id) {
      if (who === 'agent') return fail('notAllowed','Only the user can undo changes.');
      return mutate(async (ctx, idx) => {
        const entries = await records(ctx); const r = entries.find(e => e.id === id); if (!r || r.undone) return missing();
        if (isRemoval(r)) {
          const plan = await planRemovalUndo(ctx, idx, r);
          if (!plan.ok) return plan;
          const written: { path: string; version: string }[] = [];
          for (const f of plan.value) {
            const saved = await replaceFile(ctx, f.path, f.bytes, null);
            if (!saved.ok) {
              for (const prev of written.reverse()) await removeFile(ctx, prev.path, prev.version).catch(() => undefined);
              return saved;
            }
            written.push({ path: f.path, version: saved.value });
          }
          r.undone = true; await atomicWrite(activityFile(ctx),Buffer.from(entries.map(e=>JSON.stringify(e)).join('\n')+'\n')); return ok(null);
        }
        if (r.linked) {
          const place = await placeOf(ctx, r);
          const bytes = r.before && await readHistory(ctx, r.before);
          if (!place || !bytes || !r.after || (await readBytes(place.root, r.path))?.version !== r.after) return changed();
          const restored = await replaceLinked(place, r.path, bytes, r.after);
          if (!restored.ok) return restored;
          r.undone = true; await atomicWrite(activityFile(ctx),Buffer.from(entries.map(e=>JSON.stringify(e)).join('\n')+'\n')); return ok(null);
        }
        if (((await readBytes(ctx.root,r.path))?.version ?? null) !== r.after || !r.after) return changed();
        if (r.renamedFrom) {
          if(await existsCaseInsensitive(ctx,r.renamedFrom)) return changed();
          const bytes=r.before && await readHistory(ctx,r.before); if(!bytes) return missing();
          const restored=await replaceFile(ctx,r.renamedFrom,bytes,null); if(!restored.ok) return restored;
          const removed=await removeFile(ctx,r.path,r.after); if(!removed.ok) { await removeFile(ctx,r.renamedFrom,restored.value); return removed; }
          r.undone=true; await atomicWrite(activityFile(ctx),Buffer.from(entries.map(e=>JSON.stringify(e)).join('\n')+'\n')); return ok(null);
        }
        const result = r.before ? await (async () => { const bytes = await readHistory(ctx,r.before!); return bytes ? replaceFile(ctx,r.path,bytes,r.after) : missing(); })() : await removeFile(ctx,r.path,r.after);
        if (!result.ok) return result;
        r.undone = true; await atomicWrite(activityFile(ctx),Buffer.from(entries.map(e=>JSON.stringify(e)).join('\n')+'\n')); return ok(null);
      });
    },
    async getSyncState() {
      const state = await (await syncService()).getSyncState();
      return downloadProgress ? { ...state, status: 'syncing', progress: downloadProgress } : state;
    },
    async previewStorage(target) { return (await syncService()).previewStorage(target); },
    async connectStorage(target) {
      if(who==='agent') return fail('notAllowed','Agents cannot connect storage.');
      const expected = await desk.getSettings();
      const service=await syncService(expected), result=await service.connectStorage(target);
      if (result.ok) {
        const settings = await saveSettings({ storage: target }, expected);
        if (!settings) return changed();
        const ctx = settings.folder ? await openWorkspace(settings.folder) : null;
        // Keep the completed service and its progress. A first connection is already a full sync.
        if (sync === service) {
          syncKey = syncIdentity(ctx, settings);
          service.start(true);
        }
        notify();
      }
      return result;
    },
    async disconnectStorage() {
      if(who==='agent') return fail('notAllowed','Agents cannot disconnect storage.');
      const expected = await desk.getSettings();
      const r=await (await syncService(expected)).disconnectStorage();
      if(r.ok && !await saveSettings({storage:null}, expected)) return changed();
      // The screens were told before this was saved, and would go on showing the storage.
      notify();
      return r;
    },
    async openSyncedDesk(target,folder) { return download(target,folder); },
    async cancelDownload() {
      if (who === 'agent') return fail('notAllowed', 'Agents cannot cancel downloads.');
      downloadAbort?.abort();
      return ok(null);
    },
    async signInGoogleDrive() {
      if (!googleDrive) return unavailable();
      try { const account = await googleDrive.signIn(); notify(); return ok(account); }
      catch (error) { return fail('storage', reason(error)); }
    },
    async signOutGoogleDrive() {
      if (!googleDrive) return unavailable();
      try {
        if ((await readSettings()).storage?.kind === 'googledrive') {
          const result = await desk.disconnectStorage(); if (!result.ok) return result;
        }
        await googleDrive.signOut(); notify(); return ok(null);
      } catch (error) { return fail('storage', reason(error)); }
    },
    async listGoogleDriveFolders() {
      if (!googleDrive) return unavailable();
      try { return ok(await googleDrive.folders()); } catch (error) { return fail('storage', reason(error)); }
    },
    async createGoogleDriveFolder() {
      if (!googleDrive) return unavailable();
      try { return ok(await googleDrive.createFolder()); } catch (error) { return fail('storage', reason(error)); }
    },
    async signInOneDrive() {
      if (!oneDrive || who === 'agent') return unavailable();
      try { const account = await oneDrive.signIn(); notify(); return ok(account); }
      catch (error) { return fail('storage', reason(error)); }
    },
    async signOutOneDrive() {
      if (!oneDrive || who === 'agent') return unavailable();
      try {
        if ((await readSettings()).storage?.kind === 'onedrive') {
          const result = await desk.disconnectStorage();
          if (!result.ok) return result;
        }
        await oneDrive.signOut(); notify(); return ok(null);
      } catch (error) { return fail('storage', reason(error)); }
    },
    async listOneDriveFolders(path) {
      if (!oneDrive || who === 'agent') return unavailable();
      try { return ok(await oneDrive.folders(path)); }
      catch (error) { return fail('storage', reason(error)); }
    },
    async findOneDriveDesks() {
      if (!oneDrive || who === 'agent') return unavailable();
      try { return ok(await oneDrive.findDesks()); }
      catch (error) { return fail('storage', reason(error)); }
    },
    async saveCopy(file) {
      try {
        const ctx = await context();
        if (!ctx) return fail('noDesk', 'Open a desk first.');
        // A PDF made outside the app goes into the copy too.
        if (!phoneBox) await drafts.shareAll().catch(() => undefined);
        await saveCopy(ctx, file);
        return ok(null);
      } catch (error) { return fail('storage', reason(error)); }
    },
    async previewCopy(file) {
      try { return await previewCopy(await context(), file); }
      catch (error) { return fail('storage', reason(error)); }
    },
    async bringCopy(file, folder) {
      try {
        const ctx = await context();
        const brought = await bringCopy(ctx, file, folder);
        // Also when not all of it could be brought in.
        if (ctx) { notify(); sync?.localChanged(); }
        if (!brought.ok) return brought;
        const opened = ctx ? null : await open(brought.value);
        return opened && !opened.ok ? opened : ok(null);
      } catch (error) { return fail('storage', reason(error)); }
    },
    async syncNow() {
      if (who === 'agent' && (await readSettings()).syncMode === 'manual') return fail('notAllowed', 'Only the user can press Sync in manual mode.');
      if (who === 'agent' && (await readSettings()).storage?.kind === 'googledrive') return fail('notAllowed', 'Sync Google Drive in the app.');
      if (who === 'agent' && (await readSettings()).storage?.kind === 'onedrive') return fail('notAllowed', 'Sync OneDrive in the app.');
      const service = await syncService();
      phoneBox?.lookAnew();
      return who === 'agent' ? service.syncNow() : service.pressed();
    },
    async checkEveryFile() {
      return who === 'agent' ? fail('notAllowed', 'Check every file in the app.') : (await syncService()).syncNow(true);
    },
    async setUpPhone() {
      if (who === 'agent') return fail('notAllowed', 'Only the user can set up a phone.');
      try {
        const service = await syncService(), beside = await besideStorage();
        if (!box || !beside) return noRoom();
        const started = await box.setUp(beside);
        const synced = await service.syncNow();
        notify();
        return synced.ok || synced.problem.code === 'busy' ? ok(started) : synced;
      } catch (error) { return fail('storage', reason(error)); }
    },
    async phoneStatus() {
      await syncService();
      if (phoneBox) {
        const { storage, folder, deskId } = await readSettings();
        const on = storage?.kind === 'box';
        return { on, folder: null, lastFromPhone: null, lastFromComputers: null, ...on && folder && deskId ? await phoneBox.status(deskId) : {} };
      }
      return await box?.status() ?? { on: false, folder: null, lastFromPhone: null };
    },
    async removePhone() {
      if (who === 'agent') return fail('notAllowed', 'Only the user can remove phone sync.');
      try {
        await syncService();
        const ctx = await context(), beside = await besideStorage(), own = box;
        if (!ctx || !own || !beside) return noRoom();
        const removed = await withLock(ctx.deskId + '-sync', () => own.remove(beside));
        notify();
        return removed;
      } catch (error) { return fail('storage', reason(error)); }
    },
    async approveRemovals(id) { return who==='agent' ? fail('notAllowed','Only the user can approve removals.') : (await syncService()).approveRemovals(id); },
    async listConflicts() { return (await syncService()).listConflicts(); },
    async resolveConflict(id,choice,version,copyVersion,merged) { return who==='agent' ? fail('notAllowed','Only the user can resolve conflicts.') : (await syncService()).resolveConflict(id,choice,version,copyVersion,merged); },
    async overview() {
      const [tasks, works, papers, aiDid, meetings, thoughts, idx] = await Promise.all([desk.listTasks({}),desk.listWork(),desk.listPapers({}),desk.listAiLog(),desk.listMeetings(),desk.listThoughts(),index()]);
      return { doNow:tasks.filter(t=>t.due && t.due<=day(7)).sort((a,b)=>a.due!.localeCompare(b.due!)),workingOn:works.filter(w=>w.status==='now'),comingUp:works.filter(w=>w.status==='next').concat(works.filter(w=>w.status==='later')),reading:papers.filter(p=>p.status==='reading'),planned:papers.filter(p=>p.status==='planned'),toExplore:idx.notes.filter(n=>n.kind==='paper').flatMap(explore),aiDid:aiDid.slice(0,5),meetings:meetings.slice(0,5),thoughts:thoughts.slice(0,5) };
    },
    subscribe(listener) { listeners.add(listener); void place.finishMove({ trash }).then(watchCurrent).then(() => syncService()).catch(() => undefined); return () => { listeners.delete(listener); if (!listeners.size) { calendars.stop(); stopWatch?.(); stopWatch=undefined; watchedRoot=null; } }; },
  };
  const noRoom = () => fail('invalid', 'Connect a storage folder first, one that is not the top of the storage.');
  async function besideStorage() {
    const { storage } = await readSettings();
    return !storage || storage.kind === 'box' ? null : remoteOf(storage).beside?.() ?? null;
  }
  function remoteOf(target: StorageTarget): Remote {
    if (target.kind === 'box') {
      if (!phoneBox) throw new Error('Choose the three files again.');
      return phoneBox.remote(null);
    }
    return target.kind === 'onedrive' ? oneDrive!.remote(target.path) : target.kind === 'googledrive' ? googleDrive!.remote(target.path) : new FolderRemote(resolve(target.path));
  }
  async function download(target: StorageTarget, folder: string): Promise<Result<WorkspaceSettings>> {
    if (who==='agent') return fail('notAllowed','Agents cannot open desks.');
    if (target.kind==='onedrive' && !oneDrive || target.kind==='googledrive' && !googleDrive) return unavailable();
    if (downloadAbort) return fail('busy', 'A download is already running.');
    const controller = new AbortController();
    downloadAbort = controller;
    downloadProgress = { completed: 0, total: 0, text: 'Looking at the storage…' };
    notify();
    try {
      const root=resolve(folder);
      if (target.kind === 'folder') {
        const remoteRoot = resolve(target.path);
        if (root===remoteRoot || root.startsWith(remoteRoot+sep) || remoteRoot.startsWith(root+sep)) return fail('invalid','Choose separate folders.');
      }
      const remote = remoteOf(target);
      const expected = await desk.getSettings();
      const downloaded = await downloadDesk(remote, root, undefined, {
        signal: controller.signal,
        onProgress(completed, total) {
          downloadProgress = {
            completed,
            total,
            text: total > 0 ? `Downloading ${Math.min(completed + 1, total)} of ${total}` : 'Looking at the storage…',
          };
          notify();
        },
      });
      if (!downloaded.ok) return downloaded;
      const settings = await saveSettings({ folder: downloaded.value.root, deskId: downloaded.value.deskId, storage: target }, expected);
      if (!settings) return changed();
      steps.of(downloaded.value.root);
      await watchCurrent();
      await syncService();
      notify();
      return ok(settings);
    } catch(error) { return fail('storage', reason(error)); }
    finally {
      downloadAbort = null;
      downloadProgress = undefined;
      notify();
    }
  }
  if (onLifecycle && who === 'user') {
    const run = async (when: 'resume' | 'leave' | 'online') => {
      await (await syncService()).trigger(when).catch(() => undefined);
    };
    onLifecycle({ resume: () => run('resume'), leave: () => run('leave'), online: () => run('online') });
  }
  async function open(folder: string): Promise<Result<WorkspaceSettings>> {
    if (who === 'agent') return fail('notAllowed','Agents cannot open desks.');
    try {
      const ctx = await openWorkspace(folder);
      const before = await readSettings();
      // The same desk, at its place or found elsewhere, keeps its storage. A second copy of it does not:
      // two copies taking turns would remove each other's notes there.
      const same = before.deskId === ctx.deskId && !!before.folder;
      const found = same && before.folder !== ctx.root && !await openWorkspace(before.folder!).then(old => old.deskId === ctx.deskId, () => false);
      const keep = same && (before.folder === ctx.root || found);
      if (found) {
        await withLock(ctx.deskId, () => place.followLinks(ctx.deskId, before.folder!, ctx.root));
        // It may be an older copy: sync starts as a first connection, which never removes anything.
        await rm(join(deskStateDir(ctx.deskId), 'base.json'), { force: true });
      }
      const settings = (await saveSettings({ folder: ctx.root, deskId: ctx.deskId, storage: keep ? before.storage : null }))!;
      steps.of(ctx.root);
      await watchCurrent(); await syncService(); notify(); return ok(settings);
    } catch(error) { return fail('storage',reason(error)); }
  }
  const reads = new Set<keyof Desk>(['listDrafts', 'getDraft', 'readDraftFile', 'overview', 'search', 'readNote', 'listTasks', 'listWork', 'listMeetings', 'listThoughts', 'listPapers', 'getPaper', 'getPaperGraph', 'getWorkGraph', 'listAiRequests', 'getPaperNotes', 'getPaperText', 'getHighlightPicture', 'getZoteroStatus', 'getZoteroReading', 'listZoteroCollections', 'listZoteroPapers', 'listAiLog', 'listBrokenFiles', 'listActivity', 'getSyncState', 'listConflicts']);
  const writes = new Set<keyof Desk>(['editDraftFile', 'makeDraftPdf', 'addTask', 'setTaskDone', 'setTaskDue', 'setTaskLinks', 'makeTask', 'addWork', 'updateWork', 'setWorkLink', 'addMeeting', 'updateMeeting', 'writeOccurrence', 'addThought', 'updateThought', 'updatePaper', 'savePaperSummary', 'saveMyNotes', 'addPaperNote', 'addToExplore', 'removeToExplore', 'setSimilar', 'importPaperNotes', 'logDone', 'syncNow']);
  const full = new Set<keyof Desk>(['removeNote', 'removeTask', 'editNote', 'skipOccurrence', 'addDraft', 'updateDraft', 'linkDraftFolder', 'setDraftFiles', 'keepDraftVersion']);
  return new Proxy(desk, {
    get(target, property: keyof Desk) {
      if (typeof target[property] !== 'function') return undefined;
      const method = target[property].bind(target);
      if (property === 'subscribe') {
        if (who === 'agent') return () => { throw new AgentAccessError(); };
        return method;
      }
      const call = async (...args: unknown[]) => {
        await place.finishMove({ trash });
        const settings = await readSettings();
        invalidateZotero(settings.zoteroFolder);
        if (who === 'agent') {
          const read = reads.has(property) || property === 'checkZotero';
          const write = writes.has(property);
          const needFull = full.has(property);
          if (needFull && settings.agentAccess !== 'full') return fail('notAllowed', 'Turn on Full access for agents in Settings.');
          if ((!read && !write && !needFull) || settings.agentAccess === 'off' || (write && settings.agentAccess !== 'write' && settings.agentAccess !== 'full')) {
            if (reads.has(property) || property === 'getSettings' || property === 'listReminders') throw new AgentAccessError();
            return fail('notAllowed', 'Change agent access in Settings.');
          }
        }
        return (method as (...args: unknown[]) => unknown)(...args);
      };
      if (property !== 'undo' && property !== 'redo') return call;
      return (...args: unknown[]) => {
        const done = turning.then(() => call(...args));
        turning = done.catch(() => undefined);
        return done;
      };
    },
  });
}

export class AgentAccessError extends Error {
  constructor() { super('Change agent access in Settings.'); }
}
