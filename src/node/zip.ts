/**
 * ZIP files, read and written one file at a time: pictures make a desk large, and a phone has little
 * memory. For copies by hand (copies.ts) and the three files of phone sync (box.ts).
 */
import * as fs from 'node:fs/promises';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { ignoredPath } from '../core/syncPlan';

/** A ZIP of this kind counts in 32 bits; room for the names is left. */
export const LIMIT = 4000 * 1024 * 1024;
export const COUNT_LIMIT = 10000;
export const FILE_LIMIT = 512 * 1024 * 1024;
const DIRECTORY_LIMIT = 64 * 1024 * 1024;
/** Packed already: pressing them again takes time and saves nothing. */
export const PACKED = /\.(png|jpe?g|webp|pdf|zip|gz)$/i;

/** The list of what is in one of the three files of phone sync (box.ts), the last file in it. */
export const BOX_INDEX = 'notebook.json';

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
export const damaged = () => new Error('The copy is damaged or has unsupported files.');

export interface ZipFile { name: string; bytes: Buffer; comment?: string }
/** Writes and flushes `file`, which must be new. `beforeEnd`: just before it is whole. */
export async function writeZip(file: string, files: AsyncIterable<ZipFile>, beforeEnd?: () => Promise<void>): Promise<void> {
  const now = new Date();
  const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
  // The format begins in 1980; a clock may be anywhere.
  const date = (Math.min(Math.max(now.getFullYear() - 1980, 0), 127)) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
  const out = await fs.open(file, 'wx');
  try {
    const directory: Uint8Array[] = [];
    let at = 0, count = 0;
    for await (const { name, bytes, comment = '' } of files) {
      const packed = name.includes('Media/') || PACKED.test(name) ? bytes : deflateRawSync(bytes);
      const stored = packed.length >= bytes.length;
      const data = stored ? bytes : packed;
      const rawName = Buffer.from(name), rawComment = Buffer.from(comment);
      // The directory's entry; bytes 6 to 32 of it are also the head before the file itself.
      const entry = new Uint8Array(46), e = view(entry);
      e.setUint32(0, 0x02014b50, true);
      e.setUint16(4, 20, true);
      e.setUint16(6, 20, true);
      e.setUint16(8, 0x800, true);
      e.setUint16(10, stored ? 0 : 8, true);
      e.setUint16(12, time, true);
      e.setUint16(14, date, true);
      e.setUint32(16, crc32(bytes), true);
      e.setUint32(20, data.length, true);
      e.setUint32(24, bytes.length, true);
      e.setUint16(28, rawName.length, true);
      e.setUint16(32, rawComment.length, true);
      e.setUint32(42, at, true);
      directory.push(entry, rawName, rawComment);
      const head = new Uint8Array(30);
      view(head).setUint32(0, 0x04034b50, true);
      head.set(entry.subarray(6, 32), 4);
      for (const part of [head, rawName, data]) {
        await out.writeFile(part);
        at += part.length;
      }
      count++;
    }
    await beforeEnd?.();
    const end = new Uint8Array(22), e = view(end);
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, count, true);
    e.setUint16(10, count, true);
    e.setUint32(12, directory.reduce((sum, part) => sum + part.length, 0), true);
    e.setUint32(16, at, true);
    await out.writeFile(Buffer.concat([...directory, end]));
    await out.sync();
    await out.close();
  } catch (error) {
    await out.close().catch(() => undefined);
    await fs.rm(file, { force: true });
    throw error;
  }
}

export interface Entry { rawName: Buffer; flags: number; method: number; crc: number; compressed: number; size: number; offset: number; comment: string }

/** Does the head before a file, 30 bytes, say what the directory says of it? */
const sameHead = (h: DataView, { rawName, flags, method, crc, compressed, size }: Entry) =>
  h.getUint32(0, true) === 0x04034b50 && h.getUint16(6, true) === flags && h.getUint16(8, true) === method && h.getUint32(14, true) === crc &&
  h.getUint32(18, true) === compressed && h.getUint32(22, true) === size && h.getUint16(26, true) === rawName.length;

export class Zip {
  private constructor(
    private readonly file: string,
    private handle: Awaited<ReturnType<typeof fs.open>> | null,
    private readonly start: number,
    readonly entries: ReadonlyMap<string, Entry>,
  ) {}

  private static async piece(handle: Awaited<ReturnType<typeof fs.open>>, at: number, length: number): Promise<Buffer> {
    const bytes = Buffer.alloc(length);
    for (let done = 0; done < length;) {
      const { bytesRead } = await handle.read(bytes, done, length - done, at + done);
      if (!bytesRead) throw damaged();
      done += bytesRead;
    }
    return bytes;
  }

