import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite, deskStateDir, fileHint, hashBytes, isMissing, readBytes, readVersion, rename, safePath, validateRelative, publishTemp, writeStagingFile } from '../files';
import { ignoredPath, matchesPdf } from '../../core/syncPlan';
import type { Version } from '../../shared/types';

export interface RemoteFile {
  bytes: Buffer;
  version: Version;
  /** Opaque revision for providers that support conditional writes. */
  revision?: string;
}
export type BoxPart = 'notes' | 'pictures' | 'phone';
export const BOX_NAMES: Record<BoxPart, string> = {
  notes: 'Notebook 1 notes.zip',
  pictures: 'Notebook 2 pictures.zip',
  phone: 'Notebook 3 from phone.zip',
};
const PHONE_FILES = new Set(Object.values(BOX_NAMES));

const MINUTE = 60_000;
/** So long after a version went to the trash its replacement may still be on its way. */
const REPLACING = 30_000;
/** All folder scans and retries in one press of Sync share this much waiting. */
export class StorageWait {
  private left = MINUTE;
  // The test runner and its crash-test children exercise the same budget in milliseconds.
  constructor(private readonly waiting?: (waiting: boolean) => void, private readonly settle = process.env['VITEST'] === 'true' ? 1 : undefined) {}

  async pause(ms: number, rel: string): Promise<void> {
    const delay = Math.min(ms, this.left);
    this.left -= delay;
    if (delay) {
      this.waiting?.(true);
      try { await new Promise(resolve => setTimeout(resolve, this.settle ?? delay)); }
      finally { this.waiting?.(false); }
    }
    if (delay < ms) throw changing(rel);
  }
}
export function changing(rel: string): Error {
  return new Error(`The storage is still taking in changes from another device (${rel}). Nothing was lost. Sync again in a minute.`);
}

export interface Remote {
  /** Stable identity of this remote folder. */
  id: string;
  /** True when hints (e.g. cloud eTags) reliably change on every write, unlike mounted filesystems. */
  reliableHints?: boolean;
  list(): Promise<string[]>;
  recover?(): Promise<void>;
  identity?(): Promise<string>;
  hints?(names: string[], fromListing?: boolean): Promise<Record<string, string>>;
  sizes?(names: string[]): Promise<Record<string, number>>;
  /** Set by the sync: called before something large is fetched besides the files themselves. */
  onLarge?: (bytes: number) => void;
  read(rel: string): Promise<RemoteFile | null>;
  confirmMissing?(rel: string): Promise<boolean>;
  /** Preserve any replaced bytes before publishing. Return false if the expected version changed. */
  replace(rel: string, bytes: Buffer, expected: RemoteFile | null, verifiedHint?: (hint: string) => void): Promise<boolean>;
  remove(rel: string, expected: RemoteFile): Promise<boolean>;
  discard?(rel: string, expected: RemoteFile): Promise<boolean>;
  /** Known without reading the file, and the same until this object is done with. */
  version?(rel: string): Version | undefined;
  /** Was this version here once, and has another taken its place? */
  replaced?(version: Version): Promise<boolean>;
  /** This desk is connected here anew. Gives what both sides are known to have agreed on before. */
  join?(): Promise<Record<string, Version>>;
  /** After a run: send what `replace` and `remove` have collected. true: there is more to bring in, run again. */
  finish?(): Promise<boolean>;
  /** The folder of phone sync, beside the desk's (box.ts); null: there is no room beside it. */
  beside?(): Beside | null;
}
/**
 * A folder with a few files that keep their identity: a phone knows each one by its item in the cloud,
 * so `store` writes into the file that is there and never puts another in its place.
 */
export interface Beside {
  /** As people find it. */
  readonly folder: string;
  /** Size and time, or what the service has for them, of each file; null: there is no such folder. */
  stamps(): Promise<Map<string, string> | null>;
  fetch(name: string, to: string): Promise<void>;
  /** Makes the folder and the file where they are missing. Gives the new stamp, or null while the old one still shows. */
  store(name: string, from: string): Promise<string | null>;
  /** The folder with these files. */
  remove(names: string[]): Promise<void>;
}
export const besideName = (folder: string) => folder + ' phone';

