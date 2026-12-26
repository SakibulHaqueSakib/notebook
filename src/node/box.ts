/**
 * Phone sync through three files, for a cloud that lets an app on a phone reach single files only.
 * The computers write the desk (`notes`, `pictures`), the phone writes what it changed (`phone`), and
 * each side brings in what the other wrote. Nobody ever puts a new file in the place of an old one:
 * the phone knows each by its item in the cloud.
 *
 * To the phone the three files are a storage like any other (`BoxRemote`), so its sync, conflicts and
 * removals are those of sync.ts. The computers' storage decides: each change of the phone names the
 * version it was made from. If that is still there, the change is taken; if not, both sides changed the
 * file, and the phone's words go beside it. Every computer comes to the same result by itself, also two
 * at once. In `taken` they say up to which number of the phone's file all of it is in their storage;
 * until then the phone sends it again.
 */
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { sharedPdf } from '../core/draftPdf';
import { ignoredPath } from '../core/syncPlan';
import { besideOf } from './copies';
import { atomicWrite, deskStateDir, hashBytes, inside, isMissing, readBytes, readHistory, readVersion, removeFile, safePath, stateDir, withLock, type FileContext } from './files';
import { BOX_NAMES, checkFileNames, conflictPath, listFolder, type Beside, type BoxPart, type Remote, type RemoteFile } from './remotes/folder';
import { readSettings } from './settings';
import { conflictInfo, downloadDesk, history, SyncService, type DownloadOptions, type Snapshot } from './sync';
import { NewerDeskError, openWorkspace } from './workspace';
import { BOX_INDEX, COUNT_LIMIT, FILE_LIMIT, LIMIT, PACKED, writeZip, Zip, type ZipFile } from './zip';
import type { IsoDateTime, Result, Version } from '../shared/types';

export { BOX_NAMES, type BoxPart };
/** One of the three files, wherever it is. Paths are in the app's own file system. */
export interface BoxFile {
  /** Another answer when the content may have changed (size and time); null: it cannot be reached now. */
  stamp(): Promise<string | null>;
  fetch(to: string): Promise<void>;
  /** In place: the same file afterwards, with this content. */
  store(from: string): Promise<void>;
}

// ---------- One file ----------

type Files = Record<string, Version>;
/** `version` null: removed. `from`: what this was made from, first as the computers had it, then as sent before. */
interface Change { version: Version | null; from: (Version | null)[]; at: string }
interface Index {
  v: 1;
  part: BoxPart;
  desk: string;
  /** Goes up with every writing. Two computers may write the same one at once: `tag` tells them apart. */
  number: number;
  tag: string;
  /** notes: the whole desk, also what is in the pictures file. The others: what is in this file. */
  files: Files;
  /** notes: when it was written. */
  at?: IsoDateTime;
  /** notes: up to which number of the third file all changes are in, and which was the last of each phone. */
  taken?: number;
  takenBy?: Record<string, number>;
  takenAt?: IsoDateTime | null;
  sent?: SentVersions;
  /** phone: who wrote it ('' for the empty one a computer made), and what it changed. */
  writer?: string;
  device?: string;
  /** phone: the number of the notes file it has seen. */
  notes?: number;
  changes?: Record<string, Change>;
}
/**
 * For each file the versions the phone sent lately, and `past`: those it has written further itself since.
 * A conflict copy of one of these is of no use: its words went on in the phone's next version. Only until an
 * hour after `at`, when the last was taken: later somebody may have gone back to those words.
 */
type SentVersions = Record<string, { all: Version[]; past: Version[]; at: IsoDateTime }>;
const HOUR = 3_600_000;
const NOT_SENT: SentVersions[string] = { all: [], past: [], at: '' };
const joined = (list: Version[], more: Version[]) => [...new Set([...list, ...more])].slice(-8);
const joinTaken = (a: Record<string, number>, b: Record<string, number>) =>
  Object.fromEntries(Object.keys({ ...a, ...b }).map(phone => [phone, Math.max(a[phone] ?? 0, b[phone] ?? 0)]));
/** What two computers know of it. `newer`: of the one that has more from the phone. */
function joinSent(older: SentVersions, newer: SentVersions): SentVersions {
  return Object.fromEntries(Object.keys({ ...older, ...newer }).map(rel => {
    const a = older[rel] ?? NOT_SENT, b = newer[rel] ?? NOT_SENT;
    const last = (b.all.length ? b : a).all.at(-1);
    return [rel, { all: joined(a.all, b.all), past: joined(a.past, b.past).filter(v => v !== last), at: a.at > b.at ? a.at : b.at }];
  }));
}
/** First in the file, as the index is last: a file that is half old and half new has two numbers. */
const START = 'start.json';
const INSIDE = 'desk/';
const HASH = /^[a-f0-9]{64}$/;
const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readIndex(bytes: Buffer | null, start: Buffer | null): Index | null {
  const index: unknown = JSON.parse(bytes?.toString('utf8') ?? 'null'), first: unknown = JSON.parse(start?.toString('utf8') ?? 'null');
  if (!isRecord(index) || !isRecord(first)) return null;
  if (typeof index.v === 'number' && index.v > 1) throw new NewerDeskError();
  if (index.v !== 1 || !Object.hasOwn(BOX_NAMES, String(index.part)) || typeof index.desk !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(index.desk) ||
    !isCount(index.number) || typeof index.tag !== 'string' || first.number !== index.number || first.tag !== index.tag || !isRecord(index.files)) return null;
  if (!Object.values(index.files).every(v => typeof v === 'string' && HASH.test(v))) return null;
  const changes = index.changes ?? {};
  if (!isRecord(changes) || !Object.values(changes).every(c => isRecord(c) && Array.isArray(c.from) && c.from.length > 0 &&
    [c.version, ...c.from as unknown[]].every(v => v === null || typeof v === 'string' && HASH.test(v)))) return null;
  if (index.part === 'notes' && (!isCount(index.taken) || !isRecord(index.takenBy) || !Object.values(index.takenBy).every(isCount))) return null;
  if (index.sent !== undefined && !(isRecord(index.sent) && Object.values(index.sent).every(one => isRecord(one) && typeof one.at === 'string' && [one.all, one.past].every(list => Array.isArray(list) && list.every(v => typeof v === 'string'))))) return null;
  if (index.part === 'phone' && typeof index.writer !== 'string') return null;
  const names = [...new Set([...Object.keys(index.files), ...Object.keys(changes)])];
  if (names.some(ignoredPath) || Object.hasOwn(changes, 'desk.json')) return null;
  for (const name of names) checkFileNames([name]);
  return index as unknown as Index;
}

