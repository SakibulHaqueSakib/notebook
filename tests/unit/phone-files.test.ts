/** The three files as Android hands them over, also on the phone's own file layer (vitest.config.mts). */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path, { join } from 'node:path';
import { documentCall, documentDone, documentProgress, documentsChosen } from '../../src/android/documents';
import { phone as nativePhone } from '../../src/android/native';
import * as androidFiles from '../../src/android/fs';
import * as sha from '../../src/android/sha256';
import * as notes from '../../src/core/notes';
import { sharedPdfPath } from '../../src/core/draftPdf';
import * as files from '../../src/node/files';
import { phoneSync } from '../../src/android/phoneSync';
import { BOX_NAMES, type BoxPart } from '../../src/node/box';
import { createDesk } from '../../src/node/desk';
import { saveSettings } from '../../src/node/settings';
import { SyncService } from '../../src/node/sync';
import { indexWorkspace, newWorkspace, openWorkspace, phoneRevision } from '../../src/node/workspace';
import { bridge } from '../android/bridge';
import { dir, must, pair, paper, store, type Computer } from './computers';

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
const { known } = androidFiles;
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

// Only the phone project uses the byte cache through the desk service.
async function setup() {
  onPhone();
  const state = join(dir, 'state-phone');
  await fs.mkdir(state);
  const ctx = await newWorkspace(join(state, 'desk'));
  await saveSettings({ folder: ctx.root, deskId: ctx.deskId, deviceName: 'phone', syncMode: 'manual' });
  return { ctx, desk: createDesk({ who: 'user', phoneBox: phoneSync(storage).box }) };
}

const phoneTest = test.runIf(!!phoneRevision);
phoneTest('one screen shares a scan and unchanged bytes need no new hash or parse', async () => {
  const { desk, ctx } = await setup();
  const path = join(ctx.root, 'Highlights/old.json');
  const imported = (tag: string, paperId = 'p1') => JSON.stringify({ paperId, tags: [tag], annotations: [{ page: 2, link: 'invalid' }] });
  await fs.writeFile(join(ctx.root, 'Papers/old.md'), paper('Sky'));
  await fs.writeFile(path, imported('sky'));
  for (let i = 2; i <= 50; i++) {
    await fs.writeFile(join(ctx.root, 'Papers/sky' + i + '.md'), paper('Sky ' + i).replace('id: p1', 'id: p' + i));
    await fs.writeFile(join(ctx.root, 'Highlights/sky' + i + '.json'), imported('cloud', 'p' + i));
  }
  const parse = vi.spyOn(notes, 'parseNote');
  const hash = vi.spyOn(sha, 'sha256Bytes');
  const json = vi.spyOn(JSON, 'parse');
  const reads = vi.spyOn(files, 'readBytes');
  const annotations = () => json.mock.calls.filter(([text]) => text.includes('"annotations"'));
  try {
    await desk.getZoteroStatus();
    expect(reads.mock.calls.some(([, rel]) => rel === 'Tasks.md')).toBe(false);
    await desk.listPapers({});
    expect(parse).toHaveBeenCalledTimes(51);
    expect(annotations()).toHaveLength(50);
    expect(hash).toHaveBeenCalled();
    vi.clearAllMocks();
    // Keep this burst in one frame, independent of the test machine's speed.
    vi.spyOn(performance, 'now').mockReturnValue(0);
    // Today, the left bar and the work tags.
    await Promise.all([
      desk.overview(), desk.listTasks({}), desk.listPapers({}), desk.listWork(), desk.getSettings(), desk.getSyncState(), desk.getSyncState(),
      desk.overview(), desk.listBrokenFiles(), desk.listTasks({ includeDone: true }), desk.listWork(), desk.listPapers({}),
    ]);
    expect(reads.mock.calls.filter(([, rel]) => rel === 'Tasks.md')).toHaveLength(1);
    const page = await desk.getPaper({ id: 'p1' });
    page!.imported!.annotations[0]!.link = 'changed';
    page!.paper.zoteroTags!.push('changed');
    expect((await desk.getPaper({ id: 'p1' }))?.imported).toMatchObject({ tags: ['sky'], annotations: [{ link: '' }] });
    expect(hash).not.toHaveBeenCalled();
    expect(parse).not.toHaveBeenCalled();
    expect(annotations()).toHaveLength(0);

    await fs.writeFile(path, imported('sea'));
    androidFiles.forget(path);
    expect((await desk.getPaperGraph()).papers[0]?.zoteroTags).toEqual(['sea']);
    expect(annotations()).toHaveLength(1);
    expect(hash).toHaveBeenCalledTimes(1);
    expect(parse).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); }
});