/** Paths whose folder or file name differs from another only by case or Unicode form. */
export function nameClashes(names: string[]): { clashing: Set<string>; pairs: [string, string][] } {
  const seen = new Map<string, string>();
  const byKey = new Map<string, string[]>();
  const badKeys = new Set<string>();
  const pairs: [string, string][] = [];
  for (const name of names) {
    validateRelative(name);
    const parts = name.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join('/');
      const key = prefix.normalize('NFC').toLowerCase();
      const old = seen.get(key);
      if (old && old !== prefix) {
        if (!badKeys.has(key)) pairs.push([old, prefix]);
        badKeys.add(key);
      } else if (!old) seen.set(key, prefix);
      const list = byKey.get(key) ?? [];
      list.push(name);
      byKey.set(key, list);
    }
  }
  const clashing = new Set<string>();
  for (const key of badKeys) for (const name of byKey.get(key) ?? []) clashing.add(name);
  return { clashing, pairs };
}
export function checkNames(names: string[]): void {
  const { pairs } = nameClashes(names);
  if (pairs.length) throw new Error('Names differ only by case or Unicode: ' + pairs[0]![0] + ', ' + pairs[0]![1]);
}
export function checkFileFolder(names: string[]): void {
  const files = new Set(names);
  for (const name of files) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) {
      if (files.has(parts.slice(0, i).join('/'))) throw new Error('File and folder share a name: ' + name);
    }
  }
}
export function checkFileNames(names: string[]): void {
  checkNames(names);
  checkFileFolder(names);
}
/**
 * The name of an old version in `.notebook-trash`. GNOME's OneDrive folder goes on listing a file that was moved
 * there in the folder it came from, under this name, and says then that there is no such file.
 */
const TRASHED = /^[a-f0-9]{64}$/;
// Leave a thread free in Node's default four-thread pool for local work.
export const FOLDER_BATCH_SIZE = 3;
export async function listFolder(root: string, allowClashes = false, hints?: Map<string, string>, leftovers?: string[], sizes?: Map<string, number>, gone?: Set<string>): Promise<string[]> {
  const rootStat = await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Invalid storage folder');
  const files: string[] = [];
  const dirs = [''];
  const names: string[] = [];
  if (hints) {
    // readdir with Dirents can enqueue unbounded stats on mounts without entry types.
    for (const dir of dirs) {
      const folder = dir ? await safePath(root, dir) : root;
      const entries = (await fs.readdir(folder).catch(error => {
        if (!dir || !gone || !isMissing(error)) throw error;
        gone.add(dir);
        return [];
      })).map(entry => dir ? dir + '/' + entry : entry);
      leftovers?.push(...entries.filter(rel => path.posix.basename(rel).startsWith('.notebook-tmp-')));
      const children = entries.filter(rel => !ignoredPath(rel));
      for (let i = 0; i < children.length; i += FOLDER_BATCH_SIZE) {
        await Promise.all(children.slice(i, i + FOLDER_BATCH_SIZE).map(async rel => {
          validateRelative(rel);
          const stat = await fs.lstat(path.join(root, rel)).catch(error => {
            if (!isMissing(error)) throw error;
            if (TRASHED.test(path.posix.basename(rel))) return null;
            if (!gone) throw error;
            gone.add(rel);
            return null;
          });
          if (!stat) return;
          if (stat.isFile() && TRASHED.test(path.posix.basename(rel)) && gone) {
            const trash = await safePath(root, '.notebook-trash/' + path.posix.basename(rel));
            if (await fs.lstat(trash).then(entry => entry.isFile(), cause => { if (isMissing(cause)) return false; throw cause; })) return;
          }
          names.push(rel);
          if (stat.isSymbolicLink()) throw new Error('Symbolic link: ' + rel);
          if (stat.isDirectory()) dirs.push(rel);
          else if (stat.isFile()) { files.push(rel); hints.set(rel, fileHint(stat)); sizes?.set(rel, stat.size); }
          else throw new Error('Special file: ' + rel);
        }));
      }
    }
  } else while (dirs.length) {
    const batch = dirs.splice(0, FOLDER_BATCH_SIZE);
    await Promise.all(batch.map(async dir => {
      const folder = dir ? await safePath(root, dir) : root;
      for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
        const rel = dir ? dir + '/' + entry.name : entry.name;
        if (ignoredPath(rel)) continue;
        names.push(rel);
        if (entry.isSymbolicLink()) throw new Error('Symbolic link: ' + rel);
        if (entry.isDirectory()) dirs.push(rel);
        else if (entry.isFile()) files.push(rel);
        else throw new Error('Special file: ' + rel);
      }
    }));
  }
  if (allowClashes) for (const name of names) validateRelative(name);
  else checkNames(names);
  return files.sort();
}