/** A file that was read and found whole: every content in it has the hash its list gives. */
class Box {
  private readonly byVersion = new Map<Version, string>();
  private constructor(readonly index: Index, private readonly zip: Zip) {
    for (const name of zip.entries.keys()) {
      const version = name.startsWith(INSIDE) && index.files[name.slice(INSIDE.length)];
      if (version) this.byVersion.set(version, name);
    }
  }
  /**
   * null: not whole (yet), also when it is none of ours. `check`: read every content now; otherwise each
   * is checked when it is used.
   */
  static async open(file: string, check: boolean): Promise<Box | null> {
    let zip: Zip | undefined;
    try {
      zip = await Zip.open(file, true);
      const index = readIndex(await zip.read(BOX_INDEX), await zip.read(START));
      if (!index) return null;
      const box = new Box(index, zip);
      if (Object.values(index.changes ?? {}).some(c => c.version && !box.has(c.version)) || index.part === 'notes' && !zip.entries.has(INSIDE + 'desk.json')) return null;
      for (const name of zip.entries.keys()) {
        if (name === START || name === BOX_INDEX) continue;
        const version = name.startsWith(INSIDE) && index.files[name.slice(INSIDE.length)];
        if (!version || check && hashBytes((await zip.read(name))!) !== version) return null;
      }
      return box;
    } catch (error) {
      // The disk's own trouble (ENOENT, EIO) says nothing about the file.
      if (error instanceof NewerDeskError || /^E[A-Z0-9]+$/.test((error as NodeJS.ErrnoException).code ?? '')) throw error;
      return null;
    } finally { await zip?.close(); }
  }
  has(version: Version): boolean { return this.byVersion.has(version); }
  versions(): Version[] { return [...this.byVersion.keys()]; }
  async read(version: Version): Promise<Buffer | null> {
    const name = this.byVersion.get(version), bytes = name === undefined ? null : await this.zip.read(name);
    if (bytes && hashBytes(bytes) !== version) throw new Error('A file of phone sync is damaged. It is tried again later.');
    return bytes;
  }
}
export async function boxPart(path: string): Promise<{ part: BoxPart; deskId: string } | null> {
  const box = await Box.open(path, false).catch(() => null);
  return box && { part: box.index.part, deskId: box.index.desk };
}
async function writeBox(file: string, index: Index, contents: AsyncIterable<ZipFile> | Iterable<ZipFile>): Promise<void> {
  const json = (name: string, value: unknown): ZipFile => ({ name, bytes: Buffer.from(JSON.stringify(value)) });
  await fs.mkdir(join(file, '..'), { recursive: true });
  await fs.rm(file, { force: true });
  await writeZip(file, (async function* () {
    yield json(START, { number: index.number, tag: index.tag });
    for await (const { name, bytes } of contents) yield { name: INSIDE + name, bytes };
    yield json(BOX_INDEX, index);
  })());
}

const folderOf = (deskId: string) => join(deskStateDir(deskId), 'box');
async function readState<T extends object>(deskId: string, name: string, empty: T): Promise<T> {
  try { return { ...empty, ...JSON.parse(await fs.readFile(join(folderOf(deskId), name), 'utf8')) as T }; }
  catch (error) { if (isMissing(error)) return empty; throw error; }
}
const saveState = (deskId: string, name: string, state: object) => atomicWrite(join(folderOf(deskId), name), Buffer.from(JSON.stringify(state)));
/**
 * A stamp whose content was read, and the `tag` of that. A cloud can show the new stamp while it still gives
 * the old content, so a stamp counts only if it is the same after the reading, and is `sure` when it was read
 * again later. Not yet while it gives what was there under the stamp `before`: that may go on for long.
 */
interface Seen { stamp: string; since: number; sure: boolean; tag: string; before?: { tag: string; since: number } }
type SeenStamps = Partial<Record<BoxPart, Seen>>;
const PATIENCE = 60_000;
/** The absolute value: a clock that was set back must not make a wait last for ever. */
const isSeen = (seen: Seen | undefined, stamp: string | null | undefined, patience: number) =>
  !!seen && seen.stamp === stamp && (seen.sure || Math.abs(Date.now() - seen.since) < patience);
function seenNow(last: Seen | undefined, stamp: string, after: string | null | undefined, tag: string): Seen | undefined {
  const since = Date.now(), again = last?.stamp === stamp;
  if (stamp !== after) return again ? undefined : last;
  const before = again ? last.before : last && { tag: last.tag, since };
  const old = before?.tag === tag && Math.abs(since - before.since) < HOUR;
  return { stamp, since, sure: again && !old, tag, before };
}
const offline = () => Object.assign(new Error('The files of phone sync cannot be reached.'), { code: 'ENETDOWN' });
const otherDesk = () => new Error('The files of phone sync belong to another desk.');

// ---------- The phone ----------

interface Sent extends Change {
  /** The number of our file that has it, or will have it. */
  n: number;
  /** Since when this file waits for a computer. */
  since?: string;
}
interface PhoneState {
  me: string;
  /** The notes file that was brought in last. */
  seen: { number: number; tag: string; taken: number; at?: IsoDateTime } | null;
  stamps: SeenStamps;
  /** What the computers have not taken in yet. */
  out: Record<string, Sent>;
  /**
   * The last number used, and the last that is known to be there whole. 0: not written since it was
   * connected; after that, another writer in the third file is a second phone.
   */
  number: number;
  written: number;
}
const PHONE = 'phone.json';
const emptyPhone = (): PhoneState => ({ me: randomUUID(), seen: null, stamps: {}, out: {}, number: 0, written: 0 });
const ONE_PHONE = 'Another phone uses the three files now. Only one phone can sync this way. Connect this one again to use it instead.';

