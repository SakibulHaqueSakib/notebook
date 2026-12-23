import { createServer } from 'node:http';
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