export class PhoneUnavailable extends Error {
  constructor() { super('The phone files cannot be reached now. Try again in a minute.'); }
}
class FolderBeside implements Beside {
  constructor(readonly folder: string, private readonly tick = process.env['VITEST'] === 'true' ? 1 : 1000) {}
  async stamps(): Promise<Map<string, string> | null> {
    const names = await fs.readdir(this.folder).catch(error => {
      if (isMissing(error)) return null;
      throw new PhoneUnavailable();
    });
    if (!names) return null;
    const found = new Map<string, string>();
    for (const name of names) {
      if (!PHONE_FILES.has(name)) continue;
      const stat = await fs.lstat(path.join(this.folder, name)).catch(() => { throw new PhoneUnavailable(); });
      if (!stat.isFile()) throw new PhoneUnavailable();
      found.set(name, fileHint(stat));
    }
    return found;
  }
  async fetch(name: string, to: string): Promise<void> {
    try { await copyInto(await safePath(this.folder, name), to); }
    catch { throw new PhoneUnavailable(); }
  }
  async store(name: string, from: string): Promise<string | null> {
    await fs.mkdir(this.folder, { recursive: true });
    const before = (await this.stamps())?.get(name);
    const file = await safePath(this.folder, name);
    // The whole content through `w`: a OneDrive mount refuses to change part of a file, and keeps the item this way.
    // A stale listing can also leave an existing item out. Never truncate it on a create.
    try { await copyInto(from, file, !before); }
    catch (error) {
      if (isMissing(error) || (error as NodeJS.ErrnoException).code === 'EEXIST') throw new PhoneUnavailable();
      throw error;
    }
    // Such a mount gives the new text at once, but the old size and time for some seconds.
    const { size } = await fs.stat(from);
    let stamp: string | null = null;
    for (let wait = 0; wait <= 8 && !stamp; wait++) {
      if (wait) await new Promise(resolve => setTimeout(resolve, this.tick));
      const now = (await this.stamps())?.get(name);
      if (now && now !== before && now.startsWith(size + ':')) stamp = now;
    }
    // Read after the stamp was taken: so it cannot be of what another computer wrote since.
    if (await readVersion(this.folder, name) !== await readVersion(path.dirname(from), path.basename(from))) throw new Error('The storage did not keep ' + name + ' whole. The next sync writes it again.');
    return stamp;
  }
  async remove(names: string[]): Promise<void> {
    for (const name of names) await fs.rm(await safePath(this.folder, name), { force: true });
    // Something else in there is not ours.
    await fs.rmdir(this.folder).catch(() => undefined);
  }
}
async function copyInto(from: string, to: string, create = false): Promise<void> {
  const source = await fs.open(from, 'r');
  try {
    const out = await fs.open(to, create ? 'wx' : 'w');
    try {
      const chunk = Buffer.alloc(1024 * 1024);
      for (let at = 0; ;) {
        const { bytesRead } = await source.read(chunk, 0, chunk.length, at);
        if (!bytesRead) break;
        await out.writeFile(chunk.subarray(0, bytesRead));
        at += bytesRead;
      }
      await out.sync();
    } finally { await out.close(); }
  } finally { await source.close(); }
}