/** The three files as the phone's storage. It stays the same from the first question until `finish`. */
class BoxRemote implements Remote {
  readonly id = 'box';
  readonly reliableHints = true;
  onLarge?: (bytes: number) => void;
  private loading: Promise<void> | undefined;
  private state!: PhoneState;
  private notes!: Box;
  private pictures: Box | null = null;
  private picturesStamp: string | undefined;
  /** The computers' files, as far as their content can be had; `view`: with our own changes on top. */
  private theirs = new Map<string, Version>();
  private view = new Map<string, Version>();
  /** Pictures the notes file names and we have not; found in the pictures file, or not. */
  private wanted = new Map<string, Version>();
  /** The pictures file is large: what is in the notes file does not wait for it. */
  private withPictures: boolean;
  /** The third file is not what we last wrote. */
  private lost = false;
  constructor(private readonly files: Record<BoxPart, BoxFile>, private readonly ctx: FileContext | null, private readonly device: string, private readonly patience: number, private readonly anew: boolean) { this.withPictures = !ctx; }

  private get desk(): string { return this.notes.index.desk; }
  private at(name: string): string { return join(folderOf(this.desk), name); }
  private save(): Promise<void> { return saveState(this.desk, PHONE, this.state); }
  private load(): Promise<void> { return this.loading ??= this.look(); }

  private async look(): Promise<void> {
    const stamp = await this.files.notes.stamp();
    if (stamp === null) throw offline();
    let desk = this.ctx?.deskId, state = desk ? await readState(desk, PHONE, emptyPhone()) : null;
    if (this.anew) for (const seen of Object.values(state?.stamps ?? {})) seen.sure = false;
    // A cloud's app may go on showing the old size and time: after a while the file itself is asked, it is small.
    const known = state?.stamps.notes;
    if (!state?.seen || known?.stamp !== stamp || Math.abs(Date.now() - known.since) >= this.patience) {
      const temp = join(stateDir(), 'box-' + randomUUID() + '.zip');
      try {
        await fs.mkdir(stateDir(), { recursive: true });
        await this.files.notes.fetch(temp);
        const box = await Box.open(temp, true);
        if (box) {
          const { index } = box;
          if (index.part !== 'notes') throw new Error('This is not the file ' + BOX_NAMES.notes + '.');
          if (index.desk !== desk) state = await readState(desk = index.desk, PHONE, emptyPhone());
          // The whole desk is brought in: what was seen before does not count, and unsent words must be there.
          if (!this.ctx) {
            state!.seen = null;
            for (const [rel, { version }] of Object.entries(state!.out)) if (version && !await readHistory({ root: '', deskId: desk }, version)) delete state!.out[rel];
          }
          const { seen } = state!;
          // An old one may be served for a while after a new one was written. Of two with one number the first
          // stays: the other may be older in parts, and a computer writes the next one over both.
          if (!seen || index.number > seen.number) {
            await fs.mkdir(folderOf(desk), { recursive: true });
            await fs.rename(temp, join(folderOf(desk), 'notes.zip'));
            state!.seen = { number: index.number, tag: index.tag, taken: Math.max(index.taken!, seen?.taken ?? 0), at: index.at };
          }
          // Not when it was an old one: the new one is still to come.
          state!.stamps.notes = state!.seen!.tag === index.tag ? seenNow(state!.stamps.notes, stamp, await this.files.notes.stamp(), index.tag) : undefined;
          await saveState(desk, PHONE, state!);
        }
      } finally { await fs.rm(temp, { force: true }); }
    }
    const notes = state?.seen ? await Box.open(join(folderOf(desk!), 'notes.zip'), false) : null;
    if (!notes) {
      if (state?.seen) await saveState(desk!, PHONE, { ...state, seen: null });
      throw new Error('The file ' + BOX_NAMES.notes + ' is not ready yet. Try again in a minute.');
    }
    this.notes = notes;
    this.state = state!;
    const { files, takenBy } = notes.index, taken = takenBy![this.state.me] ?? 0;
    for (const [rel, { n }] of Object.entries(this.state.out)) if (n <= taken) delete this.state.out[rel];
    await fs.rm(this.at('pictures.zip'), { force: true });
    const held = await this.held();
    for (const [rel, version] of Object.entries(files)) {
      if (rel === 'desk.json') continue;
      if (notes.has(version) || held[rel] === version || this.ctx && await readVersion(this.ctx.root, rel).catch(() => null) === version) this.theirs.set(rel, version);
      else this.wanted.set(rel, version);
    }
    if (this.withPictures && await this.newPictures()) await this.openPictures();
    for (const [rel, version] of this.wanted) {
      // Not to be had yet: for now it is as it was.
      const now = this.pictures?.has(version) ? version : held[rel];
      if (now) this.theirs.set(rel, now);
    }
    this.view = new Map(this.theirs);
    for (const [rel, { version }] of Object.entries(this.state.out)) {
      if (version) this.view.set(rel, version);
      else this.view.delete(rel);
    }
  }
  /** What the last sync left on this phone. */
  private async held(): Promise<Files> {
    try {
      const base = JSON.parse(await fs.readFile(join(deskStateDir(this.desk), 'base.json'), 'utf8')) as { remoteId: string; files: Files };
      return this.ctx && base.remoteId === this.id ? base.files : {};
    } catch { return {}; }
  }
  private async newPictures(): Promise<boolean> {
    if (!this.wanted.size) return false;
    const stamp = await this.files.pictures.stamp();
    return stamp !== null && !isSeen(this.state.stamps.pictures, stamp, this.patience);
  }
  private async openPictures(): Promise<void> {
    const stamp = this.pictures ? null : await this.files.pictures.stamp();
    if (stamp === null) return;
    // From before it is read: what is written meanwhile must look new.
    this.picturesStamp = stamp;
    const file = this.at('pictures.zip');
    await fs.mkdir(folderOf(this.desk), { recursive: true });
    this.onLarge?.(Number(stamp.split(':')[0]) || 0);
    await this.files.pictures.fetch(file);
    const box = await Box.open(file, false);
    if (box?.index.part === 'pictures' && box.index.desk === this.desk) this.pictures = box;
  }

