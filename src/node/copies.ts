/**
 * The desk as one ZIP, to carry by hand between a computer and a phone. It is read and written one
 * file at a time: pictures make a desk large, and a phone has little memory.
 *
 * So that an old copy never undoes newer words, and one going back and forth makes conflicts only
 * where both sides changed a note, each file has a count of the changes each device made to it
 * (`Clock`). It travels as the file's comment in the ZIP; what this device knows is in `copies.json` in
 * its state folder. Where the counts do not tell (a copy made without them), local history does: what
 * is in there for a file is older than the file. Neither knows: both changed it, and both are kept.
 */
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve, sep } from 'node:path';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { mediaUsed } from '../core/media';
import { originalPath, parseNote } from '../core/notes';
import { ignoredPath } from '../core/syncPlan';
import { atomicWrite, deskStateDir, hashBytes, historyEntries, isMissing, readBytes, removeFile, replaceFile, withLock, type FileContext } from './files';
import { checkFileNames, listFolder, type Remote, type RemoteFile } from './remotes/folder';
import { conflictInfo, downloadDesk, keepBeside, SyncService, type Snapshot } from './sync';
import { isPaper, isPart, ofPaper, samePaper } from './sameNote';
import { refuseNewer } from './workspace';
import type { Result, StoragePreview, Version } from '../shared/types';

/** A ZIP of this kind counts in 32 bits; room for the names is left. */
const LIMIT = 4000 * 1024 * 1024;
const COUNT_LIMIT = 10000;
const FILE_LIMIT = 512 * 1024 * 1024;
const DIRECTORY_LIMIT = 64 * 1024 * 1024;
/** Packed already: pressing them again takes time and saves nothing. */
const PACKED = /\.(png|jpe?g|webp|pdf|zip|gz)$/i;

// ---------- Who changed what ----------

/** Changes of one file by each device. */
type Clock = Record<string, number>;
interface Known {
  hash: Version;
  clock: Clock;
  /** The note in it, to recognise it under another name. */
  id?: string;
  restoredFrom?: Version;
}
interface Records { me: string; files: Map<string, Known>; pending?: { rel: string; known: Known; from?: string } }

const recordsFile = (deskId: string) => join(deskStateDir(deskId), 'copies.json');
async function readRecords(deskId: string): Promise<Records> {
  try {
    const { me, files, pending } = JSON.parse(await fs.readFile(recordsFile(deskId), 'utf8')) as { me: string; files: Record<string, Known>; pending?: Records['pending'] };
    return { me, files: new Map(Object.entries(files)), pending };
  } catch (error) {
    if (isMissing(error)) return { me: randomUUID(), files: new Map() };
    throw error;
  }
}
const saveRecords = (deskId: string, { me, files, pending }: Records) =>
  atomicWrite(recordsFile(deskId), Buffer.from(JSON.stringify({ me, files: Object.fromEntries(files), pending })));

/** Finish a write whose bytes reached the desk before its clock did. */
async function recover(ctx: FileContext, records: Records, preview = false): Promise<void> {
  const pending = records.pending;
  if (!pending) return;
  const { rel, known, from } = pending;
  if ((await readBytes(ctx.root, rel))?.version === known.hash) {
    if (from) {
      const old = await readBytes(ctx.root, from);
      if (old?.version === known.hash) {
        if (preview) return;
        const removed = await removeFile({ ...ctx, why: 'changed' }, from, old.version);
        if (!removed.ok) throw new Error(removed.problem.message);
      }
      records.files.delete(from);
    }
    records.files.set(rel, known);
  }
  delete records.pending;
  if (!preview) await saveRecords(ctx.deskId, records);
}