phoneTest('twins and changes to a returned note belong only to that index', async () => {
  const { ctx } = await setup();
  const path = join(ctx.root, 'Papers/second.md');
  const raw = paper('Sky', 'tags: [air]\n');
  await fs.writeFile(path, raw);
  await fs.writeFile(join(ctx.root, 'Papers/first.md'), raw);
  const [a, b] = await Promise.all([indexWorkspace(ctx), indexWorkspace(ctx)]);
  const second = a.notes.find(n => n.path === 'Papers/second.md')!;
  expect(second.id).not.toBe('p1');
  expect(second.twin).toBe('second.md');
  expect(second.settling).toBe(false);
  (second.properties['tags'] as string[]).push('edited');
  expect(b.notes.find(n => n.path === second.path)?.properties['tags']).toEqual(['air']);
  await androidFiles.rm(join(ctx.root, 'Papers/first.md'));
  const only = (await indexWorkspace(ctx)).notes.find(n => n.path === second.path)!;
  expect(only.id).toBe('p1');
  expect(only.twin).toBeUndefined();
  expect(only.settling).toBeUndefined();
  expect(only.properties['tags']).toEqual(['air']);
});

phoneTest('an in-flight scan cannot hide a Java write, a desk edit or a sync batch', async () => {
  const { desk, ctx } = await setup();
  const path = join(ctx.root, 'Tasks.md');
  await androidFiles.writeFile(path, '- [ ] Old');
  const read = files.readBytes;
  const spy = vi.spyOn(files, 'readBytes');
  let started: () => void, resume: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const released = new Promise<void>(resolve => { resume = resolve; });
  spy.mockImplementationOnce(async (root, rel) => {
    const old = await read(root, rel);
    started();
    await released;
    return old;
  });
  const pending = indexWorkspace(ctx);
  try {
    await waiting;
    await fs.writeFile(path, '- [ ] New');
    androidFiles.forget(path);
    const next = indexWorkspace(ctx);
    resume!();
    expect((await next).notes[0]?.raw).toBe('- [ ] New');
  } finally {
    resume!();
    await pending;
    spy.mockRestore();
  }
  must(await desk.addTask({ text: 'Local' }));
  expect((await desk.listTasks({})).map(t => t.text)).toContain('Local');
  must(await desk.connectStorage(store()));
  await fs.writeFile(join(store().path, 'Tasks.md'), '- [ ] Remote');
  const changed = vi.fn();
  const stop = desk.subscribe(changed);
  try {
    await desk.getSyncState();
    vi.spyOn(performance, 'now').mockReturnValue(100);
    changed.mockClear();
    must(await desk.syncNow());
    expect(changed).toHaveBeenCalledTimes(2);
    expect(await desk.listTasks({})).toMatchObject([{ text: 'Remote' }]);
  } finally { stop(); vi.restoreAllMocks(); }
});

phoneTest('opening Settings twice keeps pictures in Java and rechecks only replacements', async () => {
  const { desk, ctx } = await setup();
  const folder = join(ctx.root, 'Highlights/pictures');
  await fs.mkdir(folder, { recursive: true });
  const path = join(folder, '0.png');
  await fs.writeFile(path, 'original');
  must(await desk.connectStorage(store()));
  for (let i = 1; i < 100; i++) await fs.writeFile(join(folder, i + '.png'), 'invented');
  androidFiles.forget(folder);
  const hash = vi.spyOn(nativePhone(), 'hash');
  const read = vi.spyOn(nativePhone(), 'read');
  const hashes = () => hash.mock.calls.filter(([p]) => p.startsWith(folder + '/')).map(([p]) => p);
  const settings = async () => {
    const [sync] = await Promise.all([
      desk.getSyncState(), desk.getSettings(), desk.getZoteroStatus(), desk.getAgentSetup(),
      desk.phoneStatus(), desk.getSyncState(), desk.getSyncState(), desk.getSyncState(),
    ]);
    return sync.waiting;
  };
  try {
    expect(await settings()).toBe(99);
    expect(await settings()).toBe(99);
    expect(hashes()).toHaveLength(100);
    expect(new Set(hashes()).size).toBe(100);
    expect(read.mock.calls.some(([p]) => p.startsWith(folder + '/'))).toBe(false);

    await fs.writeFile(join(store().path, 'Highlights/pictures/0.png'), 'incoming');
    hash.mockClear();
    must(await desk.syncNow());
    expect(await settings()).toBe(0);
    expect(hashes()).toContain(path);

    await androidFiles.writeFile(path, 'attached');
    hash.mockClear();
    expect(await settings()).toBe(1);
    expect(hashes()).toEqual([path]);

    await fs.writeFile(path, 'incoming');
    androidFiles.forget(path);
    hash.mockClear();
    expect(await settings()).toBe(0);
    expect(hashes()).toEqual([path]);
  } finally { vi.restoreAllMocks(); }
}, 60_000);

