/** The files of phone sync beside a desk in OneDrive and Google Drive: written as new versions of the same item. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, test } from 'vitest';
import { sharedPdfPath } from '../../src/core/draftPdf';
import { hashBytes } from '../../src/node/files';
import type { Beside } from '../../src/node/remotes/folder';
import { GoogleDriveApi, GoogleDriveRemote } from '../../src/node/remotes/googledrive';
import { OneDriveRemote } from '../../src/node/remotes/onedrive';
import { dir } from './syncDesk';

const content = Buffer.from('shared');
const pdf = sharedPdfPath('report', new Date('2031-01-01'), 'desk', hashBytes(content));

type Send = (value: unknown, status?: number) => void;
let close: (() => Promise<void>) | undefined;
afterEach(() => close?.());
async function serve(answer: (req: IncomingMessage, url: URL, body: Buffer, send: Send, res: ServerResponse) => void): Promise<string> {
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part)).on('end', () => {
      const send: Send = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value)); };
      answer(req, new URL(req.url!, 'http://localhost'), Buffer.concat(parts), send, res);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  close = () => new Promise(resolve => server.close(() => resolve()));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}
/** The same for both: made once, then the same item with other content, small or large. */
async function check(beside: Beside, items: () => { id: string; name: string; bytes: Buffer }[]) {
  const from = path.join(dir, 'from'), to = path.join(dir, 'to');
  expect(await beside.stamps()).toBeNull();
  const stamps: (string | null)[] = [];
  for (const bytes of [Buffer.from('first'), Buffer.from('second'), randomBytes(6 * 1024 * 1024)]) {
    await writeFile(from, bytes);
    stamps.push(await beside.store('one.zip', from));
    expect((await beside.stamps())!.get('one.zip')).toBe(stamps.at(-1));
    await beside.fetch('one.zip', to);
    expect((await readFile(to)).equals(bytes)).toBe(true);
    expect(items().filter(item => item.name === 'one.zip')).toHaveLength(1);
  }
  expect(new Set(stamps).size).toBe(3);
  const [item] = items().filter(item => item.name === 'one.zip');
  await beside.remove(['one.zip']);
  expect(await beside.stamps()).toBeNull();
  return item!.id;
}

test('OneDrive: a folder beside the desk, each file one item', async () => {
  type Item = { id: string; name: string; at: string; folder?: object; file?: object; eTag: string; bytes: Buffer };
  let next = 0;
  const items = new Map<string, Item>();
  const add = (at: string, folder: boolean) => {
    const item: Item = { id: 'i' + ++next, name: at.split('/').at(-1)!, at, ...(folder ? { folder: {} } : { file: {} }), eTag: 'e' + next, bytes: Buffer.alloc(0) };
    items.set(item.id, item);
    return item;
  };
  add('Study', true); add('Study/Desk', true);
  const byPath = (at: string) => [...items.values()].find(item => item.at === decodeURIComponent(at));
  let parts: Buffer[] = [];
  let downloads = 0;
  const base = await serve((req, url, body, send, res) => {
    const found = /^\/me\/drive\/(?:items\/([^/]+)|root:\/([^:]+):?)(?:\/(content|children|createUploadSession))?$/.exec(url.pathname);
    const put = (item: Item, bytes: Buffer) => { item.bytes = bytes; item.eTag = 'e' + ++next; send({ ...item, bytes: undefined }); };
    if (url.pathname.startsWith('/session/')) {
      const [, , size] = /bytes (\d+)-\d+\/(\d+)/.exec(req.headers['content-range']!)!;
      parts.push(body);
      const all = Buffer.concat(parts);
      if (all.length < Number(size)) return send({}, 202);
      parts = [];
      return put(items.get(url.pathname.slice(9))!, all);
    }
    let item = found?.[1] ? items.get(found[1]) : found?.[2] ? byPath(found[2]) : undefined;
    const what = found?.[3];
    if (req.method === 'PUT' && what === 'content') return put(item ??= add(decodeURIComponent(found![2]!), false), body);
    if (!item) return send({}, 404);
    if (req.method === 'DELETE') {
      if (item.file && req.headers['if-match'] !== item.eTag) return send({}, 412);
      for (const one of [...items.values()]) if (one.at.startsWith(item.at)) items.delete(one.id);
      return send({});
    }
    if (what === 'createUploadSession') return send({ uploadUrl: base + '/session/' + item.id });
    if (what === 'content') { downloads++; return res.end(item.bytes); }
    if (what === 'children' && req.method === 'POST') return send(add(item.at + '/' + (JSON.parse(body.toString()) as { name: string }).name, true));
    if (what === 'children') return send({ value: [...items.values()].filter(one => one.at === item.at + '/' + one.name) });
    send(item);
  });
  const desk = (folder: string) => new OneDriveRemote(folder, 'account', async () => 'fake', base, dir).beside();
  expect(desk('')).toBeNull();
  const beside = desk('Study/Desk')!;
  expect(beside.folder).toBe('Study/Desk phone');
  expect(await check(beside, () => [...items.values()])).toBe('i4');
  const remote = new OneDriveRemote('Study/Desk', 'account', async () => 'fake', base, dir);
  const item = add('Study/Desk/' + pdf, false);
  item.bytes = content;
  const expected = (await remote.read(pdf))!;
  // With no revision we still check the content. A verified revision needs metadata only.
  item.bytes = Buffer.from('edited');
  const before = downloads;
  expect(await remote.discard(pdf, { bytes: content, version: expected.version })).toBe(false);
  expect(downloads).toBe(before + 1);
  item.bytes = content;
  expect(await remote.discard(pdf, { ...expected, revision: 'old' })).toBe(false);
  expect(await remote.discard(pdf, expected)).toBe(true);
  expect(downloads).toBe(before + 1);
  expect([...items.values()].map(item => item.at)).toEqual(['Study', 'Study/Desk']);
});