function readClock(comment: string): Clock | undefined {
  try {
    const entries = Object.entries(JSON.parse(comment) as Clock);
    return entries.length && entries.every(([who, n]) => /^[a-f0-9-]{36}$/.test(who) && Number.isSafeInteger(n) && n > 0) ? Object.fromEntries(entries) : undefined;
  } catch { return undefined; }
}
/** Does `a` count a change that `b` has not seen? */
const ahead = (a: Clock, b: Clock) => Object.keys(a).some(who => a[who]! > (b[who] ?? 0));
/** Whose version has seen the other. null: neither, so both changed it, or it is not known. */
function later(mine: Clock | undefined, theirs: Clock | undefined): 'mine' | 'theirs' | null {
  if (!mine || !theirs) return null;
  const here = ahead(mine, theirs), there = ahead(theirs, mine);
  return here === there ? null : here ? 'mine' : 'theirs';
}
function merged(a: Clock = {}, b: Clock = {}): Clock {
  return Object.fromEntries(Object.keys({ ...a, ...b }).map(who => [who, Math.max(a[who] ?? 0, b[who] ?? 0)]));
}
const counted = (clock: Clock | undefined, me: string): Clock => ({ ...clock, [me]: (clock?.[me] ?? 0) + 1 });
/** Was this once the content of that file here, or a conflict copy of it? */
async function history(ctx: FileContext): Promise<(rel: string, version: Version) => boolean> {
  const seen = new Set((await historyEntries(ctx)).map(e => originalPath(e.path) + '\n' + e.version));
  return (rel, version) => seen.has(originalPath(rel) + '\n' + version);
}
async function noteId(rel: string, read: (rel: string) => Promise<{ bytes: Buffer } | null>): Promise<string | undefined> {
  const file = rel.endsWith('.md') ? await read(rel) : null;
  return file ? parseNote(rel, file.bytes.toString('utf8'), '')?.id : undefined;
}

/** Count what changed here since the last copy. A note under a new name goes on where the old one was. */
async function recount(ctx: FileContext, { me, files }: Records, present: ReadonlySet<string>, rel: string, version: Version): Promise<Known> {
  let old = files.get(rel);
  if (old?.hash === version) return old;
  const id = await noteId(rel, name => readBytes(ctx.root, name));
  if (!old && id) {
    const before = [...files].find(([path, known]) => known.id === id && !present.has(path));
    if (before) {
      old = before[1];
      files.delete(before[0]);
    }
  }
  const now = { hash: version, clock: counted(old?.clock, me), id };
  files.set(rel, now);
  return now;
}

/** A deliberate restore counts even when its bytes match the last saved copy. Called under the desk lock. */
export async function countRestore(ctx: FileContext, rel: string, before: Version | null, after: Version): Promise<void> {
  const records = await readRecords(ctx.deskId);
  await recover(ctx, records);
  const known = records.files.get(rel);
  records.files.set(rel, {
    hash: after, clock: counted(known?.clock, records.me),
    id: await noteId(rel, name => readBytes(ctx.root, name)),
    restoredFrom: before ?? undefined,
  });
  await saveRecords(ctx.deskId, records);
}

// ---------- The ZIP ----------

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
const invalid = () => new Error('The copy is damaged or has unsupported files.');

