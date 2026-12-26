/** Phone sync as the screens use it: through the desk service, on a synced folder. */
import { expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { BOX_NAMES, PhoneBox, type BoxFile, type BoxPart } from '../../src/node/box';
import { createDesk } from '../../src/node/desk';
import { saveSettings } from '../../src/node/settings';
import { dir, must, pair, store } from './computers';

const folder = () => store().path + ' phone';
const file = (part: BoxPart): BoxFile => {
  const at = path.join(folder(), BOX_NAMES[part]);
  return {
    stamp: async () => { const stat = await fs.stat(at).catch(() => null); return stat && stat.size + ':' + stat.mtimeMs; },
    fetch: to => fs.copyFile(at, to),
    store: async from => fs.writeFile(at, await fs.readFile(from)),
  };
};

test('set up on a computer, opened on a phone, both ways, and removed', async () => {
  const [a, b] = await pair(async desk => { must(await desk.addThought({ title: 'From the start', body: 'first' })); });
  expect(await a.use().phoneStatus()).toEqual({ on: false, folder: null, lastFromPhone: null });
  expect(await createDesk({ who: 'agent' }).setUpPhone().catch(() => ({ ok: false }))).toMatchObject({ ok: false });
  expect(must(await a.use().setUpPhone())).toEqual({ folder: folder() });
  expect((await fs.readdir(folder())).sort()).toEqual(Object.values(BOX_NAMES));

  vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state-phone'));
  await saveSettings({ deviceName: 'phone', syncMode: 'manual' });
  const phone = createDesk({ who: 'user', phoneBox: new PhoneBox({ notes: file('notes'), pictures: file('pictures'), phone: file('phone') }) });
  const onPhone = () => { vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state-phone')); return phone; };
  expect(must(await phone.previewDesk({ kind: 'box' }))).toMatchObject({ remoteIsNew: false, notes: 2 });
  expect(must(await phone.openSyncedDesk({ kind: 'box' }, path.join(dir, 'phone')))).toMatchObject({ storage: { kind: 'box' } });
  must(await phone.addThought({ title: 'On the way', body: 'from the phone' }));
  expect((await phone.getSyncState()).waiting).toBe(1);
  expect(must(await phone.syncNow())).toMatchObject({ status: 'idle', waiting: 0, conflicts: 0 });

  // Every computer finds the files beside the storage by itself.
  must(await b.use().syncNow());
  expect((await b.use().listThoughts()).map(t => t.title).sort()).toEqual(['From the start', 'On the way']);
  expect(await b.use().phoneStatus()).toMatchObject({ on: true, folder: folder() });
  expect((await b.use().phoneStatus()).lastFromPhone).toMatch(/^2/);
  must(await a.use().syncNow());
  expect(await a.use().listThoughts()).toHaveLength(2);

  // Disconnected, changed, connected again: only what changed goes over.
  onPhone();
  const shown: unknown[] = [];
  const looks: Promise<unknown>[] = [];
  // As Settings does: whenever it is told of a change, it looks again.
  const stop = phone.subscribe(() => { looks.push(phone.getSettings().then(({ storage }) => shown.push(storage))); });
  must(await phone.disconnectStorage());
  await Promise.all(looks);
  stop();
  expect(shown.at(-1)).toBeNull();
  const [thought] = await phone.listThoughts();
  must(await phone.updateThought(thought!.id, { body: { text: 'more words', version: thought!.version } }));
  must(await phone.connectStorage({ kind: 'box' }));
  must(await a.use().syncNow());
  expect((await a.use().listThoughts()).some(t => t.body.includes('more words'))).toBe(true);
  expect(await a.use().listConflicts()).toEqual([]);

  must(await a.use().removePhone());
  expect(await a.use().phoneStatus()).toMatchObject({ on: false });
  await expect(fs.stat(folder())).rejects.toThrow('ENOENT');
  expect(await onPhone().syncNow()).toMatchObject({ ok: false, problem: { code: 'offline' } });
  // Set up again: the phone's old files are gone, and connecting the new ones goes on from there.
  must(await b.use().setUpPhone());
  must(await onPhone().connectStorage({ kind: 'box' }));
  expect(await phone.listConflicts()).toEqual([]);
  expect(await phone.listThoughts()).toHaveLength(2);
});

test('no phone sync without storage, or on a phone without its files', async () => {
  const [a] = await pair(async () => undefined);
  must(await a.use().disconnectStorage());
  expect(await a.use().setUpPhone()).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  expect(await a.use().connectStorage({ kind: 'box' })).toMatchObject({ ok: false });
});

test('a phone file that stays unreadable is said after ten minutes, until it is read', async () => {
  const [a] = await pair(async () => undefined);
  must(await a.use().setUpPhone());
  const third = path.join(folder(), BOX_NAMES.phone);
  const whole = await fs.readFile(third);
  await fs.writeFile(third, whole.subarray(0, 40));
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const unread = async () => [(await a.use().phoneStatus()).unread, (await a.use().getSyncState()).phoneUnread];
    // Sync goes on as before.
    expect(must(await a.use().syncNow())).toMatchObject({ status: 'idle' });
    vi.setSystemTime(Date.now() + 9 * 60_000);
    must(await a.use().syncNow());
    expect(await unread()).toEqual([undefined, undefined]);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    must(await a.use().syncNow());
    expect(await unread()).toEqual([true, true]);
    // Sent again, and damaged again: still said.
    await fs.writeFile(third, whole.subarray(0, 50));
    must(await a.use().syncNow());
    expect(await unread()).toEqual([true, true]);
    await fs.writeFile(third, whole);
    must(await a.use().syncNow());
    expect(await unread()).toEqual([undefined, undefined]);
  } finally { vi.useRealTimers(); }
});

test('a phone that keeps sending unreadable files is heard of, and not once the storage is left', async () => {
  const [a] = await pair(async () => undefined);
  must(await a.use().setUpPhone());
  const third = path.join(folder(), BOX_NAMES.phone);
  const whole = await fs.readFile(third);
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    // Another one every five minutes: the time counts from the first.
    for (let i = 0; i < 3; i++) {
      await fs.writeFile(third, whole.subarray(0, 40 + i));
      must(await a.use().syncNow());
      vi.setSystemTime(Date.now() + 5 * 60_000);
    }
    expect((await a.use().getSyncState()).phoneUnread).toBe(true);
    expect(must(await a.use().disconnectStorage()).phoneUnread).toBeUndefined();
  } finally { vi.useRealTimers(); }
});

