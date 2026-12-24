/** The three files as Android hands them over, also on the phone's own file layer (vitest.config.mts). */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path, { join } from 'node:path';
import { documentCall, documentDone, documentProgress, documentsChosen } from '../../src/android/documents';
import { known } from '../../src/android/fs';
import { phoneSync } from '../../src/android/phoneSync';
import { BOX_NAMES, type BoxPart } from '../../src/node/box';
import { createDesk } from '../../src/node/desk';
import { saveSettings } from '../../src/node/settings';
import { SyncService } from '../../src/node/sync';
import { openWorkspace } from '../../src/node/workspace';
import { bridge } from '../android/bridge';
import { dir, must, pair, store, type Computer } from './computers';

/** Documents.java over this computer's files: an address is a path. */
const android = {
  picked: [] as string[],
  grants: new Set<string>(),
  /** What was read and written, by name. */
  log: [] as string[],
  answer: '',
  /** Android stops the app while the file window is in front. */
  stops: false,
  away: new Set<string>(),
  silent: false,
  stamp: undefined as string | undefined,
};
const uriOf = (part: BoxPart) => join(store().path + ' phone', BOX_NAMES[part]);
const saved = new Map<string, string>();
const storage = {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => saved.set(key, value),
} as unknown as Storage;
// As on the phone, nothing is asked twice there: what Java writes has to be told.
known.set = (key, value) => (key.includes('/state-phone') ? Map.prototype.set.call(known, key, value) as typeof known : known);
beforeEach(() => {
  saved.clear();
  Object.assign(android, { picked: [], grants: new Set(), log: [], answer: '', stops: false, away: new Set(), silent: false, stamp: undefined });
  vi.stubGlobal('phone', {
    ...bridge,
    chooseDocuments() {
      for (const uri of android.picked) android.grants.add(uri);
      android.answer = JSON.stringify(android.picked.map(uri => ({ uri, name: path.basename(uri) })));
      if (!android.stops) documentsChosen();
    },
    chosenDocuments() { const { answer } = android; android.answer = ''; return answer; },
    keepDocuments(uris: string) { android.grants = new Set((JSON.parse(uris) as string[]).filter(uri => android.grants.has(uri))); },
    cancelRead(id: number) { documentDone(id, '', 'stopped'); },
    document(id: number, op: string, uri: string, to: string) {
      if (android.silent && op === 'fetch') return;
      const act = async () => {
        const info = android.grants.has(uri) && await fs.stat(uri).catch(() => null);
        if (!info) return documentDone(id, '', 'lost');
        if (op !== 'stamp' && android.away.has(uri)) return documentDone(id, '', 'away');
        if (op !== 'stamp') android.log.push(op + ' ' + path.basename(uri));
        if (op === 'fetch') { documentProgress(id, info.size); await fs.copyFile(uri, to); }
        if (op === 'store') await fs.copyFile(to, uri);
        documentDone(id, op === 'stamp' ? android.stamp ?? info.size + ':' + info.mtimeMs : '', '');
      };
      void act();
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const onPhone = () => vi.stubEnv('NOTEBOOK_STATE', join(dir, 'state-phone'));
const title = async (computer: Computer) => (await computer.use().listThoughts()).map(t => t.title).sort();
async function computerWithPhone(): Promise<Computer> {
  const [computer] = await pair(async desk => { must(await desk.addThought({ title: 'From the start', body: 'first' })); });
  must(await computer.use().setUpPhone());
  onPhone();
  await fs.mkdir(join(dir, 'state-phone'));
  await saveSettings({ deviceName: 'phone', syncMode: 'manual' });
  return computer;
}

test('chosen in any order, opened, changed on both sides, and a lost one chosen again', async () => {
  const computer = await computerWithPhone();
  android.picked = [uriOf('pictures'), uriOf('phone'), uriOf('notes')];
  const chosen = await phoneSync(storage).picker.choose(() => undefined);
  expect(chosen.problem).toBe('');
  expect(Object.keys(chosen.sizes).sort()).toEqual(['notes', 'phone', 'pictures']);
  // Started again: Android kept the permission, and nothing is fetched twice.
  const { picker, box } = phoneSync(storage);
  const phone = createDesk({ who: 'user', phoneBox: box });
  must(await phone.openSyncedDesk({ kind: 'box' }, join(dir, 'state-phone', 'desk')));
  expect(android.log.filter(line => line.includes('notes'))).toHaveLength(1);
  must(await phone.addThought({ title: 'At the station', body: 'second' }));
  must(await phone.syncNow());
  const before = Date.now();
  must(await computer.use().addThought({ title: 'In the lab', body: 'third' }));
  must(await computer.use().syncNow());
  expect(await title(computer)).toEqual(['At the station', 'From the start', 'In the lab']);
  onPhone();
  must(await phone.syncNow());
  expect(await phone.listThoughts()).toHaveLength(3);
  expect(Date.parse((await phone.phoneStatus()).lastFromComputers!)).toBeGreaterThanOrEqual(before);

  // Chosen again for nothing: 80 MB of pictures must not stay twice.
  const spare = join(dir, 'state-phone', 'chosen-pictures.zip');
  await fs.copyFile(uriOf('pictures'), spare);
  await phoneSync(storage).tidy();
  await expect(fs.stat(spare)).rejects.toThrow('ENOENT');

  android.grants.delete(uriOf('notes'));
  expect(Object.keys((await picker.selected()).sizes).sort()).toEqual(['phone', 'pictures']);
  expect(await phone.syncNow()).toMatchObject({ ok: false });
  android.picked = [uriOf('notes')];
  expect((await picker.choose(() => undefined)).sizes.notes).toBeGreaterThan(0);
  must(await phone.syncNow());
  // The one the phone writes: named, as sync itself has to say it.
  android.grants.delete(uriOf('phone'));
  must(await phone.addThought({ title: 'Later', body: 'fourth' }));
  expect(await phone.syncNow()).toMatchObject({ ok: false, problem: { message: `Notebook cannot open ${BOX_NAMES.phone} any more. Choose it again.` } });
});

test('Android stops the app while its file window is in front, and while a file is read: it goes on', async () => {
  await computerWithPhone();
  vi.stubGlobal('dispatchEvent', () => true);
  android.picked = [uriOf('notes'), uriOf('pictures'), uriOf('phone')];
  android.stops = true;
  void phoneSync(storage).picker.choose(() => undefined);
  await vi.waitFor(() => { expect(android.answer).not.toBe(''); });
  // The next page. The one that asked is gone, and with it who waited.
  vi.resetModules();
  const documents = await import('../../src/android/documents');
  const again = (await import('../../src/android/phoneSync')).phoneSync(storage);
  documents.documentsChosen();
  expect(again.picker.waiting()).toBe(true);
  // And stopped once more, before any was looked at.
  const last = phoneSync(storage);
  expect(last.picker.waiting()).toBe(true);
  const chosen = await last.picker.choose(() => undefined);
  expect(chosen).toMatchObject({ problem: '' });
  expect(Object.keys(chosen.sizes)).toHaveLength(3);
  expect(last.picker.waiting()).toBe(false);
});

test('what a file is, is known by its content; permissions for others are given back', async () => {
  await fs.mkdir(join(dir, 'state-phone'));
  onPhone();
  const identify = async (file: string) => {
    const [deskId, part] = (await fs.readFile(file, 'utf8')).split(' ') as [string, BoxPart];
    return part ? { deskId, part } : null;
  };
  const file = async (name: string, content: string) => { await fs.writeFile(join(dir, name), content); return join(dir, name); };
  const { picker } = phoneSync(storage, identify);
  const [odd, other, none, third] = [await file('odd', 'demo notes'), await file('other', 'wrong pictures'), await file('none', 'x'), await file('third', 'demo phone')];
  android.picked = [odd, other, none, third];
  const chosen = await picker.choose(() => undefined);
  expect(chosen.problem).toMatch(/^other belongs to another desk\. none is not one of the three files/);
  expect(Object.keys(chosen.sizes).sort()).toEqual(['notes', 'phone']);
  expect([...android.grants]).toEqual([odd, third]);
  // Nothing is on the phone yet, so the other desk's files may be chosen instead.
  android.picked = [other];
  expect(await picker.choose(() => undefined)).toEqual({ sizes: { pictures: 14 }, problem: '' });
  expect([...android.grants]).toEqual([other]);
  // Cancel answers at once, also when the file's app does not.
  android.picked = [odd];
  android.silent = true;
  const slow = picker.choose(() => undefined);
  await new Promise(done => { setTimeout(done, 50); });
  picker.cancel();
  expect(await slow).toEqual({ sizes: { pictures: 14 }, problem: '' });
  expect([...android.grants]).toEqual([other]);
});

test('a cloud that goes on showing the old size and time: the notes are read again after a minute, or when asked', async () => {
  const computer = await computerWithPhone();
  android.picked = [uriOf('notes'), uriOf('pictures'), uriOf('phone')];
  const { picker, box } = phoneSync(storage);
  await picker.choose(() => undefined);
  const phone = createDesk({ who: 'user', phoneBox: box });
  const { folder } = must(await phone.openSyncedDesk({ kind: 'box' }, join(dir, 'state-phone', 'desk')));
  android.stamp = '1:1';
  const ctx = await openWorkspace(folder!);
  const automatic = async () => { onPhone(); must(await new SyncService({ ...ctx, why: 'sync' }, { deviceName: 'phone', manual: true, target: { kind: 'box' }, phoneFiles: () => box.remote(ctx) }).syncNow()); };
  const thoughts = async () => (await phone.listThoughts()).length;
  await automatic();
  await automatic();
  const write = async (name: string) => { must(await computer.use().addThought({ title: name, body: name })); must(await computer.use().syncNow()); };
  await write('one');
  await automatic();
  expect(await thoughts()).toBe(1);
  const now = vi.spyOn(Date, 'now').mockImplementation(() => new Date().getTime() + 61_000);
  await automatic();
  now.mockRestore();
  expect(await thoughts()).toBe(2);
  await write('two');
  onPhone();
  must(await phone.syncNow());
  expect(await thoughts()).toBe(3);
});

test('words for what went wrong, and "later" is the same as offline', async () => {
  const uri = join(dir, 'Invented.zip');
  await fs.writeFile(uri, 'x');
  await expect(documentCall('stamp', { uri, name: 'Invented.zip' })).rejects.toThrow('Notebook cannot open Invented.zip any more. Choose it again.');
  android.grants.add(uri);
  android.away.add(uri);
  await expect(documentCall('fetch', { uri, name: 'Invented.zip' }, join(dir, 'in'))).rejects.toMatchObject({ code: 'ENETDOWN' });
});
