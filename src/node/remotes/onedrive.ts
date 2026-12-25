import { randomUUID } from 'node:crypto';
import { open, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite, hashBytes, stateDir, validateRelative } from '../files';
import { ignoredPath, matchesPdf } from '../../core/syncPlan';
import { besideName, checkFileFolder } from './folder';
import type { Beside, Remote, RemoteFile } from './folder';

type Item = {
  id: string;
  name: string;
  eTag?: string;
  size?: number;
  folder?: object;
  file?: object;
  deleted?: object;
  parentReference?: { id?: string; path?: string };
  '@microsoft.graph.downloadUrl'?: string;
};
type Page = { value: Item[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string };
type Delta = { link: string; items: Item[] };
const conflict = '?@microsoft.graph.conflictBehavior=fail';
const segment = (name: string) => name.split('/').map(encodeURIComponent).join('/');
/** One small request each: a slow line needs time for a file of pictures. */
const LONG = 30 * 60_000;
const CHUNK = 320 * 1024 * 16;
const json = (value: unknown) => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });

class GraphError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const changed = (error: unknown) => error instanceof GraphError && [409, 412, 404].includes(error.status);

export class OneDriveRemote implements Remote {
  readonly id: string;
  readonly reliableHints = true;
  /** eTag and byte size of each file as last listed or read. */
  private tags = new Map<string, string>();
  private fileSizes = new Map<string, number>();
  /** OneDrive for Business / SharePoint can reject `If-None-Match: *` with 400; `@microsoft.graph.conflictBehavior=fail` still guards creation. */
  private noIfNoneMatch = false;
  constructor(private readonly folder: string, account: string, private readonly token: () => Promise<string>,
    private readonly graph = 'https://graph.microsoft.com/v1.0', private readonly cacheDir = stateDir()) {
    if (folder) validateRelative(folder);
    this.id = 'onedrive:' + account + ':' + folder;
  }
  private path(rel = ''): string {
    if (rel) validateRelative(rel);
    const full = [this.folder, rel].filter(Boolean).join('/');
    return '/me/drive/root' + (full ? ':/' + segment(full) + ':' : '');
  }
  private async request(resource: string, init: RequestInit = {}, upload = false): Promise<Response> {
    const url = new URL(resource.startsWith('/') ? this.graph + resource : resource);
    const graphUrl = new URL(this.graph);
    if (!upload && url.origin !== graphUrl.origin) throw new Error('Invalid OneDrive link.');
    if (upload && url.protocol !== 'https:' && !(graphUrl.protocol === 'http:' && url.hostname === graphUrl.hostname)) throw new Error('Invalid upload link.');
    const headers = new Headers(init.headers);
    if (!upload) headers.set('Authorization', 'Bearer ' + await this.token());
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try { response = await fetch(url, { signal: AbortSignal.timeout(120_000), ...init, headers }); }
      catch { throw Object.assign(new Error('OneDrive is offline.'), { code: 'ENETDOWN' }); }
      if ([429, 503].includes(response.status) && attempt < 3) {
        const retry = response.headers.get('Retry-After');
        const ms = retry ? (Number.isFinite(Number(retry)) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 1000 * 2 ** attempt;
        await response.body?.cancel();
        await new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
        continue;
      }
      if (!response.ok) throw new GraphError(response.status, 'OneDrive request failed (' + response.status + '): ' + decodeURIComponent(url.pathname));
      return response;
    }
  }
  private async item(rel = ''): Promise<Item | null> {
    try { return await (await this.request(this.path(rel).replace(/:$/, ''))).json() as Item; }
    catch (error) { if (error instanceof GraphError && error.status === 404) return null; throw error; }
  }
  async identity(): Promise<string> {
    const root = await this.item();
    if (!root?.folder) throw new Error('OneDrive folder is missing.');
    return this.id + ':' + root.id;
  }
  async folders(): Promise<string[]> {
    const names: string[] = [];
    let link: string | undefined = this.path() + '/children';
    while (link) {
      const page: Page = await (await this.request(link)).json() as Page;
      names.push(...page.value.filter(item => item.folder).map(item => item.name));
      link = page['@odata.nextLink'];
    }
    return names.sort();
  }
  /** Folders in OneDrive that contain a `desk.json`, found via Graph search. */
  async findDesks(): Promise<string[]> {
    const found = new Set<string>();
    let link: string | undefined = "/me/drive/root/search(q='desk.json')?$select=id,name,file,deleted,parentReference";
    try {
      while (link) {
        const page: Page = await (await this.request(link)).json() as Page;
        for (const item of page.value) {
          if (!item.file || item.deleted || item.name !== 'desk.json') continue;
          const match = /\/root:\/(.+)$/.exec(item.parentReference?.path ?? '');
          if (!match) continue;
          const folder = match[1]!.split('/').map(part => {
            try { return decodeURIComponent(part); } catch { return part; }
          }).join('/');
          if (!folder || ignoredPath(folder + '/desk.json')) continue;
          try { validateRelative(folder); found.add(folder); } catch { /* Skip unsafe folder names. */ }
        }
        link = page['@odata.nextLink'];
      }
    } catch (error) {
      if (error instanceof GraphError && (error.status === 404 || error.status === 501)) return [];
      throw error;
    }
    return [...found].sort();
  }
  async list(): Promise<string[]> {
    const root = await this.item();
    if (!root?.folder) throw new Error('OneDrive folder is missing.');
    const cache = join(this.cacheDir, 'onedrive-delta-' + hashBytes(Buffer.from(this.id + root.id)) + '.json');
    let saved: Delta | undefined;
    try { saved = JSON.parse(await readFile(cache, 'utf8')) as Delta; } catch { /* Start a new listing. */ }
    const items = new Map(saved?.items.map(item => [item.id, item]));
    const initial = '/me/drive/root/delta?$select=id,name,eTag,size,folder,file,deleted,parentReference';
    let link = saved?.link ?? initial;
    for (;;) {
      let page: Page;
      try { page = await (await this.request(link)).json() as Page; }
      catch (error) {
        if (error instanceof GraphError && error.status === 410 && saved) {
          saved = undefined; items.clear(); link = initial; continue;
        }
        throw error;
      }
      for (const item of page.value) items.set(item.id, item);
      if (page['@odata.nextLink']) { link = page['@odata.nextLink']; continue; }
      if (!page['@odata.deltaLink']) throw new Error('Incomplete OneDrive listing.');
      link = page['@odata.deltaLink'];
      break;
    }
    const names: string[] = [];
    this.tags.clear();
    this.fileSizes.clear();
    for (const item of items.values()) {
      if (!item.file || item.deleted) continue;
      const parts = [item.name];
      let parent = item.parentReference?.id;
      const seen = new Set([item.id]);
      while (parent && parent !== root.id) {
        if (seen.has(parent)) throw new Error('Invalid OneDrive folder tree.');
        seen.add(parent);
        const entry = items.get(parent);
        if (!entry || entry.deleted) break;
        parts.unshift(entry.name);
        parent = entry.parentReference?.id;
      }
      if (parent !== root.id) continue;
      const rel = parts.join('/');
      if (ignoredPath(rel)) continue;
      names.push(rel);
      if (item.eTag) this.tags.set(rel, item.eTag);
      if (typeof item.size === 'number') this.fileSizes.set(rel, item.size);
    }
    for (const name of names) validateRelative(name);
    checkFileFolder(names);
    await atomicWrite(cache, Buffer.from(JSON.stringify({ link, items: [...items.values()] })));
    return names.sort();
  }
  /** An eTag changes with every change, so automatic runs need not download what kept its own. */
  async hints(names: string[]): Promise<Record<string, string>> {
    return Object.fromEntries(names.flatMap(rel => this.tags.has(rel) ? [[rel, this.tags.get(rel)!]] : []));
  }
  async sizes(names: string[]): Promise<Record<string, number>> {
    return Object.fromEntries(names.flatMap(rel => this.fileSizes.has(rel) ? [[rel, this.fileSizes.get(rel)!]] : []));
  }
  async read(rel: string): Promise<RemoteFile | null> {
    const item = await this.item(rel);
    if (!item) return null;
    if (!item.file || !item.eTag) throw new Error('Not a OneDrive file: ' + rel);
    const downloadUrl = item['@microsoft.graph.downloadUrl'];
    const response = downloadUrl
      ? await this.request(downloadUrl, {}, true)
      : await this.request('/me/drive/items/' + encodeURIComponent(item.id) + '/content');
    const bytes = Buffer.from(await response.arrayBuffer());
    const after = await this.item(rel);
    if (after?.id !== item.id || after.eTag !== item.eTag) throw new Error('OneDrive file changed: ' + rel);
    this.tags.set(rel, item.eTag);
    return { bytes, version: hashBytes(bytes), revision: item.eTag };
  }
  private async ensureFolder(rel: string): Promise<Item> {
    const existing = await this.item(rel);
    if (existing?.folder) return existing;
    if (existing || !rel) throw new Error('Invalid OneDrive folder: ' + rel);
    const parts = rel.split('/');
    const name = parts.pop()!;
    const parent = await this.ensureFolder(parts.join('/'));
    try {
      return await (await this.request('/me/drive/items/' + encodeURIComponent(parent.id) + '/children', {
        method: 'POST', ...json({ name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }),
      })).json() as Item;
    } catch (error) {
      if (changed(error)) {
        const item = await this.item(rel);
        if (item?.folder) return item;
      }
      throw error;
    }
  }
  private async createRequest(resource: string, init: RequestInit): Promise<Response> {
    if (this.noIfNoneMatch) return this.request(resource, init);
    const headers = new Headers(init.headers);
    headers.set('If-None-Match', '*');
    try {
      return await this.request(resource, { ...init, headers });
    } catch (error) {
      if (error instanceof GraphError && error.status === 400) {
        this.noIfNoneMatch = true;
        return this.request(resource, init);
      }
      throw error;
    }
  }
  private async upload(rel: string, bytes: Buffer): Promise<void> {
    await this.ensureFolder(rel.split('/').slice(0, -1).join('/'));
    if (bytes.length <= 4 * 1024 * 1024) {
      await this.createRequest(this.path(rel) + '/content' + conflict, {
        method: 'PUT', body: new Uint8Array(bytes),
      });
      return;
    }
    const session = await (await this.createRequest(this.path(rel) + '/createUploadSession', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'fail' } }),
    })).json() as { uploadUrl: string };
    await this.send(session.uploadUrl, bytes.length, async (start, end) => bytes.subarray(start, end));
  }
  /** Gives the finished item, as the last answer has it. */
  private async send(uploadUrl: string, size: number, piece: (start: number, end: number) => Promise<Buffer>): Promise<Item | null> {
    let item: Item | null = null;
    for (let start = 0; start < size; start += CHUNK) {
      const end = Math.min(start + CHUNK, size);
      const answer = await this.request(uploadUrl, { method: 'PUT', headers: {
        'Content-Length': String(end - start), 'Content-Range': 'bytes ' + start + '-' + (end - 1) + '/' + size,
      }, body: new Uint8Array(await piece(start, end)) }, true);
      if (end === size) item = await answer.json().catch(() => null) as Item | null;
      else await answer.body?.cancel();
    }
    return item;
  }
  async replaced(version: string): Promise<boolean> { return !!await this.item('.notebook-trash/' + version); }
  /** Written with the calls that keep an item: a new version of it, whole or not at all. */
  beside(): Beside | null {
    if (!this.folder) return null;
    const parts = this.folder.split('/'), name = besideName(parts.pop()!);
    const around = new OneDriveRemote(parts.join('/'), '', this.token, this.graph, this.cacheDir);
    const itemOf = (id: string) => '/me/drive/items/' + encodeURIComponent(id);
    return {
      folder: besideName(this.folder),
      async stamps() {
        const folder = await around.item(name);
        if (!folder?.folder) return null;
        const page = await (await around.request(itemOf(folder.id) + '/children')).json() as Page;
        return new Map(page.value.flatMap(item => item.file && item.eTag ? [[item.name, item.eTag]] : []));
      },
      async fetch(file, to) {
        const item = await around.item(name + '/' + file);
        if (!item?.file) throw new Error('OneDrive file is missing: ' + file);
        const url = item['@microsoft.graph.downloadUrl'], signal = AbortSignal.timeout(LONG);
        const response = await (url ? around.request(url, { signal }, true) : around.request(itemOf(item.id) + '/content', { signal }));
        await writeFile(to, Buffer.from(await response.arrayBuffer()));
      },
      async store(file, from) {
        const { size } = await stat(from), there = await around.item(name + '/' + file);
        const at = there ? itemOf(there.id) : around.path(name + '/' + file);
        if (!there) await around.ensureFolder(name);
        if (size <= 4 * 1024 * 1024) {
          const sent = await around.request(at + '/content', { method: 'PUT', body: new Uint8Array(await readFile(from)) });
          return (await sent.json() as Item).eTag ?? null;
        }
        const session = await (await around.request(at + '/createUploadSession', {
          method: 'POST', ...json({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }),
        })).json() as { uploadUrl: string };
        const handle = await open(from, 'r');
        try {
          const item = await around.send(session.uploadUrl, size, async (start, end) => {
            const bytes = Buffer.alloc(end - start);
            for (let done = 0; done < bytes.length;) {
              const { bytesRead } = await handle.read(bytes, done, bytes.length - done, start + done);
              if (!bytesRead) throw new Error('A file changed. Try again.');
              done += bytesRead;
            }
            return bytes;
          });
          return item?.eTag ?? null;
        } finally { await handle.close(); }
      },
      /** To OneDrive's own bin. */
      async remove() {
        const folder = await around.item(name);
        if (folder?.folder) await around.request(itemOf(folder.id), { method: 'DELETE' });
      },
    };
  }
  async replace(rel: string, bytes: Buffer, expected: RemoteFile | null): Promise<boolean> {
    try {
      const current = await this.read(rel);
      if ((current?.version ?? null) !== (expected?.version ?? null) ||
          (expected?.revision && current?.revision !== expected.revision)) return false;
      if (!current) await this.upload(rel, bytes);
      else {
        // Upload beside the trash first: a slow or failed upload must leave the live file where it is.
        const staged = '.notebook-trash/upload-' + randomUUID();
        await this.upload(staged, bytes);
        const item = await this.item(staged);
        const parent = await this.ensureFolder(rel.split('/').slice(0, -1).join('/'));
        if (!item || !await this.remove(rel, current)) return false;
        await this.request('/me/drive/items/' + encodeURIComponent(item.id), {
          method: 'PATCH', ...json({ parentReference: { id: parent.id }, name: rel.split('/').pop(), '@microsoft.graph.conflictBehavior': 'fail' }),
        });
      }
      return (await this.read(rel))?.version === hashBytes(bytes);
    } catch (error) { if (changed(error)) return false; throw error; }
  }
  async discard(rel: string, expected: RemoteFile): Promise<boolean> {
    if (!matchesPdf(rel, expected.version)) return this.remove(rel, expected);
    try {
      let revision = expected.revision;
      if (!revision) {
        const current = await this.read(rel);
        if (current?.version !== expected.version) return false;
        revision = current.revision;
      }
      const item = await this.item(rel);
      if (!item?.file || !item.eTag || item.eTag !== revision) return false;
      await this.request('/me/drive/items/' + encodeURIComponent(item.id), {
        method: 'DELETE', headers: { 'If-Match': item.eTag },
      });
      return !await this.item(rel);
    } catch (error) { if (changed(error)) return false; throw error; }
  }
  async remove(rel: string, expected: RemoteFile): Promise<boolean> {
    try {
      const current = await this.read(rel);
      if (!current || current.version !== expected.version || (expected.revision && current.revision !== expected.revision)) return false;
      const trash = await this.ensureFolder('.notebook-trash/' + expected.version + '/' + hashBytes(Buffer.from(rel)));
      const name = rel.split('/').pop()!;
      const old = await this.item(rel);
      if (!old || old.eTag !== current.revision) return false;
      // A previously saved identical version may already occupy the trash name.
      const existing = await this.item('.notebook-trash/' + expected.version + '/' + hashBytes(Buffer.from(rel)) + '/' + name);
      await this.request('/me/drive/items/' + encodeURIComponent(old.id), {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'If-Match': current.revision! },
        body: JSON.stringify({ parentReference: { id: trash.id }, name: existing ? old.id + '-' + name : name }),
      });
      return !await this.item(rel);
    } catch (error) { if (changed(error)) return false; throw error; }
  }
}