phoneTest('Settings and Today count 140 pictures and three shared PDFs without reading their bytes', async () => {
  const { desk, ctx } = await setup();
  must(await desk.connectStorage(store()));
  const pictures = join(ctx.root, 'Highlights/pictures');
  await fs.mkdir(pictures, { recursive: true });
  for (let i = 0; i < 140; i++) await fs.writeFile(join(pictures, i + '.png'), 'invented picture');
  await fs.mkdir(join(ctx.root, 'Drafts/pdf'), { recursive: true });
  const pdf = Buffer.alloc(5 * 1024 * 1024, 42);
  const hash = files.hashBytes(pdf);
  for (let i = 0; i < 3; i++) {
    const draft = 'example' + i;
    await fs.mkdir(join(ctx.root, 'Drafts/pdf', draft));
    await fs.writeFile(join(ctx.root, sharedPdfPath(draft, new Date('2031-02-01'), 'test', hash)), pdf);
  }
  androidFiles.forget(ctx.root);
  const read = vi.spyOn(nativePhone(), 'read');
  const digest = vi.spyOn(nativePhone(), 'hash');
  const large = ([p]: [string, ...unknown[]]) => p.startsWith(pictures + '/') || p.startsWith(join(ctx.root, 'Drafts/pdf/'));
  try {
    for (let i = 0; i < 2; i++) {
      const [sync] = await Promise.all([
        desk.getSyncState(), desk.getSettings(), desk.phoneStatus(), desk.getZoteroStatus(), desk.getAgentSetup(),
        desk.overview(), desk.listBrokenFiles(), desk.listWork(), desk.listTasks({ includeDone: true }), desk.listPapers({}),
        desk.overview(), desk.listTasks({}), desk.listPapers({}), desk.getSyncState(), desk.getSyncState(),
      ]);
      expect(sync.waiting).toBe(143);
    }
    expect(read.mock.calls.filter(large)).toEqual([]);
    expect(digest.mock.calls.filter(large)).toHaveLength(143);
  } finally { vi.restoreAllMocks(); }
});

phoneTest('generated PDF removal checks the original and the staged file without reading either into the page', async () => {
  const { desk, ctx } = await setup();
  const pdf = Buffer.from('invented PDF');
  const rel = sharedPdfPath('report', new Date('2031-02-01'), 'test', files.hashBytes(pdf));
  await fs.mkdir(join(ctx.root, 'Drafts/pdf/report'), { recursive: true });
  await fs.writeFile(join(ctx.root, rel), pdf);
  must(await desk.connectStorage(store()));
  await fs.unlink(join(store().path, rel));
  const read = vi.spyOn(nativePhone(), 'read');
  const hash = vi.spyOn(nativePhone(), 'hash');
  const folder = join(ctx.root, 'Drafts/pdf/report') + '/';
  try {
    must(await desk.syncNow());
    expect(read.mock.calls.filter(([p]) => p.startsWith(folder))).toEqual([]);
    expect(hash.mock.calls.some(([p]) => p.startsWith(folder + '.notebook-tmp-remove-'))).toBe(true);
    expect(await fs.readdir(join(ctx.root, 'Drafts/pdf/report'))).toEqual([]);
  } finally { vi.restoreAllMocks(); }
});

phoneTest('an edit made just before the shared PDF moves is restored and kept in history', async () => {
  const { ctx } = await setup();
  const pdf = Buffer.from('invented PDF');
  const rel = sharedPdfPath('report', new Date('2031-02-01'), 'test', files.hashBytes(pdf));
  const file = join(ctx.root, rel);
  await fs.mkdir(join(ctx.root, 'Drafts/pdf/report'), { recursive: true });
  await fs.writeFile(file, pdf);
  const spy = vi.spyOn(nativePhone(), 'rename').mockImplementation((from, to) => {
    if (from === file) bridge.write(file, 'outside edit', 'w');
    return bridge.rename(from, to);
  });
  try {
    expect(await files.dropGenerated(ctx, rel)).toMatchObject({ ok: false, problem: { code: 'changed' } });
    expect(await fs.readFile(file, 'utf8')).toBe('outside edit');
    expect(await files.readHistory(ctx, files.hashBytes(Buffer.from('outside edit')))).toEqual(Buffer.from('outside edit'));
  } finally { spy.mockRestore(); }
});