  /**
   * Where the end record of the ZIP that begins the file is, found from the front. OneDrive on Android writes a
   * shorter file over a longer one and leaves the end of that behind it, with a directory of its own.
   */
  private static async firstEnd(handle: Awaited<ReturnType<typeof fs.open>>): Promise<number> {
    for (let at = 0, i = 0; i <= 2 * (COUNT_LIMIT + 2); i++) {
      const kind = view(await Zip.piece(handle, at, 4)).getUint32(0, true);
      if (kind === 0x06054b50) return at;
      if (kind !== 0x04034b50 && kind !== 0x02014b50) break;
      const inside = kind === 0x04034b50, head = view(await Zip.piece(handle, at, inside ? 30 : 46));
      at += inside ? 30 + head.getUint32(18, true) + head.getUint16(26, true) + head.getUint16(28, true)
        : 46 + head.getUint16(28, true) + head.getUint16(30, true) + head.getUint16(32, true);
    }
    throw damaged();
  }

  /** Checks the whole directory before anything is read, let alone written. `overOld`: see `firstEnd`. */
  static async open(file: string, overOld = false): Promise<Zip> {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size >= 2 ** 32) throw new Error('Invalid copy file.');
    const handle = await fs.open(file, 'r');
    try {
      const end = overOld ? await Zip.firstEnd(handle) : stat.size - 22;
      if (end < 0) throw damaged();
      const e = view(await Zip.piece(handle, end, 22));
      const count = e.getUint16(10, true), start = e.getUint32(16, true);
      if (e.getUint32(0, true) !== 0x06054b50 || e.getUint32(4, true) || e.getUint16(20, true) ||
        count > COUNT_LIMIT + 2 || count !== e.getUint16(8, true) || start + e.getUint32(12, true) !== end) throw damaged();
      const length = end - start;
      if (length < count * 46 || length > Math.min(DIRECTORY_LIMIT, count * (46 + 3 * 65535))) throw damaged();
      const directory = await Zip.piece(handle, start, length), d = view(directory);
      const entries = new Map<string, Entry>();
      let at = 0, total = 0;
      for (let i = 0; i < count; i++) {
        if (at + 46 > directory.length || d.getUint32(at, true) !== 0x02014b50) throw damaged();
        const nameEnd = at + 46 + d.getUint16(at + 28, true), commentAt = nameEnd + d.getUint16(at + 30, true);
        const next = commentAt + d.getUint16(at + 32, true);
        if (next > directory.length) throw damaged();
        const rawName = directory.subarray(at + 46, nameEnd), name = rawName.toString('utf8');
        const kind = d.getUint32(at + 38, true) >>> 16 & 0xf000;
        const entry: Entry = {
          rawName, flags: d.getUint16(at + 8, true), method: d.getUint16(at + 10, true), crc: d.getUint32(at + 16, true),
          compressed: d.getUint32(at + 20, true), size: d.getUint32(at + 24, true), offset: d.getUint32(at + 42, true),
          comment: directory.subarray(commentAt, next).toString('utf8'),
        };
        total += entry.size;
        if (total > LIMIT || entry.size > FILE_LIMIT || entry.compressed > FILE_LIMIT ||
          entry.size > 4 * 1024 * 1024 && entry.size > entry.compressed * 1100 || entries.has(name) || ignoredPath(name) || !Buffer.from(name).equals(rawName) || kind && kind !== 0x8000 ||
          entry.flags & ~0x800 || ![0, 8].includes(entry.method) || entry.offset + 30 + entry.compressed > start) throw damaged();
        entries.set(name, entry);
        at = next;
      }
      if (at !== directory.length) throw damaged();
      let previousEnd = 0;
      for (const entry of [...entries.values()].sort((a, b) => a.offset - b.offset)) {
        if (entry.offset < previousEnd || entry.offset + 30 + entry.rawName.length > start) throw damaged();
        const head = view(await Zip.piece(handle, entry.offset, 30));
        previousEnd = entry.offset + 30 + entry.rawName.length + head.getUint16(28, true) + entry.compressed;
        // The head is read anyway: a file cut short inside and filled with an older one shows here.
        if (previousEnd > start || !sameHead(head, entry)) throw damaged();
      }
      return new Zip(file, handle, start, entries);
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
  /** Reading still works: the file is then opened for each read. */
  async close(): Promise<void> {
    await this.handle?.close();
    this.handle = null;
  }

  async read(name: string): Promise<Buffer | null> {
    const entry = this.entries.get(name);
    if (!entry) return null;
    if (this.handle) return this.content(this.handle, entry);
    const handle = await fs.open(this.file, 'r');
    try { return await this.content(handle, entry); }
    finally { await handle.close(); }
  }
  private async content(handle: Awaited<ReturnType<typeof fs.open>>, entry: Entry): Promise<Buffer> {
    const { rawName, method, crc, compressed, size, offset } = entry;
    const head = await Zip.piece(handle, offset, 30 + rawName.length), h = view(head);
    if (!sameHead(h, entry) || !head.subarray(30).equals(rawName)) throw damaged();
    const at = offset + head.length + h.getUint16(28, true);
    if (at + compressed > this.start) throw damaged();
    const data = await Zip.piece(handle, at, compressed);
    const bytes = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, size) });
    if (bytes.length !== size || crc32(bytes) !== crc) throw damaged();
    return bytes;
  }
}
