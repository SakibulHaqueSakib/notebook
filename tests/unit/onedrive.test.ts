import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { OneDriveRemote } from '../../src/node/remotes/onedrive';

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
