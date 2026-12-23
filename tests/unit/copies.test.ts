import { expect, test, vi } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { decodeCopy, saveCopy, withCopy } from '../../src/node/copies';
import { createDesk } from '../../src/node/desk';
import { saveSettings } from '../../src/node/settings';
import { SyncService } from '../../src/node/sync';
import { ctx, dir, marker, put, remoteRoot, service, setup, target } from './syncDesk';
import { deskStateDir, readBytes } from '../../src/node/files';

test('manual mode waits, counts edits and only sends when asked', async () => {
  await setup();
  await put(ctx, 'Tasks.md', 'local words');
  const manual = service({ target: target(), manual: true });
  const syncNow = vi.spyOn(manual, 'syncNow');
  manual.start(); manual.localChanged();
  expect(syncNow).not.toHaveBeenCalled();
  await saveSettings({ folder: ctx.root, storage: target(), syncMode: 'manual', agentAccess: 'write' });
  expect(await createDesk({ who: 'agent' }).syncNow()).toMatchObject({ ok: false, problem: { code: 'notAllowed', message: 'Only the user can press Sync in manual mode.' } });
  expect((await manual.getSyncState()).waiting).toBe(1);
  const signedOut = service({ target: { kind: 'onedrive', path: 'Notebook' }, manual: true });
  expect((await signedOut.getSyncState()).waiting).toBe(1);
  expect(await readBytes(remoteRoot, 'Tasks.md')).toBeNull();
  expect((await manual.syncNow()).ok).toBe(true);
  expect((await manual.getSyncState()).waiting).toBe(0);
  expect((await readBytes(remoteRoot, 'Tasks.md'))?.bytes.toString()).toBe('local words');
});

test('copy joins without changing the real base or deleting files', async () => {
  await put(ctx, 'Tasks.md', 'first version');
  await setup();
  const baseFile = join(deskStateDir(ctx.deskId), 'base.json');
  const base = await readFile(baseFile);
  const zip = join(dir, 'copy.zip');
  await saveCopy(ctx, zip);
  expect(decodeCopy(await readFile(zip)).get('Tasks.md')?.toString()).toBe('first version');
  await put(ctx, 'Tasks.md', 'new version');
  await put(ctx, 'Thoughts/local.md', 'local only');
  await withCopy(zip, async remote => {
    const sync = new SyncService(ctx, { deviceName: 'test', temporaryBase: true });
    const target = { kind: 'folder' as const, path: remote.root };
    expect((await sync.previewStorage(target)).ok).toBe(true);
    expect((await sync.connectStorage(target)).ok).toBe(true);
    expect(await sync.listConflicts()).toHaveLength(1);
  });
  expect(await readFile(baseFile)).toEqual(base);
  expect((await readBytes(ctx.root, 'Thoughts/local.md'))?.bytes.toString()).toBe('local only');
});

test('rejects cut-off, escaping, clashing and foreign copies', async () => {
  const zip = Buffer.from(zipSync({ 'desk.json': marker, 'Tasks.md': Buffer.from('words') }));
  expect(() => decodeCopy(zip.subarray(0, -1))).toThrow();
  const directory = zip.readUInt32LE(zip.length - 6);
  const link = Buffer.from(zip);
  link.writeUInt32LE(0xa0000000, directory + 38);
  expect(() => decodeCopy(link)).toThrow();
  const bomb = Buffer.from(zip);
  bomb.writeUInt32LE(512 * 1024 * 1024 + 1, directory + 24);
  expect(() => decodeCopy(bomb)).toThrow();
  const many = Buffer.from(zip);
  many.writeUInt16LE(10001, many.length - 12);
  expect(() => decodeCopy(many)).toThrow();
  expect(() => decodeCopy(Buffer.from(zipSync({ 'desk.json': marker, '../escape': marker })))).toThrow();
  expect(() => decodeCopy(Buffer.from(zipSync({ 'desk.json': marker, 'Tasks.md': marker, 'tasks.md': marker })))).toThrow();
  const file = join(dir, 'foreign.zip');
  await writeFile(file, zipSync({ 'desk.json': Buffer.from('{"version":1,"id":"other-desk"}') }));
  await withCopy(file, async remote => {
    expect((await service().previewStorage({ kind: 'folder', path: remote.root })).ok).toBe(false);
  });
});
