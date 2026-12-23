import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite, deskStateDir, hashBytes, isMissing, readBytes, replaceFile, removeFile, withLock } from './files';
import type { FileContext } from './files';
import { checkFileNames, checkNames, conflictPath, FolderRemote, listFolder } from './remotes/folder';
import type { Remote, RemoteFile } from './remotes/folder';
import { removalLimit, syncPlan } from '../core/syncPlan';
import type { ConflictChoice, Result, StoragePreview, StorageTarget, SyncConflict, SyncState, Version } from '../shared/types';

export type { Remote, RemoteFile } from './remotes/folder';
type Base = { deskId: string; remoteId: string; files: Record<string, Version> };
type Snapshot = Map<string, RemoteFile>;
type Plan = { rel: string; local: RemoteFile | null; remote: RemoteFile | null; base: Version | null };

function ok<T>(value: T): Result<T> { return { ok: true, value }; }
function error(message: string, code: 'storage' | 'changed' | 'busy' | 'invalid' | 'offline' = 'storage'): Result<never> {
  return { ok: false, problem: { code, message } };
}
function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
}
function message(cause: unknown): string { return cause instanceof Error ? cause.message : 'Sync failed'; }

async function parallel<T, U>(items: T[], fn: (item: T) => Promise<U>, progress?: (completed: number, total: number) => void): Promise<U[]> {
  const result: U[] = [];
  for (let i = 0; i < items.length; i += 6) {
    result.push(...await Promise.all(items.slice(i, i + 6).map(fn)));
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
    return [rel, file] as const;
  }, progress);
  return new Map(entries);
}
function deskId(file: RemoteFile | null): string | null {
  if (!file) return null;
  const value: unknown = JSON.parse(file.bytes.toString('utf8'));
  if (typeof value !== 'object' || value === null || !('id' in value) ||
    typeof value.id !== 'string' || !('version' in value) || value.version !== 1) {
    throw new Error('Invalid desk.json');
  }
  return value.id;
}
const version = (file: RemoteFile | null) => file?.version ?? null;
const action = (p: Plan) => syncPlan(p.rel, p.base, version(p.local), version(p.remote));
const removes = (p: Plan) => ['removeLocal', 'removeRemote'].includes(action(p));
function plans(local: Snapshot, remote: Snapshot, base: Base): Plan[] {
  const names = [...new Set([...local.keys(), ...remote.keys(), ...Object.keys(base.files)])].sort();
  checkFileNames(names);
  return names.filter(rel => rel !== 'desk.json').map(rel => ({
    rel, local: local.get(rel) ?? null, remote: remote.get(rel) ?? null, base: Object.hasOwn(base.files, rel) ? base.files[rel] ?? null : null,
  }));
}
function importedAt(file: RemoteFile): string {
  const value: unknown = JSON.parse(file.bytes.toString('utf8'));
  if (typeof value !== 'object' || value === null || !('importedAt' in value) ||
    typeof value.importedAt !== 'string' || !Number.isFinite(Date.parse(value.importedAt))) throw new Error('Invalid import time');
  return value.importedAt;
}
function conflictInfo(copyPath: string): { path: string; device: string; at: string } | null {
  const match = /^(.*) \(conflict (.+) (\d{4}-\d{2}-\d{2}) (\d{2})(\d{2}) [a-f0-9]{6}\)(\.[^/]*)?$/.exec(copyPath);
  if (!match) return null;
  return { path: match[1] + (match[6] ?? ''), device: match[2]!, at: match[3] + 'T' + match[4] + ':' + match[5] + ':00Z' };
}

export interface SyncOptions {
  deviceName: string;
  target?: StorageTarget | null;
  /** Called on state changes and after each completed file. */
  onChange?: () => void;
  onProgress?: (completed: number, total: number, phase: 'scan' | 'apply') => void;
  /** Optional provider factory for OneDrive or tests. */
  remote?: (target: StorageTarget) => Remote;
  oneDrive?: (target: StorageTarget) => Remote;
  /** Test interruption hook, called after each durable mutation. */
  afterStep?: (step: string) => void | Promise<void>;
}

