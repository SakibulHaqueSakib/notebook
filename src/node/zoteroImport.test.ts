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
