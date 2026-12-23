import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { beforeEach, afterEach, test, expect } from 'vitest';
import { GoogleDriveRemote, GoogleDriveApi } from '../../src/node/remotes/googledrive';
import { randomRounds } from './syncRandom';

type Row = { id: string; name: string; parents: string[]; mimeType: string; headRevisionId?: string; createdTime: string; bytes?: Buffer };
let server: Server;
let origin: string;
let items: Map<string, Row>;
let next: number;
let omit: string | undefined;
let throttle: number | undefined;
const root = 'root-desk';
const remote = () => new GoogleDriveRemote(root, new GoogleDriveApi(async () => 'fake', origin));

beforeEach(async () => {
  next = 0;
  omit = undefined;
  throttle = undefined;
  items = new Map([[root, { id: root, name: 'Notebook', parents: [], mimeType: 'application/vnd.google-apps.folder', createdTime: '2030-01-01T00:00:00Z' }]]);
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url!, 'http://localhost');
      const send = (data: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); };
      expect(req.headers.authorization).toBe('Bearer fake');
      if (throttle) { res.statusCode = throttle; throttle = undefined; send({ error: { reason: 'userRateLimitExceeded' } }); return; }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array));
      const body = Buffer.concat(chunks);
      if (url.pathname.endsWith('/generateIds')) { send({ ids: ['id-' + ++next] }); return; }
      if (url.pathname === '/upload/drive/v3/files') {
        const split = body.indexOf('\r\n\r\n');
        const end = body.indexOf('\r\n--', split + 4);
        const metadata = JSON.parse(body.subarray(split + 4, end).toString()) as Row;
        const start = body.indexOf('\r\n\r\n', end) + 4;
        const row = { ...metadata, headRevisionId: 'revision-' + metadata.id, createdTime: '2030-01-01T00:00:00Z', bytes: body.subarray(start, body.lastIndexOf('\r\n--')) };
        items.set(row.id, row); send(row); return;
      }
      if (url.pathname === '/drive/v3/files') {
        const query = url.searchParams.get('q') ?? '';
        const exact = /name = '((?:\\.|[^'])*)'/.exec(query)?.[1]?.replace(/\\(.)/g, '$1');
        const all = [...items.values()].filter(row => row.id !== omit && row.parents.includes(root) && (exact === undefined || row.name === exact));
        const page = Number(url.searchParams.get('pageToken') ?? 0);
        send({ files: all.slice(Math.max(0, page - 1), page + 10), nextPageToken: page + 10 < all.length ? String(page + 10) : undefined });
        return;
      }
      const id = url.pathname.split('/').at(-1)!;
      const row = items.get(id);
      if (!row) { res.writeHead(404).end(); return; }
      if (req.method === 'PATCH') Object.assign(row, JSON.parse(body.toString()));
      if (url.searchParams.get('alt') === 'media') res.end(row.bytes);
      else send(row);
    } catch (error) { res.writeHead(500).end(String(error)); }
  };
  server = createServer((req, res) => { void handle(req, res); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No fake server');
  origin = 'http://127.0.0.1:' + address.port;
});
afterEach(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });

test('concurrent uploads keep both IDs, omissions are checked, stale revisions are refused', async () => {
  const a = remote(), b = remote();
  throttle = 403;
  expect(await a.replace('Tasks.md', Buffer.from('old words'), null)).toBe(true);
  throttle = 429;
  const before = (await a.read('Tasks.md'))!;
  const oldId = before.revision!.split(':')[0]!;
  omit = oldId;
  expect((await a.read('Tasks.md'))?.version).toBe(before.version);
  omit = undefined;
  const results = await Promise.allSettled([
    a.replace('Tasks.md', Buffer.from('computer A'), before),
    b.replace('Tasks.md', Buffer.from('computer B'), before),
  ]);
  expect(results.length).toBe(2);
  await a.recover();
  expect([...items.values()].map(row => row.bytes?.toString())).toEqual(expect.arrayContaining(['old words', 'computer A', 'computer B']));
  expect((await a.list()).length).toBe(2);
  expect(await a.remove('Tasks.md', before)).toBe(false);
}, 20_000);

randomRounds(33, { remote, bytes: () => [...items.values()].flatMap(row => row.bytes ? [row.bytes] : []) });