  /** Is the third file ours to write? */
  async recover(): Promise<void> {
    await this.load();
    const stamp = await this.files.phone.stamp();
    if (isSeen(this.state.stamps.phone, stamp, this.patience)) return;
    const file = this.at('phone.zip');
    let box: Box | null = null;
    if (stamp !== null) {
      await fs.mkdir(folderOf(this.desk), { recursive: true });
      await this.files.phone.fetch(file);
      // A computer takes it only if all of it is whole.
      box = await Box.open(file, true);
      await fs.rm(file, { force: true });
    }
    this.lost = true;
    if (!box) return;
    const { part, desk, writer, number } = box.index;
    if (desk !== this.desk) throw otherDesk();
    if (part !== 'phone') throw new Error('This is not the file ' + BOX_NAMES.phone + '.');
    if (writer && writer !== this.state.me) {
      if (this.state.written) throw new Error(ONE_PHONE);
      if (number > this.notes.index.taken!) throw new Error('Another phone sent changes that no computer has taken in yet. Sync on a computer first.');
    }
    this.lost = writer !== this.state.me || number < this.state.written;
    this.state.number = Math.max(this.state.number, number);
    this.state.stamps.phone = seenNow(this.state.stamps.phone, stamp!, await this.files.phone.stamp(), box.index.tag);
    await this.save();
  }
  /** Connected anew: this phone takes the third file over, and sends again what is not in yet. */
  async join(): Promise<Files> {
    this.withPictures = true;
    await this.load();
    this.state.written = 0;
    this.state.stamps = {};
    if (this.ctx) {
      // Perhaps other files than before, with lower numbers.
      this.state.seen = null;
      await this.save();
      this.lookAgain();
      await this.load();
    }
    await this.recover();
    await this.save();
    // Connected before: only what changed since then differs. What is not there now is sent, not removed here.
    return Object.fromEntries(Object.entries(await this.held()).filter(([rel]) => this.view.has(rel)));
  }
  async identity(): Promise<string> { await this.load(); return this.id + ':' + this.desk; }
  async list(): Promise<string[]> { await this.load(); return ['desk.json', ...this.view.keys()].sort(); }
  version(rel: string): Version | undefined { return this.view.get(rel); }
  async hints(names: string[]): Promise<Record<string, string>> {
    await this.load();
    return Object.fromEntries(names.map(rel => [rel, this.view.get(rel) ?? this.notes.index.files[rel] ?? '']));
  }
  async read(rel: string): Promise<RemoteFile | null> {
    await this.load();
    const version = rel === 'desk.json' ? this.notes.index.files[rel] : this.view.get(rel);
    if (!version) return null;
    const bytes = await this.content(rel, version);
    if (!bytes) throw new Error('Not here yet: ' + rel);
    return { bytes, version };
  }
  private async content(rel: string, version: Version): Promise<Buffer | null> {
    const found = await this.notes.read(version) ?? await this.pictures?.read(version);
    if (found) return found;
    const here = this.ctx && await readBytes(this.ctx.root, rel);
    if (here?.version === version) return here.bytes;
    const kept = await readHistory({ root: '', deskId: this.desk }, version);
    if (kept && hashBytes(kept) === version) return kept;
    await this.openPictures();
    return await this.pictures?.read(version) ?? null;
  }
  async confirmMissing(rel: string): Promise<boolean> { return !this.view.has(rel); }

  /** One after the other: sync sends several files at once, and they share one list. */
  private changing: Promise<unknown> = Promise.resolve();
  private change(rel: string, version: Version | null, expected: Version | null): Promise<boolean> {
    const next = this.changing.then(() => this.note(rel, version, expected));
    this.changing = next.catch(() => undefined);
    return next;
  }
  private async note(rel: string, version: Version | null, expected: Version | null): Promise<boolean> {
    await this.load();
    if ((this.view.get(rel) ?? null) !== expected) return false;
    const { out, number } = this.state, old = out[rel];
    // A version in a file that was written, or half written, may be with a computer already.
    const sent = !!old && old.n <= number;
    const from = !old ? [this.theirs.get(rel) ?? null] : sent ? [...new Set([...old.from, old.version])] : old.from;
    if (!sent && from.length === 1 && from[0] === version) delete out[rel];
    else {
      const at = new Date().toISOString();
      out[rel] = { version, from, at, n: number + 1, since: old?.since ?? old?.at ?? at };
    }
    // Before sync notes it as agreed: from then on only this knows that it has to be sent.
    await this.save();
    if (version) this.view.set(rel, version);
    else this.view.delete(rel);
    return true;
  }
  /** Sync keeps outgoing changes in history. A generated PDF is read from the desk. */
  replace(rel: string, bytes: Buffer, expected: RemoteFile | null): Promise<boolean> { return this.change(rel, hashBytes(bytes), expected?.version ?? null); }
  remove(rel: string, expected: RemoteFile): Promise<boolean> { return this.change(rel, null, expected.version); }

  async finish(): Promise<boolean> {
    await this.load();
    await this.send();
    if (this.withPictures || !await this.newPictures()) return false;
    this.withPictures = true;
    this.lookAgain();
    return true;
  }
  /** What is known now is of the files before. */
  private lookAgain(): void {
    this.wanted.clear();
    this.theirs.clear();
    this.pictures = null;
    this.loading = undefined;
  }
  private async send(): Promise<void> {
    const { state } = this, out = Object.entries(state.out);
    if (this.wanted.size) {
      // Not to be read again before it changes, once all that was in there is on this phone.
      const held = await this.held();
      if (this.picturesStamp && [...this.wanted].every(([rel, version]) => held[rel] === version || this.pictures && !this.pictures.has(version))) {
        state.stamps.pictures = seenNow(state.stamps.pictures, this.picturesStamp, await this.files.pictures.stamp(), this.pictures?.index.tag ?? '');
      }
    }
    await fs.rm(this.at('pictures.zip'), { force: true });
    this.pictures = null;
    // Not taken, though the computers are past its number: they had it from before, or from another phone.
    const passed = state.written <= state.seen!.taken;
    if (state.written && !out.some(([, { n }]) => n > state.written) && !((this.lost || passed) && out.length)) return this.save();
    const number = Math.max(state.number, state.seen!.taken) + 1;
    for (const [, change] of out) if (change.n > state.written) change.n = number;
    // The number is used up before anything is written with it.
    state.number = number;
    await this.save();
    const files: Files = Object.fromEntries(out.flatMap(([rel, { version }]) => version ? [[rel, version]] : []));
    const content = async (rel: string, version: Version) => {
      const bytes = await this.content(rel, version);
      if (!bytes) throw new Error('A file changed. Try again.');
      return { name: rel, bytes };
    };
    const file = this.at('phone.zip'), tag = randomUUID();
    await writeBox(file, {
      v: 1, part: 'phone', desk: this.desk, number, tag, files, writer: state.me, device: this.device, notes: state.seen!.number,
      changes: Object.fromEntries(out.map(([rel, { version, from, at }]) => [rel, { version, from, at }])),
    }, (async function* () { for (const [rel, version] of Object.entries(files)) yield content(rel, version); })());
    await this.files.phone.store(file);
    state.written = number;
    const stamp = await this.files.phone.stamp();
    if (stamp) state.stamps.phone = { stamp, since: Date.now(), sure: true, tag };
    this.lost = false;
    await this.save();
    await fs.rm(file, { force: true });
  }
}

