import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { homedir, platform, tmpdir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { annotationChanges, annotationIdentity, annotationLink, carryImportedPictures, highlightColor, zoteroKey, zoteroLink } from '../core/highlights.ts';
import { readBytes, replaceFile, type FileContext } from './files.ts';
import type { AnnotationType, ImportedNote, Result, Version, ZoteroAnnotation, ZoteroCollection, ZoteroPaper, ZoteroRef } from '../shared/types';

export interface ZoteroRecord extends ZoteroPaper {
  tags: string[];
  modifiedAt: string;
}

export interface ZoteroSnapshot {
  folder: string;
  checkedAt: string;
  collections: ZoteroCollection[];
  papers: ZoteroRecord[];
  merged: ZoteroRecord[][];
  members: Record<string, string[]>;
  annotations: Record<string, ZoteroAnnotation[]>;
  /** Lower left corner of each picture annotation, by annotation identity. */
  corners: Record<string, [number, number]>;
  pdfs?: Record<string, { attachment: ZoteroRef; path: string }[]>;
}

export async function paperPdfs(snapshot: ZoteroSnapshot, keys: ZoteroRef[], linkedBase?: string | null) {
  return keys.flatMap(key => (snapshot.pdfs?.[zoteroKey(key)] ?? []).map(pdf => ({
    ...pdf, annotations: (snapshot.annotations[zoteroKey(key)] ?? []).filter(a => zoteroKey(a.attachment) === zoteroKey(pdf.attachment)).length
  }))).sort((a, b) => b.annotations - a.annotations).map(pdf => {
    const prefix = pdf.path.startsWith('storage:') ? join(snapshot.folder, 'storage', pdf.attachment.key) : pdf.path.startsWith('attachments:') ? linkedBase : null;
    if (prefix) {
      const path = resolve(prefix, pdf.path.slice(pdf.path.indexOf(':') + 1));
      return { ...pdf, path: path.startsWith(resolve(prefix) + sep) ? path : '' };
    }
    return { ...pdf, path: isAbsolute(pdf.path) ? pdf.path : '' };
  });
}

/** The data folders set in Zotero's own settings, the profile used last first. */
async function zoteroSettingsFolders(): Promise<string[]> {
  const profiles = platform() === 'win32' ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Zotero', 'Zotero', 'Profiles')
    : platform() === 'darwin' ? join(homedir(), 'Library', 'Application Support', 'Zotero', 'Profiles')
      : join(homedir(), '.zotero', 'zotero');
  const found: { folder: string; at: number }[] = [];
  for (const name of await readdir(profiles).catch(() => [])) {
    try {
      const file = join(profiles, name, 'prefs.js');
      const value = /^user_pref\("extensions\.zotero\.dataDir", ("(?:[^"\\]|\\.)*")\);/m.exec(await readFile(file, 'utf8'))?.[1];
      const folder: unknown = value && JSON.parse(value);
      if (typeof folder === 'string' && isAbsolute(folder)) found.push({ folder, at: (await stat(file)).mtimeMs });
    } catch { /* Not a profile, or one without a folder of its own. */ }
  }
  return found.sort((a, b) => b.at - a.at).map(({ folder }) => folder);
}
export async function findZotero(): Promise<string | null> {
  for (const folder of [...await zoteroSettingsFolders(), join(homedir(), 'Zotero')]) {
    if (await stat(join(folder, 'zotero.sqlite')).then(info => info.isFile(), () => false)) return folder;
  }
  return null;
}

async function fingerprint(path: string): Promise<string | null> {
  try {
    const info = await stat(path, { bigint: true });
    if (!info.isFile()) throw new Error('Zotero database is not a file.');
    return `${info.size}:${info.mtimeNs}:${info.ino}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

const annotationTypes: Record<number, AnnotationType> = {
  1: 'highlight', 2: 'note', 3: 'image', 4: 'ink', 5: 'underline', 6: 'text',
};

const schema: Record<string, string[]> = {
  items: ['itemID', 'itemTypeID', 'libraryID', 'key', 'dateModified'],
  itemTypes: ['itemTypeID', 'typeName'],
  deletedItems: ['itemID'],
  libraries: ['libraryID', 'type'],
  groups: ['libraryID', 'groupID', 'name'],
  itemData: ['itemID', 'fieldID', 'valueID'],
  itemDataValues: ['valueID', 'value'],
  fields: ['fieldID', 'fieldName'],
  itemCreators: ['itemID', 'creatorID', 'orderIndex'],
  creators: ['creatorID', 'firstName', 'lastName'],
  itemTags: ['itemID', 'tagID'],
  tags: ['tagID', 'name'],
  collections: ['collectionID', 'collectionName', 'parentCollectionID', 'libraryID', 'key'],
  collectionItems: ['collectionID', 'itemID'],
  deletedCollections: ['collectionID'],
  itemAttachments: ['itemID', 'parentItemID'],
  itemAnnotations: ['itemID', 'parentItemID', 'type', 'text', 'comment', 'color', 'pageLabel', 'sortIndex', 'position'],
};

function validate(db: DatabaseSync) {
  const check = db.prepare('PRAGMA quick_check').all();
  if (check.length !== 1 || check[0]?.quick_check !== 'ok') throw new Error('Invalid Zotero database.');
  for (const [table, columns] of Object.entries(schema)) {
    const actual = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((row) => row.name));
    if (columns.some((column) => !actual.has(column))) throw new Error('Unsupported Zotero database.');
  }
}

function mergeTitle(paper: ZoteroPaper): string {
  const title = paper.title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return title && paper.year !== null ? `${title}:${paper.year}` : '';
}

function mergeDoi(paper: ZoteroPaper): string {
  return paper.doi.trim().toLowerCase().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/, '');
}

/** DOI first, then title/year. A DOI-less copy cannot bridge two different DOIs. */
export function mergeZoteroPapers(papers: ZoteroRecord[]): ZoteroRecord[][] {
  const groups: ZoteroRecord[][] = [];
  const dois = new Map<string, ZoteroRecord[]>();
  const titles = new Map<string, ZoteroRecord[]>();
  for (const paper of [...papers].sort((a, b) => Number(Boolean(mergeDoi(b))) - Number(Boolean(mergeDoi(a))))) {
    const doi = mergeDoi(paper);
    const title = mergeTitle(paper);
    let group = doi ? dois.get(doi) : undefined;
    if (!doi && title) group = titles.get(title);
    if (!group) {
      group = [];
      groups.push(group);
    }
    group.push(paper);
    if (doi) dois.set(doi, group);
    if (title && !titles.has(title)) titles.set(title, group);
  }
  return groups;
}

function readSnapshot(db: DatabaseSync, folder: string): ZoteroSnapshot {
  validate(db);
  const rows = (sql: string) => db.prepare(sql).all();
  const libraries = new Map(rows(`SELECT l.libraryID, l.type, g.groupID, g.name
    FROM libraries l LEFT JOIN groups g ON g.libraryID=l.libraryID
    WHERE l.type='user' OR (l.type='group' AND g.groupID IS NOT NULL)`)
    .map((row) => [Number(row.libraryID), { groupId: row.groupID == null ? null : Number(row.groupID), name: String(row.name ?? 'My Library') }]));
  const ref = (row: Record<string, unknown>): ZoteroRef => {
    const library = libraries.get(Number(row.libraryID));
    if (!library) throw new Error('Unknown Zotero library.');
    const result = { groupId: library.groupId, key: String(row.key) };
    zoteroKey(result);
    return result;
  };
  const items = rows(`SELECT i.itemID, i.libraryID, i.key, i.dateModified FROM items i
    JOIN itemTypes t ON t.itemTypeID=i.itemTypeID
    WHERE t.typeName NOT IN ('attachment','note','annotation')
    AND NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID=i.itemID)
    ORDER BY i.itemID`);
  const records = new Map<number, ZoteroRecord>();
  const fields = new Map<number, Record<string, string>>();
  for (const row of items) {
    if (!libraries.has(Number(row.libraryID))) continue;
    const itemRef = ref(row);
    records.set(Number(row.itemID), {
      ref: itemRef, title: '', authors: [], year: null, venue: '', doi: '', citekey: null,
      paperId: null, status: null, hasNotes: false, newNotes: false, annotationCount: 0,
      link: zoteroLink(itemRef, 'items'), tags: [], modifiedAt: String(row.dateModified),
    });
    fields.set(Number(row.itemID), {});
  }
  for (const row of rows(`SELECT d.itemID, f.fieldName, v.value FROM itemData d
    JOIN fields f ON f.fieldID=d.fieldID JOIN itemDataValues v ON v.valueID=d.valueID`)) {
    const data = fields.get(Number(row.itemID));
    if (data) data[String(row.fieldName)] = String(row.value ?? '');
  }
  for (const [id, paper] of records) {
    const data = fields.get(id)!;
    paper.title = data.title || '';
    paper.year = Number(data.date?.match(/\b\d{4}\b/)?.[0]) || null;
    paper.venue = data.publicationTitle || data.proceedingsTitle || data.bookTitle || data.websiteTitle || data.university || data.publisher || '';
    paper.doi = data.DOI || '';
    paper.citekey = data.citationKey || data.extra?.match(/^Citation Key:\s*(.+)$/im)?.[1]?.trim() || null;
  }
  for (const row of rows(`SELECT ic.itemID, c.firstName, c.lastName FROM itemCreators ic
    JOIN creators c ON c.creatorID=ic.creatorID ORDER BY ic.itemID, ic.orderIndex`)) {
    const name = [row.firstName, row.lastName].filter(Boolean).join(' ');
    if (name) records.get(Number(row.itemID))?.authors.push(name);
  }
  const tags = new Map<number, string[]>();
  for (const row of rows(`SELECT it.itemID, t.name FROM itemTags it JOIN tags t ON t.tagID=it.tagID ORDER BY t.name`)) {
    const id = Number(row.itemID);
    const list = tags.get(id) ?? [];
    list.push(String(row.name));
    tags.set(id, list);
  }
  for (const [id, paper] of records) paper.tags = tags.get(id) ?? [];
  // Zotero writes UTC without saying so; unsaid, it would be read as local time.
  const utc = (time: string) => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(time) ? time.replace(' ', 'T') + 'Z' : time;

  const annotations: Record<string, ZoteroAnnotation[]> = {};
  const corners: ZoteroSnapshot['corners'] = {};
  for (const row of rows(`SELECT a.*, i.key, i.libraryID, i.dateModified, attachment.key AS attachmentKey,
      attachment.libraryID AS attachmentLibrary, ia.parentItemID AS paperID
    FROM itemAnnotations a JOIN items i ON i.itemID=a.itemID
    JOIN itemAttachments ia ON ia.itemID=a.parentItemID JOIN items attachment ON attachment.itemID=ia.itemID
    WHERE NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID IN (i.itemID, attachment.itemID))
    ORDER BY a.sortIndex, i.itemID`)) {
    const paper = records.get(Number(row.paperID));
    const type = annotationTypes[Number(row.type)];
    if (!paper || !type) continue;
    const annotationRef = ref(row);
    const attachment = ref({ key: row.attachmentKey, libraryID: row.attachmentLibrary });
    const position = JSON.parse(String(row.position)) as { pageIndex?: number; rects?: number[][] };
    const page = Number.isSafeInteger(position.pageIndex) && position.pageIndex! >= 0 ? position.pageIndex! + 1 : 1;
    const key = zoteroKey(paper.ref);
    const colorHex = String(row.color ?? '#ffd400');
    (annotations[key] ??= []).push({
      key: annotationRef.key, attachment, type, color: highlightColor(colorHex), colorHex,
      text: String(row.text ?? ''), comment: String(row.comment ?? ''), pageLabel: String(row.pageLabel ?? ''),
      sortIndex: String(row.sortIndex ?? ''), page, link: annotationLink(attachment, annotationRef.key, page),
      picture: null, tags: tags.get(Number(row.itemID)) ?? [],
    });
    paper.annotationCount++;
    const corner = position.rects?.[0];
    if (corner) corners[annotationIdentity(annotations[key].at(-1)!)] = [corner[0]!, corner[1]!];
    if (String(row.dateModified) > paper.modifiedAt) paper.modifiedAt = String(row.dateModified);
  }

  const collectionRows = rows(`SELECT c.collectionID, c.collectionName, c.libraryID, c.key, parent.key AS parentKey
    FROM collections c LEFT JOIN collections parent ON parent.collectionID=c.parentCollectionID
    WHERE NOT EXISTS (SELECT 1 FROM deletedCollections d WHERE d.collectionID=c.collectionID)
    ORDER BY c.collectionName`);
  const collectionMap = new Map<number, ZoteroCollection>();
  for (const row of collectionRows) {
    const library = libraries.get(Number(row.libraryID));
    if (!library) continue;
    const collectionRef = ref(row);
    collectionMap.set(Number(row.collectionID), {
      ref: collectionRef, parentKey: row.parentKey == null ? null : String(row.parentKey),
      name: String(row.collectionName), libraryName: library.name, count: 0,
      link: zoteroLink(collectionRef, 'collections'),
    });
  }
  const papers = [...records.values()];
  for (const paper of papers) paper.modifiedAt = utc(paper.modifiedAt);
  const merged = mergeZoteroPapers(papers);
  const copyGroup = new Map(merged.flatMap((group, index) => group.map((paper) => [zoteroKey(paper.ref), index] as const)));
  const members: Record<string, string[]> = {};
  for (const row of rows('SELECT collectionID, itemID FROM collectionItems')) {
    const collection = collectionMap.get(Number(row.collectionID));
    const paper = records.get(Number(row.itemID));
    if (collection && paper) (members[zoteroKey(collection.ref)] ??= []).push(zoteroKey(paper.ref));
  }
  // A collection also holds what is in the collections below it.
  const byKey = new Map([...collectionMap.values()].map((c) => [zoteroKey(c.ref), c]));
  for (const [key, own] of Object.entries(members).map(([key, own]) => [key, [...own]] as const)) {
    const seen = new Set([key]);
    for (let at = byKey.get(key); at?.parentKey;) {
      const parent = zoteroKey({ groupId: at.ref.groupId, key: at.parentKey });
      at = seen.has(parent) ? undefined : byKey.get(parent);
      if (at) (members[parent] ??= []).push(...own);
      seen.add(parent);
    }
  }
  for (const collection of collectionMap.values()) {
    collection.count = new Set((members[zoteroKey(collection.ref)] ?? []).map((key) => copyGroup.get(key))).size;
  }
  const pdfs: NonNullable<ZoteroSnapshot['pdfs']> = {};
  const attachmentColumns = new Set(rows("SELECT name FROM pragma_table_info('itemAttachments')").map(row => row.name));
  if (attachmentColumns.has('path') && attachmentColumns.has('contentType')) {
    for (const row of rows(`SELECT i.key, i.libraryID, a.parentItemID, a.path FROM itemAttachments a
      JOIN items i ON i.itemID=a.itemID WHERE a.contentType='application/pdf'
      AND NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID=i.itemID) ORDER BY i.itemID`)) {
      const paper = records.get(Number(row.parentItemID));
      if (!paper || !row.path || !libraries.has(Number(row.libraryID))) continue;
      (pdfs[zoteroKey(paper.ref)] ??= []).push({ attachment: ref(row), path: String(row.path) });
    }
  }
  return { pdfs, folder, checkedAt: new Date().toISOString(), collections: [...collectionMap.values()], papers, merged, members, annotations, corners };
}

/** Read only a stable temporary copy, and release it even when validation fails. */
export async function checkZotero(folder: string): Promise<Result<ZoteroSnapshot>> {
  let temp: string | undefined;
  try {
    const file = join(folder, 'zotero.sqlite');
    const wal = file + '-wal';
    if (await fingerprint(file) === null) return { ok: false, problem: { code: 'zoteroMissing', message: 'Zotero database was not found.' } };
    temp = await mkdtemp(join(tmpdir(), 'notebook-zotero-'));
    const copy = join(temp, 'zotero.sqlite');
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await Promise.all([fingerprint(file), fingerprint(wal)]);
      if (before[0] === null) continue;
      try {
        await copyFile(file, copy);
        if (before[1] !== null) await copyFile(wal, copy + '-wal');
        else await rm(copy + '-wal', { force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      const after = await Promise.all([fingerprint(file), fingerprint(wal)]);
      if (before.some((stamp, i) => stamp !== after[i])) continue;
      const db = new DatabaseSync(copy, { readOnly: true });
      try {
        return { ok: true, value: readSnapshot(db, folder) };
      } finally {
        db.close();
      }
    }
    return { ok: false, problem: { code: 'zoteroUnreadable', message: 'Zotero is changing. Try again in a moment.' } };
  } catch {
    return { ok: false, problem: { code: 'zoteroUnreadable', message: 'Could not read the Zotero database.' } };
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}

export function listZoteroCollections(snapshot: ZoteroSnapshot): ZoteroCollection[] {
  return snapshot.collections;
}

export function listZoteroPapers(snapshot: ZoteroSnapshot, collection: ZoteroRef): ZoteroRecord[] {
  const members = new Set(snapshot.members[zoteroKey(collection)] ?? []);
  return snapshot.merged.flatMap((group) => {
    const paper = group.find((copy) => members.has(zoteroKey(copy.ref)));
    return paper ? [{ ...paper, annotationCount: group.reduce((sum, copy) => sum + copy.annotationCount, 0) }] : [];
  });
}

/** Prepare an import for Desk. Desk writes pictures first and JSON last through files.ts. */
export async function preparePaperNotes(snapshot: ZoteroSnapshot, refs: ZoteroRef[], paperId: string, previous: ImportedNote | null) {
  if (previous && previous.paperId !== paperId) throw new Error('Highlights belong to another paper.');
  const keys = new Set(refs.map(zoteroKey));
  const copies = snapshot.merged.filter((group) => group.some((paper) => keys.has(zoteroKey(paper.ref)))).flat();
  if (!copies.length) throw new Error('Paper was not found in Zotero.');
  const pictures: { name: string; bytes: Buffer }[] = [];
  const missingPictures: string[] = [];
  const current: ZoteroAnnotation[] = [];
  for (const paper of copies) {
    for (const source of snapshot.annotations[zoteroKey(paper.ref)] ?? []) {
      const annotation = { ...source };
      if (annotation.type === 'image' || annotation.type === 'ink') {
        const group = annotation.attachment.groupId;
        const cache = group === null ? ['library'] : ['groups', String(group)];
        try {
          const bytes = await readFile(join(snapshot.folder, 'cache', ...cache, annotation.key + '.png'));
          const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 8);
          annotation.picture = `${group ?? 0}-${annotation.key}-${hash}.png`;
          pictures.push({ name: annotation.picture, bytes });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          missingPictures.push(annotationIdentity(annotation));
        }
      }
      current.push(annotation);
    }
  }
  const { annotations, replaced } = carryImportedPictures(previous?.annotations ?? [], current, snapshot.corners);
  annotations.sort((a, b) => a.sortIndex.localeCompare(b.sortIndex));
  const imported: ImportedNote = { paperId, importedAt: snapshot.checkedAt, tags: [...new Set(copies.flatMap((paper) => paper.tags))].sort(), annotations };
  // An imported picture that found its annotation counts as changed, not as removed and added.
  const before = (previous?.annotations ?? []).map((a) => ({ ...a, key: replaced.get(annotationIdentity(a)) ?? a.key }));
  return { imported, pictures, missingPictures, ...annotationChanges(before, annotations) };
}

/** The caller holds the desk lock. Keep every picture before replacing the JSON. */
export async function writePreparedPaperNotes(
  ctx: FileContext,
  path: string,
  prepared: Awaited<ReturnType<typeof preparePaperNotes>>,
  expected: Version | null,
): Promise<Result<Version>> {
  if (!/^Highlights\/[^/]+\.json$/.test(path)) {
    return { ok: false, problem: { code: 'invalid', message: 'Invalid highlights file.' } };
  }
  for (const picture of prepared.pictures) {
    const relative = 'Highlights/pictures/' + picture.name;
    const existing = await readBytes(ctx.root, relative);
    if (existing) {
      if (!existing.bytes.equals(picture.bytes)) {
        return { ok: false, problem: { code: 'exists', message: 'A picture with this name already exists.' } };
      }
      continue;
    }
    const written = await replaceFile(ctx, relative, picture.bytes, null);
    if (!written.ok) return written;
  }
  return replaceFile(ctx, path, Buffer.from(JSON.stringify(prepared.imported, null, 2) + '\n'), expected);
}
