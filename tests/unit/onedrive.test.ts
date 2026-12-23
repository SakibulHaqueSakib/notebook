import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { OneDriveRemote } from '../../src/node/remotes/onedrive';
import { SyncService } from '../../src/node/sync';

test('Graph delta restarts, reads bytes, and refuses a stale eTag', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'desk-graph-'));
  let etag = '"first"';
  let initial = 0;
  let delta = 0;
  let patches = 0;
  const root = { id: 'desk', name: 'Desk', folder: {} };
  const file = () => ({ id: 'file', name: 'note.md', file: {}, eTag: etag, parentReference: { id: 'desk' } });
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const send = (value: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
    expect(req.headers.authorization).toBe('Bearer fake');
    if (url.pathname === '/me/drive/root:/Desk') send(root);
    else if (url.pathname === '/me/drive/root:/Desk/note.md') send(file());
    else if (url.pathname === '/me/drive/items/file/content') res.end('invented note');
    else if (url.pathname === '/me/drive/root/delta') {
      initial++;
      send({ value: [root, file()], '@odata.deltaLink': base + '/delta' });
    } else if (url.pathname === '/delta') {
      delta++;
      res.statusCode = 410; res.end();
    } else if (req.method === 'PATCH') {
      patches++;
      res.statusCode = req.headers['if-match'] === etag ? 200 : 412; res.end();
    } else { res.statusCode = 404; res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No server address');
  const base = 'http://127.0.0.1:' + address.port;
  try {
    const remote = new OneDriveRemote('Desk', 'account', async () => 'fake', base, cache);
    expect(await remote.list()).toEqual(['note.md']);
    expect(await remote.list()).toEqual(['note.md']);
    expect([initial, delta]).toEqual([2, 1]);
    const old = (await remote.read('note.md'))!;
    expect(old.bytes.toString()).toBe('invented note');
    etag = '"second"';
    expect(await remote.remove('note.md', old)).toBe(false);
    expect(patches).toBe(0);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(cache, { recursive: true, force: true });
  }
});

test('upload sessions, Retry-After, conditional trash and offline use fake Graph', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'desk-graph-upload-'));
  const payload = Buffer.alloc(6 * 1024 * 1024, 42);
  let contents: Buffer | null = null;
  let trash: Buffer | null = null;
  let refuseMove = true;
  let throttles = 0;
  const ranges: string[] = [];
  const uploaded: Buffer[] = [];
  const folders = new Map<string, string>([['Desk', 'root']]);
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url!, 'http://localhost');
    const send = (value: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(Buffer.from(chunk as Uint8Array));
    const data = Buffer.concat(body);
    const folder = url.pathname.match(/^\/me\/drive\/root:\/(.+)$/)?.[1];
    const parent = url.pathname.match(/^\/me\/drive\/items\/([^/]+)\/children$/)?.[1];
    if (url.pathname === '/upload') {
      expect(req.headers.authorization).toBeUndefined();
      if (!throttles++) { res.statusCode = 429; res.setHeader('Retry-After', '0'); res.end(); return; }
      ranges.push(req.headers['content-range']!);
      uploaded.push(data);
      if (Buffer.concat(uploaded).length === payload.length) contents = Buffer.concat(uploaded);
      send({}); return;
    }
    expect(req.headers.authorization).toBe('Bearer fake');
    if (url.pathname.endsWith('/createUploadSession')) {
      expect(req.headers['if-none-match']).toBe('*');
      send({ uploadUrl: base + '/upload' });
    } else if (folder === 'Desk/note.md' && contents) {
      send({ id: 'file', name: 'note.md', file: {}, eTag: '"etag"' });
    } else if (folder && folders.has(folder)) {
      send({ id: folders.get(folder), folder: {} });
    } else if (url.pathname === '/me/drive/items/file/content' && contents) {
      res.end(contents);
    } else if (parent && req.method === 'POST') {
      const { name } = JSON.parse(data.toString()) as { name: string };
      const namePath = [...folders].find(([, id]) => id === parent)![0] + '/' + name;
      const id = 'folder-' + folders.size;
      folders.set(namePath, id);
      send({ id, folder: {} });
    } else if (url.pathname === '/me/drive/items/file' && req.method === 'PATCH') {
      expect(req.headers['if-match']).toBe('"etag"');
      if (refuseMove) { res.statusCode = 412; res.end(); return; }
      const move = JSON.parse(data.toString()) as { name: string; parentReference: { id: string } };
      expect(move.name).toBe('note.md');
      expect([...folders].find(([, id]) => id === move.parentReference.id)?.[0]).toContain('.thesis-desk-trash/');
      trash = contents; contents = null; send({});
    } else { res.statusCode = 404; res.end(); }
  };
  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      res.statusCode = 500;
      res.end(String(error));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No server address');
  const base = 'http://127.0.0.1:' + address.port;
  try {
    const remote = new OneDriveRemote('Desk', 'account', async () => 'fake', base, cache);
    expect(await remote.replace('note.md', payload, null)).toBe(true);
    expect(ranges).toEqual(['bytes 0-5242879/6291456', 'bytes 5242880-6291455/6291456']);
    expect(throttles).toBe(3);
    const old = (await remote.read('note.md'))!;
    expect(old.bytes.equals(payload)).toBe(true);
    expect(await remote.remove('note.md', old)).toBe(false);
    expect(await remote.read('note.md')).not.toBeNull();
    refuseMove = false;
    expect(await remote.remove('note.md', old)).toBe(true);
    expect(trash).toEqual(payload);
    expect(await remote.read('note.md')).toBeNull();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await expect(remote.read('note.md')).rejects.toMatchObject({ code: 'ENETDOWN' });
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(cache, { recursive: true, force: true });
  }
}, 20_000);

