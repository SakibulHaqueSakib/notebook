import { openAsBlob } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { hashBytes, validateRelative } from '../files';
import { ignoredPath, matchesPdf } from '../../core/syncPlan';
import { besideName, checkFileFolder, conflictPath, type Beside, type Remote, type RemoteFile } from './folder';

const folderMime = 'application/vnd.google-apps.folder';
const fields = 'id,name,mimeType,headRevisionId,modifiedTime,md5Checksum,size,trashed,parents,createdTime';
type Item = { id: string; name: string; mimeType: string; headRevisionId?: string; modifiedTime?: string; md5Checksum?: string; size?: string; trashed?: boolean; parents?: string[]; createdTime?: string };
const quote = (s: string) => "'" + s.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
const json = (body: unknown): RequestInit => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

class DriveError extends Error {
  constructor(readonly status: number) { super('Google Drive request failed (' + status + ').'); }
}

export class GoogleDriveApi {
  constructor(private readonly token: () => Promise<string>, private readonly origin = 'https://www.googleapis.com') {}
  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + await this.token());
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      const url = new URL(path, this.origin);
      if (url.origin !== new URL(this.origin).origin) throw new Error('Invalid Google Drive upload link.');
      try { response = await fetch(url, { signal: AbortSignal.timeout(120_000), ...init, headers }); }
      catch { throw Object.assign(new Error('Google Drive is offline.'), { code: 'ENETDOWN' }); }
      if (response.ok) return response;
      const rate = response.status === 429 || response.status === 403 && /rateLimitExceeded|userRateLimitExceeded/.test(await response.text());
      if (rate && attempt < 3) {
        await response.body?.cancel().catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt + Math.random() * 250));
        continue;
      }
      throw new DriveError(response.status);
    }
  }
  async list(query: string): Promise<Item[]> {
    const result = new Map<string, Item>();
    let pageToken = '';
    do {
      const params = new URLSearchParams({ q: 'trashed = false and (' + query + ')', fields: 'nextPageToken,incompleteSearch,files(' + fields + ')', pageSize: '100', spaces: 'drive' });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await (await this.request('/drive/v3/files?' + params.toString())).json() as { files: Item[]; nextPageToken?: string; incompleteSearch?: boolean };
      if (page.incompleteSearch) throw new Error('Google Drive listing is incomplete.');
      for (const item of page.files) result.set(item.id, item);
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return [...result.values()];
  }
  async item(id: string): Promise<Item | null> {
    try { return await (await this.request('/drive/v3/files/' + encodeURIComponent(id) + '?fields=' + fields)).json() as Item; }
    catch (error) { if (error instanceof DriveError && error.status === 404) return null; throw error; }
  }
  async bytes(id: string, signal = AbortSignal.timeout(120_000)): Promise<Buffer> {
    return Buffer.from(await (await this.request('/drive/v3/files/' + encodeURIComponent(id) + '?alt=media', { signal })).arrayBuffer());
  }
  async createFolder(name = 'Notebook', appProperties: Record<string, string> = { notebook: 'desk' }, parents?: string[]): Promise<string> {
    const item = await (await this.request('/drive/v3/files?fields=id', {
      method: 'POST', ...json({ name, mimeType: folderMime, appProperties, parents }),
    })).json() as Item;
    return item.id;
  }
  /** New content for a file that stays the same file. */
  async update(id: string, from: string): Promise<Item> {
    const body = await openAsBlob(from), { size } = await stat(from), signal = AbortSignal.timeout(30 * 60_000);
    const at = '/upload/drive/v3/files/' + encodeURIComponent(id) + '?fields=' + fields + '&uploadType=';
    const headers = { 'Content-Type': 'application/octet-stream' };
    if (size <= 5 * 1024 * 1024) return await (await this.request(at + 'media', { method: 'PATCH', headers, body })).json() as Item;
    const session = await this.request(at + 'resumable', { method: 'PATCH', headers: { 'X-Upload-Content-Type': 'application/octet-stream', 'X-Upload-Content-Length': String(size) } });
    const location = session.headers.get('Location');
    if (!location) throw new Error('Google Drive upload did not start.');
    return await (await this.request(location, { method: 'PUT', headers, body, signal })).json() as Item;
  }
  async folders(): Promise<Item[]> {
    return this.list("mimeType = '" + folderMime + "' and appProperties has { key='notebook' and value='desk' }");
  }
  async upload(parent: string, name: string, bytes: Buffer): Promise<Item> {
    const { ids } = await (await this.request('/drive/v3/files/generateIds?count=1&space=drive')).json() as { ids: string[] };
    const id = ids[0]!;
    const boundary = 'notebook-' + crypto.randomUUID();
    const metadata = { id, name, parents: [parent], mimeType: 'application/octet-stream' };
    if (bytes.length > 5 * 1024 * 1024) {
      const session = await this.request('/upload/drive/v3/files?uploadType=resumable&fields=' + fields, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Upload-Content-Type': 'application/octet-stream', 'X-Upload-Content-Length': String(bytes.length) },
        body: JSON.stringify(metadata),
      });
      const location = session.headers.get('Location');
      if (!location) throw new Error('Google Drive upload did not start.');
      return await (await this.request(location, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length) }, body: new Uint8Array(bytes) })).json() as Item;
    }
    const body = Buffer.concat([
      Buffer.from('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(metadata) +
        '\r\n--' + boundary + '\r\nContent-Type: application/octet-stream\r\n\r\n'),
      bytes, Buffer.from('\r\n--' + boundary + '--\r\n'),
    ]);
    try {
      return await (await this.request('/upload/drive/v3/files?uploadType=multipart&fields=' + fields, {
        method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body: new Uint8Array(body),
      })).json() as Item;
    } catch (error) {
      if (error instanceof DriveError && error.status === 409) {
        const item = await this.item(id);
        if (item) return item;
      }
      throw error;
    }
  }
  async trash(id: string): Promise<void> {
    await this.request('/drive/v3/files/' + encodeURIComponent(id), { method: 'PATCH', ...json({ trashed: true }) });
  }
  async rename(id: string, name: string): Promise<void> {
    await this.request('/drive/v3/files/' + encodeURIComponent(id), { method: 'PATCH', ...json({ name }) });
  }
}