export async function saveCopy(ctx: FileContext, destination: string): Promise<void> {
  const target = resolve(destination);
  const [parent, root] = await Promise.all([fs.realpath(resolve(target, '..')), fs.realpath(ctx.root)]);
  if (parent === root || parent.startsWith(root + sep)) throw new Error('Save the copy outside the desk.');
  await withLock(ctx.deskId, async () => {
    const records = await readRecords(ctx.deskId);
    await recover(ctx, records);
    const names = await listFolder(ctx.root);
    if (names.length > COUNT_LIMIT) throw new Error('Too many files.');
    const present = new Set(names);
    const now = new Date();
    const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
    const date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
    // Beside it first: a copy that is to be replaced stays until the new one is whole.
    const temp = join(parent, '.notebook-tmp-' + randomUUID());
    const out = await fs.open(temp, 'wx');
    try {
      const directory: Uint8Array[] = [];
      let at = 0, total = 0;
      for (const name of names) {
        const file = await readBytes(ctx.root, name);
        if (!file) throw new Error('A file changed. Try again.');
        total += file.bytes.length;
        if (file.bytes.length > FILE_LIMIT || total > LIMIT) throw new Error('The desk is too large for a copy.');
        const { clock, restoredFrom } = await recount(ctx, records, present, name, file.version);
        const packed = name.startsWith('Media/') || PACKED.test(name) ? file.bytes : deflateRawSync(file.bytes);
        const stored = packed.length >= file.bytes.length;
        const data = stored ? file.bytes : packed;
        const rawName = Buffer.from(name), comment = Buffer.from(JSON.stringify(restoredFrom ? { clock, restoredFrom } : clock));
        // The directory's entry; bytes 6 to 32 of it are also the head before the file itself.
        const entry = new Uint8Array(46), e = view(entry);
        e.setUint32(0, 0x02014b50, true);
        e.setUint16(4, 20, true);
        e.setUint16(6, 20, true);
        e.setUint16(8, 0x800, true);
        e.setUint16(10, stored ? 0 : 8, true);
        e.setUint16(12, time, true);
        e.setUint16(14, date, true);
        e.setUint32(16, crc32(file.bytes), true);
        e.setUint32(20, data.length, true);
        e.setUint32(24, file.bytes.length, true);
        e.setUint16(28, rawName.length, true);
        e.setUint16(32, comment.length, true);
        e.setUint32(42, at, true);
        directory.push(entry, rawName, comment);
        const head = new Uint8Array(30);
        view(head).setUint32(0, 0x04034b50, true);
        head.set(entry.subarray(6, 32), 4);
        for (const part of [head, rawName, data]) {
          await out.writeFile(part);
          at += part.length;
        }
      }
      // Before the copy is whole: a copy that is out there never knows more than we remember.
      await saveRecords(ctx.deskId, records);
      const end = new Uint8Array(22), e = view(end);
      e.setUint32(0, 0x06054b50, true);
      e.setUint16(8, names.length, true);
      e.setUint16(10, names.length, true);
      e.setUint32(12, directory.reduce((sum, part) => sum + part.length, 0), true);
      e.setUint32(16, at, true);
      await out.writeFile(Buffer.concat([...directory, end]));
      await out.sync();
      await out.close();
      await fs.rename(temp, target);
    } catch (error) {
      await out.close().catch(() => undefined);
      await fs.rm(temp, { force: true });
      throw error;
    }
  });
}

interface Entry { rawName: Buffer; flags: number; method: number; crc: number; compressed: number; size: number; offset: number; clock?: Clock; restoredFrom?: Version }

/** A copy, as the storage that a first connection reads. It never changes. */
export class Copy implements Remote {
  readonly id = 'copy';
  /** What sync puts back beside it (conflict copies, newer highlights): forgotten with the copy. */
  private readonly added = new Map<string, RemoteFile>();
  private constructor(
    private readonly handle: Awaited<ReturnType<typeof fs.open>>,
    private readonly start: number,
    readonly entries: ReadonlyMap<string, Entry>,
    readonly deskId: string,
  ) {}

  private static async piece(handle: Copy['handle'], at: number, length: number): Promise<Buffer> {
    const bytes = Buffer.alloc(length);
    for (let done = 0; done < length;) {
      const { bytesRead } = await handle.read(bytes, done, length - done, at + done);
      if (!bytesRead) throw invalid();
      done += bytesRead;
    }
    return bytes;
  }