/** The phone's side. `first`: the desk into an empty folder. `run`: bring in what is new, then write what this phone changed. */
export class PhoneBox {
  private anew = false;
  constructor(private readonly files: Record<BoxPart, BoxFile>, private readonly patience = PATIENCE) {}
  /** The user asks: the next run looks into the files, also just after the last one. */
  lookAnew(): void { this.anew = true; }
  /** The files as the storage of a desk (null: of none yet), for one run. */
  remote(ctx: FileContext | null, device = 'phone'): Remote {
    const { anew } = this;
    this.anew = false;
    return new BoxRemote(this.files, ctx, device, anew ? 0 : this.patience, anew);
  }
  /** When a computer wrote the notes that were brought in last, and what of ours no computer has taken in yet. */
  async status(deskId: string): Promise<{ lastFromComputers: IsoDateTime | null; waiting?: { count: number; since: IsoDateTime } }> {
    const { seen, out } = await readState(deskId, PHONE, emptyPhone());
    const since = Object.values(out).map(change => change.since ?? change.at).sort();
    return { lastFromComputers: seen?.at ?? null, ...since.length && { waiting: { count: since.length, since: since[0]! } } };
  }
  async first(folder: string, options?: DownloadOptions): Promise<Result<string>> {
    const done = await downloadDesk(this.remote(null), folder, undefined, options);
    return done.ok ? { ok: true, value: done.value.root } : done;
  }
  /** For the desk that is open. The app itself syncs through the desk service, which also shows how it goes. */
  async run(): Promise<Result<null>> {
    const { folder, deviceName } = await readSettings();
    if (!folder) return { ok: false, problem: { code: 'noDesk', message: 'Open a desk first.' } };
    const ctx: FileContext = { ...await openWorkspace(folder), why: 'sync' };
    const done = await new SyncService(ctx, { deviceName, manual: true, target: { kind: 'box' }, phoneFiles: () => this.remote(ctx, deviceName) }).syncNow();
    return done.ok ? { ok: true, value: null } : done;
  }
}

// ---------- The computers ----------

interface ComputerState {
  on: boolean;
  folder: string | null;
  /** The highest notes file known: our own, or a later one of another computer. */
  last: { number: number; tag: string };
  notes: { number: number; tag: string; key: string; taken: number } | null;
  read: SeenStamps;
  /** `size`: of what was written while the storage still showed the old size and time. */
  pictures: { stamp: string; size?: string; versions: Version[]; pdfs?: string[] } | null;
  /** The phones' changes that are on this desk: up to this number, and the last of each phone. */
  taken: number;
  takenBy: Record<string, number>;
  takenAt: IsoDateTime | null;
  sent: SentVersions;
  /** Not whole, missing or old, and since when. */
  odd: Partial<Record<BoxPart, { stamp: string; since: number }>>;
  /** No readable file of the phone came since then. `said`: the user is told. */
  unread?: { since: number; said: boolean };
  /** Being written: if it is not whole after a stop, that was us. */
  storing: BoxPart | null;
}
const COMPUTER = 'computer.json';
/** How long the phone's file is unreadable before that is said: it may only be on its way. */
const UNREAD = 600_000;
const emptyComputer = (): ComputerState => ({ on: false, folder: null, last: { number: 0, tag: '' }, notes: null, read: {}, pictures: null, taken: 0, takenBy: {}, takenAt: null, sent: {}, odd: {}, storing: null });
const keyOf = (files: Files) => hashBytes(Buffer.from(JSON.stringify(Object.entries(files).filter(([rel]) => rel !== 'desk.json').sort(([a], [b]) => a < b ? -1 : 1))));
/** What goes in the second file: as good as all of a desk's size, and it seldom changes. */
// Calendars change often and stay with the notes, whatever their size.
const isLarge = (rel: string, size: number) => !rel.startsWith('Calendar/') && (size > 256 * 1024 || PACKED.test(rel) || rel.startsWith('Media/'));

/** What the phone sent, as a storage that differs from this desk only in that. It is only read. */
class PhoneChanges implements Remote {
  readonly id = 'phone';
  private readonly files: Map<string, Version>;
  constructor(private readonly ctx: FileContext, private readonly box: Box, agreed: Files) {
    this.files = new Map(Object.entries(agreed));
    for (const [rel, { version }] of Object.entries(box.index.changes!)) {
      if (version) this.files.set(rel, version);
      else this.files.delete(rel);
    }
  }
  async list(): Promise<string[]> { return ['desk.json', ...this.files.keys()].sort(); }
  version(rel: string): Version | undefined { return this.files.get(rel); }
  async read(rel: string): Promise<RemoteFile | null> {
    const version = this.files.get(rel);
    if (rel !== 'desk.json' && !version) return null;
    const bytes = version && this.box.index.changes![rel] && await this.box.read(version);
    return bytes ? { bytes, version: version } : readBytes(this.ctx.root, rel);
  }
  async confirmMissing(rel: string): Promise<boolean> { return !this.files.has(rel); }
  /** Newer highlights of ours: the phone gets them with the notes file. */
  async replace(): Promise<boolean> { return true; }
  async remove(): Promise<boolean> { return false; }
}

