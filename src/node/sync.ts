import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { platform } from 'node:os';
import { atomicWrite, deskStateDir, dropGenerated, emptyFolder, hashBytes, historyEntries, isMissing, readBytes, readVersion, replaceFile, removeFile, safePath, withLock } from './files';
import type { FileContext } from './files';
import { checkFileFolder, checkFileNames, checkNames, conflictPath, FOLDER_BATCH_SIZE, FolderRemote, PhoneUnavailable, StorageWait, changing, listFolder, nameClashes } from './remotes/folder';
import type { Remote, RemoteFile } from './remotes/folder';
import { closeFence, kindOf, originalPath, parseNote } from '../core/notes';
import { calendarIdOf } from '../core/calendarFile';
import { forgetCalendar } from './calendars';
import { sharedPdf } from '../core/draftPdf';
import { matchesPdf, removalLimit, syncPlan } from '../core/syncPlan';
import type { ConflictChoice, Result, StoragePreview, StorageTarget, SyncConflict, SyncState, Version } from '../shared/types';
import { mediaUsed } from '../core/media';
import { asOwnNote, isPaper, listTwins, resolveTwin, stillWanted, withoutRenames, type ReadSide } from './sameNote';
import { refuseNewer } from './workspace';
import type { BoxStep, ComputerBox } from './box';

export type { Remote, RemoteFile } from './remotes/folder';
type Base = { deskId: string; remoteId: string; files: Record<string, Version>; hints?: Record<string, { hint: string; version: Version }>; lastFull?: number;
  /** What the last run left for the next one. */
  left?: string[];
  /** What was about to go to the other side (`true`: come from there) when this was written. */
  moving?: Record<string, { version: Version; here: boolean }> };
/** Which version is where. Without the content: a whole desk of pictures does not fit in a phone's memory. */
export type Snapshot = Map<string, RemoteFile>;
const WEEK = 7 * 86_400_000;
const NOTHING = Buffer.alloc(0);
export type Plan = { rel: string; local: RemoteFile | null; remote: RemoteFile | null; base: Version | null };
/** A file changed after it was planned: its path is left for the next pass. */
class Moved extends Error {}
const OTHER_DESK = 'This folder belongs to another desk. Two desks cannot share it.';
class OtherDesk extends Error {
  constructor() { super(OTHER_DESK); }
}
function written(result: Result<unknown>): void {
  if (!result.ok && result.problem.code === 'changed') throw new Moved();
  unwrap(result);
}

function ok<T>(value: T): Result<T> { return { ok: true, value }; }
function error(message: string, code: 'storage' | 'changed' | 'busy' | 'invalid' | 'offline' | 'otherDesk' = 'storage'): Result<never> {
  return { ok: false, problem: { code, message } };
}
function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
}
function message(cause: unknown): string { return cause instanceof Error ? cause.message : 'Sync failed'; }