/**
 * Drive permits duplicate names. Every upload creates a fresh file ID; bytes are
 * never updated in place. Logical paths are names inside the marked folder.
 */
export class GoogleDriveRemote implements Remote {
  readonly id: string;
  private known = new Map<string, Item[]>();
  private aliases = new Map<string, Item>();
  constructor(private readonly folder: string, private readonly api: GoogleDriveApi) {
    this.id = 'googledrive:' + folder;
  }
  async identity(): Promise<string> {
    const item = await this.api.item(this.folder);
    if (!item || item.trashed || item.mimeType !== folderMime) throw new Error('Google Drive folder is missing.');
    return this.id;
  }
  /** Found by a mark on the folder, as the desk's own is, and by the desk it belongs to. */
  beside(): Beside {
    const { api, folder: desk } = this;
    const find = async () => (await api.list("mimeType = '" + folderMime + "' and appProperties has { key='notebook' and value='phone' } and appProperties has { key='desk' and value=" + quote(desk) + ' }'))
      .sort((a, b) => a.id.localeCompare(b.id))[0]?.id;
    const files = async (folder: string) => new Map((await api.list(quote(folder) + ' in parents')).sort((a, b) => b.id.localeCompare(a.id)).map(item => [item.name, item]));
    const stampOf = (item: Item) => item.headRevisionId ?? item.modifiedTime ?? '';
    return {
      folder: besideName('Notebook'),
      async stamps() {
        const folder = await find();
        return folder ? new Map([...await files(folder)].map(([name, item]) => [name, stampOf(item)])) : null;
      },
      async fetch(name, to) {
        const folder = await find(), item = folder && (await files(folder)).get(name);
        if (!item) throw new Error('Google Drive file is missing: ' + name);
        await writeFile(to, await api.bytes(item.id, AbortSignal.timeout(30 * 60_000)));
      },
      async store(name, from) {
        const folder = await find() ?? await api.createFolder(besideName('Notebook'), { notebook: 'phone', desk }, (await api.item(desk))?.parents);
        const item = (await files(folder)).get(name) ?? await api.upload(folder, name, Buffer.alloc(0));
        return stampOf(await api.update(item.id, from)) || null;
      },
      /** To Google Drive's own bin. */
      async remove() {
        const folder = await find();
        if (folder) await api.trash(folder);
      },
    };
  }
  private async children(name?: string): Promise<Item[]> {
    await this.identity();
    const query = quote(this.folder) + ' in parents' + (name === undefined ? '' : ' and name = ' + quote(name));
    const listed = (await this.api.list(query))
      .filter((item): item is Item => !!item && !item.trashed && !!item.parents?.includes(this.folder) && (name === undefined || item.name === name));
    // Verify known IDs directly, since a listing can be briefly incomplete.
    const ids = new Set(listed.map(item => item.id));
    const known = name === undefined ? [...this.known.values()].flat() : this.known.get(name) ?? [];
    for (const item of known) {
      if (ids.has(item.id)) continue;
      const current = await this.api.item(item.id);
      if (current && !current.trashed && current.parents?.includes(this.folder) && (name === undefined || current.name === name)) {
        listed.push(current); ids.add(current.id);
      }
    }
    return listed;
  }
  private async data(item: Item): Promise<RemoteFile> {
    if (!item.headRevisionId || item.mimeType.startsWith('application/vnd.google-apps.')) throw new Error('Not a Google Drive file: ' + item.name);
    const bytes = await this.api.bytes(item.id);
    const after = await this.api.item(item.id);
    if (!after || after.trashed || after.headRevisionId !== item.headRevisionId || after.name !== item.name) throw new Error('Google Drive file changed: ' + item.name);
    return { bytes, version: hashBytes(bytes), revision: item.id + ':' + item.headRevisionId };
  }
  private async grouped(): Promise<Map<string, Item[]>> {
    const groups = new Map<string, Item[]>();
    for (const item of await this.children()) {
      if (ignoredPath(item.name)) continue;
      validateRelative(item.name);
      const group = groups.get(item.name) ?? [];
      group.push(item);
      groups.set(item.name, group);
    }
    for (const group of groups.values()) group.sort((a, b) => a.id.localeCompare(b.id));
    this.known = groups;
    return groups;
  }
  private copyName(rel: string, item: Item, file: RemoteFile): string {
    return conflictPath(rel, 'Drive-' + hashBytes(Buffer.from(item.id)).slice(0, 24), file.version, new Date(item.createdTime ?? 0));
  }
  async recover(): Promise<void> {
    this.aliases.clear();
    for (const [rel, group] of await this.grouped()) {
      if (rel === 'desk.json' && group.length > 1) {
        const first = await this.data(group[0]!);
        for (const item of group.slice(1)) {
          const file = await this.data(item);
          if (file.version !== first.version) throw new Error('Google Drive has different desk markers.');
          await this.archive(item, file);
        }
        continue;
      }
      for (const item of group.slice(1)) {
        const file = await this.data(item);
        const name = this.copyName(rel, item, file);
        await this.api.rename(item.id, name);
      }
    }
  }
  async list(): Promise<string[]> {
    const groups = await this.grouped();
    this.aliases.clear();
    const names = [...groups.keys()];
    for (const [rel, group] of groups) {
      if (group.length < 2 || rel === 'desk.json') continue;
      this.aliases.set(rel, group[0]!);
      for (const item of group.slice(1)) {
        const name = this.copyName(rel, item, await this.data(item));
        if (names.includes(name)) throw new Error('Google Drive conflict name is already in use.');
        names.push(name);
        this.aliases.set(name, item);
      }
    }
    for (const name of names) validateRelative(name);
    checkFileFolder(names);
    return names.sort();
  }
  async hints(names: string[]): Promise<Record<string, string>> {
    return Object.fromEntries(names.flatMap(rel => {
      const group = this.known.get(rel);
      const item = group?.length === 1 ? group[0] : undefined;
      return item?.headRevisionId ? [[rel, JSON.stringify([item.id, item.headRevisionId, item.modifiedTime, item.md5Checksum, item.size])]] : [];
    }));
  }
  async read(rel: string): Promise<RemoteFile | null> {
    validateRelative(rel);
    const alias = this.aliases.get(rel);
    if (alias) return this.data(alias);
    const items = await this.children(rel);
    this.known.set(rel, items);
    if (items.length > 1) {
      if (rel === 'desk.json') {
        const files: RemoteFile[] = [];
        for (const item of items) files.push(await this.data(item));
        if (files.every(file => file.version === files[0]!.version)) return files[0]!;
      }
      throw new Error('Google Drive has duplicate files. Sync again.');
    }
    return items[0] ? this.data(items[0]) : null;
  }
  private async archive(item: Item, expected: RemoteFile): Promise<boolean> {
    const name = '.notebook-trash/' + expected.version + '/' + item.id + '/' + item.name;
    await this.api.rename(item.id, name);
    const moved = await this.api.item(item.id);
    if (!moved || moved.name !== name) return false;
    const actual = await this.data(moved);
    if (actual.version !== expected.version) {
      await this.api.rename(item.id, conflictPath(item.name, 'Drive-' + item.id, actual.version));
      return false;
    }
    return true;
  }
  async replace(rel: string, bytes: Buffer, expected: RemoteFile | null): Promise<boolean> {
    validateRelative(rel);
    const group = await this.children(rel);
    if (group.length > 1) return false;
    const old = group[0];
    const current = old ? await this.data(old) : null;
    if (current?.version !== expected?.version || expected?.revision && current?.revision !== expected.revision) return false;
    const item = await this.api.upload(this.folder, rel, bytes);
    this.known.set(rel, [...group, item]);
    if ((await this.data(item)).version !== hashBytes(bytes)) return false;
    if (old && current && !await this.archive(old, current)) return false;
    this.aliases.delete(rel);
    return (await this.read(rel))?.version === hashBytes(bytes);
  }
  async discard(rel: string, expected: RemoteFile): Promise<boolean> {
    if (!matchesPdf(rel, expected.version)) return this.remove(rel, expected);
    const items = await this.children(rel);
    const item = items[0];
    if (items.length !== 1 || !item) return false;
    if (expected.revision) {
      if (!item.headRevisionId || item.id + ':' + item.headRevisionId !== expected.revision) return false;
    } else if ((await this.data(item)).version !== expected.version) return false;
    await this.api.trash(item.id);
    return !(await this.children(rel)).length;
  }
  async remove(rel: string, expected: RemoteFile): Promise<boolean> {
    const items = await this.children(rel);
    if (items.length !== 1) return false;
    const current = await this.data(items[0]!);
    if (current.version !== expected.version || expected.revision && current.revision !== expected.revision) return false;
    if (!await this.archive(items[0]!, current)) return false;
    return !await this.read(rel);
  }
}