export type BoxStep = 'done' | 'again' | 'later' | { runId: string; paths: string[] };

/** The computer's side: a part of each sync run, after the desk and its storage agree. */
export class ComputerBox {
  private asked: { runId: string; tag: string; service: SyncService } | null = null;
  private approved = false;
  private remote: PhoneChanges | undefined;
  private changes: Record<string, Change> = {};
  constructor(private readonly ctx: FileContext, private readonly options: {
    /** How long a file that is not whole may be another's writing, or a cloud's delay, before it is written anew. */
    patience?: number;
    afterStep?: (step: string) => void | Promise<void>;
  } = {}) {}

  private get patience(): number { return this.options.patience ?? PATIENCE; }
  private anew = false;
  /** The phone's file that was last looked at. */
  private looked: string | undefined;
  /** The user asks: the next run looks into the files, also just after the last one. */
  lookAnew(): void { this.anew = true; }
  /** Has the phone's file come, or changed, since a run looked at it? It costs no reading. */
  async news(beside: Beside): Promise<boolean> {
    const stamp = (await beside.stamps())?.get(BOX_NAMES.phone);
    return !!stamp && stamp !== this.looked;
  }
  private file(name: string): string { return join(folderOf(this.ctx.deskId), name); }
  private state(): Promise<ComputerState> { return readState(this.ctx.deskId, COMPUTER, emptyComputer()); }
  private async save(state: ComputerState, step?: string): Promise<void> {
    await saveState(this.ctx.deskId, COMPUTER, state);
    if (step) await this.options.afterStep?.(step);
  }
  async status(): Promise<{ on: boolean; folder: string | null; lastFromPhone: IsoDateTime | null; unread?: boolean }> {
    const { on, folder, takenAt, unread } = await this.state();
    return { on, folder: on ? folder : null, lastFromPhone: on ? takenAt : null, ...on && unread?.said && { unread: true } };
  }
  /** The user agreed to what the phone removed. false: the question was not ours. */
  approve(runId: string): boolean { return this.approved = this.asked?.runId === runId; }

  private async look(beside: Beside, part: BoxPart, check = true): Promise<Box | null> {
    const file = this.file('read-' + part + '.zip');
    await fs.mkdir(folderOf(this.ctx.deskId), { recursive: true });
    await beside.fetch(BOX_NAMES[part], file);
    const box = await Box.open(file, check);
    if (box && box.index.desk !== this.ctx.deskId) throw otherDesk();
    return box?.index.part === part ? box : null;
  }
  /** Leave it for now? Another computer may be writing it, or the cloud still gives an old one. */
  private wait(state: ComputerState, part: BoxPart, stamp = 'missing'): boolean {
    if (state.storing === part) return false;
    const odd = state.odd[part], now = Date.now();
    if (odd?.stamp !== stamp) state.odd[part] = { stamp, since: now };
    return Math.abs(now - state.odd[part]!.since) < this.patience;
  }

  /** The folder with a third file that is empty, so that a phone can choose all three at once. */
  async setUp(beside: Beside): Promise<{ folder: string }> {
    if (inside(this.ctx.root, beside.folder)) throw new Error('The desk is in the folder that the phone’s files would go to.');
    const state = await this.state(), stamps = await beside.stamps();
    try {
      for (const part of ['notes', 'phone'] as const) if (stamps?.has(BOX_NAMES[part])) await this.look(beside, part, false);
    } finally {
      for (const part of ['notes', 'phone']) await fs.rm(this.file('read-' + part + '.zip'), { force: true });
    }
    if (!stamps?.has(BOX_NAMES.phone)) await this.emptyPhone(beside, state);
    // Asked for now: nobody else is making them.
    state.odd = { notes: { stamp: 'missing', since: 0 }, pictures: { stamp: 'missing', since: 0 } };
    await this.save({ ...state, on: true, folder: beside.folder });
    return { folder: beside.folder };
  }
  private async emptyPhone(beside: Beside, state: ComputerState): Promise<void> {
    const file = this.file('phone.zip');
    await writeBox(file, { v: 1, part: 'phone', desk: this.ctx.deskId, number: state.taken, tag: randomUUID(), files: {}, writer: '', changes: {} }, []);
    await beside.store(BOX_NAMES.phone, file);
    await fs.rm(file, { force: true });
  }
  async remove(beside: Beside): Promise<Result<null>> {
    const state = await this.state(), stamp = (await beside.stamps())?.get(BOX_NAMES.phone);
    if (stamp) {
      try {
        const box = await this.look(beside, 'phone', false);
        if (box && box.index.number > state.taken) return { ok: false, problem: { code: 'changed', message: 'The phone sent changes that are not in this desk yet. Sync first.' } };
      } finally { await fs.rm(this.file('read-phone.zip'), { force: true }); }
    }
    await beside.remove(Object.values(BOX_NAMES));
    // The numbers stay: a phone must never take newer files for old ones.
    await this.save({ ...emptyComputer(), last: state.last, taken: state.taken, takenBy: state.takenBy, sent: state.sent });
    return { ok: true, value: null };
  }

  /**
   * One step. `files`: what the desk and its storage agreed on just now. 'again': sync, then ask again;
   * 'later': something changed meanwhile. Otherwise the removals the user has to agree to.
   */
  async run(beside: Beside, files: Files, saying: (text: string, bytes?: number) => void): Promise<BoxStep> {
    const stamps = await beside.stamps(), state = await this.state();
    if (!stamps || !Object.values(BOX_NAMES).some(name => stamps.has(name))) {
      if (state.on) await this.save({ ...state, on: false });
      return 'done';
    }
    if (!state.on) await this.save(Object.assign(state, { on: true, folder: beside.folder }));
    try {
      return await this.notes(beside, state, stamps, files, saying) ?? await this.fromPhone(beside, state, stamps, files) ??
        await this.tidy(state.sent) ?? await this.write(beside, state, stamps, files, saying);
    } finally {
      for (const part of Object.keys(BOX_NAMES)) await fs.rm(this.file('read-' + part + '.zip'), { force: true });
    }
  }