  /** Checks the whole directory before anything is read, let alone written. */
  static async open(file: string): Promise<Copy> {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size >= 2 ** 32) throw new Error('Invalid copy file.');
    const handle = await fs.open(file, 'r');
    try {
      const end = stat.size - 22;
      if (end < 0) throw invalid();
      const e = view(await Copy.piece(handle, end, 22));
      const count = e.getUint16(10, true), start = e.getUint32(16, true);
      if (e.getUint32(0, true) !== 0x06054b50 || e.getUint32(4, true) || e.getUint16(20, true) ||
        count > COUNT_LIMIT || count !== e.getUint16(8, true) || start + e.getUint32(12, true) !== end) throw invalid();
      const length = end - start;
      if (length < count * 46 || length > Math.min(DIRECTORY_LIMIT, count * (46 + 3 * 65535))) throw invalid();
      const directory = await Copy.piece(handle, start, length), d = view(directory);
      const entries = new Map<string, Entry>();
      let at = 0, total = 0;
      for (let i = 0; i < count; i++) {
        if (at + 46 > directory.length || d.getUint32(at, true) !== 0x02014b50) throw invalid();
        const nameEnd = at + 46 + d.getUint16(at + 28, true), commentAt = nameEnd + d.getUint16(at + 30, true);
        const next = commentAt + d.getUint16(at + 32, true);
        if (next > directory.length) throw invalid();
        const rawName = directory.subarray(at + 46, nameEnd), name = rawName.toString('utf8');
        const kind = d.getUint32(at + 38, true) >>> 16 & 0xf000;
        const comment = directory.subarray(commentAt, next).toString('utf8');
        let restoredFrom: Version | undefined, clock = readClock(comment);
        if (!clock) {
          try {
            const restored = JSON.parse(comment) as { clock?: Clock; restoredFrom?: Version } | null;
            if (typeof restored?.restoredFrom === 'string' && /^[a-f0-9]{64}$/.test(restored.restoredFrom)) {
              clock = readClock(JSON.stringify(restored.clock));
              if (clock) restoredFrom = restored.restoredFrom;
            }
          } catch { /* An ordinary ZIP comment carries no counts. */ }
        }
        const entry: Entry = {
          rawName, flags: d.getUint16(at + 8, true), method: d.getUint16(at + 10, true), crc: d.getUint32(at + 16, true),
          compressed: d.getUint32(at + 20, true), size: d.getUint32(at + 24, true), offset: d.getUint32(at + 42, true),
          clock, restoredFrom,
        };
        total += entry.size;
        if (total > LIMIT || entry.size > FILE_LIMIT || entry.compressed > FILE_LIMIT ||
          entry.size > 4 * 1024 * 1024 && entry.size > entry.compressed * 1100 || entries.has(name) || ignoredPath(name) || !Buffer.from(name).equals(rawName) || kind && kind !== 0x8000 ||
          entry.flags & ~0x800 || ![0, 8].includes(entry.method) || entry.offset + 30 + entry.compressed > start) throw invalid();
        entries.set(name, entry);
        at = next;
      }
      if (at !== directory.length || !entries.has('desk.json')) throw invalid();
      checkFileNames([...entries.keys()]);
      let previousEnd = 0;
      for (const entry of [...entries.values()].sort((a, b) => a.offset - b.offset)) {
        if (entry.offset < previousEnd || entry.offset + 30 + entry.rawName.length > start) throw invalid();
        const head = view(await Copy.piece(handle, entry.offset, 30));
        previousEnd = entry.offset + 30 + entry.rawName.length + head.getUint16(28, true) + entry.compressed;
        if (previousEnd > start) throw invalid();
      }
      const marker = JSON.parse((await new Copy(handle, start, entries, '').read('desk.json'))!.bytes.toString('utf8')) as { id?: unknown; version?: unknown } | null;
      refuseNewer(marker?.version);
      if (marker?.version !== 1 || typeof marker.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(marker.id)) throw new Error('The copy has no valid desk.');
      return new Copy(handle, start, entries, marker.id);
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
  async close(): Promise<void> { await this.handle.close(); }

  async list(): Promise<string[]> { return [...new Set([...this.entries.keys(), ...this.added.keys()])].sort(); }
  async read(rel: string): Promise<RemoteFile | null> {
    const added = this.added.get(rel), entry = this.entries.get(rel);
    if (added) return added;
    if (!entry) return null;
    const { rawName, flags, method, crc, compressed, size, offset } = entry;
    const head = await Copy.piece(this.handle, offset, 30 + rawName.length), h = view(head);
    if (h.getUint32(0, true) !== 0x04034b50 || h.getUint16(6, true) !== flags || h.getUint16(8, true) !== method || h.getUint32(14, true) !== crc ||
      h.getUint32(18, true) !== compressed || h.getUint32(22, true) !== size || h.getUint16(26, true) !== rawName.length ||
      !head.subarray(30).equals(rawName)) throw invalid();
    const at = offset + head.length + h.getUint16(28, true);
    if (at + compressed > this.start) throw invalid();
    const data = await Copy.piece(this.handle, at, compressed);
    const bytes = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, size) });
    if (bytes.length !== size || crc32(bytes) !== crc) throw invalid();
    return { bytes, version: hashBytes(bytes) };
  }
  async replace(rel: string, bytes: Buffer): Promise<boolean> {
    this.added.set(rel, { bytes, version: hashBytes(bytes) });
    return true;
  }
  /** Never asked: a copy removes nothing. */
  async remove(): Promise<boolean> { return false; }
}

