import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir, platform, tmpdir } from 'node:os';
import { isAbsolute, join, posix, resolve, sep, win32 } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { toBibtex, type BibItem } from '../core/bibtex.ts';
import { annotationChanges, annotationIdentity, annotationLink, carryImportedPictures, highlightColor, zoteroKey, zoteroLink } from '../core/highlights.ts';
import { readBytes, replaceFile, type FileContext } from './files.ts';
import type { AnnotationType, ImportedNote, RelatedPaper, Result, Version, ZoteroAnnotation, ZoteroCollection, ZoteroPaper, ZoteroReading, ZoteroRef } from '../shared/types';

export interface ZoteroRecord extends ZoteroPaper {
  tags: string[];
  bib: BibItem;
  related: RelatedPaper[];
  modifiedAt: string;
}

export interface ZoteroSnapshot {
  folder: string;
  checkedAt: string;
  collections: ZoteroCollection[];
  papers: ZoteroRecord[];
  merged: ZoteroRecord[][];
  copiesByKey: Map<string, ZoteroRecord[]>;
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

function profileRoot() {
  return platform() === 'win32' ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Zotero', 'Zotero', 'Profiles')
    : platform() === 'darwin' ? join(homedir(), 'Library', 'Application Support', 'Zotero', 'Profiles')
      : join(homedir(), '.zotero', 'zotero');
}

function isAbsoluteFolder(folder: string, os: NodeJS.Platform = platform()): boolean {
  return os === 'win32' ? /^[a-zA-Z]:[\\/]|^\\\\[^\\]+[\\/][^\\]+/.test(folder) : folder.startsWith('/');
}

/** Whether two Zotero data folder paths name the same place on `os`. */
export function sameFolder(a: string, b: string, os: NodeJS.Platform = platform()): boolean {
  const clean = (p: string) => {
    if (os === 'win32') {
      const norm = win32.normalize(p.replace(/\//g, '\\'));
      return (/^[a-zA-Z]:\\$/.test(norm) ? norm : norm.replace(/\\+$/, '')).toLowerCase();
    }
    const norm = posix.normalize(p);
    const trimmed = norm === '/' ? '/' : norm.replace(/\/+$/, '');
    return os === 'darwin' ? trimmed.normalize('NFC').toLowerCase() : trimmed;
  };
  return clean(a) === clean(b);
}

// Prefer the most recently used profile when several point to the same library.
async function zoteroSettingsFolders(profiles = profileRoot(), os: NodeJS.Platform = platform(), home = homedir()) {
  const found: { folder: string; profile: string; at: number }[] = [];
  for (const name of await readdir(profiles).catch(() => [])) {
    try {
      const file = join(profiles, name, 'prefs.js');
      const prefs = await readFile(file, 'utf8');
      const values = [...prefs.matchAll(/^user_pref\(\s*"extensions\.zotero\.dataDir"\s*,\s*("(?:[^"\\]|\\.)*")\s*\);/gm)];
      const value = values.at(-1)?.[1];
      const uses = [...prefs.matchAll(/^user_pref\(\s*"extensions\.zotero\.useDataDir"\s*,\s*(true|false)\s*\);/gm)];
      const custom = uses.at(-1)?.[1] !== 'false';
      const parsed: unknown = custom && value ? JSON.parse(value) : '';
      const folder = parsed === '' ? join(home, 'Zotero') : parsed;
      if (typeof folder === 'string' && isAbsoluteFolder(folder, os)) {
        found.push({ folder, profile: join(profiles, name), at: (await stat(file)).mtimeMs });
      }
    } catch { /* Skip unreadable profiles. */ }
  }
  return found.sort((a, b) => b.at - a.at);
}
export async function findZotero(): Promise<string | null> {
  for (const folder of [...(await zoteroSettingsFolders()).map(p => p.folder), join(homedir(), 'Zotero')]) {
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
  itemCreators: ['itemID', 'creatorID', 'orderIndex', 'creatorTypeID'],
  creatorTypes: ['creatorTypeID', 'creatorType'],
  itemRelations: ['itemID', 'predicateID', 'object'],
  relationPredicates: ['predicateID', 'predicate'],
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

function readPapers(db: DatabaseSync, identityOnly: boolean) {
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
  const items = rows(`SELECT i.itemID, i.libraryID, i.key, t.typeName FROM items i
    JOIN itemTypes t ON t.itemTypeID=i.itemTypeID
    WHERE t.typeName NOT IN ('attachment','note','annotation')
    AND NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID=i.itemID)
    ORDER BY i.itemID`);
  const records = new Map<number, ZoteroRecord>();
  for (const row of items) {
    if (!libraries.has(Number(row.libraryID))) continue;
    const itemRef = ref(row);
    records.set(Number(row.itemID), {
      ref: itemRef, title: '', authors: [], year: null, venue: '', doi: '', citekey: null,
      paperId: null, status: null, hasNotes: false, newNotes: false, annotationCount: 0,
      link: zoteroLink(itemRef, 'items'), tags: [], modifiedAt: '',
      bib: { type: String(row.typeName), fields: {}, creators: [], citekey: null }, related: [],
    });
  }
  for (const row of rows(`SELECT d.itemID, f.fieldName, v.value FROM itemData d
    JOIN fields f ON f.fieldID=d.fieldID JOIN itemDataValues v ON v.valueID=d.valueID
    ${identityOnly ? "WHERE f.fieldName IN ('title','date','DOI')" : ''}`)) {
    const data = records.get(Number(row.itemID))?.bib.fields;
    if (data) data[String(row.fieldName)] = String(row.value ?? '');
  }
  for (const paper of records.values()) {
    const data = paper.bib.fields;
    paper.title = data.title || '';
    paper.year = Number(data.date?.match(/\b\d{4}\b/)?.[0]) || null;
    paper.venue = data.publicationTitle || data.proceedingsTitle || data.bookTitle || data.websiteTitle || data.university || data.publisher || '';
    paper.doi = data.DOI || '';
    paper.citekey = data.citationKey || data.extra?.match(/^Citation Key:\s*(.+)$/im)?.[1]?.trim() || null;
    paper.bib.citekey = paper.citekey;
  }
  return { records, libraries, ref };
}

function readSnapshot(db: DatabaseSync, folder: string): ZoteroSnapshot {
  validate(db);
  const rows = (sql: string) => db.prepare(sql).all();
  const { records, libraries, ref } = readPapers(db, false);
  for (const row of rows(`SELECT ic.itemID, c.firstName, c.lastName, t.creatorType FROM itemCreators ic
    JOIN creators c ON c.creatorID=ic.creatorID JOIN creatorTypes t ON t.creatorTypeID=ic.creatorTypeID
    ORDER BY ic.itemID, ic.orderIndex`)) {
    const paper = records.get(Number(row.itemID));
    if (!paper) continue;
    const name = [row.firstName, row.lastName].filter(Boolean).join(' ');
    if (name) paper.authors.push(name);
    paper.bib.creators.push({ first: String(row.firstName ?? ''), last: String(row.lastName ?? ''), role: String(row.creatorType) });
  }
  const tags = new Map<number, string[]>();
  for (const row of rows(`SELECT it.itemID, t.name FROM itemTags it JOIN tags t ON t.tagID=it.tagID ORDER BY t.name`)) {
    const id = Number(row.itemID);
    const list = tags.get(id) ?? [];
    list.push(String(row.name));
    tags.set(id, list);
  }
  for (const [id, paper] of records) paper.tags = (tags.get(id) ?? []).sort();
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
    // Editing a citation or a relation also changes the parent item's date.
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
  const copiesByKey = new Map<string, ZoteroRecord[]>();
  for (const group of merged) for (const paper of group) copiesByKey.set(zoteroKey(paper.ref), group);
  // Resolve only item URIs in this copy. A personal library may still have a local user id.
  const itemUri = /^https?:\/\/zotero\.org\/(?:users\/(?:\d+|local\/[^/]+)|groups\/([1-9]\d*))\/items\/([A-Z0-9]{8})$/;
  for (const row of rows(`SELECT r.itemID, r.object FROM itemRelations r
    JOIN relationPredicates p ON p.predicateID=r.predicateID WHERE p.predicate='dc:relation'`)) {
    const source = records.get(Number(row.itemID));
    const match = itemUri.exec(String(row.object));
    if (!source || !match) continue;
    const targetKey = match[1] ? `${match[1]}/${match[2]}` : match[2]!;
    const target = copiesByKey.get(targetKey)?.[0];
    const lead = copiesByKey.get(zoteroKey(source.ref))![0]!;
    if (!target || target === lead) continue;
    source.related.push(relatedPaper(target));
    target.related.push(relatedPaper(lead));
  }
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
  return { pdfs, folder, checkedAt: new Date().toISOString(), collections: [...collectionMap.values()], papers, merged, copiesByKey, members, annotations, corners };
}

/** Read only a stable temporary copy, and release it even when validation fails. */
async function readCopy<T>(folder: string, read: (db: DatabaseSync) => T): Promise<Result<T>> {
  let temp: string | undefined;
  try {
    const file = join(folder, 'zotero.sqlite');
    const wal = file + '-wal';
    if (await fingerprint(file) === null) return { ok: false, problem: { code: 'zoteroMissing', message: 'Zotero database was not found.' } };
    temp = await mkdtemp(join(tmpdir(), 'notebook-zotero-'));
    const copy = join(temp, 'zotero.sqlite');
    const pause = (attempt: number) => new Promise(r => setTimeout(r, 25 * (attempt + 1)));
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await Promise.all([fingerprint(file), fingerprint(wal)]);
      if (before[0] === null) { await pause(attempt); continue; }
      try {
        await copyFile(file, copy);
        if (before[1] !== null) await copyFile(wal, copy + '-wal');
        else await rm(copy + '-wal', { force: true });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'EBUSY') { await pause(attempt); continue; }
        throw error;
      }
      const after = await Promise.all([fingerprint(file), fingerprint(wal)]);
      if (before.some((stamp, i) => stamp !== after[i])) { await pause(attempt); continue; }
      const db = new DatabaseSync(copy, { readOnly: true });
      try {
        return { ok: true, value: read(db) };
      } catch (error) {
        const now = await Promise.all([fingerprint(file), fingerprint(wal)]);
        if (before.some((stamp, i) => stamp !== now[i])) { await pause(attempt); continue; }
        throw error;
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

export function checkZotero(folder: string): Promise<Result<ZoteroSnapshot>> {
  return readCopy(folder, db => readSnapshot(db, folder));
}

/** A tab may be unloaded, or a PDF may have its own window. Ignore all other data. */
export function sessionAttachments(session: unknown): Set<number> {
  const ids = new Set<number>();
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const add = (data: unknown) => {
    if (!object(data)) return;
    const id = data.itemID;
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) ids.add(id);
  };
  if (object(session) && Array.isArray(session.windows)) {
    for (const win of session.windows) {
      if (!object(win)) continue;
      if (win.type === 'reader') { add(win); add(win.data); }
      if (win.type === 'pane' && Array.isArray(win.tabs)) {
        for (const tab of win.tabs) if (object(tab)) add(tab.data);
      }
    }
  }
  return ids;
}

async function readBoundedText(file: string, limit: number): Promise<string | null> {
  const fh = await open(file, 'r');
  try {
    const info = await fh.stat();
    if (!info.isFile() || info.size > limit) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    const chunk = Buffer.allocUnsafe(Math.min(Math.max(info.size, 4096), 65536));
    for (;;) {
      const { bytesRead } = await fh.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > limit) return null;
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, total).toString('utf8').replace(/^\uFEFF/, '');
  } finally {
    await fh.close();
  }
}

async function openAttachments(folder: string, profiles: string, os: NodeJS.Platform = platform()) {
  const realTarget = await realpath(folder).catch(() => null);
  const candidates: { file: string; sessionAt: number; prefsAt: number }[] = [];
  for (const entry of await zoteroSettingsFolders(profiles, os)) {
    const match = sameFolder(entry.folder, folder, os) || (realTarget !== null && await realpath(entry.folder).catch(() => null) === realTarget);
    if (!match) continue;
    const file = join(entry.profile, 'session.json');
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    candidates.push({ file, sessionAt: info.mtimeMs, prefsAt: entry.at });
  }
  candidates.sort((a, b) => b.sessionAt - a.sessionAt || b.prefsAt - a.prefsAt);
  const best = candidates[0];
  if (!best) return new Set<number>();
  try {
    const raw = await readBoundedText(best.file, 8 * 1024 * 1024);
    return raw === null ? new Set<number>() : sessionAttachments(JSON.parse(raw));
  } catch { /* A missing or unfinished session has no known tabs. */ }
  return new Set<number>();
}

async function pingZotero() {
  try {
    const response = await fetch('http://127.0.0.1:23119/connector/ping', {
      redirect: 'error', signal: AbortSignal.timeout(500),
    });
    await response.body?.cancel();
    return response.ok;
  } catch { return false; }
}

export async function getZoteroReading(folder: string, profiles = profileRoot()): Promise<Result<ZoteroReading>> {
  const [tabs, running] = await Promise.all([openAttachments(folder, profiles), pingZotero()]);
  return readCopy(folder, db => {
    const columns = new Set(db.prepare("SELECT name FROM pragma_table_info('itemAttachments')").all().map(r => r.name));
    if (!columns.has('itemID') || !columns.has('parentItemID')) throw new Error('Unsupported Zotero database.');
    const recorded = columns.has('lastRead');
    if (!columns.has('contentType')) return { running, recorded, opened: [], open: [] };
    const { records } = readPapers(db, true);
    const parents = new Map<ZoteroRecord, ZoteroRef>();
    const groupsByLead = new Map<ZoteroRef, ZoteroRef[]>();
    for (const group of mergeZoteroPapers([...records.values()])) {
      const lead = group[0]!.ref;
      if (group.length > 1) groupsByLead.set(lead, group.map(p => p.ref));
      for (const paper of group) parents.set(paper, lead);
    }
    const openSet = new Set<ZoteroRef>();
    const newest = new Map<ZoteroRef, number>();
    const pdfs = db.prepare(`SELECT a.itemID, a.parentItemID, ${recorded ? 'a.lastRead' : 'NULL'} AS at
      FROM itemAttachments a WHERE a.contentType='application/pdf'
      AND NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID=a.itemID)`);
    for (const row of pdfs.iterate()) {
      const paper = records.get(Number(row.parentItemID));
      if (!paper) continue;
      const ref = parents.get(paper)!;
      if (tabs.has(Number(row.itemID))) openSet.add(ref);
      const at = row.at;
      if (typeof at === 'number' && Number.isSafeInteger(at) && at > (newest.get(ref) ?? 0) && at <= 253402300799) newest.set(ref, at);
    }
    const opened = [...newest].sort((a, b) => b[1] - a[1]).map(([ref, seconds]) => ({
      ref, at: new Date(seconds * 1000).toISOString(),
    }));
    const openList = [...openSet];
    const copies = [...groupsByLead.entries()]
      .filter(([lead]) => newest.has(lead) || openSet.has(lead))
      .map(([, refs]) => refs);
    return { running, recorded, opened, open: openList, ...(copies.length ? { copies } : {}) };
  });
}

export function listZoteroCollections(snapshot: ZoteroSnapshot): ZoteroCollection[] {
  return snapshot.collections;
}

function relatedPaper({ ref, title, authors, year }: ZoteroRecord): RelatedPaper {
  return { ref, title, authors, year };
}

export function paperTags(copies: ZoteroRecord[]) {
  return copies.length === 1 ? copies[0]!.tags : [...new Set(copies.flatMap(p => p.tags))].sort();
}

export function paperDetails(copies: ZoteroRecord[]) {
  const own = new Set(copies.map(p => zoteroKey(p.ref)));
  const related = new Map<string, RelatedPaper>();
  for (const copy of copies) for (const paper of copy.related) {
    const key = zoteroKey(paper.ref);
    if (!own.has(key)) related.set(key, paper);
  }
  const chosen = copies.find(p => p.citekey) ?? copies[0]!;
  return { tags: paperTags(copies), related: [...related.values()], bibtex: toBibtex(chosen.bib) };
}

export function listZoteroPapers(snapshot: ZoteroSnapshot, collection: ZoteroRef | null): ZoteroPaper[] {
  const members = collection && new Set(snapshot.members[zoteroKey(collection)] ?? []);
  return snapshot.merged.flatMap((group) => {
    const paper = members ? group.find((copy) => members.has(zoteroKey(copy.ref))) : group[0];
    if (!paper) return [];
    const { ref, title, authors, year, venue, doi, citekey, paperId, status, hasNotes, newNotes, link } = paper;
    return [{ ref, title, authors, year, venue, doi, citekey, paperId, status, hasNotes, newNotes, link,
      zoteroTags: paperTags(group), readingRef: group[0]!.ref, annotationCount: group.reduce((sum, copy) => sum + copy.annotationCount, 0) }];
  });
}

/** Prepare an import for Desk. Desk writes pictures first and JSON last through files.ts. */
export async function preparePaperNotes(snapshot: ZoteroSnapshot, refs: ZoteroRef[], paperId: string, previous: ImportedNote | null) {
  if (previous && previous.paperId !== paperId) throw new Error('Highlights belong to another paper.');
  const groups = new Set(refs.map(ref => snapshot.copiesByKey.get(zoteroKey(ref))));
  const copies = [...groups].flatMap(group => group ?? []);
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
  const imported: ImportedNote = { paperId, importedAt: snapshot.checkedAt, ...paperDetails(copies), annotations };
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