  /** What the computers last wrote, perhaps another one. */
  private async notes(beside: Beside, state: ComputerState, stamps: Map<string, string>, files: Files, saying: (text: string, bytes?: number) => void): Promise<BoxStep | null> {
    const stamp = stamps.get(BOX_NAMES.notes);
    if (state.notes && isSeen(state.read.notes, stamp, this.anew ? 0 : this.patience)) return null;
    if (stamp) saying('Looking at the files of phone sync…');
    const index = stamp ? (await this.look(beside, 'notes'))?.index : undefined;
    if (!index || index.number < state.last.number) {
      const waits = this.wait(state, 'notes', stamp);
      if (!waits) state.notes = null;
      await this.save(state);
      return waits ? 'done' : null;
    }
    const fresh = index.tag !== state.last.tag;
    state.read.notes = seenNow(state.read.notes, stamp!, (await beside.stamps())?.get(BOX_NAMES.notes), index.tag);
    state.notes = { number: index.number, tag: index.tag, key: keyOf(index.files), taken: index.taken! };
    // Of two with one number, ours stays the last: this one is then written over.
    if (index.number > state.last.number) state.last = { number: index.number, tag: index.tag };
    state.sent = index.taken! > state.taken ? joinSent(state.sent, index.sent ?? {}) : joinSent(index.sent ?? {}, state.sent);
    state.takenBy = joinTaken(state.takenBy, index.takenBy!);
    if (index.taken! > state.taken) Object.assign(state, { taken: index.taken!, takenAt: index.takenAt ?? null });
    delete state.odd.notes;
    if (state.storing === 'notes') state.storing = null;
    await this.save(state, 'box read');
    // The other computer knew something of the storage that this one may not have seen: look again, or
    // what is written next would be older than what it takes the place of.
    return fresh && state.notes.key !== keyOf(files) ? 'again' : null;
  }

  private async fromPhone(beside: Beside, state: ComputerState, stamps: Map<string, string>, files: Files): Promise<BoxStep | null> {
    const stamp = stamps.get(BOX_NAMES.phone);
    if (!stamp) {
      if (this.wait(state, 'phone')) await this.save(state);
      else await this.emptyPhone(beside, state);
      return null;
    }
    const patience = this.anew ? 0 : this.patience;
    this.anew = false;
    this.looked = stamp;
    if (isSeen(state.read.phone, stamp, patience)) return this.readable(state);
    const box = await this.look(beside, 'phone');
    // Half written: the phone, or a later run, sees to it. If it stays so, the user hears of it, until it is read.
    if (!box) {
      const since = state.unread?.since ?? Date.now();
      state.unread = { since, said: !!state.unread?.said || Math.abs(Date.now() - since) >= UNREAD };
      await this.save(state);
      return null;
    }
    await this.readable(state);
    const { index } = box, read = seenNow(state.read.phone, stamp, (await beside.stamps())?.get(BOX_NAMES.phone), index.tag);
    // The phone has seen a later notes file than any that is known here.
    if ((index.notes ?? 0) > state.last.number) state.last = { number: index.notes!, tag: '' };
    if (index.number > state.taken) {
      const step = await this.take(box, files);
      if (step !== 'again') return step;
      const takenAt = new Date().toISOString();
      Object.assign(state, { taken: index.number, takenBy: joinTaken(state.takenBy, { [index.writer!]: index.number }), takenAt });
      for (const [rel, { version, from }] of Object.entries(index.changes!)) {
        const { all, past } = state.sent[rel] ?? NOT_SENT;
        // The first is the computers' version, unless that was the phone's own.
        const further = from.filter((v, i): v is Version => v !== null && (i > 0 || all.includes(v)));
        state.sent[rel] = { all: joined(all.filter(v => v !== version), version ? [...further, version] : further), past: joined(past, further).filter(v => v !== version), at: takenAt };
      }
      state.read.phone = read;
      await this.save(state, 'box taken');
      return 'again';
    }
    state.read.phone = read;
    await this.save(state);
    return null;
  }
  private async readable(state: ComputerState): Promise<null> {
    if (state.odd.phone || state.unread) {
      delete state.odd.phone;
      delete state.unread;
      await this.save(state);
    }
    return null;
  }

  /** The phone's changes into this desk, by the rules of any sync. */
  private async take(box: Box, files: Files): Promise<BoxStep> {
    const { index } = box, { ctx } = this;
    this.remote = new PhoneChanges(ctx, box, files);
    const changes = this.changes = index.changes!;
    const agreed = async (local: Snapshot): Promise<Files> => {
      const base: Files = Object.assign(Object.create(null) as Files, files);
      const seen = await history(ctx), beside = besideOf(local);
      for (const [rel, { version, from }] of Object.entries(changes)) {
        const here = local.get(rel)?.version ?? null;
        const was = from.includes(here) ? here
          // It was here since, or is beside it: another computer has taken it in, and more came after.
          : version && (seen(rel, version, from) || beside(rel, version)) ? version : from[0]!;
        if (was) base[rel] = was;
        else delete base[rel];
      }
      return base;
    };
    const asked = this.approved && this.asked?.tag === index.tag ? this.asked : null;
    const service = asked?.service ?? new SyncService({ ...ctx, why: 'sync' }, {
      deviceName: 'phone', manual: true, target: { kind: 'box' }, remote: () => this.remote!, agreed, afterStep: this.options.afterStep,
      fromPhone: (rel, version) => {
        const at = new Date(this.changes[rel]?.at ?? NaN), year = at.getUTCFullYear();
        return conflictPath(rel, index.device || 'phone', version, year >= 1980 && year < 2200 ? at : new Date(0));
      },
    });
    this.approved = false;
    this.asked = null;
    const done = asked ? await service.approveRemovals(asked.runId) : await service.syncNow(true);
    if (!done.ok) throw new Error(done.problem.message);
    const { removals } = done.value;
    if (removals) {
      this.asked = { runId: removals.runId, tag: index.tag, service };
      return removals;
    }
    return service.copyLeft() ? 'later' : 'again';
  }

