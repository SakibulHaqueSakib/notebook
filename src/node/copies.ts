import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { inflateRawSync, crc32 } from 'node:zlib';
import { zipSync } from 'fflate';
import { ignoredPath } from '../core/syncPlan';
import { readBytes, replaceFile, withLock, type FileContext } from './files';
import { checkFileNames, FolderRemote, listFolder } from './remotes/folder';

const limit = 512 * 1024 * 1024;
const countLimit = 10000;

export async function saveCopy(ctx: FileContext, destination: string): Promise<void> {
  const target = resolve(destination);
  const [parent, root] = await Promise.all([fs.realpath(resolve(target, '..')), fs.realpath(ctx.root)]);
  if (parent === root || parent.startsWith(root + sep)) throw new Error('Save the copy outside the desk.');
  await withLock(ctx.deskId, async () => {
    const names = await listFolder(ctx.root);
    if (names.length > countLimit) throw new Error('Too many files.');
    const files = Object.create(null) as Record<string, Uint8Array>;
    let total = 0;
    for (const name of names) {
      const file = await readBytes(ctx.root, name);
      if (!file) throw new Error('A file changed. Try again.');
      total += file.bytes.length;
      if (total > limit) throw new Error('The desk is too large for a copy.');
      files[name] = file.bytes;
    }
    await fs.writeFile(target, zipSync(files), { flag: 'wx' });
  });
}

/** Validate the directory and local records before publishing any bytes. */
export function decodeCopy(zip: Buffer): Map<string, Buffer> {
  const invalid = () => new Error('The copy is damaged or has unsupported files.');
  const end = zip.length - 22;
  if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50 || zip.readUInt32LE(end + 4) !== 0 || zip.readUInt16LE(end + 20)) throw invalid();
  const count = zip.readUInt16LE(end + 10);
  const start = zip.readUInt32LE(end + 16);
  if (count > countLimit || count !== zip.readUInt16LE(end + 8) || start + zip.readUInt32LE(end + 12) !== end) throw invalid();
  const files = new Map<string, Buffer>();
  let at = start, total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || zip.readUInt32LE(at) !== 0x02014b50) throw invalid();
    const flags = zip.readUInt16LE(at + 8), method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16), compressed = zip.readUInt32LE(at + 20), size = zip.readUInt32LE(at + 24);
    const length = zip.readUInt16LE(at + 28), extra = zip.readUInt16LE(at + 30), comment = zip.readUInt16LE(at + 32);
    const mode = zip.readUInt32LE(at + 38) >>> 16;
    const offset = zip.readUInt32LE(at + 42);
    const rawName = zip.subarray(at + 46, at + 46 + length);
    const name = rawName.toString('utf8');
    at += 46 + length + extra + comment;
    total += size;
    if (at > end || total > limit || files.has(name) || ignoredPath(name) ||
      !Buffer.from(name).equals(rawName) || (mode & 0xf000) && (mode & 0xf000) !== 0x8000 ||
      flags & ~0x800 || ![0, 8].includes(method) || offset + 30 > start || zip.readUInt32LE(offset) !== 0x04034b50) throw invalid();
    if (zip.readUInt16LE(offset + 6) !== flags || zip.readUInt16LE(offset + 8) !== method ||
      zip.readUInt32LE(offset + 14) !== crc || zip.readUInt32LE(offset + 18) !== compressed ||
      zip.readUInt32LE(offset + 22) !== size || zip.readUInt16LE(offset + 26) !== length ||
      !zip.subarray(offset + 30, offset + 30 + length).equals(rawName)) throw invalid();
    const data = offset + 30 + length + zip.readUInt16LE(offset + 28);
    if (data + compressed > start) throw invalid();
    const bytes = method === 0 ? zip.subarray(data, data + compressed) :
      inflateRawSync(zip.subarray(data, data + compressed), { maxOutputLength: Math.max(1, size) });
    if (bytes.length !== size || crc32(bytes) !== crc) throw invalid();
    files.set(name, bytes);
  }
  if (at !== end || !files.has('desk.json')) throw invalid();
  checkFileNames([...files.keys()]);
  return files;
}

export async function withCopy<T>(source: string, use: (remote: FolderRemote) => Promise<T>): Promise<T> {
  const stat = await fs.lstat(source);
  if (!stat.isFile() || stat.size > limit + 16 * 1024 * 1024) throw new Error('Invalid copy file.');
  const files = decodeCopy(await fs.readFile(source));
  const marker = JSON.parse(files.get('desk.json')!.toString()) as { id: string; version: number };
  if (marker.version !== 1 || !/^[a-zA-Z0-9_-]+$/.test(marker.id)) throw new Error('The copy has no valid desk.');
  const root = await fs.mkdtemp(join(tmpdir(), 'notebook-copy-'));
  try {
    const ctx = { root, deskId: marker.id };
    for (const [rel, bytes] of files) {
      const result = await replaceFile(ctx, rel, bytes, null);
      if (!result.ok) throw new Error(result.problem.message);
    }
    return await use(new FolderRemote(root));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
