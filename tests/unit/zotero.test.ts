import { createHash } from 'node:crypto';
import * as bibtex from '../../src/core/bibtex';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addReading, makeZoteroDatabase } from '../fixtures/zotero';
import { getZoteroReading, sessionAttachments, checkZotero, listZoteroCollections, listZoteroPapers, preparePaperNotes, writePreparedPaperNotes } from '../../src/node/zotero';
import { withLock } from '../../src/node/files';
import { annotationLink, highlightColor } from '../../src/core/highlights';
import type { ImportedNote } from '../../src/shared/types';

let folder: string;
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'td-zotero-test-')); });
afterEach(async () => { vi.unstubAllGlobals(); await rm(folder, { recursive: true, force: true }); });

describe('Zotero', () => {
  it('uses the matching profile and newest PDF time across libraries without reading annotations', async () => {
    const db = makeZoteroDatabase(folder);
    try {
      const ping = vi.fn().mockResolvedValueOnce(new Response('ok')).mockRejectedValue(new Error('Closed'));
      vi.stubGlobal('fetch', ping);
      addReading(db);
      const checked = await checkZotero(folder);
      if (!checked.ok) throw new Error(checked.problem.message);
      expect(listZoteroPapers(checked.value, null)).toHaveLength(2);
      expect(listZoteroPapers(checked.value, { groupId: 42, key: 'COLL0003' })[0]?.readingRef?.key).toBe('TEST0001');
      db.exec('DROP TABLE itemAnnotations');
      const profiles = join(folder, 'profiles');
      for (const name of ['match', 'other']) {
        const dir = join(profiles, name);
        await mkdir(dir, { recursive: true });
        const path = name === 'match' ? folder : join(folder, 'elsewhere');
        await writeFile(join(dir, 'prefs.js'), `user_pref("extensions.zotero.dataDir", ${JSON.stringify(path)});`);
        await writeFile(join(dir, 'session.json'), JSON.stringify({ windows: name === 'other' ? [] : [
          { type: 'pane', tabs: [null, ...[6, 10, 12, 16, '15'].map(itemID => ({ type: 'reader-unloaded', data: { itemID } }))] },
        ] }));
      }
      const one = { groupId: null, key: 'TEST0001' };
      const two = { groupId: null, key: 'TEST0003' };
      expect(await getZoteroReading(folder, profiles)).toMatchObject({ ok: true, value: {
        running: true, recorded: true, open: [one], opened: [{ ref: one, at: new Date(1000000).toISOString() }, { ref: two, at: new Date(800000).toISOString() }],
      } });
      expect(ping).toHaveBeenCalledWith('http://127.0.0.1:23119/connector/ping', expect.objectContaining({ redirect: 'error' }));
      db.exec('ALTER TABLE itemAttachments DROP COLUMN lastRead');
      await writeFile(join(profiles, 'match', 'session.json'), JSON.stringify({ windows: [{ type: 'reader', itemID: 15 }] }));
      expect(await getZoteroReading(folder, profiles)).toMatchObject({ ok: true, value: { running: false, recorded: false, opened: [], open: [two] } });
      await writeFile(join(profiles, 'match', 'session.json'), '{');
      expect(await getZoteroReading(folder, profiles)).toMatchObject({ ok: true, value: { open: [] } });
    } finally { db.close(); }
  });

  it('ignores invalid session shapes, fractional, unsafe and negative ids', () => {
    expect(sessionAttachments({ windows: [null, { type: 'pane', tabs: {} }, ...[-1, 0, 2.5, '3', 2 ** 54].map(itemID => ({ type: 'reader', itemID }))] }).size).toBe(0);
    expect([...sessionAttachments({ windows: [{ type: 'reader', data: { itemID: 15 } }, { type: 'pane', tabs: [1, 'x', { data: null }, { data: { itemID: Number.NaN } }] }] })]).toEqual([15]);
  });

  it('merges two PDFs of one paper, exposes merged copies, and ignores non-numeric lastRead', async () => {
    const db = makeZoteroDatabase(folder);
    try {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Closed')));
      addReading(db);
      // Second PDF on paper 1 with newer time, deleted PDF with even newer time, and a BLOB lastRead on paper 3.
      db.exec(`
        INSERT INTO items VALUES (17,2,1,'FILE0006','2026-01-01');
        INSERT INTO itemAttachments VALUES (17,1,'application/pdf',1500);
        UPDATE itemAttachments SET lastRead=9999 WHERE itemID=12;
        UPDATE itemAttachments SET lastRead=X'01' WHERE itemID=15;
      `);
      const profiles = join(folder, 'profiles');
      const dir = join(profiles, 'p1');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'prefs.js'), `user_pref("extensions.zotero.dataDir", ${JSON.stringify(folder)});`);
      // Both PDF 6 (My Library) and PDF 10 (group copy) are open; BOM at start of session.json.
      await writeFile(join(dir, 'session.json'), '\uFEFF' + JSON.stringify({
        windows: [{ type: 'pane', tabs: [{ data: { itemID: 6 } }, { data: { itemID: 10 } }, { data: { itemID: 17 } }] }],
      }));
      const res = await getZoteroReading(folder, profiles);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.open).toEqual([{ groupId: null, key: 'TEST0001' }]);
      expect(res.value.opened).toEqual([{ ref: { groupId: null, key: 'TEST0001' }, at: new Date(1500_000).toISOString() }]);
      expect(res.value.copies).toEqual([[
        { groupId: null, key: 'TEST0001' },
        { groupId: 42, key: 'TEST0002' },
        { groupId: null, key: 'TEST0004' },
      ]]);
    } finally { db.close(); }
  });

  it('picks the active session among several profiles and handles relative, empty, missing, symlink, Windows and macOS paths', async () => {
    const db = makeZoteroDatabase(folder);
    try {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Closed')));
      addReading(db);
      const { utimes, symlink } = await import('node:fs/promises');
      const profiles = join(folder, 'profiles');
      const linked = join(folder, 'linked-zotero');
      // A junction: on Windows a plain user may make no other kind.
      await symlink(folder, linked, 'junction');
      // Profile 1: relative dataDir (must be ignored).
      await mkdir(join(profiles, 'rel'), { recursive: true });
      await writeFile(join(profiles, 'rel', 'prefs.js'), 'user_pref("extensions.zotero.dataDir", "relative/zotero");');
      await writeFile(join(profiles, 'rel', 'session.json'), JSON.stringify({ windows: [{ type: 'reader', itemID: 15 }] }));
      // Profile 2: missing dataDir folder (must be ignored).
      await mkdir(join(profiles, 'miss'), { recursive: true });
      await writeFile(join(profiles, 'miss', 'prefs.js'), `user_pref("extensions.zotero.dataDir", ${JSON.stringify(join(folder, 'missing-dir'))});`);
      await writeFile(join(profiles, 'miss', 'session.json'), JSON.stringify({ windows: [{ type: 'reader', itemID: 15 }] }));
      // Profile 3: newer prefs.js pointing to folder, but NO session.json.
      await mkdir(join(profiles, 'fresh-no-session'), { recursive: true });
      await writeFile(join(profiles, 'fresh-no-session', 'prefs.js'), `user_pref("extensions.zotero.dataDir", ${JSON.stringify(folder)});`);
      await utimes(join(profiles, 'fresh-no-session', 'prefs.js'), 2000, 2000);
      // Profile 4: older prefs.js pointing via symlink, WITH older session.json.
      await mkdir(join(profiles, 'older-session'), { recursive: true });
      await writeFile(join(profiles, 'older-session', 'prefs.js'), `user_pref("extensions.zotero.dataDir", ${JSON.stringify(linked)});`);
      await writeFile(join(profiles, 'older-session', 'session.json'), JSON.stringify({ windows: [{ type: 'reader', itemID: 6 }] }));
      await utimes(join(profiles, 'older-session', 'prefs.js'), 1000, 1000);
      await utimes(join(profiles, 'older-session', 'session.json'), 1000, 1000);
      // Profile 5: oldest prefs.js pointing to folder (with overridden duplicate pref), WITH newest session.json.
      await mkdir(join(profiles, 'active-session'), { recursive: true });
      await writeFile(join(profiles, 'active-session', 'prefs.js'),
        `user_pref("extensions.zotero.dataDir", "/wrong/first");\nuser_pref("extensions.zotero.dataDir", ${JSON.stringify(folder + '/')});\n`);
      await writeFile(join(profiles, 'active-session', 'session.json'), JSON.stringify({ windows: [{ type: 'reader', itemID: 15 }] }));
      await utimes(join(profiles, 'active-session', 'prefs.js'), 500, 500);
      await utimes(join(profiles, 'active-session', 'session.json'), 3000, 3000);

      const res = await getZoteroReading(folder, profiles);
      expect(res).toMatchObject({ ok: true, value: { open: [{ groupId: null, key: 'TEST0003' }] } });

      // Huge session file (> 8 MB) is ignored without crashing.
      await writeFile(join(profiles, 'active-session', 'session.json'), '{"windows":[' + ' '.repeat(8 * 1024 * 1024 + 64) + ']}');
      await utimes(join(profiles, 'active-session', 'session.json'), 4000, 4000);
      expect(await getZoteroReading(folder, profiles)).toMatchObject({ ok: true, value: { open: [] } });
    } finally { db.close(); }
  });

  it('matches Windows and macOS profile folder paths regardless of case, slashes or Unicode form', async () => {
    const zoteroMod = await import('../../src/node/zotero');
    expect(zoteroMod.sameFolder('C:/Users/Ada/Zotero/', 'c:\\users\\ada\\zotero', 'win32')).toBe(true);
    expect(zoteroMod.sameFolder('C:\\Users\\Ada\\..\\Ada\\Zotero', 'C:/Users/ada/Zotero', 'win32')).toBe(true);
    expect(zoteroMod.sameFolder('C:\\Users\\Ada\\Zotero', 'D:\\Users\\Ada\\Zotero', 'win32')).toBe(false);
    expect(zoteroMod.sameFolder('/Users/Ada/Caf\u00e9/Zotero/', '/Users/ada/Cafe\u0301/Zotero', 'darwin')).toBe(true);
    expect(zoteroMod.sameFolder('/home/ada/Zotero', '/home/Ada/Zotero', 'linux')).toBe(false);
    expect(zoteroMod.sameFolder('/home/ada/Zotero/', '/home/ada/Zotero', 'linux')).toBe(true);
  });

  it('rejects a non-Zotero SQLite file in getZoteroReading and retries while Zotero writes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Closed')));
    const empty = join(folder, 'empty');
    await mkdir(empty);
    const { DatabaseSync } = await import('node:sqlite');
    const blank = new DatabaseSync(join(empty, 'zotero.sqlite'));
    blank.exec('CREATE TABLE other(id INTEGER);');
    blank.close();
    expect(await getZoteroReading(empty, join(empty, 'profiles'))).toMatchObject({ ok: false, problem: { code: 'zoteroUnreadable' } });

    // Zotero writing while copying: transient EBUSY or mid-copy WAL change retries and succeeds; persistent change fails cleanly.
    const live = join(folder, 'live');
    await mkdir(live);
    const db = makeZoteroDatabase(live);
    try {
      addReading(db);
      const { default: mutableFs } = await import('node:fs/promises');
      const { syncBuiltinESMExports } = await import('node:module');
      const realCopy = mutableFs.copyFile.bind(mutableFs);
      let step = 0;
      const spy = vi.spyOn(mutableFs, 'copyFile').mockImplementation(async (src, dest) => {
        step++;
        if (step === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        await realCopy(src, dest);
        if (step === 2) db.exec("UPDATE itemAttachments SET lastRead=1600 WHERE itemID=15");
      });
      syncBuiltinESMExports();
      try {
        const res = await getZoteroReading(live, join(live, 'profiles'));
        expect(res.ok).toBe(true);
        if (res.ok) expect(res.value.opened[0]).toMatchObject({ ref: { groupId: null, key: 'TEST0003' }, at: new Date(1600_000).toISOString() });
        // Always changing across all 3 attempts returns a plain message.
        let n = 0;
        spy.mockImplementation(async (src, dest) => {
          await realCopy(src, dest);
          if (String(src).endsWith('zotero.sqlite')) {
            n++;
            db.exec(`UPDATE itemAttachments SET lastRead=${1700 + n} WHERE itemID=15`);
          }
        });
        syncBuiltinESMExports();
        expect(await getZoteroReading(live, join(live, 'profiles'))).toMatchObject({
          ok: false,
          problem: { code: 'zoteroUnreadable', message: 'Zotero is changing. Try again in a moment.' },
        });
      } finally {
        spy.mockRestore();
        syncBuiltinESMExports();
      }
    } finally { db.close(); }
  });

  it('reads the WAL, groups copies, and skips deleted records without changing source bytes', async () => {
    const db = makeZoteroDatabase(folder);
    try {
      const paths = ['zotero.sqlite', 'zotero.sqlite-wal'];
      const before = await Promise.all(paths.map((name) => readFile(join(folder, name))));
      const result = await checkZotero(folder);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const snapshot = result.value;
      expect(snapshot.papers).toHaveLength(4);
      expect(snapshot.merged.map((group) => group.length).sort()).toEqual([1, 3]);
      expect(listZoteroCollections(snapshot)).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'Plants', count: 2 }),
        expect.objectContaining({ name: 'Moss', parentKey: 'COLL0001', count: 1 }),
        expect.objectContaining({ name: 'Shared', ref: { groupId: 42, key: 'COLL0003' }, count: 1 }),
      ]));
      expect(snapshot.collections).toHaveLength(3);
      const papers = listZoteroPapers(snapshot, { groupId: null, key: 'COLL0001' });
      expect(papers).toHaveLength(2);
      expect(papers.find((paper) => paper.doi === '10.1234/one')).toMatchObject({
        authors: ['Aster Example'], year: 2025, venue: 'Fiction Journal', citekey: 'moss2025', annotationCount: 3,
      });
      expect(await Promise.all(paths.map((name) => readFile(join(folder, name))))).toEqual(before);
    } finally {
      db.close();
    }
  });

  it('counts and lists what is in a collection and everything below it, each paper once', async () => {
    const db = makeZoteroDatabase(folder);
    db.exec(`INSERT INTO collections VALUES (5,'Top',NULL,1,'COLL0005'),(6,'Middle',5,1,'COLL0006'),(7,'Leaf',6,1,'COLL0007');
      INSERT INTO collectionItems VALUES (7,1),(7,3),(6,4);`);
    db.close();
    const result = await checkZotero(folder);
    if (!result.ok) throw new Error(result.problem.message);
    const counts = Object.fromEntries(result.value.collections.map((c) => [c.name, c.count]));
    expect(counts).toMatchObject({ Top: 2, Middle: 2, Leaf: 2 });
    expect(listZoteroPapers(result.value, { groupId: null, key: 'COLL0005' })).toHaveLength(2);
  });

  it('merges tags and both directions of Related, and sends the first keyed copy to BibTeX', async () => {
    const db = makeZoteroDatabase(folder);
    db.exec(`
      UPDATE itemData SET itemID=2 WHERE itemID=1 AND fieldID=5;
      INSERT INTO creators VALUES (2,'','Fictional Press');
      INSERT INTO itemCreators VALUES (2,2,1,2),(2,1,0,1);
      INSERT INTO itemTags VALUES (2,1),(4,2);
      INSERT INTO itemRelations VALUES
        (3,1,'http://zotero.org/groups/42/items/TEST0002'),
        (3,1,'https://zotero.org/users/local/abc/items/TEST0004'),
        (1,1,'http://zotero.org/users/123/items/TEST0003'),
        (1,1,'http://zotero.org/groups/42/items/TEST0002'),
        (1,1,'http://zotero.org/users/123/items/TEST0005'),
        (1,1,'http://zotero.org/users/123/items/FILE0001'),
        (1,1,'http://zotero.org/users/123/items/NOTE0001'),
        (1,1,'http://zotero.org/users/123/items/ANNO0001'),
        (1,1,'http://zotero.org/users/123/items/TEST9999'),
        (1,1,'http://zotero.org/groups/77/items/TEST0003'),
        (1,1,'http://elsewhere.test/users/1/items/TEST0003');
    `);
    db.close();
    const checked = await checkZotero(folder);
    if (!checked.ok) throw new Error(checked.problem.message);
    const first = { groupId: null, key: 'TEST0001' };
    const other = { groupId: null, key: 'TEST0003' };
    const format = vi.spyOn(bibtex, 'toBibtex').mockReturnValue('Invented entry');
    try {
      const notes = await preparePaperNotes(checked.value, [{ groupId: 42, key: 'TEST0002' }], 'one', null);
      expect(notes.imported).toMatchObject({ tags: ['botany', 'question'], related: [{ ref: other }], bibtex: 'Invented entry' });
      expect(format).toHaveBeenCalledWith({
        type: 'journalArticle', citekey: 'moss2025',
        fields: { title: 'IMAGINARY MOSS', date: '2025-00-00', DOI: '10.1234/one', citationKey: 'moss2025' },
        creators: [{ first: 'Aster', last: 'Example', role: 'author' }, { first: '', last: 'Fictional Press', role: 'editor' }],
      });
      const reverse = await preparePaperNotes(checked.value, [other], 'other', null);
      expect(reverse.imported.related).toEqual([{ ref: first, title: 'Imaginary moss', authors: ['Aster Example'], year: 2025 }]);
      expect(format.mock.lastCall?.[0]).toMatchObject({ citekey: null, fields: { DOI: '10.1234/two' } });
      expect(listZoteroPapers(checked.value, { groupId: 42, key: 'COLL0003' })[0]?.zoteroTags).toEqual(['botany', 'question']);
    } finally { format.mockRestore(); }
  });

  it('imports images, links and tags from merged copies, keeping an earlier picture when missing', async () => {
    makeZoteroDatabase(folder).close();
    const result = await checkZotero(folder);
    if (!result.ok) throw new Error(result.problem.message);
    const cache = join(folder, 'cache', 'library');
    await mkdir(cache, { recursive: true });
    const image = Buffer.from('invented image bytes');
    await writeFile(join(cache, 'ANNO0002.png'), image);
    const ref = [{ groupId: 42, key: 'TEST0002' }];
    const first = await preparePaperNotes(result.value, ref, 'paper-test', null);
    const name = '0-ANNO0002-' + createHash('sha256').update(image).digest('hex').slice(0, 8) + '.png';
    expect(first.pictures).toEqual([{ name, bytes: image }]);
    expect(first.missingPictures).toHaveLength(1);
    expect(first.added).toBe(3);
    const state = join(folder, 'state');
    const oldState = process.env.NOTEBOOK_STATE;
    process.env.NOTEBOOK_STATE = state;
    try {
      const ctx = { root: folder, deskId: 'invented-desk' };
      const written = await withLock(ctx.deskId, () => writePreparedPaperNotes(ctx, 'Highlights/paper.json', first, null));
      expect(written.ok).toBe(true);
      expect(await readFile(join(folder, 'Highlights', 'pictures', name))).toEqual(image);
      expect(JSON.parse(await readFile(join(folder, 'Highlights', 'paper.json'), 'utf8'))).toEqual(first.imported);
      expect(await withLock(ctx.deskId, () => writePreparedPaperNotes(ctx, 'Highlights/paper.json', first, null)))
        .toMatchObject({ ok: false, problem: { code: 'changed' } });
    } finally {
      if (oldState === undefined) delete process.env.NOTEBOOK_STATE;
      else process.env.NOTEBOOK_STATE = oldState;
    }
    expect(first.imported.tags).toEqual(['botany']);
    expect(first.imported.annotations.map((annotation) => annotation.type)).toEqual(['ink', 'highlight', 'image']);
    expect(first.imported.annotations[1]).toMatchObject({
      color: 'yellow', tags: ['question'], pageLabel: 'iv',
      link: 'zotero://open-pdf/library/items/FILE0001?page=3&annotation=ANNO0001',
    });
    await rm(join(cache, 'ANNO0002.png'));
    const second = await preparePaperNotes(result.value, ref, 'paper-test', first.imported);
    expect(second.imported.annotations[2]?.picture).toBe(name);
    expect(second.missingPictures).toHaveLength(2);
    expect(second).toMatchObject({ added: 0, changed: 0, removed: 0 });
  });

  it('keeps an imported picture visible through updates, without a double', async () => {
    makeZoteroDatabase(folder).close();
    const result = await checkZotero(folder);
    if (!result.ok) throw new Error(result.problem.message);
    const name = `${'a'.repeat(64)}-image-4-x30-y41.png`;
    const previous: ImportedNote = { paperId: 'paper-test', importedAt: '2026-01-01T00:00:00.000Z', tags: [], annotations: [{
      key: '0INVENTD', attachment: { groupId: null, key: 'FILE0001' }, type: 'image', color: 'yellow', colorHex: '#ffd400', text: '', comment: '',
      pageLabel: '4', sortIndex: '00000000', link: '', picture: name, tags: [],
    }] };
    const ref = [{ groupId: 42, key: 'TEST0002' }];
    const first = await preparePaperNotes(result.value, ref, 'paper-test', previous);
    expect(first.imported.annotations.filter((a) => a.picture).map((a) => [a.key, a.picture])).toEqual([['ANNO0002', name]]);
    expect(first).toMatchObject({ added: 2, changed: 1, removed: 0 });
    const second = await preparePaperNotes(result.value, ref, 'paper-test', first.imported);
    expect(second.imported.annotations).toEqual(first.imported.annotations);
  });

  it('refuses a missing database, missing columns and corrupt bytes', async () => {
    expect(await checkZotero(folder)).toMatchObject({ ok: false, problem: { code: 'zoteroMissing' } });
    const db = makeZoteroDatabase(folder);
    db.exec('ALTER TABLE itemAnnotations DROP COLUMN position');
    db.close();
    expect(await checkZotero(folder)).toMatchObject({ ok: false, problem: { code: 'zoteroUnreadable' } });
    await writeFile(join(folder, 'zotero.sqlite'), 'not sqlite');
    expect(await checkZotero(folder)).toMatchObject({ ok: false, problem: { code: 'zoteroUnreadable' } });
  });
});

it('maps Zotero colors and rejects unsafe links', () => {
  expect(['#ffd400','#f19837','#aaaaaa','#ff6666','#5fb236','#2ea8e5','#a28ae5','#e56eee','#ffd401'].map(highlightColor))
    .toEqual(['yellow','orange','gray','red','green','blue','purple','magenta','yellow']);
  expect(() => annotationLink({ groupId: null, key: '../bad' }, 'ANNO0001', 1)).toThrow();
  expect(() => annotationLink({ groupId: null, key: 'FILE0001\n' }, 'ANNO0001', 1)).toThrow();
});