test('Google Drive: found by its mark, each file one id', async () => {
  type Row = { id: string; name: string; parents?: string[]; mimeType: string; appProperties?: Record<string, string>; trashed?: boolean; headRevisionId?: string; bytes: Buffer };
  let next = 0;
  const rows = new Map<string, Row>([['desk', { id: 'desk', name: 'Notebook', mimeType: 'application/vnd.google-apps.folder', bytes: Buffer.alloc(0) }]]);
  let downloads = 0;
  const base = await serve((req, url, body, send, res) => {
    const id = url.pathname.split('/').at(-1)!, row = rows.get(id);
    const put = (one: Row, bytes: Buffer) => { one.bytes = bytes; one.headRevisionId = 'r' + ++next; send({ ...one, bytes: undefined }); };
    if (id === 'generateIds') return send({ ids: ['f' + ++next] });
    if (url.pathname.startsWith('/session/')) return put(row!, body);
    if (url.pathname === '/upload/drive/v3/files') {
      const metadata = JSON.parse(body.subarray(body.indexOf('\r\n\r\n') + 4, body.indexOf('\r\n--', 10)).toString()) as Row;
      rows.set(metadata.id, metadata);
      return put(metadata, Buffer.alloc(0));
    }
    if (url.pathname.startsWith('/upload/')) {
      if (url.searchParams.get('uploadType') === 'media') return put(row!, body);
      return res.writeHead(200, { Location: base + '/session/' + id }).end();
    }
    if (url.pathname === '/drive/v3/files' && req.method === 'POST') {
      const made: Row = { ...JSON.parse(body.toString()) as Row, id: 'd' + ++next, bytes: Buffer.alloc(0) };
      rows.set(made.id, made);
      return send(made);
    }
    if (url.pathname === '/drive/v3/files') {
      const query = url.searchParams.get('q')!, parent = /'([^']+)' in parents/.exec(query)?.[1], desk = /key='desk' and value='([^']+)'/.exec(query)?.[1];
      return send({ files: [...rows.values()].filter(one => !one.trashed && (parent ? one.parents?.includes(parent) : one.appProperties?.['desk'] === desk)).map(one => ({ ...one, bytes: undefined })) });
    }
    if (!row) return send({}, 404);
    if (req.method === 'PATCH') Object.assign(row, JSON.parse(body.toString()));
    if (url.searchParams.get('alt') === 'media') { downloads++; return res.end(row.bytes); }
    send({ ...row, bytes: undefined });
  });
  const beside = new GoogleDriveRemote('desk', new GoogleDriveApi(async () => 'fake', base)).beside();
  await check(beside, () => [...rows.values()]);
  const remote = new GoogleDriveRemote('desk', new GoogleDriveApi(async () => 'fake', base));
  const item: Row = { id: 'pdf', name: pdf, parents: ['desk'], mimeType: 'application/pdf', headRevisionId: 'r1', bytes: content };
  rows.set(item.id, item);
  const expected = (await remote.read(pdf))!;
  // With no revision we still check the content. A verified revision needs metadata only.
  item.bytes = Buffer.from('edited');
  const before = downloads;
  expect(await remote.discard(pdf, { bytes: content, version: expected.version })).toBe(false);
  expect(downloads).toBe(before + 1);
  item.bytes = content;
  expect(await remote.discard(pdf, { ...expected, revision: 'old' })).toBe(false);
  expect(await remote.discard(pdf, expected)).toBe(true);
  expect(downloads).toBe(before + 1);
  expect(item).toMatchObject({ name: pdf, trashed: true });
  expect([...rows.values()].find(row => row.appProperties)).toMatchObject({ name: 'Notebook phone', appProperties: { notebook: 'phone', desk: 'desk' }, trashed: true });
});