  /**
   * One conflict copy is enough of the same words, and none of words that kept the name: two computers
   * may have settled one conflict at the same time. Nor of what the phone itself wrote further.
   */
  private async tidy(sent: SentVersions): Promise<BoxStep | null> {
    const { ctx } = this;
    const names = (await listFolder(ctx.root, true)).filter(rel => conflictInfo(rel));
    if (!names.length) return null;
    return withLock(ctx.deskId, async () => {
      const seen = new Set<string>();
      let removed = false;
      const copies = (await Promise.all(names.map(async name => ({ name, rel: conflictInfo(name)!.path, version: await readVersion(ctx.root, name) })))).filter(c => c.version);
      for (const { name, rel, version } of copies) {
        const own = sent[rel], further = !!own?.past.includes(version!) && Date.parse(conflictInfo(name)!.at) < Date.parse(own.at) + HOUR;
        if (!seen.has(rel + '\n' + version) && !further && await readVersion(ctx.root, rel) !== version) { seen.add(rel + '\n' + version); continue; }
        const done = await removeFile({ ...ctx, why: 'sync' }, name, version!);
        if (!done.ok) throw new Error(done.problem.message);
        removed = true;
      }
      return removed ? 'again' : null;
    });
  }

  private async write(beside: Beside, state: ComputerState, stamps: Map<string, string>, files: Files, saying: (text: string, bytes?: number) => void): Promise<BoxStep> {
    const { ctx } = this;
    const marker = await readBytes(ctx.root, 'desk.json');
    const sizes = await Promise.all(Object.keys(files).map(async rel => {
      const stat = await fs.lstat(await safePath(ctx.root, rel)).catch(() => null);
      return [rel, stat?.size ?? -1] as const;
    }));
    if (!marker || sizes.some(([, size]) => size < 0)) return 'later';
    if (sizes.length >= COUNT_LIMIT || sizes.some(([, size]) => size > FILE_LIMIT) || sizes.reduce((sum, [, size]) => sum + size, 0) > LIMIT) {
      throw new Error('The desk is too large for phone sync.');
    }
    const large = new Set(sizes.filter(([rel, size]) => isLarge(rel, size)).map(([rel]) => rel));
    const all: Files = { ...files, 'desk.json': marker.version }, key = keyOf(files);
    /** Typed in since the sync: the next one brings it. */
    class Typed extends Error {}
    const contents = async function* (names: string[]) {
      for (const name of names) {
        const file = await readBytes(ctx.root, name);
        if (file?.version !== all[name]) throw new Typed();
        yield { name, bytes: file!.bytes };
      }
    };
    const store = async (part: 'notes' | 'pictures', index: Index, names: string[]): Promise<{ stamp: string; size?: string }> => {
      const file = this.file(part + '.zip');
      await writeBox(file, index, contents(names));
      state.storing = part;
      await this.save(state, 'box ready');
      const stamp = await beside.store(BOX_NAMES[part], file);
      await this.options.afterStep?.('box stored');
      const { size } = await fs.stat(file);
      // The storage has it whole; until here ours was the second copy.
      await fs.rm(file, { force: true });
      state.storing = null;
      delete state.odd[part];
      return stamp ? { stamp } : { stamp: stamps.get(BOX_NAMES[part]) ?? '', size: size + ':' };
    };
    try {
      const { notes, last } = state;
      if (!notes || notes.key !== key || notes.taken < state.taken || notes.number !== last.number || notes.tag !== last.tag || state.storing === 'notes') {
        // Another computer wrote it since this run looked.
        if ((await beside.stamps())?.get(BOX_NAMES.notes) !== stamps.get(BOX_NAMES.notes)) return 'again';
        saying('Writing the notes for the phone…');
        const number = last.number + 1, tag = randomUUID();
        state.last = { number, tag };
        const { stamp } = await store('notes', { v: 1, part: 'notes', desk: ctx.deskId, number, tag, at: new Date().toISOString(), files: { ...all }, taken: state.taken, takenBy: state.takenBy, takenAt: state.takenAt, sent: state.sent },
          ['desk.json', ...Object.keys(files).filter(rel => !large.has(rel))]);
        state.read.notes = { stamp, since: Date.now(), sure: true, tag };
        state.notes = { number, tag, key, taken: state.taken };
        await this.save(state, 'box noted');
      }
      // Even the last shared PDF must leave the archive when it leaves the desk.
      const stamp = stamps.get(BOX_NAMES.pictures), known = state.pictures;
      if (large.size || !stamp || known?.stamp !== stamp || !known.pdfs || known.pdfs.length || state.storing === 'pictures') {
        if (known?.size && stamp?.startsWith(known.size)) state.pictures = { stamp, versions: known.versions, pdfs: known.pdfs };
        if (!stamp || state.pictures?.stamp !== stamp || !state.pictures.pdfs) {
          if (stamp) saying('Looking at the pictures for the phone…');
          const box = stamp ? await this.look(beside, 'pictures') : null;
          if (!box && this.wait(state, 'pictures', stamp)) { await this.save(state); return 'done'; }
          state.pictures = box && { stamp: stamp!, versions: box.versions(), pdfs: Object.keys(box.index.files).filter(rel => sharedPdf(rel)) };
          if (box) delete state.odd.pictures;
        }
        const there = new Set(state.pictures?.versions);
        if (!state.pictures || state.storing === 'pictures' || state.pictures.pdfs?.some(rel => !large.has(rel)) || [...large].some(rel => !there.has(files[rel]!))) {
          const all = new Map(sizes);
          saying('Writing the pictures for the phone…', [...large].reduce((sum, rel) => sum + (all.get(rel) ?? 0), 0));
          const names = [...large], inside: Files = Object.fromEntries(names.map(rel => [rel, files[rel]!]));
          const stored = await store('pictures', { v: 1, part: 'pictures', desk: ctx.deskId, number: state.last.number, tag: randomUUID(), files: inside }, names);
          state.pictures = { ...stored, versions: Object.values(inside), pdfs: names.filter(rel => sharedPdf(rel)) };
        }
        await this.save(state, 'box pictures');
      }
      return 'done';
    } catch (error) {
      if (!(error instanceof Typed)) throw error;
      return 'later';
    }
  }
}