export class SyncService {
  private target: StorageTarget | null;
  private state: SyncState;
  private running = false;
  private approval: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private pending: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly ctx: FileContext | null, private readonly options: SyncOptions) {
    this.target = options.target ?? null;
    this.state = { status: this.target ? 'idle' : 'off', lastSyncAt: null, problem: null, removals: null, conflicts: 0 };
  }
  private update(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onChange?.();
  }
  private remote(target: StorageTarget): Remote {
    if (this.options.remote) return this.options.remote(target);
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
  private async loadBase(remote: Remote): Promise<Base> {
    const empty: Base = { deskId: this.context().deskId, remoteId: remote.id, files: Object.create(null) as Record<string, Version> };
    try {
      const raw = JSON.parse(await fs.readFile(this.baseFile(), 'utf8')) as Base;
      if (raw.deskId !== empty.deskId || raw.remoteId !== remote.id) return empty;
      for (const [rel, hash] of Object.entries(raw.files)) {
        if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid sync base');
        empty.files[rel] = hash;
      }
      return empty;
    } catch (cause) { if (isMissing(cause)) return empty; throw cause; }
  }
  private async saveBase(base: Base): Promise<void> {
    await atomicWrite(this.baseFile(), Buffer.from(JSON.stringify(base)));
    await this.step('base');
  }
  private async verifySeparate(remote: Remote): Promise<void> {
    if (!this.ctx || !(remote instanceof FolderRemote)) return;
    const [local, other] = await Promise.all([fs.realpath(this.ctx.root), fs.realpath(remote.root)]);
    if (local === other || local.startsWith(other + path.sep) || other.startsWith(local + path.sep)) {
      throw new Error('Desk and storage folders must be separate');
    }
  }
  private async scan(remote: Remote): Promise<{ local: Snapshot; remote: Snapshot }> {
    await this.verifySeparate(remote);
    const ctx = this.ctx;
    const [local, remoteFiles] = await Promise.all([
      ctx ? snapshot(await listFolder(ctx.root), rel => readBytes(ctx.root, rel)) : Promise.resolve(new Map<string, RemoteFile>()),
      snapshot(await remote.list(), rel => readRemote(remote, rel), (done, total) => this.options.onProgress?.(done, total, 'scan')),
    ]);
    checkFileNames([...local.keys(), ...remoteFiles.keys()]);
    return { local, remote: remoteFiles };
  }
  async getSyncState(): Promise<SyncState> { return { ...this.state }; }
  async previewStorage(target: StorageTarget): Promise<Result<StoragePreview>> {
    try {
      const remote = this.remote(target);
      const marker = await readRemote(remote, 'desk.json');
      const id = deskId(marker);
      if (id && this.ctx && id !== this.ctx.deskId) return error('Storage holds a different desk', 'invalid');
      const data = await this.scan(remote);
      if (!marker && data.remote.size) return error('Storage has files but no desk.json', 'invalid');
      const preview = { upload: 0, download: 0, differ: 0, remoteIsNew: !marker };
      for (const p of plans(data.local, data.remote, { deskId: '', remoteId: remote.id, files: {} })) {
        if (p.local && !p.remote) preview.upload++;
        else if (!p.local && p.remote) preview.download++;
        else if (version(p.local) !== version(p.remote)) preview.differ++;
      }
      return ok(preview);
    } catch (cause) { return error(message(cause)); }
  }
  async connectStorage(target: StorageTarget): Promise<Result<SyncState>> {
    if (this.running) return error('Sync is running', 'busy');
    this.running = true;
    try {
      const ctx = this.context();
      const remote = this.remote(target);
      return await withLock(ctx.deskId + '-sync', async () => {
        unwrap(await this.previewStorage(target));
        const marker = await readBytes(ctx.root, 'desk.json');
        if (deskId(marker) !== ctx.deskId || !marker) throw new Error('Invalid local desk.json');
        const remoteMarker = await readRemote(remote, 'desk.json');
        if (remoteMarker && deskId(remoteMarker) !== ctx.deskId) throw new Error('Storage holds a different desk');
        if (!remoteMarker && !await remote.replace('desk.json', marker.bytes, null)) throw new Error('Storage changed');
        await this.saveBase({ deskId: ctx.deskId, remoteId: remote.id, files: {} });
        this.target = target;
        return await this.run(remote);
      });
    } catch (cause) { return this.fail(cause); }
    finally { this.running = false; }
  }
  async disconnectStorage(): Promise<Result<SyncState>> {
    if (this.running) return error('Sync is running', 'busy');
    this.stop();
    this.target = null;
    this.approval = null;
    this.update({ status: 'off', problem: null, removals: null });
    return ok(await this.getSyncState());
  }
  private fail(cause: unknown): Result<never> {
    const offline = ['ENOENT', 'EIO', 'ENETDOWN', 'ENOTCONN', 'ETIMEDOUT', 'EHOSTUNREACH'].includes((cause as NodeJS.ErrnoException)?.code || '');
    const result = error(message(cause), offline ? 'offline' : 'storage');
    if (!result.ok) this.update({ status: offline ? 'offline' : 'error', problem: result.problem, removals: null });
    return result;
  }
  async syncNow(): Promise<Result<SyncState>> {
    if (!this.target) return error('Storage is not connected', 'invalid');
    if (this.running) return error('Sync is running', 'busy');
    this.running = true;
    try {
      const remote = this.remote(this.target);
      return await withLock(this.context().deskId + '-sync', () => this.run(remote));
    } catch (cause) { return this.fail(cause); }
    finally { this.running = false; }
  }
  private async run(remote: Remote): Promise<Result<SyncState>> {
    const ctx = this.context();
    this.update({ status: 'syncing', problem: null, removals: null });
    if (deskId(await readRemote(remote, 'desk.json')) !== ctx.deskId) throw new Error('Storage is missing or holds a different desk');
    if (deskId(await readBytes(ctx.root, 'desk.json')) !== ctx.deskId) throw new Error('Local desk is missing');
    await this.verifySeparate(remote);
    await remote.recover?.();
    const base = await this.loadBase(remote);
    const data = await this.scan(remote);
    const list = plans(data.local, data.remote, base);
    // A listing omission must never be interpreted as a deletion.
    await parallel(list.filter(p => p.base && !p.remote), async p => {
      if (await readRemote(remote, p.rel)) throw new Error('Storage listing missed ' + p.rel);
    });
    const removalPlans = list.filter(removes);
    const signature = JSON.stringify(removalPlans.map(p => [p.rel, action(p), p.base, version(p.local), version(p.remote)]));
    if (removalPlans.length > removalLimit(list.length) && this.approval !== signature) {
      const runId = randomUUID();
      this.pendingSignature = signature;
      this.approval = null;
      this.update({ status: 'needsApproval', removals: { runId, paths: removalPlans.map(p => p.rel) } });
      return ok(await this.getSyncState());
    }
    this.approval = null;
    // Independent paths use a small batch so a slow mount can make progress on
    // other files. Process conflicts alone because they can create a second path.
    let index = 0;
    while (index < list.length) {
      const batch: Plan[] = [];
      do {
        const p = list[index]!;
        if (batch.length && action(p) === 'conflict') break;
        index++;
        if (action(p) === 'equal' && p.base === version(p.local)) continue;
        batch.push(p);
        if (action(p) === 'conflict') break;
      } while (index < list.length && batch.length < 6);
      if (batch.length) {
        await withLock(ctx.deskId, async () => {
          const results = await Promise.allSettled(batch.map(async p => {
            if (version(await readBytes(ctx.root, p.rel)) !== version(p.local) ||
                version(await readRemote(remote, p.rel)) !== version(p.remote)) throw new Error('File changed during sync: ' + p.rel);
            return this.apply(remote, p, data, base);
          }));
          let baseChanged = false;
          for (const [i, result] of results.entries()) {
            if (result.status !== 'fulfilled') continue;
            const p = batch[i]!;
            const agreed = result.value;
            if (agreed === p.base) continue;
            if (agreed) base.files[p.rel] = agreed;
            else delete base.files[p.rel];
            baseChanged = true;
          }
          if (baseChanged) await this.saveBase(base);
          const failure = results.find(result => result.status === 'rejected');
          if (failure) throw failure.reason;
        });
      }
      this.options.onProgress?.(index, list.length, 'apply');
      this.options.onChange?.();
    }
    this.update({ status: 'idle', lastSyncAt: new Date().toISOString(), conflicts: (await this.listConflicts()).length });
    return ok(await this.getSyncState());
  }
  async approveRemovals(runId: string): Promise<Result<SyncState>> {
    if (this.state.removals?.runId !== runId || !this.target) return error('Removal list changed. Sync again.', 'changed');
    if (this.running) return error('Sync is running', 'busy');
    try {
      const remote = this.remote(this.target);
      const base = await this.loadBase(remote);
      const data = await this.scan(remote);
      const removalPlans = plans(data.local, data.remote, base).filter(removes);
      // The original signature is saved when the approval is requested.
      if (!this.pendingSignature || this.pendingSignature !== JSON.stringify(removalPlans.map(p => [p.rel, action(p), p.base, version(p.local), version(p.remote)]))) {
        return await this.syncNow();
      }
      this.approval = this.pendingSignature;
      return await this.syncNow();
    } catch (cause) { return this.fail(cause); }
  }
  private pendingSignature: string | null = null;
  private async apply(remote: Remote, p: Plan, data: { local: Snapshot; remote: Snapshot }, base: Base): Promise<Version | null> {
    const ctx = this.context();
    const localWrite = async (rel: string, bytes: Buffer, expected: Version | null) => {
      unwrap(await replaceFile(ctx, rel, bytes, expected));
      await this.step('local replace');
    };
    const remoteWrite = async (rel: string, bytes: Buffer, expected: RemoteFile | null) => {
      if (!await remote.replace(rel, bytes, expected)) throw new Error('Storage file changed: ' + rel);
      await this.step('remote replace');
    };
    switch (action(p)) {
      case 'equal': break;
      case 'upload': await remoteWrite(p.rel, p.local!.bytes, p.remote); break;
      case 'download': await localWrite(p.rel, p.remote!.bytes, version(p.local)); break;
      case 'removeLocal':
        unwrap(await removeFile(ctx, p.rel, p.local!.version));
        await this.step('local remove');
        break;
      case 'removeRemote':
        if (!await remote.remove(p.rel, p.remote!)) throw new Error('Storage file changed: ' + p.rel);
        await this.step('remote remove');
        break;
      case 'highlights': {
        const local = p.local!;
        const other = p.remote!;
        if (Date.parse(importedAt(local)) > Date.parse(importedAt(other))) {
          await atomicWrite(path.join(deskStateDir(ctx.deskId), 'history', other.version), other.bytes);
          await this.step('history');
          await remoteWrite(p.rel, local.bytes, other);
        } else await localWrite(p.rel, other.bytes, local.version);
        break;
      }
      case 'conflict': {
        const local = p.local!;
        const other = p.remote!;
        const existing = [...new Set([...data.local.keys(), ...data.remote.keys()])].find(name =>
          conflictInfo(name)?.path === p.rel &&
          (data.local.get(name)?.version === local.version || data.remote.get(name)?.version === local.version));
        const copy = existing ?? conflictPath(p.rel, this.options.deviceName, local.version);
        const localCopy = await readBytes(ctx.root, copy);
        const remoteCopy = await readRemote(remote, copy);
        if (localCopy && localCopy.version !== local.version || remoteCopy && remoteCopy.version !== local.version) throw new Error('Conflict file changed: ' + copy);
        if (!localCopy) await localWrite(copy, local.bytes, null);
        if (!remoteCopy) await remoteWrite(copy, local.bytes, null);
        if (version(await readBytes(ctx.root, copy)) !== local.version ||
            version(await readRemote(remote, copy)) !== local.version) throw new Error('Conflict copy changed: ' + copy);
        base.files[copy] = local.version;
        await this.saveBase(base);
        await localWrite(p.rel, other.bytes, local.version);
        break;
      }
    }
    const [local, other] = await Promise.all([readBytes(ctx.root, p.rel), readRemote(remote, p.rel)]);
    if (version(local) !== version(other)) throw new Error('File changed during sync: ' + p.rel);
    return version(local);
  }
  async listConflicts(): Promise<SyncConflict[]> {
    if (!this.ctx) return [];
    const root = this.ctx.root;
    const conflicts: SyncConflict[] = [];
    for (const copyPath of await listFolder(root)) {
      const info = conflictInfo(copyPath);
      if (!info) continue;
      const [original, copy] = await Promise.all([readBytes(root, info.path), readBytes(root, copyPath)]);
      if (!copy) continue;
      conflicts.push({ id: copyPath, copyPath, ...info, text: original?.bytes.toString('utf8') ?? '', copyText: copy.bytes.toString('utf8') });
    }
    return conflicts;
  }
  async resolveConflict(id: string, choice: ConflictChoice): Promise<Result> {
    try {
      const ctx = this.context();
      return await withLock(ctx.deskId, async () => {
        const info = conflictInfo(id);
        if (!info) return error('Invalid conflict', 'invalid');
        const copy = await readBytes(ctx.root, id);
        const original = await readBytes(ctx.root, info.path);
        if (!copy) return error('Conflict file is missing', 'changed');
        if (choice === 'copy') unwrap(await replaceFile(ctx, info.path, copy.bytes, version(original)));
        if (choice === 'both') {
          const ext = path.posix.extname(info.path);
          const name = info.path.slice(0, info.path.length - ext.length) + ' (copy ' + copy.version.slice(0, 6) + ')' + ext;
          unwrap(await replaceFile(ctx, name, copy.bytes, null));
        }
        unwrap(await removeFile(ctx, id, copy.version));
        this.update({ conflicts: (await this.listConflicts()).length });
        this.localChanged();
        return ok(null);
      });
    } catch (cause) { return error(message(cause)); }
  }
  start(): void {
    if (this.timer) return;
    if (this.target) void this.syncNow();
    this.timer = setInterval(() => { if (this.target) void this.syncNow(); }, 600_000);
    this.timer.unref();
  }
  localChanged(): void {
    if (!this.target || !this.timer) return;
    if (this.pending) clearTimeout(this.pending);
    this.pending = setTimeout(() => {
      this.pending = null;
      if (this.running) this.localChanged();
      else void this.syncNow();
    }, 1500);
    this.pending.unref();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.pending) clearTimeout(this.pending);
    this.timer = this.pending = null;
  }
}
