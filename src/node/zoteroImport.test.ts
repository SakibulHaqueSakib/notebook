/** Import notes and Update all read Zotero themselves, on a real desk and an invented Zotero. */
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeZoteroDatabase } from '../../tests/fixtures/zotero';
import { createDesk } from './desk';
import * as zotero from './zotero';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'desk-import-'));
  vi.stubEnv('NOTEBOOK_STATE', join(dir, 'state'));
  // Far west of UTC, where a time without a zone read as local would look hours newer.
  vi.stubEnv('TZ', 'Pacific/Honolulu');
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** As Zotero writes it: UTC, without saying so. */
const zoteroNow = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

test('one press reads Zotero and updates; Update all reads once; an unreadable Zotero changes nothing', async () => {
  const folder = join(dir, 'zotero'), root = join(dir, 'desk');
  await mkdir(folder);
  makeZoteroDatabase(folder).close();
  const desk = createDesk({ who: 'user' });
  await desk.createDesk(root);
  await desk.updateSettings({ zoteroFolder: folder });
  const one = { zotero: { groupId: null, key: 'TEST0001' } };
  const two = { zotero: { groupId: 42, key: 'TEST0002' } };

  // No Check Zotero before it.
  const first = await desk.importPaperNotes(one);
  if (!first.ok) throw new Error(first.problem.message);
  expect(first.value.added).toBeGreaterThan(0);
  expect(first.value.paper.newNotes).toBe(false);

  await new Promise((resolve) => setTimeout(resolve, 1100));
  const db = new DatabaseSync(join(folder, 'zotero.sqlite'));
  db.prepare("INSERT INTO items VALUES (20,3,1,'ANNO0009',?)").run(zoteroNow());
  db.exec("INSERT INTO itemAnnotations VALUES (20,6,1,'A later thought',NULL,'#ffd400','2','00009','{\"pageIndex\":1}')");
  db.close();
  await desk.checkZotero();
  expect((await desk.getPaper(one))?.paper.newNotes).toBe(true);

  await new Promise((resolve) => setTimeout(resolve, 1100));
  const read = vi.spyOn(zotero, 'checkZotero');
  const all = await desk.updatePaperNotes([one, two]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(all.ok && all.value.map((r) => r.ok && [r.value.added, r.value.paper.newNotes])).toEqual([[1, false], [expect.any(Number), false]]);

  const highlights = async () => (await readFile(join(root, 'Highlights', (await desk.getPaper(one))!.paper.citekeys[0] + '.json'))).toString();
  const before = await highlights();
  await copyFile(join(folder, 'zotero.sqlite'), join(dir, 'kept'));
  await writeFile(join(folder, 'zotero.sqlite'), 'not a database');
  await rm(join(folder, 'zotero.sqlite-wal'), { force: true });
  expect(await desk.importPaperNotes(one)).toMatchObject({ ok: false, problem: { code: 'zoteroUnreadable' } });
  expect(await desk.updatePaperNotes([one])).toMatchObject({ ok: false, problem: { code: 'zoteroUnreadable' } });
  expect(await highlights()).toBe(before);
});

test('paper details follow Check Zotero, Update notes saves them offline, and highlights and summaries stay current', async () => {
  const folder = join(dir, 'library'), root = join(dir, 'desk');
  await mkdir(folder);
  const db = makeZoteroDatabase(folder);
  db.exec(`
    INSERT INTO itemRelations VALUES (1,2,'http://zotero.org/users/1/items/TEST0003'),(1,3,'http://zotero.org/users/1/items/TEST0003');
    INSERT INTO itemTags VALUES (2,2);
  `);
  db.close();
  const desk = createDesk({ who: 'user' });
  await desk.createDesk(root);
  await desk.updateSettings({ zoteroFolder: folder });
  const one = { zotero: { groupId: null, key: 'TEST0001' } };
  const other = { zotero: { groupId: null, key: 'TEST0003' } };
  const first = await desk.importPaperNotes(one);
  if (!first.ok) throw new Error(first.problem.message);
  const id = first.value.paper.id!;
  const path = join(root, 'Highlights', first.value.paper.citekeys[0] + '.json');
  const old = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  delete old.related;
  delete old.bibtex;
  await writeFile(path, JSON.stringify(old));
  await desk.updateSettings({ zoteroFolder: null });
  const older = await desk.getPaper({ id });
  expect(older?.zotero).toBeUndefined();
  expect(older?.paper.zoteroTags).toEqual(['botany', 'question']);
  await desk.updateSettings({ zoteroFolder: folder });
  await desk.checkZotero();
  const source = await desk.getPaperNotes(one);
  if (!source.ok) throw new Error(source.problem.message);
  expect((await desk.getPaper(one))?.zotero?.related).toEqual([]);
  const live = new DatabaseSync(join(folder, 'zotero.sqlite'));
  live.exec(`
    INSERT INTO itemRelations VALUES (3,1,'https://zotero.org/groups/42/items/TEST0002');
    UPDATE items SET dateModified='2099-01-01' WHERE itemID=1;
    UPDATE itemDataValues SET value='changedKey' WHERE valueID=6;
  `);
  live.close();
  await desk.checkZotero();
  expect(await desk.getPaper(other)).toMatchObject({
    paper: { id: null, zoteroTags: [] }, zotero: { related: [{ id, status: null, ref: one.zotero }] },
  });
  expect(await desk.getPaper({ id })).toMatchObject({
    paper: { newNotes: false, zoteroTags: ['botany', 'question'] },
    zotero: { related: [{ ref: other.zotero, id: null, status: null }] },
  });
  expect(await desk.getZoteroStatus()).toMatchObject({ papersWithNewNotes: 0 });
  const added = await desk.updatePaper(other, { status: 'reading' });
  if (!added.ok) throw new Error(added.problem.message);
  expect(await desk.importPaperNotes(one)).toMatchObject({ ok: true, value: { added: 0, changed: 0, removed: 0 } });
  const fresh = await desk.getPaperNotes(one);
  if (!fresh.ok) throw new Error(fresh.problem.message);
  expect(fresh.value.source).toBe(source.value.source);
  expect(fresh.value.imported?.tags).toEqual(['botany', 'question']);
  expect(fresh.value.imported).not.toHaveProperty('related');
  expect(fresh.value.imported).not.toHaveProperty('bibtex');
  await desk.updateSettings({ zoteroFolder: null });
  const offline = await desk.getPaper({ id });
  expect(offline?.zotero).toMatchObject({ related: [{ ref: other.zotero, id: added.value.id, status: 'reading' }] });
  expect(offline?.zotero?.bibtex).toBe(offline?.imported?.bibtex);
  expect(offline?.zotero?.bibtex).toBeTruthy();
  expect((await desk.listPapers({})).find(p => p.id === id)?.zoteroTags).toEqual(['botany', 'question']);
});

test('Zotero is found where its own settings say, and else in the home folder', async () => {
  const home = join(dir, 'home'), data = join(dir, process.platform === 'win32' ? 'My papers' : 'My "papers"', 'Zotero data'), usual = join(home, 'Zotero');
  for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, home);
  vi.stubEnv('APPDATA', join(home, 'AppData', 'Roaming'));
  const profile = process.platform === 'win32' ? join(home, 'AppData', 'Roaming', 'Zotero', 'Zotero', 'Profiles', 'x.default')
    : process.platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Zotero', 'Profiles', 'x.default')
      : join(home, '.zotero', 'zotero', 'x.default');
  for (const folder of [profile, usual]) await mkdir(folder, { recursive: true });
  expect(await zotero.findZotero()).toBeNull();
  await writeFile(join(usual, 'zotero.sqlite'), '');
  expect(await zotero.findZotero()).toBe(usual);
  await writeFile(join(profile, 'prefs.js'), `// Zotero\nuser_pref("extensions.zotero.dataDir", ${JSON.stringify(data)});\nuser_pref("other", 1);\n`);
  expect(await zotero.findZotero()).toBe(usual);
  await mkdir(data, { recursive: true });
  await writeFile(join(data, 'zotero.sqlite'), '');
  expect(await zotero.findZotero()).toBe(data);
});
