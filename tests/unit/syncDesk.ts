import { afterEach, beforeEach, expect, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { readBytes, replaceFile, removeFile, withLock } from '../../src/node/files';
import type { FileContext } from '../../src/node/files';
import { listFolder } from '../../src/node/remotes/folder';
import { SyncService } from '../../src/node/sync';
import type { SyncOptions } from '../../src/node/sync';

export let dir: string;
export let ctx: FileContext;
export let remoteRoot: string;
export const marker = Buffer.from(JSON.stringify({ version: 1, id: 'invented-desk' }));
export const bytes = (text: string) => Buffer.from(text);
export const target = () => ({ kind: 'folder' as const, path: remoteRoot });
export const service = (options: Partial<SyncOptions> = {}) => new SyncService(ctx, { deviceName: 'test', ...options });
export async function put(context: FileContext, rel: string, text: string): Promise<void> {
  await withLock(context.deskId, async () => {
    const old = await readBytes(context.root, rel);
    expect((await replaceFile(context, rel, bytes(text), old?.version ?? null)).ok).toBe(true);
  });
}
export async function del(context: FileContext, rel: string): Promise<void> {
  await withLock(context.deskId, async () => {
    const old = await readBytes(context.root, rel);
    if (old) expect((await removeFile(context, rel, old.version)).ok).toBe(true);
  });
}
export async function setup(): Promise<SyncService> {
  const sync = service();
  expect((await sync.connectStorage(target())).ok).toBe(true);
  return sync;
}
export async function equalFolders(a: string, b: string): Promise<void> {
  const files = await listFolder(a);
  expect(await listFolder(b)).toEqual(files);
  await Promise.all(files.map(async rel => {
    expect(await readBytes(a, rel)).toEqual(await readBytes(b, rel));
  }));
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'desk-sync-'));
  ctx = { root: path.join(dir, 'local'), deskId: 'invented-desk' };
  remoteRoot = path.join(dir, 'remote');
  await fs.mkdir(ctx.root);
  await fs.mkdir(remoteRoot);
  await fs.writeFile(path.join(ctx.root, 'desk.json'), marker);
  vi.stubEnv('THESIS_DESK_STATE', path.join(dir, 'state'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});

