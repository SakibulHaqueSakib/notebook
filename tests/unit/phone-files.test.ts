import { afterEach, expect, test, vi } from 'vitest';
import { copyFile, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { phoneSync } from '../../src/android/phoneSync';
import { documentDone } from '../../src/android/documents';
import { BOX_NAMES } from '../../src/node/box';
import { createDesk } from '../../src/node/desk';
import { saveSettings } from '../../src/node/settings';
import { dir, must, pair, store } from './computers';

afterEach(() => vi.unstubAllGlobals());

test('pick real parts in any order, restart, send changes and choose a lost file again', async () => {
  const [computer] = await pair(async desk => { must(await desk.addThought({ title: 'Invented example', body: 'first' })); });
  const { folder } = must(await computer.use().setUpPhone());
  expect(folder).toBe(store().path + ' phone');
  const chosen = [BOX_NAMES.pictures, BOX_NAMES.phone, BOX_NAMES.notes].map(file => join(folder, file));
  const revoked = new Set<string>();
  const grants = new Map<string, string>();
  const memory = {
    getItem: (key: string) => grants.get(key) ?? null,
    setItem: (key: string, value: string) => grants.set(key, value),
    removeItem: (key: string) => grants.delete(key),
  } as unknown as Storage;
  let picking = chosen;
  vi.stubGlobal('phone', {
    chooseDocuments(id: number) { documentDone(id, JSON.stringify(picking), ''); },
    document(id: number, op: string, uri: string, path: string) {
      if (revoked.has(uri)) return documentDone(id, '', 'Lost access.');
      const step = async () => {
        if (op === 'stamp') {
          const info = await stat(uri);
          return info.size + ':' + info.mtimeMs;
        }
        if (op === 'release') revoked.add(uri);
        if (op === 'fetch') await copyFile(uri, path);
        if (op === 'store') await copyFile(path, uri);
        return '';
      };
      void step().then(value => documentDone(id, value, ''), (e: Error) => documentDone(id, '', e.message));
    },
  });
  const state = join(dir, 'phone-state');
  vi.stubEnv('NOTEBOOK_STATE', state);
  await mkdir(state);
  await saveSettings({ deviceName: 'phone', syncMode: 'manual' });
  const result = await phoneSync(memory).picker.choose(() => undefined);
  expect(result.problem).toBe('');
  expect(Object.keys(result.sizes)).toHaveLength(3);
  const restarted = phoneSync(memory);
  const mobile = createDesk({ who: 'user', phoneBox: restarted.box });
  must(await mobile.openSyncedDesk({ kind: 'box' }, join(dir, 'mobile')));
  must(await mobile.addThought({ title: 'At the station', body: 'second' }));
  must(await mobile.syncNow());
  must(await computer.use().syncNow());
  expect((await computer.use().listThoughts()).some(item => item.title === 'At the station')).toBe(true);
  vi.stubEnv('NOTEBOOK_STATE', state);
  const lost = chosen[2]!;
  revoked.add(lost);
  expect((await restarted.picker.selected()).sizes.notes).toBeUndefined();
  expect(await mobile.syncNow()).toMatchObject({ ok: false, problem: { code: 'offline' } });
  picking = [lost];
  revoked.delete(lost);
  const restored = await restarted.picker.choose(() => undefined);
  expect(restored.sizes.notes).toBeGreaterThan(0);
  must(await mobile.syncNow());
  await restarted.forget();
  expect(revoked.size).toBe(3);
});