// ---------- Bringing one in ----------

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const otherDesk: Result<never> = { ok: false, problem: { code: 'invalid', message: 'This is a copy of another desk.' } };

export async function withCopy<T>(file: string, use: (copy: Copy) => Promise<T>): Promise<T> {
  const copy = await Copy.open(file);
  try { return await use(copy); }
  finally { await copy.close(); }
}

/** Is this version there already, or coming, as a conflict copy of that file? */
const besideOf = (files: Iterable<readonly [string, { version: Version }]>) => {
  const seen = new Set([...files].flatMap(([rel, { version }]) => { const info = conflictInfo(rel); return info ? [info.path + '\n' + version] : []; }));
  return (rel: string, version: Version) => seen.has(rel + '\n' + version);
};
interface Rename { from: string; to: string; last: 'mine' | 'theirs' | null }
/** Notes that have one name here and another in the copy. */
async function renamed(ctx: FileContext, copy: Copy, records: Records): Promise<Rename[]> {
  const here = new Set(await listFolder(ctx.root)), old = await history(ctx);
  const mine = new Map<string, { rel: string; known: Known }>();
  for (const rel of here) {
    if (copy.entries.has(rel) || !rel.endsWith('.md')) continue;
    const known = await recount(ctx, records, here, rel, (await readBytes(ctx.root, rel))!.version);
    if (known.id) mine.set(known.id, { rel, known });
  }
  const copies: [string, RemoteFile][] = [];
  for (const rel of here) if (conflictInfo(rel)) copies.push([rel, (await readBytes(ctx.root, rel))!]);
  for (const rel of copy.entries.keys()) if (conflictInfo(rel)) copies.push([rel, (await copy.read(rel))!]);
  const beside = besideOf(copies);
  const pairs: Rename[] = [];
  for (const [rel, { clock }] of mine.size ? copy.entries : []) {
    if (here.has(rel) || !rel.endsWith('.md')) continue;
    const file = (await copy.read(rel))!;
    const own = mine.get(await noteId(rel, async () => file) ?? '');
    if (!own) continue;
    let last = later(own.known.clock, clock);
    // Only the names differ, or their words are older or beside ours already: ours stays.
    if (!last && (own.known.hash === file.version || old(rel, file.version) || beside(own.rel, file.version) || beside(rel, file.version))) {
      records.files.set(own.rel, { ...own.known, clock: counted(merged(own.known.clock, clock), records.me) });
      last = 'mine';
    }
    pairs.push({ from: own.rel, to: rel, last });
  }
  return pairs;
}

/**
 * Joins like a first connection, without removing anything. What is known to be older gives way.
 * `kept`: where this desk's state is the later one, so the copy's is left out.
 * `chosen`: where the counts could not tell, and this desk's version stays: that counts as a change.
 */