type Entry = { id: string; parent: string; name: string; bytes?: Buffer; tag: number };
/** A drive in memory, enough of Graph for reading, uploading and moving. */
function fakeDrive() {
  const items: Entry[] = [{ id: 'desk', parent: 'top', name: 'Desk', tag: 0 }];
  const drive = { items, downloads: [] as string[], failUploads: false, next: 0 };
  const child = (parent: string, name: string) => items.find(item => item.parent === parent && item.name === name);
  const at = (path: string) => path.split('/').reduce<Entry | undefined>((folder, name) => folder && child(folder.id, name), { id: 'top' } as Entry);
  const view = (item: Entry) => ({ id: item.id, name: item.name, eTag: '"' + item.id + '.' + item.tag + '"', parentReference: { id: item.parent },
    ...(item.bytes ? { file: {} } : { folder: {} }) });
  const add = (parent: string, name: string, bytes?: Buffer) => {
    const item = { id: 'i' + ++drive.next, parent, name, bytes, tag: 0 };
    items.push(item);
    return item;
  };
  const put = (path: string, bytes: Buffer) => {
    const names = path.split('/');
    const name = names.pop()!;
    let parent = 'top';
    for (const folder of names) parent = (child(parent, folder) ?? add(parent, folder)).id;
    const existing = child(parent, name);
    if (existing) { existing.bytes = bytes; existing.tag++; } else add(parent, name, bytes);
  };
  const fetch = async (input: URL, init: RequestInit = {}): Promise<Response> => {
    const route = decodeURIComponent(input.pathname);
    const method = init.method ?? 'GET';
    const send = (value: unknown) => Response.json(value);
    const no = (status: number) => new Response(null, { status });
    const path = /^\/me\/drive\/root:\/(.+?)(?::\/content)?$/.exec(route)?.[1];
    const id = /^\/me\/drive\/items\/([^/]+)/.exec(route)?.[1];
    const item = id ? items.find(entry => entry.id === id) : path ? at(path) : undefined;
    if (route === '/me/drive/root/delta') return send({ value: items.map(view), '@odata.deltaLink': 'http://graph.test/me/drive/root/delta' });
    if (method === 'PUT' && path) {
      if (drive.failUploads) return no(500);
      if (item) return no(409);
      put(path, Buffer.from(init.body as Uint8Array));
      return send(view(at(path)!));
    }
    if (!item) return no(404);
    if (method === 'POST') {
      const { name } = JSON.parse(init.body as string) as { name: string };
      return child(item.id, name) ? no(409) : send(view(add(item.id, name)));
    }
    if (method === 'PATCH') {
      const tag = new Headers(init.headers).get('if-match');
      if (tag && tag !== view(item).eTag) return no(412);
      const move = JSON.parse(init.body as string) as { name: string; parentReference: { id: string } };
      if (child(move.parentReference.id, move.name)) return no(409);
      Object.assign(item, { parent: move.parentReference.id, name: move.name, tag: item.tag + 1 });
      return send(view(item));
    }
    if (route.endsWith('/content')) { drive.downloads.push(item.name); return new Response(new Uint8Array(item.bytes!)); }
    return send(view(item));
  };
  return { drive, put, at, fetch };
}
async function withDrive(run: (fake: ReturnType<typeof fakeDrive>, remote: OneDriveRemote, temp: string) => Promise<void>): Promise<void> {
  const temp = await mkdtemp(join(tmpdir(), 'desk-graph-fake-'));
  const fake = fakeDrive();
  vi.stubGlobal('fetch', fake.fetch);
  vi.stubEnv('THESIS_DESK_STATE', join(temp, 'state'));
  try { await run(fake, new OneDriveRemote('Desk', 'account', async () => 'fake', 'http://graph.test', join(temp, 'cache')), temp); }
  finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(temp, { recursive: true, force: true });
  }
}