test('the phone says how many changes wait for a computer, and since when', async () => {
  const [a] = await pair(async () => undefined);
  must(await a.use().setUpPhone());
  vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state-phone'));
  await saveSettings({ deviceName: 'phone', syncMode: 'manual' });
  const phone = createDesk({ who: 'user', phoneBox: new PhoneBox({ notes: file('notes'), pictures: file('pictures'), phone: file('phone') }, 0) });
  const onPhone = () => { vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state-phone')); return phone; };
  must(await phone.openSyncedDesk({ kind: 'box' }, path.join(dir, 'phone')));
  expect((await phone.phoneStatus()).waiting).toBeUndefined();
  const before = new Date().toISOString();
  const thought = must(await phone.addThought({ title: 'On the way', body: 'one' }));
  must(await phone.syncNow());
  const first = (await phone.phoneStatus()).waiting!;
  expect(first.count).toBe(1);
  expect(first.since >= before).toBe(true);
  // Changed again: it waits since the first time.
  await new Promise(resolve => setTimeout(resolve, 5));
  must(await phone.updateThought(thought.id, { body: { text: 'two', version: thought.version } }));
  must(await phone.syncNow());
  expect((await phone.phoneStatus()).waiting).toEqual(first);
  must(await a.use().syncNow());
  must(await onPhone().syncNow());
  expect((await phone.phoneStatus()).waiting).toBeUndefined();
});