function joining(ctx: FileContext | null, copy: Copy, records: Records, renames: Rename[], persist = false) {
  const kept = new Set<string>(), chosen = new Set<string>();
  const service = new SyncService(ctx, {
    deviceName: 'copy',
    manual: true,
    remote: () => copy,
    async beforeCopyWrite(rel, file) {
      if (!ctx) return;
      await recover(ctx, records);
      const known = records.files.get(rel);
      records.pending = { rel, known: { hash: file.version, clock: merged(known?.clock, copy.entries.get(rel)?.clock ?? { [records.me]: 1 }), id: await noteId(rel, async () => file), restoredFrom: copy.entries.get(rel)?.restoredFrom } };
      await saveRecords(ctx.deskId, records);
    },
    async afterCopyConflict(rel, file) {
      if (!ctx) return;
      const known = records.files.get(rel);
      if (known) records.files.set(rel, { ...known, clock: counted(merged(known.clock, copy.entries.get(rel)?.clock), records.me), hash: file.version });
      chosen.delete(rel);
      await saveRecords(ctx.deskId, records);
    },
    async afterCopyWrite() {
      if (ctx) await recover(ctx, records);
    },
    async agreed(local: Snapshot, remote: Snapshot) {
      const base: Record<string, Version> = Object.create(null) as Record<string, Version>;
      if (!ctx) return base;
      const seen = await history(ctx), beside = besideOf([...local, ...remote]), present = new Set(local.keys());
      // What gives way to a new name is in history by the time it is brought in; a preview must know.
      const old = (rel: string, version: Version) => seen(rel, version) ||
        renames.some(r => r.last === 'theirs' && r.from === originalPath(rel) && local.get(r.from)?.version === version);
      for (const [rel, file] of local) await recount(ctx, records, present, rel, file.version);
      for (const { from, to, last } of renames) {
        if (last === 'mine') kept.add(to);
        // Only in a preview: when it is brought in, this is settled before.
        if (last === null) local.set(to, local.get(from)!);
      }
      for (const [rel, theirs] of remote) {
        const mine = local.get(rel), known = records.files.get(rel)?.clock, clock = copy.entries.get(rel)?.clock;
        if (mine && mine.version !== theirs.version) {
          const last = later(known, clock) ?? (copy.entries.get(rel)?.restoredFrom === mine.version ? 'theirs' : null);
          if (last === 'theirs') base[rel] = mine.version;
          if (last === 'mine' || !last && (old(rel, theirs.version) || beside(rel, theirs.version))) kept.add(rel);
          if (!last && !/^Highlights\/[^/]+\.json$/.test(rel)) chosen.add(rel);
        // Removed here after that version, or a conflict that was settled: it does not come back.
        } else if (!mine && !renames.some(r => r.to === rel) && (old(rel, theirs.version) || known && clock && !ahead(clock, known))) kept.add(rel);
        if (kept.has(rel)) base[rel] = theirs.version;
        if (persist && mine?.version === theirs.version) {
          const entry = records.files.get(rel)!;
          records.files.set(rel, { ...entry, clock: merged(entry.clock, clock) });
        }
      }
      // A paper removed here but changed there comes back, and what belongs to it with it.
      const parts = [...remote.keys()].filter(rel => isPart(rel) && !local.has(rel) && kept.has(rel));
      const papers = async (names: Iterable<string>, read: (rel: string) => Promise<{ bytes: Buffer } | null>) =>
        Promise.all((parts.length ? [...names].filter(isPaper) : []).map(async rel => ofPaper(rel, (await read(rel))?.bytes)));
      const here = await papers(local.keys(), rel => readBytes(ctx.root, rel));
      const coming = await papers([...remote.keys()].filter(rel => !local.has(rel) && !kept.has(rel)), rel => copy.read(rel));
      for (const rel of parts) {
        const paper = ofPaper(rel, (await copy.read(rel))?.bytes);
        if (coming.some(p => samePaper(p, paper)) && !here.some(p => samePaper(p, paper)) && kept.delete(rel)) delete base[rel];
      }
      // A file that was put in the bin here as unused comes back with a note that uses it.
      const media = [...remote.keys()].filter(rel => rel.startsWith('Media/') && !local.has(rel) && kept.has(rel));
      if (media.length) {
        const used = new Set<string>();
        const look = async (names: Iterable<string>, read: (rel: string) => Promise<{ bytes: Buffer } | null>) => {
          for (const rel of names) if (rel.endsWith('.md')) for (const path of mediaUsed((await read(rel))?.bytes.toString('utf8') ?? '', rel)) used.add(path);
        };
        await look(local.keys(), rel => readBytes(ctx.root, rel));
        await look([...remote.keys()].filter(rel => !kept.has(rel) && local.get(rel)?.version !== remote.get(rel)!.version), rel => copy.read(rel));
        for (const rel of media) if (used.has(rel) && kept.delete(rel)) delete base[rel];
      }
      if (persist) await withLock(ctx.deskId, () => saveRecords(ctx.deskId, records));
      return base;
    },
  });
  return { service, kept, chosen };
}
const target = { kind: 'folder' as const, path: 'copy' };

