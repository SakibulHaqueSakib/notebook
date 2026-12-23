import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeZoteroDatabase } from '../fixtures/zotero';
import { checkZotero, listZoteroCollections, listZoteroPapers, preparePaperNotes, writePreparedPaperNotes } from '../../src/node/zotero';
import { withLock } from '../../src/node/files';
import { annotationLink, highlightColor } from '../../src/core/highlights';
import type { ImportedNote } from '../../src/shared/types';

let folder: string;
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'td-zotero-test-')); });
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

describe('Zotero', () => {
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
    const oldState = process.env.THESIS_DESK_STATE;
    process.env.THESIS_DESK_STATE = state;
    try {
      const ctx = { root: folder, deskId: 'invented-desk' };
      const written = await withLock(ctx.deskId, () => writePreparedPaperNotes(ctx, 'Highlights/paper.json', first, null));
      expect(written.ok).toBe(true);
      expect(await readFile(join(folder, 'Highlights', 'pictures', name))).toEqual(image);
      expect(JSON.parse(await readFile(join(folder, 'Highlights', 'paper.json'), 'utf8'))).toEqual(first.imported);
      expect(await withLock(ctx.deskId, () => writePreparedPaperNotes(ctx, 'Highlights/paper.json', first, null)))
        .toMatchObject({ ok: false, problem: { code: 'changed' } });
    } finally {
      if (oldState === undefined) delete process.env.THESIS_DESK_STATE;
      else process.env.THESIS_DESK_STATE = oldState;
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
