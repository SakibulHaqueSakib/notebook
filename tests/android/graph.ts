/**
 * A stand-in for Microsoft on this computer: OneDrive through Graph, and signing in. Invented data only.
 * `work` is a university's or company's account (OneDrive for Business), `personal` a private one. They differ
 * where Microsoft's documentation says so (driveItem delta, createUploadSession, get content):
 *   work: eTags `"{GUID},n"`; `delta` on the root of the drive only, links as `delta(token='…')`, a removed item comes
 *     without its name; `If-None-Match` counts for an upload session, for a plain upload only `conflictBehavior` does;
 *     content comes from and goes to `<tenant>-my.sharepoint.com`.
 *   personal: other eTags and links, the name stays on a removed item; content from and to `*.1drv.com`.
 * That other host is a second port here, and refuses a request that carries the account's key. Upload addresses are
 * on the first port with the same rule: OneDriveRemote takes one by http only from Graph's own address.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Entry = { id: string; guid: string; parent: string; name: string; bytes?: Buffer; tag: number; changed: number; deleted?: boolean };
type Session = { path: string; size: number; parts: Buffer[] };

const PAGE = 50;
/** What a user may agree to without an administrator, under Microsoft's default rules. */
const SCOPES = ['Files.ReadWrite', 'offline_access', 'openid', 'profile', 'email'];
const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export async function fakeGraph(kind: 'work' | 'personal') {
  const work = kind === 'work';
  let clock = 0;
  const items: Entry[] = [];
  const sessions = new Map<string, Session>();
  const codes = new Map<string, { challenge: string; redirect: string }>();
  const tokens = new Set(['fake']);
  const refresh = new Set<string>();
  const fake = {
    /** `GET /me/drive/root/delta`, without keys: what was asked, in order. */
    log: [] as string[],
    /** Milliseconds before every answer. */
    slow: 0,
    /** This many downloads end in the middle. */
    cut: 0,
    /** An administrator must approve the app first, as at some universities. */
    needsAdmin: false,
    port: 0,
    put, read, files, remove,
    /** As when the user takes the app's access away: every key stops working. */
    signOutEverywhere() { tokens.clear(); refresh.clear(); },
    expire() { tokens.clear(); },
    async close() { for (const server of [graph, content]) { server.closeAllConnections(); await new Promise((done) => server.close(done)); } },
  };

  function add(parent: string, name: string, bytes?: Buffer): Entry {
    const n = items.length + 100;
    const item = { id: work ? '01' + createHash('sha1').update(`invented ${n}`).digest('hex').slice(0, 32).toUpperCase() : `A1B2C3D4E5F60718!${n}`,
      guid: randomUUID().toUpperCase(), parent, name, bytes, tag: 1, changed: ++clock };
    items.push(item);
    return item;
  }
  const top = add('', 'root');
  const live = () => items.filter((item) => !item.deleted);
  // OneDrive does not tell capitals apart.
  const child = (parent: string, name: string) => live().find((item) => item.parent === parent && item.name.toLowerCase() === name.toLowerCase());
  const at = (path: string) => path.split('/').filter(Boolean).reduce<Entry | undefined>((folder, name) => folder && child(folder.id, name), top);
  const pathOf = (item: Entry): string => (item.parent && item.parent !== top.id ? pathOf(items.find((e) => e.id === item.parent)!) + '/' : '') + item.name;
  const touch = (item: Entry, change: Partial<Entry>) => Object.assign(item, change, { tag: item.tag + 1, changed: ++clock });

  /** As if another computer had saved it. */
  function put(path: string, bytes: string | Buffer): void {
    const names = path.split('/');
    const name = names.pop()!;
    let parent = top.id;
    for (const folder of names) parent = (child(parent, folder) ?? add(parent, folder)).id;
    const there = child(parent, name);
    if (there) touch(there, { bytes: Buffer.from(bytes) });
    else add(parent, name, Buffer.from(bytes));
  }
  function read(path: string): Buffer | null { return at(path)?.bytes ?? null; }
  function remove(path: string): void { touch(at(path)!, { deleted: true }); }
  /** Every file under a folder and its content, without the trash. */
  function files(folder: string): Record<string, string> {
    const inside = live().filter((item) => item.bytes).map((item) => [pathOf(item), item.bytes!.toString()] as const);
    return Object.fromEntries(inside.filter(([path]) => path.startsWith(folder + '/') && !path.includes('.notebook-trash')).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, text]) => [path.slice(folder.length + 1), text]));
  }

  const eTag = (item: Entry) => (work ? `"{${item.guid}},${item.tag}"` : `a${Buffer.from(`${item.id}.${item.tag}`).toString('base64')}`);
  const view = (item: Entry) => ({ id: item.id, name: item.name, eTag: eTag(item), ...(item.parent && { parentReference: { driveId: 'drive', id: item.parent } }),
    ...(item === top ? { root: {}, folder: {} } : item.bytes ? { file: { mimeType: 'text/plain' }, size: item.bytes.length } : { folder: { childCount: 0 } }) });
  const inDelta = (item: Entry) => {
    const { name, ...rest } = view(item);
    return item.deleted ? { ...rest, ...(!work && { name }), deleted: { state: 'deleted' } } : view(item);
  };

  type Answer = (status: number, value?: unknown, headers?: Record<string, string>) => void;
  const refuse = (answer: Answer, status: number, code: string) => answer(status, { error: { code, message: 'Invented answer' } });

  /** graph.microsoft.com and login.microsoftonline.com */
  function onGraph(req: IncomingMessage, body: Buffer, url: URL, answer: Answer): void {
    if (/^\/(personal|up)\//.test(url.pathname)) return onContent(req, body, url, answer);
    const method = req.method!;
    const here = `http://${req.headers.host}`;
    const there = `http://${req.headers.host!.split(':')[0]}:${(content.address() as AddressInfo).port}`;
    if (url.pathname === '/common/oauth2/v2.0/authorize') return authorize(url, answer);
    if (url.pathname === '/common/oauth2/v2.0/token') return token(new URLSearchParams(body.toString()), answer);
    if (!tokens.has(req.headers.authorization?.replace(/^Bearer /, '') ?? '')) return refuse(answer, 401, 'InvalidAuthenticationToken');
    const route = url.pathname.replace(/^\/v1\.0/, '');

    const delta = /^\/me\/drive\/root\/delta(?:\(token='(.*)'\))?$/.exec(decodeURIComponent(route));
    if (delta) {
      const [since, from] = (delta[1] ?? url.searchParams.get('token') ?? '0.0').split('.').map(Number) as [number, number];
      const changed = items.filter((item) => item.changed > since && !(since === 0 && item.deleted)).sort((a, b) => a.changed - b.changed);
      const link = (mark: string) => (work ? `${here}/v1.0/me/drive/root/delta(token='${mark}')` : `${here}/v1.0/me/drive/root/delta?token=${mark}`);
      return answer(200, { value: changed.slice(from, from + PAGE).map(inDelta),
        ...(changed.length > from + PAGE ? { '@odata.nextLink': link(`${since}.${from + PAGE}`) } : { '@odata.deltaLink': link(`${clock}.0`) }) });
    }

    const byPath = /^\/me\/drive\/root(?::\/(.+?):?)?(?:(?<=[:t])\/(content|children|createUploadSession|delta))?$/.exec(route);
    const byId = /^\/me\/drive\/items\/([^/]+)(?:\/(content|children|delta))?$/.exec(route);
    const path = decodeURIComponent(byPath?.[1] ?? '');
    const act = byPath?.[2] ?? byId?.[2];
    const item = byId ? live().find((entry) => entry.id === decodeURIComponent(byId[1]!)) : byPath ? at(path) : undefined;
    // Only the root of a work drive has changes to tell.
    if (act === 'delta') return refuse(answer, work ? 400 : 501, 'invalidRequest');

    if (act === 'createUploadSession' && method === 'POST') {
      const wants = (JSON.parse(body.toString()) as { item?: Record<string, unknown> }).item?.['@microsoft.graph.conflictBehavior'] ?? 'fail';
      if (item && req.headers['if-none-match'] === '*') return refuse(answer, 412, 'preconditionFailed');
      if (item && wants === 'fail') return refuse(answer, 409, 'nameAlreadyExists');
      const id = randomUUID();
      sessions.set(id, { path, size: 0, parts: [] });
      return answer(200, { uploadUrl: work ? `${here}/personal/sam_example/_api/v2.0/drive/uploadSession?guid=${id}&tempauth=secret` : `${here}/up/${id}`,
        expirationDateTime: new Date(Date.now() + 3_600_000).toISOString() });
    }
    if (act === 'content' && method === 'PUT') {
      if (item && (url.searchParams.get('@microsoft.graph.conflictBehavior') === 'fail')) return refuse(answer, 409, 'nameAlreadyExists');
      if (item && !work && req.headers['if-none-match'] === '*') return refuse(answer, 412, 'preconditionFailed');
      put(path, body);
      return answer(item ? 200 : 201, view(at(path)!));
    }
    if (!item) return refuse(answer, 404, 'itemNotFound');
    if (act === 'content') {
      if (!item.bytes) return refuse(answer, 400, 'invalidRequest');
      return answer(302, undefined, { Location: work ? `${there}/personal/sam_example/_layouts/15/download.aspx?UniqueId=${item.guid}&tempauth=secret` : `${there}/y23/${item.guid}` });
    }
    if (act === 'children' && method === 'POST') {
      const { name } = JSON.parse(body.toString()) as { name: string };
      return child(item.id, name) ? refuse(answer, 409, 'nameAlreadyExists') : answer(201, view(add(item.id, name)));
    }
    if (act === 'children') return answer(200, { value: live().filter((entry) => entry.parent === item.id).map(view) });
    if (method === 'PATCH') {
      const match = req.headers['if-match'];
      if (match && match !== eTag(item)) return refuse(answer, 412, 'preconditionFailed');
      const move = JSON.parse(body.toString()) as { name?: string; parentReference?: { id: string } };
      const [parent, name] = [move.parentReference?.id ?? item.parent, move.name ?? item.name];
      const taken = child(parent, name);
      if (taken && taken !== item) return refuse(answer, 409, 'nameAlreadyExists');
      touch(item, { parent, name });
      return answer(200, view(item));
    }
    return answer(200, view(item));
  }

  /** The page a user signs in on. One button; the real one asks for a name and a password. */
  function authorize(url: URL, answer: Answer): void {
    const asked = (name: string) => url.searchParams.get(name) ?? '';
    const back = new URL(asked('redirect_uri') || 'app.notebook://signin');
    const wrong = asked('scope').split(' ').filter((scope) => !SCOPES.includes(scope));
    back.searchParams.set('state', asked('state'));
    if (fake.needsAdmin || wrong.length) {
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('error_description', `AADSTS90094: An administrator must approve this app. ${wrong.join(' ')}`);
    } else {
      const code = randomUUID();
      codes.set(code, { challenge: asked('code_challenge'), redirect: asked('redirect_uri') });
      back.searchParams.set('code', code);
    }
    answer(200, `<!doctype html><meta name="viewport" content="width=device-width"><title>Invented sign-in</title><h1>Invented sign-in</h1><a role="button" href="${back.href.replaceAll('&', '&amp;')}">Accept as Sam</a>`, { 'Content-Type': 'text/html' });
  }
  function token(form: URLSearchParams, answer: Answer): void {
    const code = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? '');
    const good = form.get('grant_type') === 'refresh_token' ? refresh.delete(form.get('refresh_token') ?? '')
      : !!code && code.redirect === form.get('redirect_uri') && code.challenge === createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
    if (!good) return answer(400, { error: 'invalid_grant', error_description: 'AADSTS70000: The code or key is not valid any more.' });
    const [access, again] = [randomUUID(), randomUUID()];
    tokens.add(access);
    refresh.add(again);
    const who = { oid: 'invented-user', tid: 'invented-tenant', preferred_username: work ? 'sam@university.example' : 'sam@mail.example', name: 'Sam Example' };
    answer(200, { token_type: 'Bearer', scope: 'Files.ReadWrite', expires_in: 3600, access_token: access, refresh_token: again,
      client_info: base64url({ uid: who.oid, utid: who.tid }), id_token: `${base64url({ alg: 'none' })}.${base64url(who)}.` });
  }

  /** `<tenant>-my.sharepoint.com`, or `*.1drv.com`: the address itself is the key. */
  function onContent(req: IncomingMessage, body: Buffer, url: URL, answer: Answer): void {
    if (req.headers.authorization) return refuse(answer, 401, 'theKeyWasSentToAnotherHost');
    const session = sessions.get(url.searchParams.get('guid') ?? url.pathname.replace('/up/', ''));
    if (session && req.method === 'PUT') {
      const [, from, to, all] = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(req.headers['content-range'] ?? '')?.map(Number) ?? [];
      if (from !== session.size || to! - from + 1 !== body.length) return refuse(answer, 416, 'invalidRange');
      session.parts.push(body);
      session.size += body.length;
      if (session.size < all!) return answer(202, { nextExpectedRanges: [`${session.size}-`] });
      if (at(session.path)) return refuse(answer, 409, 'nameAlreadyExists');
      put(session.path, Buffer.concat(session.parts));
      return answer(201, view(at(session.path)!));
    }
    const guid = url.searchParams.get('UniqueId') ?? url.pathname.replace('/y23/', '');
    const item = live().find((entry) => entry.guid === guid);
    if (!item?.bytes) return refuse(answer, 404, 'itemNotFound');
    answer(200, item.bytes, { 'Content-Type': 'application/octet-stream' });
  }

  const serve = (handle: typeof onGraph): Server => createServer((req, res: ServerResponse) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part)).on('end', () => {
      const url = new URL(req.url!, 'http://graph.test');
      fake.log.push(`${req.method} ${url.pathname}`);
      setTimeout(() => {
        try {
          handle(req, Buffer.concat(parts), url, (status, value, headers = {}) => {
            const text = Buffer.isBuffer(value) || typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);
            res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), 'Set-Cookie': 'x=1', ...headers });
            if (Buffer.isBuffer(value) && fake.cut > 0) {
              fake.cut--;
              res.write(value.subarray(0, value.length >> 1), () => res.destroy());
            } else res.end(text);
          });
        } catch (error) {
          res.writeHead(500).end(String(error));
        }
      }, fake.slow);
    });
  });
  const graph = serve(onGraph);
  const content = serve(onContent);
  for (const server of [graph, content]) await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  fake.port = (graph.address() as AddressInfo).port;
  return fake;
}
export type FakeGraph = Awaited<ReturnType<typeof fakeGraph>>;