/** Slow mounts gain from several files at once. A phone does not, and has no room for them. */
const AT_ONCE = platform() === 'android' ? 1 : FOLDER_BATCH_SIZE;
async function parallel<T, U>(items: T[], fn: (item: T) => Promise<U>, progress?: (completed: number, total: number) => void): Promise<U[]> {
  const result: U[] = [];
  for (let i = 0; i < items.length; i += AT_ONCE) {
    result.push(...await Promise.all(items.slice(i, i + AT_ONCE).map(fn)));
    progress?.(result.length, items.length);
  }
  return result;
}
async function readRemote(remote: Remote, rel: string): Promise<RemoteFile | null> {
  for (let i = 0; ; i++) {
    try { return await remote.read(rel); }
    catch (cause) { if (i === 2) throw cause; }
  }
}
async function snapshot(names: string[], read: (rel: string) => Promise<RemoteFile | null>, progress?: (completed: number, total: number) => void): Promise<Snapshot> {
  checkNames(names);
  const entries = await parallel(names, async rel => {
    const file = await read(rel);
    if (!file) throw new Error('File disappeared during listing: ' + rel);
    if (hashBytes(file.bytes) !== file.version) throw new Error('File hash differs: ' + rel);
    return [rel, { ...file, bytes: NOTHING }] as const;
  }, progress);
  return new Map(entries);
}
const isMedia = (rel: string) => rel.startsWith('Media/');
const isLarge = (rel: string) => isMedia(rel) || !!sharedPdf(rel);
const largeLast = (a: string, b: string) => Number(isLarge(a)) - Number(isLarge(b));
/** Only what each file is, not its content: on a phone this is done after every few words. */
async function scanLocal(root: string, names: string[]): Promise<Snapshot> {
  checkNames(names);
  return new Map(await parallel(names, async rel => {
    const version = await readVersion(root, rel);
    if (!version) throw new Error('File disappeared during listing: ' + rel);
    return [rel, { bytes: NOTHING, version }] as const;
  }));
}
function deskId(file: RemoteFile | null): string | null {
  if (!file) return null;
  const value: unknown = JSON.parse(file.bytes.toString('utf8'));
  refuseNewer((value as { version?: unknown } | null)?.version);
  if (typeof value !== 'object' || value === null || !('id' in value) ||
    typeof value.id !== 'string' || !('version' in value) || value.version !== 1) {
    throw new Error('Invalid desk.json');
  }
  return value.id;
}
const version = (file: RemoteFile | null) => file?.version ?? null;
const action = (p: Plan) => syncPlan(p.rel, p.base, version(p.local), version(p.remote));
const generated = (p: Plan) => !!p.base && matchesPdf(p.rel, p.base);
const removes = (p: Plan) => ['removeLocal', 'removeRemote'].includes(action(p));
/** Removals last: a renamed note is there under its new name before the old one goes. A paper before what belongs to it. */
const phase = (p: Plan) => !removes(p) ? 0 : isPaper(p.rel) ? 1 : 2;
const removal = (p: Plan) => JSON.stringify([p.rel, action(p), p.base, version(p.local), version(p.remote)]);
/** `seen` keeps what each version of a note uses, for the next file. */
async function usedHere(root: string, media: string, seen: Map<string, string[]>): Promise<boolean> {
  for (const rel of await listFolder(root, true)) {
    const note = rel.endsWith('.md') && await readBytes(root, rel);
    if (!note) continue;
    const key = rel + '\n' + note.version;
    const uses = seen.get(key) ?? mediaUsed(note.bytes.toString('utf8'), rel);
    seen.set(key, uses);
    if (uses.includes(media)) return true;
  }
  return false;
}
const clashMessage = (pairs: [string, string][]) => 'Names differ only by case or Unicode: ' + pairs.map(([a, b]) => a + ', ' + b).join('; ');
function plans(local: Snapshot, remote: Snapshot, base: Base, clashing: Set<string> = new Set()): Plan[] {
  const live = [...new Set([...local.keys(), ...remote.keys()])].filter(rel => !clashing.has(rel)).sort();
  checkFileNames(live);
  const names = [...new Set([...live, ...Object.keys(base.files).filter(rel => !clashing.has(rel))])].sort();
  return names.filter(rel => rel !== 'desk.json').map(rel => ({
    rel, local: local.get(rel) ?? null, remote: remote.get(rel) ?? null, base: Object.hasOwn(base.files, rel) ? base.files[rel] ?? null : null,
  }));
}
function importedAt(file: RemoteFile): number {
  try {
    const value: unknown = JSON.parse(file.bytes.toString('utf8'));
    if (typeof value !== 'object' || value === null || !('importedAt' in value) ||
      typeof value.importedAt !== 'string' || !Number.isFinite(Date.parse(value.importedAt))) throw new Error('Invalid import time');
    return Date.parse(value.importedAt);
  } catch { return -Infinity; }
}
/** Keep both for the loose tasks: one list, with the lines only the other side has added at the end. */
function bothTasks(kept: string, other: string): string {
  const spare = new Map<string, number>();
  for (const line of kept.split(/\r?\n/)) spare.set(line, (spare.get(line) ?? 0) + 1);
  const text = other.replace(/^\uFEFF/, '');
  // Leaving lines out would take a line from its code block, heading or parent task: such a file is added whole.
  const whole = /^(```|~~~|#{1,6}\s|[ \t]+\S)/m.test(text);
  const added = text.split(/\r?\n/).filter(line => {
    const left = spare.get(line) ?? 0;
    spare.set(line, left - 1);
    return whole || left <= 0;
  });
  while (added.length && !added.at(-1)) added.pop();
  if (!added.length) return kept;
  const eol = kept.includes('\r\n') ? '\r\n' : '\n';
  let head = kept && !kept.endsWith('\n') ? kept + eol : kept;
  // A code block left open would swallow what is added.
  const open = head.replace(/\r?\n$/, '');
  const closed = closeFence(open);
  if (closed !== open) head += closed.slice(open.length + 1) + eol;
  return head + added.join(eol) + eol;
}
const NOT_MERGED = 'The merged note cannot be read. Nothing was changed.';
/** Why these two versions cannot become the note `merged`; null: they can. */
function mergeProblem(rel: string, first: Buffer, second: Buffer, merged: string | undefined): string | null {
  const [a, b] = [first, second].map(bytes => {
    const raw = bytes.toString('utf8');
    return Buffer.from(raw).equals(bytes) ? parseNote(rel, raw, '') : null;
  });
  if (a && b && a.id !== b.id) return 'These are two different notes. Keep both.';
  const whole = a && b && merged !== undefined && Buffer.from(merged).length <= 5 * 1024 * 1024 && parseNote(rel, merged, '')?.id === a.id;
  return whole ? null : NOT_MERGED;
}
export function conflictInfo(copyPath: string): { path: string; device: string; at: string } | null {
  const match = /^(.*) \(conflict (.+) (\d{4}-\d{2}-\d{2}) (\d{2})(\d{2}) [a-f0-9]{6}\)(\.[^/]*)?$/.exec(copyPath);
  if (!match) return null;
  return { path: match[1] + (match[6] ?? ''), device: match[2]!, at: match[3] + 'T' + match[4] + ':' + match[5] + ':00Z' };
}

/** Was this once the content of that file here, or a conflict copy of it? `from`: and later than any of these. */
export async function history(ctx: FileContext): Promise<(rel: string, version: Version, from?: (Version | null)[]) => boolean> {
  const last = new Map((await historyEntries(ctx)).map((e, i) => [originalPath(e.path) + '\n' + e.version, i]));
  return (rel, version, from = []) => {
    const when = (v: Version | null) => last.get(originalPath(rel) + '\n' + v) ?? -1;
    return when(version) >= 0 && from.every(v => v === version || when(v) < when(version));
  };
}
/** The copy's version of a note, as a conflict of the one here. Once: a copy may be brought in again. */
export async function keepBeside(ctx: FileContext, rel: string, file: RemoteFile, as = conflictPath(rel, 'copy', file.version)): Promise<void> {
  for (const name of await listFolder(ctx.root)) {
    if (conflictInfo(name)?.path === rel && (await readBytes(ctx.root, name))?.version === file.version) return;
  }
  written(await replaceFile(ctx, as, file.bytes, null));
}

export interface DownloadOptions {
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
}

function checkDownload(remote: Remote): void {
  if (remote instanceof FolderRemote && remote.unreadable.size) {
    throw new Error(`Not everything could be read yet: ${[...remote.unreadable].sort()[0]}. Try again in a minute.`);
  }
}
type DownloadManifest = { identity: string; files: Record<string, { version: Version; hint?: string }> };

/**
 * Download and verify a whole desk before publishing the local folder or its base. For a copy by hand
 * there is no base; `copied` gets the versions instead. Resumes where it stopped when cancelled or interrupted.
 */
export async function downloadDesk(
  remote: Remote,
  folder: string,
  copied?: Record<string, Version>,
  options?: DownloadOptions,
): Promise<Result<FileContext>> {
  let staging: string | undefined;
  let keepStaging = false;
  try {
    const root = path.resolve(folder);
    await fs.mkdir(root, { recursive: true });
    if (!await emptyFolder(root)) return error('Choose an empty folder.', 'invalid');
    if (remote instanceof FolderRemote) {
      const other = await fs.realpath(remote.root);
      const local = await fs.realpath(root);
      if (local === other || local.startsWith(other + path.sep) || other.startsWith(local + path.sep)) return error('Choose separate folders.', 'invalid');
    }
    const paused = () => error('Download paused. Choose Download to continue where it stopped.', 'invalid');
    if (options?.signal?.aborted) return paused();
    const identity = await remote.identity?.() ?? remote.id;
    const marker = await readRemote(remote, 'desk.json');
    const id = deskId(marker);
    if (!marker || !id || !/^[a-zA-Z0-9_-]+$/.test(id)) return error('Storage has no valid desk.', 'invalid');
    const tag = hashBytes(Buffer.from(id + '\0' + remote.id)).slice(0, 16);
    const manifestFile = copied ? null : path.join(deskStateDir(id), 'download-' + tag + '.json');
    if (copied) {
      staging = await fs.mkdtemp(path.join(path.dirname(root), '.notebook-tmp-download-'));
    } else {
      staging = path.join(path.dirname(root), '.notebook-download-' + tag);
      keepStaging = true;
    }
    const ctx = { root: staging, deskId: id };
    return await withLock(id + '-sync', async () => {
      await remote.recover?.();
      const names = (await remote.list()).sort(largeLast);
      checkDownload(remote);
      checkNames(names);
      const hints = copied ? undefined : await remote.hints?.(names, true);
      let manifest: DownloadManifest = { identity, files: {} };
      let resumed = false;
      if (manifestFile) {
        try {
          const saved = JSON.parse(await fs.readFile(manifestFile, 'utf8')) as DownloadManifest;
          const stat = await fs.lstat(ctx.root).catch(() => null);
          if (saved.identity === identity && stat?.isDirectory()) {
            manifest = saved;
            resumed = true;
          }
        } catch { /* Start fresh. */ }
      }
      if (!resumed) {
        await fs.rm(ctx.root, { recursive: true, force: true });
        await fs.mkdir(ctx.root, { recursive: true });
      } else {
        const wanted = new Set(names), halfWritten: string[] = [];
        for (const existing of await listFolder(ctx.root, true, new Map(), halfWritten).catch(() => [] as string[])) {
          if (!wanted.has(existing)) {
            await fs.rm(path.join(ctx.root, existing), { force: true }).catch(() => undefined);
            delete manifest.files[existing];
          }
        }
        for (const rel of halfWritten) await fs.rm(path.join(ctx.root, rel), { force: true });
      }
      const saveManifest = async () => {
        if (manifestFile) await atomicWrite(manifestFile, Buffer.from(JSON.stringify(manifest)));
      };
      const files: Snapshot = new Map();
      let completed = 0;
      let dirty = 0;
      options?.onProgress?.(0, names.length);
      for (let i = 0; i < names.length; i += AT_ONCE) {
        if (options?.signal?.aborted) {
          await saveManifest();
          return paused();
        }
        const slice = names.slice(i, i + AT_ONCE);
        const batch = await Promise.all(slice.map(async rel => {
          const saved = resumed ? manifest.files[rel] : undefined;
          const hint = hints?.[rel];
          if (saved && remote.reliableHints && hint !== undefined && saved.hint === hint) {
            const onDisk = await readVersion(ctx.root, rel);
            if (onDisk === saved.version) {
              return [rel, { bytes: NOTHING, version: onDisk, revision: hint }, false] as const;
            }
          }
          if (options?.signal?.aborted) return null;
          const file = rel === 'desk.json' ? marker : await readRemote(remote, rel);
          if (!file) throw new Error('File disappeared during listing: ' + rel);
          if (hashBytes(file.bytes) !== file.version) throw new Error('File hash differs: ' + rel);
          const onDisk = resumed ? await readVersion(ctx.root, rel) : null;
          if (onDisk !== file.version) unwrap(await replaceFile(ctx, rel, file.bytes, onDisk));
          const rev = file.revision ?? hint;
          manifest.files[rel] = { version: file.version, hint: rev };
          return [rel, { bytes: NOTHING, version: file.version, revision: rev }, true] as const;
        }));
        for (const entry of batch) {
          if (!entry) {
            await saveManifest();
            return paused();
          }
          const [rel, meta, wrote] = entry;
          files.set(rel, meta);
          completed++;
          if (wrote) dirty++;
          if (wrote && (isLarge(rel) || dirty >= 10)) {
            await saveManifest();
            dirty = 0;
          }
        }
        options?.onProgress?.(completed, names.length);
      }
      if (dirty > 0) await saveManifest();
      if (options?.signal?.aborted) return paused();
      if (files.get('desk.json')?.version !== marker.version) {
        keepStaging = false;
        return error('Storage desk changed.', 'changed');
      }
      const checkedNames = await remote.list();
      checkDownload(remote);
      const checkedHints = copied ? undefined : await remote.hints?.(checkedNames, true);
      let verified = (await remote.identity?.() ?? remote.id) === identity &&
        version(await readRemote(remote, 'desk.json')) === marker.version &&
        checkedNames.length === files.size;
      if (verified && remote.reliableHints && checkedHints) {
        verified = checkedNames.every(rel => {
          const got = files.get(rel);
          const rev = got?.revision ?? hints?.[rel];
          return !!got && checkedHints[rel] !== undefined && rev === checkedHints[rel];
        });
      } else if (verified) {
        const checked = await snapshot(checkedNames, rel => readRemote(remote, rel));
        verified = checked.size === files.size && [...files].every(([rel, file]) => checked.get(rel)?.version === file.version);
      }
      if (!verified) {
        keepStaging = false;
        if (manifestFile) await fs.rm(manifestFile, { force: true }).catch(() => undefined);
        return error('Storage changed during download.', 'changed');
      }
      const finalCtx = { root, deskId: id };
      const base: Base = {
        deskId: id,
        remoteId: remote.id,
        files: Object.fromEntries([...files].filter(([rel]) => rel !== 'desk.json').map(([rel, file]) => [rel, file.version])),
        lastFull: Date.now(),
        hints: checkedHints && Object.fromEntries([...files].filter(([rel]) => checkedHints[rel] !== undefined)
          .map(([rel, file]) => [rel, { hint: checkedHints[rel]!, version: file.version }])),
      };
      if (!await emptyFolder(root)) {
        keepStaging = false;
        return error('Choose an empty folder.', 'invalid');
      }
      await remote.join?.();
      await fs.rmdir(root);
      await fs.rename(ctx.root, root);
      keepStaging = false;
      if (manifestFile) await fs.rm(manifestFile, { force: true }).catch(() => undefined);
      if (copied) Object.assign(copied, base.files);
      else await atomicWrite(path.join(deskStateDir(id), 'base.json'), Buffer.from(JSON.stringify(base)));
      return ok(finalCtx);
    });
  } catch (cause) { return error(message(cause)); }
  finally { if (staging && !keepStaging) await fs.rm(staging, { recursive: true, force: true }); }
}

export interface SyncOptions {
  deviceName: string;
  manual?: boolean;
  /** Periodic 10-minute timer. Off on phones, which sync on open, return, change, and leave. */
  backgroundTimer?: boolean;
  /** Debounce delay after a local change (ms). */
  changeDelay?: number;
  /**
   * A copy by hand (copies.ts): the storage is only read, the base is not kept, and in a conflict this
   * desk's version keeps the name. Says, once both sides are known, which version of a file is the older one.
   */
  agreed?: (local: Snapshot, remote: Snapshot) => Promise<Record<string, Version>>;
  /**
   * With `agreed`, for what a phone sent (box.ts): what it removed is removed here too, by the rules and
   * limits of any sync. Gives the name of a conflict copy, the same on every computer.
   */
  fromPhone?: (rel: string, version: Version) => string;
  /** On a phone: the three files it reads and writes. */
  phoneFiles?: () => Remote;
  /** On a computer: the three files beside the desk's storage, once phone sync is set up. */
  box?: ComputerBox;
  beforeRun?: () => Promise<void>;
  /** After a run that left nothing, so both sides agree. True: something was removed here, to be sent. */
  afterRun?: () => Promise<boolean>;
  /** After a press of Sync: how often, and how long, to look whether the phone's file has come (ms). */
  watchPhone?: { every: number; during: number };
  /** From how many bytes on files are announced as large. */
  large?: number;
  /** How long to wait for a storage that is still taking in changes, each time. */
  settle?: number;
  target?: StorageTarget | null;
  /** From the service before this one, when only a setting changed. */
  lastSyncAt?: string | null;
  /** Called on state changes and after each completed file. */
  onChange?: (state: SyncState) => void;
  onProgress?: (completed: number, total: number, phase: 'scan' | 'apply') => void;
  /** Optional provider factory for OneDrive or tests. */
  remote?: (target: StorageTarget) => Remote;
  oneDrive?: (target: { path: string }) => Remote;
  googleDrive?: (target: { path: string }) => Remote;
  /** For copies.ts: record what is about to be written, so that a stop part way can be finished. */
  beforeCopyWrite?: (rel: string, file: RemoteFile) => Promise<void>;
  afterCopyWrite?: () => Promise<void>;
  afterCopyConflict?: (rel: string, file: RemoteFile) => Promise<void>;
  /** Test interruption hook, called after each durable mutation. */
  afterStep?: (step: string) => void | Promise<void>;
}

/** Something of this name was there a moment ago, or is about to be. */
class Unsettled extends Error {
  constructor(readonly rel: string) { super('The storage is still changing: ' + rel); }
}
/** From here on the user is told that it can take a while. */
const LARGE = 20 * 1024 * 1024;
export class SyncService {
  private target: StorageTarget | null;
  private state: SyncState;
  private running = false;
  /** The removals the user agreed to. */
  private approval: Set<string> | null = null;
  private started = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private pending: ReturnType<typeof setTimeout> | null = null;
  private changesDuringConnection = false;
  private readonly backgroundTimer: boolean;
  private readonly changeDelay: number;
  constructor(private readonly ctx: FileContext | null, private readonly options: SyncOptions) {
    this.target = options.target ?? null;
    this.backgroundTimer = options.backgroundTimer ?? platform() !== 'android';
    this.changeDelay = options.changeDelay ?? (platform() === 'android' ? 3000 : 1500);
    this.state = { status: this.target ? 'idle' : 'off', lastSyncAt: options.lastSyncAt ?? null, problem: null, removals: null, conflicts: 0 };
  }
  get lastSyncAt(): string | null { return this.state.lastSyncAt; }
  private update(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onChange?.(this.state);
  }
  private remote(target: StorageTarget): Remote {
    if (this.options.remote) return this.options.remote(target);
    if (target.kind === 'box') {
      if (!this.options.phoneFiles) throw new Error('Choose the three files again.');
      return this.options.phoneFiles();
    }
    if (target.kind === 'googledrive') {
      if (!this.options.googleDrive) throw new Error('Google Drive is not available');
      return this.options.googleDrive(target);
    }
    if (target.kind === 'onedrive') {
      if (!this.options.oneDrive) throw new Error('OneDrive is not available');
      return this.options.oneDrive(target);
    }
    if (this.ctx) {
      const local = path.resolve(this.ctx.root);
      const other = path.resolve(target.path);
      if (local === other || local.startsWith(other + path.sep) || other.startsWith(local + path.sep)) {
        throw new Error('Desk and storage folders must be separate');
      }
    }
    return new FolderRemote(target.path);
  }
  private context(): FileContext {
    if (!this.ctx) throw new Error('No desk is open');
    return this.ctx;
  }
  private async step(name: string): Promise<void> { await this.options.afterStep?.(name); }
  private baseFile(): string { return path.join(deskStateDir(this.context().deskId), 'base.json'); }
  private copyBase: Base | undefined;
  /** After joining a copy: the version each file got. One that changed meanwhile is not there. */
  copyAgreed(): Record<string, Version> { return this.copyBase?.files ?? {}; }
  /** Something changed meanwhile and was left. */
  copyLeft(): boolean { return !!this.copyBase?.left?.length; }
  private async loadBase(remote: Remote | null): Promise<Base> {
    const empty: Base = { deskId: this.context().deskId, remoteId: remote?.id ?? '', files: Object.create(null) as Record<string, Version> };
    if (this.options.agreed) return empty;
    try {
      const raw = JSON.parse(await fs.readFile(this.baseFile(), 'utf8')) as Base;
      if (raw.deskId !== empty.deskId || (remote && raw.remoteId !== remote.id)) return empty;
      for (const [rel, hash] of Object.entries(raw.files)) {
        if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid sync base');
        empty.files[rel] = hash;
      }
      empty.hints = raw.hints;
      empty.lastFull = raw.lastFull;
      empty.left = raw.left;
      empty.moving = raw.moving;
      return empty;
    } catch (cause) { if (isMissing(cause)) return empty; throw cause; }
  }
  private async saveBase(base: Base): Promise<void> {
    if (this.options.agreed) this.copyBase = base;
    else await atomicWrite(this.baseFile(), Buffer.from(JSON.stringify(base)));
    await this.step('base');
  }
  private async verifySeparate(remote: Remote): Promise<void> {
    if (!this.ctx || !(remote instanceof FolderRemote)) return;
    const [local, other] = await Promise.all([fs.realpath(this.ctx.root), fs.realpath(remote.root)]);
    if (local === other || local.startsWith(other + path.sep) || other.startsWith(local + path.sep)) {
      throw new Error('Desk and storage folders must be separate');
    }
  }
  private progress(completed: number, total: number, phase: 'scan' | 'apply', verb = 'Syncing'): void {
    if (phase === 'apply' && total > 0 && this.state.status === 'syncing') {
      this.update({ progress: { completed, total, text: verb + ' ' + Math.min(completed + 1, total) + ' of ' + total } });
    }
    this.options.onProgress?.(completed, total, phase);
  }
  /** Said before they are moved: the cloud needs its time for them, whatever this app does. */
  private sayLarge(bytes: number): void {
    if (bytes >= (this.options.large ?? LARGE) && bytes > (this.state.large ?? 0)) this.update({ large: bytes });
  }
  private lookingAtStorage(): void {
    this.update({ status: 'syncing', problem: null, removals: null, progress: { completed: 0, total: 0, text: 'Looking at the storage…' } });
  }
  private async scan(remote: Remote, base?: Base, force = true, allowClashes = false, marker?: RemoteFile): Promise<{ local: Snapshot; remote: Snapshot; clashing: Set<string>; clashes: [string, string][] }> {
    await this.verifySeparate(remote);
    const ctx = this.ctx;
    const names = await remote.list();
    if (!base) checkDownload(remote);
    const localNames = ctx ? await listFolder(ctx.root, allowClashes) : [];
    const live = [...new Set([...localNames, ...names])].sort();
    const { clashing, pairs } = allowClashes ? nameClashes(live) : { clashing: new Set<string>(), pairs: [] as [string, string][] };
    if (!allowClashes) checkNames(names);
    else {
      if (clashing.has('desk.json')) checkNames(live);
      checkFileFolder(live);
    }
    const readableRemote = names.filter(rel => !clashing.has(rel));
    const readableLocal = localNames.filter(rel => !clashing.has(rel));
    const hints = await remote.hints?.(readableRemote, true);
    const full = force;
    const local = ctx ? await scanLocal(ctx.root, readableLocal) : new Map<string, RemoteFile>();
    const read = async (rel: string) => {
      const known = rel === 'desk.json' ? undefined : remote.version?.(rel);
      if (known) return [rel, { bytes: NOTHING, version: known }] as const;
      const cached = base?.hints?.[rel];
      // Cached hashes are used only for planning. Changed paths are read before applying.
      if (!full && rel !== 'desk.json' && hints && cached && hints[rel] !== undefined && cached.hint === hints[rel] &&
          cached.version === base?.files[rel]) {
        return [rel, { bytes: NOTHING, version: cached.version }] as const;
      }
      if (isLarge(rel) && remote instanceof FolderRemote) {
        const version = await readVersion(remote.root, rel);
        if (!version) throw new Unsettled(rel);
        return [rel, { bytes: NOTHING, version }] as const;
      }
      const file = rel === 'desk.json' && marker ? marker : await readRemote(remote, rel);
      if (!file || hashBytes(file.bytes) !== file.version) {
        if (remote instanceof FolderRemote) throw new Unsettled(rel);
        throw new Error(file ? 'File hash differs: ' + rel : 'File disappeared during listing: ' + rel);
      }
      return [rel, { ...file, bytes: NOTHING }] as const;
    };
    const entries = await parallel(readableRemote.filter(rel => !isLarge(rel)), read,
      done => this.progress(done, readableRemote.length, 'scan'));
    for (const rel of readableRemote.filter(isLarge)) {
      entries.push(await read(rel));
      this.progress(entries.length, readableRemote.length, 'scan');
    }
    const remoteFiles = new Map<string, RemoteFile>(entries);
    if (!allowClashes) checkFileNames([...local.keys(), ...remoteFiles.keys()]);
    if (base) {
      base.hints = hints && Object.fromEntries(entries.filter(([rel]) => hints[rel] !== undefined).map(([rel, file]) => [rel, { hint: hints[rel]!, version: file.version }]));
      if (full) base.lastFull = Date.now();
    }
    return { local, remote: remoteFiles, clashing, clashes: pairs };
  }
  async getSyncState(): Promise<SyncState> {
    const state = await this.ownState();
    // With no storage, nothing of the phone is waited for.
    const unread = this.target && (await this.options.box?.status().catch(() => null))?.unread;
    return unread ? { ...state, phoneUnread: true } : state;
  }
  private async ownState(): Promise<SyncState> {
    if (this.options.manual && this.target && this.ctx && this.state.status !== 'syncing') {
      const ctx = this.ctx;
      // The pending count uses only local data, including when cloud sign-in has expired.
      let remote: Remote | null = null;
      try { remote = this.remote(this.target); } catch { /* Use the last local base. */ }
      try {
        const base = await this.loadBase(remote);
        const local = await scanLocal(ctx.root, await listFolder(ctx.root));
        const names = new Set([...local.keys(), ...Object.keys(base.files)]);
        names.delete('desk.json');
        // A removal that waits, or a newer version in the storage, shows only in what the last run left.
        const left = new Set(base.left);
        const waiting = new Set([...names, ...left].filter(rel => left.has(rel) || version(local.get(rel) ?? null) !== (base.files[rel] ?? null))).size;
        return { ...this.state, waiting, conflicts: (await this.listConflicts()).length };
      } catch (cause) { return { ...this.state, status: 'error', problem: { code: 'storage', message: message(cause) } }; }
    }
    // No storage, but a copy by hand can leave conflicts too.
    if (!this.target && this.ctx) return { ...this.state, conflicts: (await this.listConflicts().catch(() => [])).length };
    return { ...this.state };
  }
  async previewStorage(target: StorageTarget): Promise<Result<StoragePreview>> {
    try {
      const remote = this.remote(target);
      const marker = await readRemote(remote, 'desk.json');
      const id = deskId(marker);
      if (id && this.ctx && id !== this.ctx.deskId) return error(OTHER_DESK, 'otherDesk');
      if (!this.ctx && !this.options.agreed) {
        const names = await remote.list();
        checkDownload(remote);
        if (!marker && names.length) return error('Storage has files but no desk.json', 'invalid');
        if (!marker) return ok({ upload: 0, download: 0, differ: 0, remoteIsNew: true, notes: 0, bytes: 0 });
        checkNames(names);
        checkFileNames(names);
        const files = names.filter(rel => rel !== 'desk.json');
        const sizes = await remote.sizes?.(files);
        const notes = files.filter(rel => !!kindOf(rel)).length;
        const bytes = sizes ? files.reduce((sum, rel) => sum + (sizes[rel] ?? 0), 0) : undefined;
        return ok({ upload: 0, download: files.length, differ: 0, remoteIsNew: false, notes, bytes });
      }
      const data = await this.scan(remote);
      if (!marker && data.remote.size) return error('Storage has files but no desk.json', 'invalid');
      const preview: StoragePreview = { upload: 0, download: 0, differ: 0, remoteIsNew: !marker };
      const files = await this.options.agreed?.(data.local, data.remote) ?? {};
      for (const p of plans(data.local, data.remote, { deskId: '', remoteId: remote.id, files })) {
        const next = action(p);
        if (next === 'upload') preview.upload++;
        else if (next === 'download') preview.download++;
        else if (next === 'conflict' || next === 'highlights') preview.differ++;
      }
      return ok(preview);
    } catch (cause) { return error(message(cause)); }
  }
  /**
   * What of this desk the desk in `target` lacks or holds with other words: notes, conflict copies, files,
   * kept versions of drafts (each once). Ids and import times are left out: two desks made from the same
   * notes give each its own.
   */
  async notThere(target: StorageTarget): Promise<Result<string[]>> {
    try {
      const ctx = this.context(), remote = this.remote(target);
      const words = (bytes: Buffer) => bytes.toString('utf8').replace(/\r\n/g, '\n')
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '').replace(/^id:.*\n/m, '').replace(/"importedAt": *"[^"]*"/, '').trim();
      const there = new Set(await remote.list());
      const lacking = new Set<string>();
      for (const rel of (await listFolder(ctx.root, true)).filter(rel => rel !== 'desk.json').sort()) {
        const name = /^Drafts\/versions\/[^/]+\/[^/]+/.exec(rel)?.[0] ?? rel;
        if (lacking.has(name)) continue;
        if (/\.(md|json)$/.test(rel)) {
          const here = words((await readBytes(ctx.root, rel))?.bytes ?? NOTHING);
          if (!here) continue;
          const other = there.has(rel) ? await readRemote(remote, rel) : null;
          if (!other || words(other.bytes) !== here) lacking.add(name);
          continue;
        }
        const here = await readVersion(ctx.root, rel);
        // An added file has its own hash in its name: the same name is the same file, without a download.
        const same = here && there.has(rel) && (rel.includes('-' + here.slice(0, 16)) ||
          (remote instanceof FolderRemote ? await readVersion(remote.root, rel) : version(await readRemote(remote, rel))) === here);
        if (!same) lacking.add(name);
      }
      return ok([...lacking]);
    } catch (cause) { return error(message(cause)); }
  }
  async connectStorage(target: StorageTarget): Promise<Result<SyncState>> {
    if (this.running) return error('Sync is running', 'busy');
    this.running = true;
    this.lookingAtStorage();
    try {
      const ctx = this.context();
      const remote = this.remote(target);
      return await withLock(ctx.deskId + '-sync', async () => {
        // A copy was read whole for the preview, and is again before the first change.
        if (!this.options.agreed) unwrap(await this.previewStorage(target));
        const marker = await readBytes(ctx.root, 'desk.json');
        if (deskId(marker) !== ctx.deskId || !marker) throw new Error('Invalid local desk.json');
        if (remote instanceof FolderRemote) await remote.useOwner(ctx.deskId);
        const remoteMarker = await readRemote(remote, 'desk.json');
        if (remoteMarker && deskId(remoteMarker) !== ctx.deskId) throw new OtherDesk();
        if (!remoteMarker && !await remote.replace('desk.json', marker.bytes, null)) throw new Error('Storage changed');
        await this.saveBase({ deskId: ctx.deskId, remoteId: remote.id, files: await remote.join?.() ?? {} });
        this.target = target;
        return await this.run(remote);
      });
    } catch (cause) { return this.fail(cause); }
    finally { this.running = false; }
  }
  async disconnectStorage(): Promise<Result<SyncState>> {
    if (this.running) return error('Sync is running', 'busy');
    this.stop();
    // No next run will come for what the last one left.
    if (this.ctx) {
      const { deskId } = this.ctx;
      await withLock(deskId, async () => {
        const base = await this.loadBase(null);
        if (base.left?.length) await this.saveBase({ ...base, left: [] });
      }).catch(() => undefined);
    }
    this.target = null;
    this.approval = null;
    this.update({ status: 'off', problem: null, removals: null });
    return ok(await this.getSyncState());
  }
  private fail(cause: unknown): Result<never> {
    const offline = ['ENOENT', 'EIO', 'ENETDOWN', 'ENOTCONN', 'ETIMEDOUT', 'EHOSTUNREACH'].includes((cause as NodeJS.ErrnoException)?.code || '');
    const result = error(message(cause), offline ? 'offline' : cause instanceof OtherDesk ? 'otherDesk' : 'storage');
    if (!result.ok) this.update({ progress: undefined, status: offline ? 'offline' : 'error', problem: result.problem, removals: null });
    return result;
  }
  /** One run at a time for a desk. What a phone sent is taken in as a part of one. */
  private alone<T>(run: () => Promise<T>): Promise<T> {
    return this.options.fromPhone ? run() : withLock(this.context().deskId + '-sync', run);
  }
  async syncNow(force = false, scheduled = false): Promise<Result<SyncState>> {
    if (!this.target) return error('Storage is not connected', 'invalid');
    if (this.running) return error('Sync is running', 'busy');
    this.running = true;
    try {
      const remote = this.remote(this.target);
      return await this.alone(() => this.run(remote, force, scheduled));
    } catch (cause) { this.approval = null; return this.fail(cause); }
    finally { this.running = false; }
  }
  private watching: ReturnType<typeof setTimeout> | null = null;
  /**
   * The user pressed Sync. What the phone sent may still be on its way through the cloud, a minute or two after the
   * phone was done: for a while its file is looked for, and taken in when it comes.
   */
  async pressed(): Promise<Result<SyncState>> {
    const { box, watchPhone: { every, during } = { every: 10_000, during: 90_000 } } = this.options;
    box?.lookAnew();
    const result = await this.syncNow();
    const until = Date.now() + during;
    const look = () => {
      if (this.watching) clearTimeout(this.watching);
      this.watching = null;
      if (!box || !this.target || Date.now() >= until) return;
      this.watching = setTimeout(() => {
        void (async () => {
          if (!this.running && this.target && this.state.status === 'idle') {
            const beside = this.remote(this.target).beside?.();
            if (beside && await box.news(beside)) await this.syncNow();
          }
        })().catch(() => undefined).finally(() => { if (this.watching) look(); });
      }, every);
      this.watching.unref();
    };
    if (result.ok && box && (await box.status()).on) look();
    return result;
  }
  /** Shared by every pass of this run, also after a change from the phone. */
  private storageWait!: StorageWait;
  /** What both sides hold after a run that left nothing; null after any other. */
  private settled: Record<string, Version> | null = null;
  /**
   * Another device has just replaced a note, and the mount shows the time in between: the old one is gone, the new
   * one not here yet. Look again from the start, a few times, before the user has to.
   */
  private async patiently(remote: Remote, force: boolean, scheduled = false): Promise<Result<SyncState>> {
    const checked = new Set<string>();
    for (let tries = 1; ; tries++) {
      try { return await this.once(remote, force, scheduled, checked); }
      catch (cause) {
        const rel = cause instanceof Unsettled ? cause.rel : remote instanceof FolderRemote ? remote.nameIn(cause) : null;
        if (!rel) throw cause;
        if (tries === 4) throw changing(rel);
        await this.storageWait.pause(5000, rel);
      }
    }
  }
  /** A run, and on a computer the files for the phone after it (box.ts). */
  private async run(remote: Remote, force = true, scheduled = false): Promise<Result<SyncState>> {
    this.storageWait = new StorageWait(waiting => {
      if (waiting) this.update({ status: 'syncing', progress: { completed: 0, total: 0, text: 'Waiting for the storage…' } });
      else if (this.state.status === 'syncing') this.lookingAtStorage();
    }, this.options.settle);
    if (remote instanceof FolderRemote) remote.wait = this.storageWait;
    // Without a word: the screens reload at each one, and the next line has one.
    this.state = { ...this.state, large: undefined };
    remote.onLarge = bytes => this.sayLarge(bytes);
    if (this.state.status !== 'syncing') this.lookingAtStorage();
    try { await this.options.beforeRun?.(); } catch { /* A draft may be unavailable. Sync the rest. */ }
    let result = await this.patiently(remote, force, scheduled);
    while (result.ok && this.state.status === 'idle' && await remote.finish?.()) result = await this.patiently(remote, false);
    if (result.ok && this.settled && await this.options.afterRun?.().catch(() => false)) result = await this.patiently(remote, false);
    const box = this.options.box, beside = box && remote.beside?.();
    if (!box || !beside) return result;
    for (let round = 0; result.ok && this.settled; round++) {
      let next: BoxStep;
      try {
        next = await box.run(beside, this.settled, (text, bytes = 0) => {
          this.update({ status: 'syncing', progress: { completed: 0, total: 0, text } });
          this.sayLarge(bytes);
        });
      } catch (cause) {
        if (!(cause instanceof PhoneUnavailable)) throw cause;
        this.update({ status: 'idle', progress: undefined, problem: { code: 'storage', message: cause.message }, conflicts: (await this.listConflicts()).length });
        return ok(await this.getSyncState());
      }
      if (next === 'done' || next === 'later' || round === 6) {
        this.update({ status: 'idle', progress: undefined, conflicts: (await this.listConflicts()).length });
        if (next !== 'done') this.localChanged();
        return ok(await this.getSyncState());
      }
      if (next !== 'again') {
        this.update({ progress: undefined, status: 'needsApproval', removals: next });
        return ok(await this.getSyncState());
      }
      result = await this.patiently(remote, false);
    }
    return result;
  }
  private async once(remote: Remote, force: boolean, scheduled: boolean, checked: Set<string>): Promise<Result<SyncState>> {
    this.settled = null;
    const ctx = this.context();
    if (this.state.status !== 'syncing') this.lookingAtStorage();
    const marker = await readRemote(remote, 'desk.json');
    if (!marker) throw new Error('The storage folder is missing or empty');
    if (deskId(marker) !== ctx.deskId) throw new OtherDesk();
    if (deskId(await readBytes(ctx.root, 'desk.json')) !== ctx.deskId) throw new Error('Local desk is missing');
    await this.verifySeparate(remote);
    if (remote instanceof FolderRemote) await remote.useOwner(ctx.deskId);
    await remote.recover?.();
    const base = await this.loadBase(remote);
    const data = await this.scan(remote, base, force || (scheduled && Date.now() - (base.lastFull ?? 0) >= WEEK), !this.options.agreed || !!this.options.fromPhone, marker);
    const folder = remote instanceof FolderRemote ? remote : null;
    // An unreadable folder also shields everything under it, including unsent edits here.
    if (folder?.unreadable.size) {
      for (const rel of [...data.local.keys(), ...Object.keys(base.files), ...Object.keys(base.moving ?? {})]) {
        if (folder.skipped(rel)) data.clashing.add(rel);
      }
    }
    if (this.options.agreed) Object.assign(base.files, await this.options.agreed(data.local, data.remote));
    if (base.moving) {
      // Stopped between a change and the note of it: what arrived is agreed, also where either side went on since.
      const old = await history(ctx);
      for (const [rel, { version: moved, here }] of Object.entries(base.moving)) {
        if (folder?.skipped(rel)) continue;
        delete base.moving[rel];
        const mine = version(data.local.get(rel) ?? null), theirs = version(data.remote.get(rel) ?? null);
        const arrived = here ? mine === moved || theirs === moved && old(rel, moved) && mine !== base.files[rel]
          : theirs === moved || theirs !== base.files[rel] && !!await remote.replaced?.(moved);
        if (arrived) base.files[rel] = moved;
      }
      if (!Object.keys(base.moving).length) delete base.moving;
      await withLock(ctx.deskId, () => this.saveBase(base));
    }
    const read: ReadSide = async (p, side) => (side === 'local' || version(p.local) === version(p.remote) ? await readBytes(ctx.root, p.rel) : await readRemote(remote, p.rel))?.bytes ?? null;
    const wanted = this.options.agreed && !this.options.fromPhone ? [] : await stillWanted(plans(data.local, data.remote, base, data.clashing), read);
    // Dropped from the base itself and saved, so that a stopped run plans the same.
    for (const rel of wanted) delete base.files[rel];
    if (wanted.length) await withLock(ctx.deskId, () => this.saveBase(base));
    const list = plans(data.local, data.remote, base, data.clashing).filter(p => !this.options.agreed || !['upload', 'removeRemote'].includes(action(p)));
    // A listing omission must never be interpreted as a deletion.
    await parallel(list.filter(p => p.base && !p.remote), async p => {
      const missing = remote.confirmMissing ? await remote.confirmMissing(p.rel) : !await readRemote(remote, p.rel);
      if (!missing) throw new Unsettled(p.rel);
    });
    if (folder) {
      const remoteVersions = new Set(list.flatMap(p => p.remote ? [p.remote.version] : []));
      // One pause for the whole batch. Plan again from the marker, including the new name of a renamed note.
      const missing = list.filter(p => p.base && !p.remote && p.local && !generated(p) &&
        !remoteVersions.has(p.base) && !checked.has(p.rel + '\n' + p.base) && !this.approval?.has(removal(p)));
      if (missing.length) {
        const recent = await parallel(missing, p => folder.recent(p.base!));
        const delay = recent.reduce((longest, ms) => Math.max(longest, ms), 10_000);
        await this.storageWait.pause(delay, missing[0]!.rel);
        for (const p of missing) checked.add(p.rel + '\n' + p.base);
        return this.once(remote, force, scheduled, checked);
      }
    }
    const removalPlans = list.filter(p => removes(p) && !generated(p));
    // Large files after the notes.
    const work = list.filter(p => action(p) !== 'equal' || p.base !== version(p.local))
      .sort((a, b) => phase(a) - phase(b) || largeLast(a.rel, b.rel));
    const heavy = work.filter(p => isLarge(p.rel) && ['upload', 'download'].includes(action(p)));
    if (heavy.length) {
      const there = await remote.sizes?.(heavy.filter(p => action(p) === 'download').map(p => p.rel)) ?? {};
      const here = await Promise.all(heavy.map(async p => action(p) === 'upload' ? (await fs.stat(await safePath(ctx.root, p.rel)).catch(() => null))?.size ?? 0 : there[p.rel] ?? 0));
      this.sayLarge(here.reduce((sum, size) => sum + size, 0));
    }
    const count = work.filter(p => action(p) !== 'equal').length;
    const verb = work.every(p => ['equal', 'upload', 'removeRemote'].includes(action(p))) ? 'Sending'
      : work.every(p => ['equal', 'download', 'removeLocal'].includes(action(p))) ? 'Receiving' : 'Syncing';
    // The many files of kept draft versions must not raise how much may go without asking.
    const limit = removalLimit(list.filter(p => !p.rel.startsWith('Drafts/versions/') && !generated(p)).length);
    const asked = removalPlans.length > limit && !removalPlans.every(p => this.approval?.has(removal(p))) ? await withoutRenames(removalPlans, list, read) : [];
    if (asked.length > limit) {
      this.approval = null;
      const runId = randomUUID();
      this.pendingApproval = new Set(removalPlans.map(removal));
      this.update({ progress: undefined, status: 'needsApproval', removals: { runId, paths: asked.map(p => p.rel) } });
      return ok(await this.getSyncState());
    }
    this.uses = new Map();
    const done = new Set<Plan>();
    // Once something had to be left, what a removal was judged by may have changed: the removals wait too.
    let wait = false;
    /** A paper that was to go is still wanted, so what belongs to it is too, also in the next run. */
    const stays = async (p: Plan) => {
      wait = true;
      const now = { ...p, local: p.local && await readBytes(ctx.root, p.rel), remote: p.remote && await readRemote(remote, p.rel) };
      for (const rel of await stillWanted(list.map(other => other === p ? now : other), read)) delete base.files[rel];
      await withLock(ctx.deskId, () => this.saveBase(base));
    };
    // Independent paths use a small batch so a slow mount can make progress on
    // other files. Process conflicts alone because they can create a second path.
    let index = 0, completed = 0;
    this.progress(completed, count, 'apply', verb);
    while (index < work.length && !(wait && removes(work[index]!))) {
      const batch: Plan[] = [];
      do {
        const p = work[index]!;
        if (batch.length && (isLarge(p.rel) || action(p) === 'conflict' || phase(p) !== phase(batch[0]!))) break;
        index++;
        batch.push(p);
        if (isLarge(p.rel) || action(p) === 'conflict') break;
      } while (index < work.length && batch.length < AT_ONCE);
      if (batch.length) {
        // Recheck large files without holding the desk's write lock while reading.
        const readLocal = () => Promise.all(batch.map(async p => {
          if (!isLarge(p.rel) || action(p) !== 'removeLocal') return readBytes(ctx.root, p.rel);
          const version = await readVersion(ctx.root, p.rel);
          return version ? { bytes: NOTHING, version } : null;
        }));
        const localFiles = isLarge(batch[0]!.rel) ? await readLocal() : await withLock(ctx.deskId, readLocal);
        const moving = batch.flatMap((p, i) => {
          const next = action(p), coming = next === 'download';
          const to = coming ? version(p.remote) : next === 'upload' ? version(localFiles[i]!) : null;
          return to ? [[p.rel, { version: to, here: coming }] as const] : [];
        });
        if (moving.length && !this.options.agreed) {
          await withLock(ctx.deskId, () => this.saveBase({ ...base, moving: { ...base.moving, ...Object.fromEntries(moving) } }));
        }
        // Hints of our own uploads, asked at once: after the whole group they could name what another computer wrote meanwhile.
        const sent = new Map<string, string>();
        const results = await Promise.allSettled(batch.map(async (p, i) => {
          const local = localFiles[i]!;
          const other = remote instanceof FolderRemote && action(p) === 'upload' || remote.version && ['upload', 'removeRemote'].includes(action(p)) ? p.remote : await readRemote(remote, p.rel);
          const now = { ...p, local, remote: other };
          const same = version(local) === version(p.local) && version(other) === version(p.remote);
          const keep = removes(p) && isPaper(p.rel);
          if (!same) {
            // Large local removals were checked by version only. Never upload that placeholder.
            if (isLarge(p.rel) && action(p) === 'removeLocal') {
              if (generated(p) && !local && !other) return null;
              return undefined;
            }
            if (keep) await stays(p);
            // Changed here since the scan: the newer words are sent. Anything else is judged anew by the next run.
            if (version(other) !== version(p.remote) || action(now) !== 'upload') return undefined;
          }
          return this.apply(remote, now, data, base, sent).catch(async cause => {
            if (!(cause instanceof Moved)) throw cause;
            if (keep) await stays(p);
            return undefined;
          });
        }));
        await withLock(ctx.deskId, async () => {
          let baseChanged = !!moving.length && !this.options.agreed;
          // Whatever failed may have arrived all the same.
          const failed = moving.filter(([rel]) => results[batch.findIndex(p => p.rel === rel)]?.status === 'rejected');
          if (failed.length && !this.options.agreed) base.moving = { ...base.moving, ...Object.fromEntries(failed) };
          for (const [i, result] of results.entries()) {
            if (result.status !== 'fulfilled') continue;
            const p = batch[i]!;
            const agreed = result.value;
            if (agreed === undefined) {
              delete base.hints?.[p.rel];
              if (this.options.agreed) delete base.files[p.rel];
              wait = true;
              continue;
            }
            done.add(p);
            if (base.hints) {
              // What we did not upload is as the scan found it, with the hint from before it was read.
              const hint = sent.get(p.rel) ?? (agreed === version(p.remote) ? base.hints[p.rel]?.hint : undefined);
              if (agreed && hint !== undefined) base.hints[p.rel] = { hint, version: agreed };
              else delete base.hints[p.rel];
            }
            if (agreed === p.base) continue;
            if (agreed) base.files[p.rel] = agreed;
            else delete base.files[p.rel];
            baseChanged = true;
          }
          if (baseChanged) await this.saveBase(base);
        });
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      }
      completed += batch.filter(p => action(p) !== 'equal').length;
      this.progress(completed, count, 'apply', verb);
    }
    base.left = work.filter(p => !done.has(p)).map(p => p.rel);
    await withLock(ctx.deskId, () => this.saveBase(base));
    const left = new Set(base.left);
    if (!removalPlans.some(p => left.has(p.rel) && this.approval?.has(removal(p)))) this.approval = null;
    if (base.left.length) {
      // What was agreed to and has to wait is not asked again.
      this.localChanged();
    }
    const conflicts = (await this.listConflicts()).length;
    if (data.clashes.length) {
      const problem = { code: 'storage' as const, message: clashMessage(data.clashes) };
      this.update({ progress: undefined, status: 'error', lastSyncAt: new Date().toISOString(), problem, conflicts });
      return { ok: false, problem };
    }
    const skippedChanged = !!folder?.unreadable.size && [...data.clashing].some(rel =>
      folder.skipped(rel) && version(data.local.get(rel) ?? null) !== (base.files[rel] ?? null));
    if (!base.left.length && !skippedChanged) this.settled = { ...base.files };
    const problem = folder?.unreadable.size ? (() => {
      const n = folder.unreadable.size, first = [...folder.unreadable].sort()[0]!;
      const message = n === 1 ? `1 file is not here yet: ${first}. It comes with the next sync.`
        : `${n} files are not here yet: ${first} and ${n - 1} more. They come with the next sync.`;
      return { code: 'storage' as const, message };
    })() : null;
    this.update({ progress: undefined, status: 'idle', problem, lastSyncAt: new Date().toISOString(), conflicts });
    return ok(await this.getSyncState());
  }
  async approveRemovals(runId: string): Promise<Result<SyncState>> {
    if (this.state.removals?.runId !== runId || !this.target) return error('Removal list changed. Sync again.', 'changed');
    if (this.running) return error('Sync is running', 'busy');
    this.running = true;
    try {
      const remote = this.remote(this.target);
      // run() checks each removal against a fresh scan. What a phone removed is asked about by its box.
      if (!this.options.box?.approve(runId)) this.approval = this.pendingApproval;
      return await this.alone(() => this.run(remote));
    } catch (cause) {
      this.approval = null;
      return this.fail(cause);
    }
    finally { this.running = false; }
  }
  private pendingApproval: Set<string> | null = null;
  private uses = new Map<string, string[]>();
  private async apply(remote: Remote, p: Plan, data: { local: Snapshot; remote: Snapshot }, base: Base, sent: Map<string, string>): Promise<Version | null> {
    const ctx = this.context();
    const localWrite = async (rel: string, bytes: Buffer, expected: Version | null) => {
      await withLock(ctx.deskId, async () => {
        await this.options.beforeCopyWrite?.(rel, { bytes, version: hashBytes(bytes) });
        written(await replaceFile(ctx, rel, bytes, expected));
        await this.options.afterCopyWrite?.();
      });
      await this.step('local replace');
    };
    const remoteWrite = async (rel: string, bytes: Buffer, expected: RemoteFile | null) => {
      const hash = hashBytes(bytes);
      if (!matchesPdf(rel, hash)) await atomicWrite(path.join(deskStateDir(ctx.deskId), 'history', hash), bytes);
      if (!await remote.replace(rel, bytes, expected, hint => sent.set(rel, hint))) throw new Error('Storage file changed: ' + rel);
      if (!(remote instanceof FolderRemote)) {
        const hint = (await remote.hints?.([rel]).catch(() => undefined))?.[rel];
        if (hint !== undefined) sent.set(rel, hint);
      }
      await this.step('remote replace');
    };
    // What both sides hold once this is done. That is the new base, whatever is typed in the meantime.
    let agreed = version(p.local);
    switch (action(p)) {
      case 'equal': break;
      case 'upload': await remoteWrite(p.rel, p.local!.bytes, p.remote); break;
      case 'download':
        await localWrite(p.rel, p.remote!.bytes, version(p.local));
        agreed = version(p.remote);
        break;
      case 'removeLocal':
        await withLock(ctx.deskId, async () => {
          // A note may have begun to use it since the scan.
          if (generated(p)) return written(await dropGenerated(ctx, p.rel, p.local!.version));
          if (isMedia(p.rel) && await usedHere(ctx.root, p.rel, this.uses)) throw new Moved();
          written(await removeFile({ ...ctx, why: 'removed' }, p.rel, p.local!.version));
          const calendar = calendarIdOf(p.rel);
          if (calendar) await forgetCalendar(ctx, calendar);
        });
        await this.step('local remove');
        agreed = null;
        break;
      case 'removeRemote': {
        const removed = generated(p) && remote.discard ? await remote.discard(p.rel, p.remote!) : await remote.remove(p.rel, p.remote!);
        if (!removed) throw new Error('Storage file changed: ' + p.rel);
        await this.step('remote remove');
        agreed = null;
        break;
      }
      case 'highlights': {
        const local = p.local!;
        const other = p.remote!;
        if (importedAt(local) > importedAt(other)) {
          await atomicWrite(path.join(deskStateDir(ctx.deskId), 'history', other.version), other.bytes);
          await this.step('history');
          await remoteWrite(p.rel, local.bytes, other);
        } else {
          await localWrite(p.rel, other.bytes, local.version);
          agreed = other.version;
        }
        break;
      }
      case 'conflict': {
        const local = p.local!;
        const other = p.remote!;
        if (this.options.agreed) {
          await withLock(ctx.deskId, async () => {
            await keepBeside(ctx, p.rel, other, this.options.fromPhone?.(p.rel, other.version));
            await this.options.afterCopyConflict?.(p.rel, local);
          });
          break;
        }
        const existing = [...new Set([...data.local.keys(), ...data.remote.keys()])].find(name =>
          conflictInfo(name)?.path === p.rel &&
          (data.local.get(name)?.version === local.version || data.remote.get(name)?.version === local.version));
        const copy = existing ?? conflictPath(p.rel, this.options.deviceName, local.version);
        const localCopy = await readBytes(ctx.root, copy);
        const remoteCopy = await readRemote(remote, copy);
        if (localCopy && localCopy.version !== local.version || remoteCopy && remoteCopy.version !== local.version) throw new Error('Conflict file changed: ' + copy);
        // Our side first, in one quick step: words typed while the copy travels then go on top of
        // the synced note, instead of starting the conflict again with another copy.
        await withLock(ctx.deskId, async () => {
          if ((await readBytes(ctx.root, p.rel))?.version !== local.version) throw new Moved();
          if (!localCopy) written(await replaceFile(ctx, copy, local.bytes, null));
          written(await replaceFile(ctx, p.rel, other.bytes, local.version));
        });
        await this.step('local replace');
        if (!remoteCopy) await remoteWrite(copy, local.bytes, null);
        if (version(await readBytes(ctx.root, copy)) !== local.version ||
            version(await readRemote(remote, copy)) !== local.version) throw new Error('Conflict copy changed: ' + copy);
        base.files[copy] = local.version;
        const hint = sent.get(copy);
        if (base.hints && hint !== undefined) base.hints[copy] = { hint, version: local.version };
        await withLock(ctx.deskId, () => this.saveBase(base));
        agreed = other.version;
        break;
      }
    }
    // A save during the transfer is newer than what was agreed: the next pass sends it.
    if ((isLarge(p.rel) ? await readVersion(ctx.root, p.rel) : version(await readBytes(ctx.root, p.rel))) !== agreed) this.localChanged();
    return agreed;
  }
  async listConflicts(): Promise<SyncConflict[]> {
    if (!this.ctx) return [];
    const root = this.ctx.root;
    const conflicts: SyncConflict[] = [];
    for (const copyPath of await listFolder(root, true)) {
      const info = conflictInfo(copyPath);
      if (!info) continue;
      const [original, copy] = await Promise.all([readBytes(root, info.path), readBytes(root, copyPath)]);
      if (!copy) continue;
      conflicts.push({ id: copyPath, copyPath, ...info, text: original?.bytes.toString('utf8') ?? '', copyText: copy.bytes.toString('utf8'), version: version(original), copyVersion: copy.version });
    }
    return [...conflicts, ...await listTwins(this.ctx)];
  }
  async resolveConflict(id: string, choice: ConflictChoice, expected: Version | null, copyVersion: Version, merged?: string): Promise<Result> {
    try {
      const ctx = this.context();
      return await withLock(ctx.deskId, async () => {
        const twin = (await listTwins(ctx)).find(c => c.id === id);
        if (twin) {
          if (twin.version !== expected || twin.copyVersion !== copyVersion) return error('Conflict changed. Reload and try again.', 'changed');
          const problem = choice === 'merge' && mergeProblem(twin.path, Buffer.from(twin.text), Buffer.from(twin.copyText), merged);
          if (problem) return error(problem, 'invalid');
          unwrap(await resolveTwin(ctx, twin, choice, merged));
          this.update({ conflicts: (await this.listConflicts()).length });
          this.localChanged();
          return ok(null);
        }
        if (id.startsWith('twin:')) return error('Conflict changed. Reload and try again.', 'changed');
        const info = conflictInfo(id);
        if (!info) return error('Invalid conflict', 'invalid');
        const copy = await readBytes(ctx.root, id);
        const original = await readBytes(ctx.root, info.path);
        if (!copy || copy.version !== copyVersion || version(original) !== expected) return error('Conflict changed. Reload and try again.', 'changed');
        if (choice === 'copy') unwrap(await replaceFile(ctx, info.path, copy.bytes, version(original)));
        if (choice === 'merge') {
          const problem = original ? mergeProblem(info.path, original.bytes, copy.bytes, merged) : NOT_MERGED;
          if (problem) return error(problem, 'invalid');
          // The merged note first: stopped before the copy goes, the conflict is still there.
          unwrap(await replaceFile(ctx, info.path, Buffer.from(merged!), original!.version));
          await this.step('merged');
        }
        if (choice === 'both' && info.path === 'Tasks.md') {
          const [kept, other] = [original?.bytes ?? Buffer.alloc(0), copy.bytes].map(bytes => {
            const raw = bytes.toString('utf8');
            return Buffer.from(raw).equals(bytes) ? raw : null;
          });
          if (kept == null || other == null) return error('Cannot read the task list.', 'invalid');
          unwrap(await replaceFile(ctx, info.path, Buffer.from(bothTasks(kept, other)), version(original)));
        } else if (choice === 'both') {
          const ext = path.posix.extname(info.path);
          const stem = info.path.slice(0, info.path.length - ext.length);
          let label = 'copy ' + copy.version.slice(0, 6);
          for (let n = 2; await readBytes(ctx.root, stem + ' (' + label + ')' + ext); n++) label = 'copy ' + copy.version.slice(0, 6) + ' ' + n;
          const name = stem + ' (' + label + ')' + ext;
          let bytes = copy.bytes;
          if (kindOf(name)) {
            const raw = bytes.toString('utf8');
            const note = parseNote(name, raw, copy.version);
            if (!note || !Buffer.from(raw).equals(bytes)) return error('Cannot read conflict note properties.', 'invalid');
            // Told apart by its title, also where that is not the file's name.
            bytes = Buffer.from(asOwnNote(note, name, randomUUID(), note.properties['title'] === undefined ? null : note.title + ' (' + label + ')'));
          }
          unwrap(await replaceFile(ctx, name, bytes, null));
        }
        unwrap(await removeFile(ctx, id, copy.version));
        this.update({ conflicts: (await this.listConflicts()).length });
        this.localChanged();
        return ok(null);
      });
    } catch (cause) { return error(message(cause)); }
  }
  start(alreadySynced = false): void {
    if (this.options.manual || this.started) return;
    this.started = true;
    if (this.target && !alreadySynced) void this.syncNow(false);
    if (this.backgroundTimer) {
      this.timer = setInterval(() => { if (this.target) void this.syncNow(false, true); }, 600_000);
      this.timer.unref();
    }
    if (alreadySynced && this.changesDuringConnection) this.localChanged();
    this.changesDuringConnection = false;
  }
  localChanged(): void {
    if (this.options.manual) return;
    if (!this.started) {
      if (this.running) this.changesDuringConnection = true;
      return;
    }
    if (!this.target) return;
    if (this.pending) clearTimeout(this.pending);
    this.pending = setTimeout(() => {
      this.pending = null;
      if (this.running) this.localChanged();
      else void this.syncNow(false);
    }, this.changeDelay);
    this.pending.unref();
  }
  /** Automatic sync triggers for phones (app returns, user leaves, or network comes back). */
  async trigger(when: 'resume' | 'leave' | 'online'): Promise<Result<SyncState> | null> {
    if (this.options.manual || !this.target) return null;
    if (when === 'online' && this.state.status !== 'offline' && !this.pending) return null;
    // This run may have looked already: another comes after it.
    if (this.running) { this.localChanged(); return null; }
    if (this.pending) { clearTimeout(this.pending); this.pending = null; }
    return this.syncNow(false, when === 'resume');
  }
  stop(): void {
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    if (this.pending) clearTimeout(this.pending);
    if (this.watching) clearTimeout(this.watching);
    this.timer = this.pending = this.watching = null;
  }
}