test('a failed upload leaves the live file where it was', () => withDrive(async ({ drive, put, at }, remote) => {
  put('Desk/Work/Plan.md', Buffer.from('v0'));
  const old = (await remote.read('Work/Plan.md'))!;
  drive.failUploads = true;
  await expect(remote.replace('Work/Plan.md', Buffer.from('v1'), old)).rejects.toThrow();
  expect(at('Desk/Work/Plan.md')?.bytes?.toString()).toBe('v0');
  drive.failUploads = false;
  expect(await remote.replace('Work/Plan.md', Buffer.from('v1'), old)).toBe(true);
  expect(at('Desk/Work/Plan.md')?.bytes?.toString()).toBe('v1');
  const trashed = drive.items.filter(item => item.bytes?.toString() === 'v0');
  expect(trashed).toHaveLength(1);
  expect(drive.items.filter(item => item.bytes?.toString() === 'v1')).toHaveLength(1);
}));

test('an unchanged automatic sync downloads no note; a changed one only that note', () => withDrive(async ({ drive, put }, remote, temp) => {
  const root = join(temp, 'local');
  const marker = JSON.stringify({ version: 1, id: 'invented-desk' });
  await mkdir(join(root, 'Work'), { recursive: true });
  await writeFile(join(root, 'desk.json'), marker);
  await writeFile(join(root, 'Work', 'Plan.md'), 'plan');
  await writeFile(join(root, 'Work', 'Other.md'), 'other');
  const target = { kind: 'onedrive' as const, path: 'Desk' };
  const sync = new SyncService({ root, deskId: 'invented-desk' }, { deviceName: 'test', target, oneDrive: () => remote });
  expect((await sync.connectStorage(target)).ok).toBe(true);
  drive.downloads.length = 0;
  expect((await sync.syncNow(false)).ok).toBe(true);
  expect(drive.downloads.filter(name => name !== 'desk.json')).toEqual([]);
  put('Desk/Work/Other.md', Buffer.from('other, changed elsewhere'));
  drive.downloads.length = 0;
  expect((await sync.syncNow(false)).ok).toBe(true);
  expect(new Set(drive.downloads)).toEqual(new Set(['desk.json', 'Other.md']));
}));