/** `wanted`: what was to take its place. Two computers may bring the same words from a phone at once: no conflict. */
type Move = { rel: string; expected: Version; at: string; discard?: boolean; wanted?: Version };

export class FolderRemote implements Remote {
  readonly id: string;
  constructor(readonly root: string, private readonly afterStep?: (step: string) => void | Promise<void>, private readonly pause?: number) {
    this.id = 'folder:' + path.resolve(root);
  }
  wait = new StorageWait();
  get unreadable(): ReadonlySet<string> { return this.gone; }
  skipped(rel: string): boolean {
    if (!this.gone.size) return false;
    return rel.split('/').some((_, i, parts) => this.gone.has(parts.slice(0, i + 1).join('/')));
  }
  private listing = new Map<string, string>();
  private fileSizes = new Map<string, number>();
  private owner: string | undefined;
  /** Names in the last listing that could not be reached. */
  private gone = new Set<string>();

  /** The caller holds this desk's sync lock, including across local processes. */
  async useOwner(deskId: string): Promise<void> {
    const file = path.join(deskStateDir(deskId), 'folder-owner');
    this.owner = await fs.readFile(file, 'utf8').catch(async error => {
      if (!isMissing(error)) throw error;
      const owner = randomUUID().replaceAll('-', '');
      await atomicWrite(file, Buffer.from(owner));
      return owner;
    });
    if (!/^[a-f0-9]{32}$/.test(this.owner)) throw new Error('Invalid folder sync owner');
  }
  private token(): string { return (this.owner ? this.owner + '-' : '') + randomUUID(); }
  private async stagingFile(destination: string): Promise<string> {
    return this.owner
      ? safePath(this.root, '.notebook-trash/.notebook-tmp-' + this.token())
      : path.join(path.dirname(destination), '.notebook-tmp-' + this.token());
  }
  private async writeCopy(destination: string, bytes: Buffer, guard: () => Promise<boolean>): Promise<void> {
    const temp = await this.stagingFile(destination);
    await atomicWrite(destination, bytes, guard, true, temp);
  }
  async list(): Promise<string[]> {
    let hints: Map<string, string>, sizes: Map<string, number>, leftovers: string[], names: string[];
    for (let tries = 1; ; tries++) {
      [hints, sizes, leftovers] = [new Map<string, string>(), new Map<string, number>(), []];
      this.gone = new Set();
      names = await listFolder(this.root, true, hints, leftovers, sizes, this.gone);
      // Listed and not there: on its way, or a name the mount has not forgotten yet.
      if (!this.gone.size || tries === 3) break;
      await this.wait.pause(this.pause ?? 2000, this.gone.values().next().value!);
    }
    this.listing = hints;
    this.fileSizes = sizes;
    // 0.2.0 staged next to the notes. After a day no writer is left, and the desk that wrote it has the words.
    if (this.owner) for (const rel of leftovers) {
      const file = await safePath(this.root, rel);
      const stat = await fs.lstat(file).catch(() => null);
      if (stat?.isFile() && Date.now() - stat.mtimeMs >= 86_400_000) await fs.rm(file, { force: true });
    }
    return names;
  }
  /** Time left for a replacement. A move can keep the old modification time but updates the change time. */
  async recent(version: Version): Promise<number> {
    const file = await safePath(this.root, '.notebook-trash/' + version);
    const stat = await fs.lstat(file).catch(error => { if (isMissing(error)) return null; throw error; });
    if (!stat) return 0;
    const age = Math.max(0, Date.now() - Math.max(stat.ctimeMs, stat.mtimeMs));
    return Math.max(0, REPLACING - age);
  }
  async replaced(version: Version): Promise<boolean> { return !!await fs.lstat(await safePath(this.root, '.notebook-trash/' + version)).catch(() => null); }
  beside(): Beside | null {
    const root = path.resolve(this.root);
    return path.dirname(root) === root ? null : new FolderBeside(besideName(root));
  }
  /** What `error` did not find, when that is something inside this folder and not the folder itself. */
  nameIn(error: unknown): string | null {
    const file = isMissing(error) ? (error as NodeJS.ErrnoException).path : undefined, root = path.resolve(this.root) + path.sep;
    return file && path.resolve(file).startsWith(root) ? path.resolve(file).slice(root.length).split(path.sep).join('/') : null;
  }
  async identity(): Promise<string> {
    const stat = await fs.lstat(this.root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid storage folder');
    return this.id + ':' + stat.dev + ':' + stat.ino;
  }
  async hints(names: string[], fromListing = false): Promise<Record<string, string>> {
    if (fromListing && names.every(rel => this.listing.has(rel))) {
      return Object.fromEntries(names.map(rel => [rel, this.listing.get(rel)!]));
    }
    const hints: [string, string][] = [];
    for (let i = 0; i < names.length; i += FOLDER_BATCH_SIZE) {
      hints.push(...await Promise.all(names.slice(i, i + FOLDER_BATCH_SIZE).map(async rel => {
        const stat = await fs.lstat(await safePath(this.root, rel));
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Not a file: ' + rel);
        return [rel, fileHint(stat)] as [string, string];
      })));
    }
    return Object.fromEntries(hints);
  }
  async sizes(names: string[]): Promise<Record<string, number>> {
    return Object.fromEntries(names.flatMap(rel => this.fileSizes.has(rel) ? [[rel, this.fileSizes.get(rel)!]] : []));
  }
  async read(rel: string): Promise<RemoteFile | null> { return readBytes(this.root, rel); }

  /** Finish a move that was interrupted after the old file left its original name. */
  private async finishTrash(staging: string, prepared?: Move, keepPending = false, recovered?: RemoteFile): Promise<boolean> {
    const moved = recovered ?? await readBytes(this.root, staging + '/data');
    if (!moved) return false;
    // A crash during creation of move.json leaves no data to recover.
    const metaFile = prepared ? null : await readBytes(this.root, staging + '/move.json');
    if (!prepared && !metaFile) return false;
    const meta = prepared ?? JSON.parse(metaFile!.bytes.toString('utf8')) as Move;
    validateRelative(meta.rel);
    if (meta.discard && moved.version === meta.expected && matchesPdf(meta.rel, moved.version)) {
      await this.clearPending(staging);
      return true;
    }
    const trashRel = '.notebook-trash/' + moved.version;
    const trash = await safePath(this.root, trashRel);
    // When the moved bytes are the expected version, the pending data itself
    // can be published to its hash name. Unexpected bytes must remain pending
    // until their conflict copy is also published.
    if (moved.version === meta.expected && !keepPending) {
      const previous = await this.read(trashRel);
      if (previous && previous.version !== moved.version) throw new Error('Damaged storage history: ' + trashRel);
      if (!previous) {
        const data = await safePath(this.root, staging + '/data');
        try { await rename(data, trash); }
        catch (error) {
          if ((await this.read(trashRel))?.version !== moved.version) throw error;
        }
        if ((await this.read(trashRel))?.version !== moved.version) {
          // A bad mount can report success for a partial move. Keep the bytes in
          // the pending file again, so recovery can retry without losing them.
          if (!await this.read(staging + '/data')) await atomicWrite(data, moved.bytes);
          throw new Error('Storage history changed: ' + trashRel);
        }
      }
    } else {
      const existing = await readBytes(this.root, trashRel);
      if (existing && existing.version !== moved.version) throw new Error('Damaged storage history: ' + trashRel);
      if (!existing) await this.writeCopy(trash, moved.bytes, async () => !await readBytes(this.root, trashRel)).catch(async error => {
        if ((await readBytes(this.root, trashRel))?.version !== moved.version) throw error;
      });
    }
    await this.afterStep?.('remote trash hash');
    if (moved.version !== meta.expected && moved.version !== meta.wanted) {
      // A name that already holds other bytes (a damaged write) is left alone; take the next one.
      let conflict = conflictPath(meta.rel, 'remote', moved.version, new Date(meta.at));
      let existing = await this.read(conflict);
      for (let n = 2; existing && existing.version !== moved.version; n++) {
        conflict = conflictPath(meta.rel, 'remote' + n, moved.version, new Date(meta.at));
        existing = await this.read(conflict);
      }
      if (!existing) {
        const destination = await safePath(this.root, conflict);
        await this.writeCopy(destination, moved.bytes, async () => !await this.read(conflict));
      }
      await this.afterStep?.('remote conflict');
    }
    if (!keepPending) await this.clearPending(staging);
    return moved.version === meta.expected;
  }
  private async clearPending(staging: string): Promise<void> {
    await fs.rm(await safePath(this.root, staging), { recursive: true, force: true });
    await this.afterStep?.('remote trash finish');
  }
  private async trashEntries(): Promise<string[]> {
    const trash = await safePath(this.root, '.notebook-trash');
    return fs.readdir(trash).catch(error => {
      if (isMissing(error)) return [];
      throw error;
    });
  }
  private async restoreReplacement(staging: string, rel?: string): Promise<boolean> {
    const metadata = await readBytes(this.root, staging + '/move.json');
    if (!metadata) return false;
    let meta: Move;
    try { meta = JSON.parse(metadata.bytes.toString('utf8')) as Move; }
    catch { return false; } // The writer has not finished preparing the record.
    if (rel !== undefined && meta.rel !== rel) return false;
    validateRelative(meta.rel);
    const moved = await readBytes(this.root, staging + '/data');
    if (!moved) return true; // Treat absence during the move as unsettled.
    if (!await this.read(meta.rel)) {
      const destination = await safePath(this.root, meta.rel);
      await this.writeCopy(destination, moved.bytes, async () => !await this.read(meta.rel)).catch(async error => {
        if (!await this.read(meta.rel)) throw error;
      });
    }
    // The old version is safe under its original name or in the trash before
    // the record goes away. A writer still running either publishes or retries.
    await this.finishTrash(staging, meta, false, moved);
    return true;
  }
  async confirmMissing(rel: string): Promise<boolean> {
    // Listed, itself or a folder above it: that it cannot be reached is no removal.
    if (this.skipped(rel)) return false;
    if (await this.read(rel)) return false;
    for (const entry of await this.trashEntries()) {
      if (entry.startsWith('replace-') && await this.restoreReplacement('.notebook-trash/' + entry, rel)) return false;
    }
    // The writer may have cleared the record after publishing during our check.
    return !await this.read(rel);
  }
  async recover(): Promise<void> {
    for (const entry of await this.trashEntries()) {
      const staging = '.notebook-trash/' + entry;
      const own = this.owner && entry.includes('-' + this.owner + '-');
      if (entry.startsWith('.notebook-tmp-') && own) {
        await fs.rm(await safePath(this.root, staging), { force: true });
      }
      if (entry.startsWith('replace-')) {
        await this.restoreReplacement(staging);
        if (own) await this.clearIfEmpty(staging);
      }
      if (entry.startsWith('pending-')) {
        await this.finishTrash(staging);
        if (own) await this.clearIfEmpty(staging);
        else await this.cleanLegacyPending(staging);
      }
    }
  }
  private async clearIfEmpty(staging: string): Promise<void> {
    const data = await safePath(this.root, staging + '/data');
    const present = await fs.lstat(data).catch(error => {
      if (isMissing(error)) return null;
      throw error;
    });
    if (!present) await this.clearPending(staging);
  }
  private async cleanLegacyPending(staging: string): Promise<void> {
    if (!this.owner || /^pending-(?:recovery-)?[a-f0-9]{32}-/.test(path.basename(staging)) ||
        /^pending-[a-f0-9]{64}-[a-f0-9]{32}-/.test(path.basename(staging))) return;
    const pending = await safePath(this.root, staging);
    const stat = await fs.lstat(pending).catch(error => {
      if (isMissing(error)) return null;
      throw error;
    });
    if (!stat?.isDirectory() || Date.now() - stat.mtimeMs < 86_400_000) return;
    // Rename the whole directory first. A legacy writer can no longer move
    // into the old path, and any data moved there first travels with it.
    const claimed = '.notebook-trash/pending-recovery-' + this.token();
    // Tidying up must never stop a sync: a OneDrive mount refuses to rename folders (EXDEV). What it held is already safe.
    try { await rename(pending, await safePath(this.root, claimed)); }
    catch { return; }
    await this.finishTrash(claimed);
    await this.clearIfEmpty(claimed);
  }
  private async stageOld(rel: string, expected: RemoteFile, staging: string, wanted?: Version, discard = false): Promise<{ meta: Move; moved: RemoteFile } | null> {
    const stagePath = await safePath(this.root, staging + '/data');
    const meta: Move = { rel, expected: expected.version, at: new Date().toISOString(), wanted, discard };
    await writeStagingFile(path.join(path.dirname(stagePath), 'move.json'), Buffer.from(JSON.stringify(meta)));
    await this.afterStep?.('remote trash prepare');
    try { await rename(await safePath(this.root, rel), stagePath); }
    catch (error) {
      // A mount can complete the rename and still report a failure.
      const moved = await readBytes(this.root, staging + '/data');
      if (moved) return { meta, moved };
      await this.clearPending(staging);
      if (isMissing(error)) return null;
      throw error;
    }
    await this.afterStep?.('remote move to trash');
    const moved = await readBytes(this.root, staging + '/data');
    return moved ? { meta, moved } : null;
  }
  async replace(rel: string, bytes: Buffer, expected: RemoteFile | null, verified?: (hint: string) => void): Promise<boolean> {
    const destination = await safePath(this.root, rel);
    const hash = hashBytes(bytes);
    const temp = await this.stagingFile(destination);
    try {
      await writeStagingFile(temp, bytes);
      await this.afterStep?.('remote temp');
      const current = await this.read(rel);
      if (current?.version === hash) return true;
      if ((current?.version ?? null) !== (expected?.version ?? null)) return false;
      if (!expected && this.owner && rel.includes('/')) await fs.mkdir(path.dirname(destination), { recursive: true });
      const staging = expected ? '.notebook-trash/replace-' + this.token() : null;
      const old = staging && expected ? await this.stageOld(rel, expected, staging, hash) : null;
      if (staging && !old) return false;
      if (old && old.moved.version !== expected?.version) {
        await this.restoreReplacement(staging!);
        return old.moved.version === hash;
      }
      try {
        const hint = await publishTemp(temp, destination, bytes, async () => !await this.read(rel));
        verified?.(hint);
      } catch {
        const published = await this.read(rel);
        if (published?.version !== hash) {
          if (staging && old) await this.finishTrash(staging, old.meta, !published, old.moved);
          return false;
        }
      }
      await this.afterStep?.('remote publish');
      // The old bytes were already durable in pending storage. Move them to
      // their hash name after publication, while the new note can be read.
      if (staging && old) await this.finishTrash(staging, old.meta, false, old.moved);
      return true;
    } finally { await fs.rm(temp, { force: true }); }
  }
  discard(rel: string, expected: RemoteFile): Promise<boolean> {
    return this.remove(rel, expected, true);
  }
  async remove(rel: string, expected: RemoteFile, discard = false): Promise<boolean> {
    const current = await this.read(rel);
    if (current?.version !== expected.version) return false;
    const staging = '.notebook-trash/pending-' + expected.version + '-' + this.token();
    const old = await this.stageOld(rel, expected, staging, undefined, discard);
    return !!old && await this.finishTrash(staging, old.meta, false, old.moved) && !await this.read(rel);
  }
}

export function conflictPath(rel: string, device: string, hash: Version, at = new Date()): string {
  const ext = path.posix.extname(rel);
  const name = ext ? rel.slice(0, -ext.length) : rel;
  const label = device.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'device';
  const stamp = at.toISOString().slice(0, 16).replace('T', ' ').replace(':', '');
  return name + ' (conflict ' + label + ' ' + stamp + ' ' + hash.slice(0, 6) + ')' + ext;
}