export async function previewCopy(ctx: FileContext | null, file: string): Promise<Result<StoragePreview>> {
  return withCopy(file, async copy => {
    if (ctx && ctx.deskId !== copy.deskId) return otherDesk;
    const records = await readRecords(copy.deskId);
    if (ctx) await recover(ctx, records, true);
    return joining(ctx, copy, records, ctx ? await renamed(ctx, copy, records) : []).service.previewStorage(target);
  });
}

/** Into the desk that is open, or (`ctx` null) into a new folder. Gives the desk's folder. */
export async function bringCopy(ctx: FileContext | null, file: string, folder: string | null): Promise<Result<string>> {
  return withCopy(file, async copy => {
    if (ctx && ctx.deskId !== copy.deskId) return otherDesk;
    const records = await readRecords(copy.deskId), { me, files } = records;
    const read = (rel: string) => copy.read(rel);
    if (!ctx) {
      if (!folder) return { ok: false, problem: { code: 'invalid', message: 'Choose where to keep the desk.' } };
      const versions: Record<string, Version> = {};
      const result = await downloadDesk(copy, folder, versions);
      if (!result.ok) return result;
      files.clear();
      for (const [rel, hash] of Object.entries(versions)) files.set(rel, { hash, clock: copy.entries.get(rel)?.clock ?? { [me]: 1 }, id: await noteId(rel, read), restoredFrom: copy.entries.get(rel)?.restoredFrom });
      await withLock(copy.deskId, () => saveRecords(copy.deskId, records));
      return ok(result.value.root);
    }
    const preview = await joining(ctx, copy, await readRecords(copy.deskId), []).service.previewStorage(target);
    if (!preview.ok) return preview;
    await withLock(ctx.deskId, () => recover(ctx, records));
    const renames = await renamed(ctx, copy, records);
    for (const rename of renames) {
      const { from, to, last } = rename, known = files.get(from)!, clock = copy.entries.get(to)!.clock;
      if (last === 'mine') continue;
      const done = await withLock(ctx.deskId, async (): Promise<Result<unknown>> => {
        if (last === null) {
          await keepBeside(ctx, from, (await copy.read(to))!);
          files.set(from, { ...known, clock: counted(merged(known.clock, clock), me) });
          await saveRecords(ctx.deskId, records);
          rename.last = 'mine';
          return ok(null);
        }
        // Named and perhaps changed there since: the new name first, so that the two texts meet.
        const old = (await readBytes(ctx.root, from))!;
        records.pending = { rel: to, known, from };
        await saveRecords(ctx.deskId, records);
        const added = await replaceFile(ctx, to, old.bytes, null);
        if (!added.ok) return added;
        await recover(ctx, records);
        return ok(null);
      });
      if (!done.ok) return done;
    }
    const { service, kept, chosen } = joining(ctx, copy, records, renames, true);
    const result = await service.connectStorage(target);
    if (!result.ok) return result;
    // Remember what the copy's device had, so that its next copy is compared with that.
    const agreed = service.copyAgreed();
    let complete = true;
    for (const [rel, { clock }] of copy.entries) {
      if (rel === 'desk.json') continue;
      const known = files.get(rel), seen = merged(known?.clock, clock);
      if (!agreed[rel]) complete = false;
      else if (known) files.set(rel, { hash: kept.has(rel) ? known.hash : agreed[rel], clock: chosen.has(rel) ? counted(seen, me) : seen, id: known.id, restoredFrom: known.restoredFrom });
      else if (!kept.has(rel)) files.set(rel, { hash: agreed[rel], clock: clock ?? { [me]: 1 }, id: await noteId(rel, read), restoredFrom: copy.entries.get(rel)?.restoredFrom });
    }
    await withLock(ctx.deskId, () => saveRecords(ctx.deskId, records));
    return complete ? ok(ctx.root) : { ok: false, problem: { code: 'changed', message: 'A note changed meanwhile. Bring in the copy again.' } };
  });
}
