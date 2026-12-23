import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite, hashBytes, isMissing, readBytes, safePath, validateRelative, publishTemp, stateDir } from '../files';
import { ignoredPath } from '../../core/syncPlan';
import type { Version } from '../../shared/types';

export interface RemoteFile {
  bytes: Buffer;
  version: Version;
  /** Opaque revision for providers that support conditional writes. */
  revision?: string;
}
export interface Remote {
  /** Stable identity of this remote folder. */
  id: string;
  list(): Promise<string[]>;
  recover?(): Promise<void>;
  identity?(): Promise<string>;
  hints?(names: string[]): Promise<Record<string, string>>;
  read(rel: string): Promise<RemoteFile | null>;
  /** Preserve any replaced bytes before publishing. Return false if the expected version changed. */
  replace(rel: string, bytes: Buffer, expected: RemoteFile | null): Promise<boolean>;
  remove(rel: string, expected: RemoteFile): Promise<boolean>;
}

export function checkNames(names: string[]): void {
  const seen = new Map<string, string>();
  for (const name of names) {
    validateRelative(name);
    const parts = name.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join('/');
      const key = prefix.normalize('NFC').toLowerCase();
      const old = seen.get(key);
      if (old && old !== prefix) throw new Error('Names differ only by case or Unicode: ' + old + ', ' + prefix);
      seen.set(key, prefix);
    }
  }
}
export function checkFileNames(names: string[]): void {
  checkNames(names);
  const files = new Set(names);
  for (const name of files) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) {
      if (files.has(parts.slice(0, i).join('/'))) throw new Error('File and folder share a name: ' + name);
    }
  }
}
export async function listFolder(root: string): Promise<string[]> {
  const rootStat = await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Invalid storage folder');
  const files: string[] = [];
  const dirs = [''];
  const names: string[] = [];
  while (dirs.length) {
    const batch = dirs.splice(0, 6);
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
  checkNames(names);
  return files.sort();
}

export class FolderRemote implements Remote {
  readonly id: string;
  constructor(readonly root: string, private readonly afterStep?: (step: string) => void | Promise<void>) {
    this.id = 'folder:' + path.resolve(root);
  }
  async list(): Promise<string[]> { return listFolder(this.root); }
  async identity(): Promise<string> {
    const stat = await fs.lstat(this.root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid storage folder');
    return this.id + ':' + stat.dev + ':' + stat.ino;
  }
  async hints(names: string[]): Promise<Record<string, string>> {
    return Object.fromEntries(await Promise.all(names.map(async rel => {
      const stat = await fs.lstat(await safePath(this.root, rel));
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Not a file: ' + rel);
      return [rel, stat.size + ':' + stat.mtimeMs] as const;
    })));
  }
  async read(rel: string): Promise<RemoteFile | null> { return readBytes(this.root, rel); }

  /** Finish a move that was interrupted after the old file left its original name. */
  private async finishTrash(staging: string): Promise<boolean> {
    const metaFile = await readBytes(this.root, staging + '/move.json');
    if (!metaFile) return false;
    const meta = JSON.parse(metaFile.bytes.toString('utf8')) as { rel: string; expected: Version; at: string };
    validateRelative(meta.rel);
    const moved = await readBytes(this.root, staging + '/data');
    if (!moved) return false;
    const trash = await safePath(this.root, '.thesis-desk-trash/' + moved.version);
    // Copy to the hash name before removing the pending file. Another computer
    // may finish the very same pending move; both writes hold the same bytes.
    await atomicWrite(trash, moved.bytes);
    await this.afterStep?.('remote trash hash');
    if (moved.version !== meta.expected) {
      const conflict = conflictPath(meta.rel, 'remote', moved.version, new Date(meta.at));
      const existing = await this.read(conflict);
      if (existing && existing.version !== moved.version) throw new Error('Conflict name already exists: ' + conflict);
      if (!existing) {
        const destination = await safePath(this.root, conflict);
        await atomicWrite(destination, moved.bytes, async () => !await this.read(conflict), true);
      }
      await this.afterStep?.('remote conflict');
    }
    const pending = await safePath(this.root, staging);
    await fs.rm(pending, { recursive: true, force: true });
    await this.afterStep?.('remote trash finish');
    return moved.version === meta.expected;
  }
  async recover(): Promise<void> {
    const trash = await safePath(this.root, '.thesis-desk-trash');
    const entries = await fs.readdir(trash).catch(error => {
      if (isMissing(error)) return [];
      throw error;
    });
    for (const entry of entries) {
      if (entry.startsWith('pending-')) await this.finishTrash('.thesis-desk-trash/' + entry);
    }
    const pending = path.join(stateDir(), 'sync-pending');
    const records = await fs.readdir(pending).catch(error => {
      if (isMissing(error)) return [];
      throw error;
    });
    for (const name of records) {
      if (!/^[a-f0-9]{64}$/.test(name)) continue;
      const file = path.join(pending, name);
      const raw = await fs.readFile(file, 'utf8').catch(error => {
        if (isMissing(error)) return null;
        throw error;
      });
      if (!raw) continue;
      const record = JSON.parse(raw) as { remote: string; rel: string; hash: Version };
      if (record.remote !== this.id) continue;
      if ((await this.read(record.rel))?.version === record.hash) await fs.rm(file, { force: true });
      // A different live hash must be replanned from the current local and remote bytes.
    }
  }
  private async moveToTrash(rel: string, expected: RemoteFile): Promise<boolean> {
    const src = await safePath(this.root, rel);
    const staging = '.thesis-desk-trash/pending-' + expected.version + '-' + randomUUID();
    const stagePath = await safePath(this.root, staging + '/data');
    await atomicWrite(await safePath(this.root, staging + '/move.json'), Buffer.from(JSON.stringify({
      rel, expected: expected.version, at: new Date().toISOString(),
    })));
    await this.afterStep?.('remote trash prepare');
    try { await safePath(this.root, rel); await fs.rename(src, stagePath); }
    catch (error) {
      // A mount can complete the rename and still report a failure.
      if (await this.read(staging + '/data')) return this.finishTrash(staging);
      await fs.rm(path.dirname(stagePath), { recursive: true, force: true });
      if (isMissing(error)) return false;
      throw error;
    }
    await this.afterStep?.('remote move to trash');
    return this.finishTrash(staging);
  }
  async replace(rel: string, bytes: Buffer, expected: RemoteFile | null): Promise<boolean> {
    const destination = await safePath(this.root, rel);
    const hash = hashBytes(bytes);
    // The local retry record survives both a crash and a failed mount publication.
    const pending = path.join(stateDir(), 'sync-pending', hashBytes(Buffer.from(this.id + ':' + rel + ':' + hash)));
    await atomicWrite(pending, Buffer.from(JSON.stringify({ remote: this.id, rel, expected: expected?.version ?? null, hash, bytes: bytes.toString('base64') })));
    const temp = path.join(path.dirname(destination), '.thesis-desk-tmp-' + randomUUID());
    await atomicWrite(temp, bytes);
    try {
      await this.afterStep?.('remote temp');
      const current = await this.read(rel);
      if (current?.version === hash) {
        await fs.rm(pending, { force: true });
        return true;
      }
      if ((current?.version ?? null) !== (expected?.version ?? null)) return false;
      if (expected && !await this.moveToTrash(rel, expected)) return false;
      if (await this.read(rel)) return false;
      await safePath(this.root, rel);
      try {
        await publishTemp(temp, destination, bytes, async () => !await this.read(rel));
      } catch {
        if ((await this.read(rel))?.version !== hash) return false;
      }
      await this.afterStep?.('remote publish');
      if ((await this.read(rel))?.version !== hash) return false;
      await fs.rm(pending, { force: true });
      return true;
    } finally { await fs.rm(temp, { force: true }); }
  }
  async remove(rel: string, expected: RemoteFile): Promise<boolean> {
    const current = await this.read(rel);
    if (current?.version !== expected.version) return false;
    return await this.moveToTrash(rel, expected) && !await this.read(rel);
  }
}

export function conflictPath(rel: string, device: string, hash: Version, at = new Date()): string {
  const ext = path.posix.extname(rel);
  const name = ext ? rel.slice(0, -ext.length) : rel;
  const label = device.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'device';
  const stamp = at.toISOString().slice(0, 16).replace('T', ' ').replace(':', '');
  return name + ' (conflict ' + label + ' ' + stamp + ' ' + hash.slice(0, 6) + ')' + ext;
}
