import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PhoneOneDriveAuth } from '../../src/android/onedrive';
import type { TokenStorage } from '../../src/node/tokenStorage';
import { createDesk } from '../../src/node/desk';
import type { Remote } from '../../src/node/remotes/folder';
import { downloadDesk, SyncService } from '../../src/node/sync';

function memorySecrets(available = true): TokenStorage & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    available: async () => available,
    encrypt: async (text) => Buffer.from('enc:' + Buffer.from(text, 'utf8').toString('base64'), 'utf8'),
    decrypt: async (bytes) => {
      const raw = bytes.toString('utf8');
      if (!raw.startsWith('enc:')) throw new Error('Bad ciphertext');
      return Buffer.from(raw.slice(4), 'base64').toString('utf8');
    },
  };
}

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function clientInfo(uid: string, utid: string): string {
  return Buffer.from(JSON.stringify({ uid, utid })).toString('base64url');
}

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>) {
  const server = createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err: unknown) => {
      res.statusCode = 500;
      res.end(String(err));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('No address');
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of req) parts.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(parts);
}

/** Fake Microsoft Entra v2.0 OAuth2 server for PKCE + refresh testing. */
async function startFakeAuth() {
  const authRequests: URL[] = [];
  const tokenRequests: Record<string, string>[] = [];
  const codes = new Map<string, { challenge: string; redirectUri: string }>();
  let nextAccess = 0;
  let expiresIn = 3600;
  let refuseRefresh: { status: number; body: Record<string, string> } | null = null;
  let refreshDelayMs = 0;
  let account = {
    uid: '11111111-2222-3333-4444-555555555555',
    utid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    username: 'alex@uni.example',
  };

  const server = await listen(async (req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    if (url.pathname === '/token' && req.method === 'POST') {
      const params = Object.fromEntries(new URLSearchParams((await readBody(req)).toString('utf8')));
      tokenRequests.push(params);
      const sendJson = (status: number, value: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(value));
      };
      if (params['grant_type'] === 'authorization_code') {
        const entry = codes.get(params['code'] ?? '');
        if (!entry) return sendJson(400, { error: 'invalid_grant', error_description: 'Unknown code' });
        const expected = createHash('sha256').update(params['code_verifier'] ?? '').digest('base64url');
        if (expected !== entry.challenge) return sendJson(400, { error: 'invalid_grant', error_description: 'PKCE mismatch' });
        if (params['redirect_uri'] !== entry.redirectUri) return sendJson(400, { error: 'invalid_grant', error_description: 'Redirect mismatch' });
        codes.delete(params['code']!);
        return sendJson(200, {
          access_token: `access-${++nextAccess}`,
          refresh_token: 'refresh-1',
          expires_in: expiresIn,
          id_token: fakeJwt({ preferred_username: account.username, oid: account.uid, tid: account.utid }),
          client_info: params['client_info'] === '1' ? clientInfo(account.uid, account.utid) : undefined,
        });
      }
      if (params['grant_type'] === 'refresh_token') {
        if (refreshDelayMs > 0) await new Promise((r) => setTimeout(r, refreshDelayMs));
        if (refuseRefresh) return sendJson(refuseRefresh.status, refuseRefresh.body);
        if (params['refresh_token'] !== 'refresh-1') return sendJson(400, { error: 'invalid_grant' });
        return sendJson(200, {
          access_token: `access-${++nextAccess}`,
          refresh_token: 'refresh-1',
          expires_in: expiresIn,
          client_info: params['client_info'] === '1' ? clientInfo(account.uid, account.utid) : undefined,
        });
      }
      return sendJson(400, { error: 'unsupported_grant_type' });
    }
    res.statusCode = 404;
    res.end();
  });

  const openBrowser = async (authUrl: string): Promise<string> => {
    const parsed = new URL(authUrl);
    authRequests.push(parsed);
    const code = 'code-' + authRequests.length;
    codes.set(code, {
      challenge: parsed.searchParams.get('code_challenge') ?? '',
      redirectUri: parsed.searchParams.get('redirect_uri') ?? '',
    });
    const callback = new URL(parsed.searchParams.get('redirect_uri')!);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', parsed.searchParams.get('state') ?? '');
    return callback.toString();
  };

  return {
    url: server.url,
    close: server.close,
    authRequests,
    tokenRequests,
    openBrowser,
    setExpiresIn: (s: number) => { expiresIn = s; },
    setRefuseRefresh: (v: { status: number; body: Record<string, string> } | null) => { refuseRefresh = v; },
    setRefreshDelay: (ms: number) => { refreshDelayMs = ms; },
    setAccount: (next: typeof account) => { account = next; },
  };
}

type DriveKind = 'business' | 'personal';
type DriveEntry = { id: string; parent: string; name: string; bytes?: Buffer; rev: number; deleted?: boolean };

/**
 * Fake Microsoft Graph + separate SharePoint download/upload server.
 * Supports both OneDrive for Business (university/work) and Personal OneDrive quirks.
 */
async function startFakeGraph(kind: DriveKind) {
  const items: DriveEntry[] = [{ id: 'root', parent: '', name: 'root', rev: 1 }];
  let nextId = 1;
  const downloads: string[] = [];
  let rejectedIfNoneMatch = 0;
  let sharePointRequests = 0;
  let sharePointHadAuth = false;
  const uploadSessions = new Map<string, { path: string; chunks: Buffer[] }>();

  const child = (parent: string, name: string) => items.find((i) => !i.deleted && i.parent === parent && i.name === name);
  const at = (rel: string): DriveEntry | undefined => {
    if (!rel) return items[0];
    return rel.split('/').reduce<DriveEntry | undefined>((cur, part) => cur && child(cur.id, part), items[0]);
  };
  const add = (parent: string, name: string, bytes?: Buffer): DriveEntry => {
    const entry: DriveEntry = { id: `item-${nextId++}`, parent, name, bytes, rev: 1 };
    items.push(entry);
    return entry;
  };
  const put = (fullPath: string, bytes: Buffer) => {
    const parts = fullPath.split('/');
    const name = parts.pop()!;
    let parent = 'root';
    for (const part of parts) parent = (child(parent, part) ?? add(parent, part)).id;
    const existing = child(parent, name);
    if (existing) { existing.bytes = bytes; existing.rev++; }
    else add(parent, name, bytes);
  };
  const del = (fullPath: string) => {
    const entry = at(fullPath);
    if (entry) { entry.deleted = true; entry.rev++; }
  };
  const pathOf = (entry: DriveEntry): string => {
    const parts: string[] = [];
    let cur: DriveEntry | undefined = entry;
    while (cur && cur.id !== 'root') {
      parts.unshift(cur.name);
      cur = items.find((i) => i.id === cur!.parent);
    }
    return parts.join('/');
  };
  const eTag = (entry: DriveEntry) =>
    kind === 'business'
      ? `"{3F2504E0-4F89-11D3-9A0C-${entry.id.padStart(12, '0')}},${entry.rev}"`
      : `"${entry.id}.${entry.rev}"`;

  // Separate host/port standing in for https://<tenant>-my.sharepoint.com
  const sharePoint = await listen(async (req, res) => {
    sharePointRequests++;
    if (req.headers.authorization) sharePointHadAuth = true;
    const url = new URL(req.url!, 'http://127.0.0.1');
    const dlId = /^\/personal\/alex\/_layouts\/15\/download\.aspx\/(.+)$/.exec(url.pathname)?.[1];
    if (dlId && req.method === 'GET') {
      const entry = items.find((i) => i.id === dlId && !i.deleted && i.bytes);
      if (!entry) { res.statusCode = 404; res.end(); return; }
      downloads.push(pathOf(entry));
      res.end(entry.bytes);
      return;
    }
    const sessionId = /^\/personal\/alex\/_api\/v2\.0\/upload\/(.+)$/.exec(url.pathname)?.[1];
    if (sessionId && req.method === 'PUT') {
      const session = uploadSessions.get(sessionId);
      if (!session) { res.statusCode = 404; res.end(); return; }
      const chunk = await readBody(req);
      session.chunks.push(chunk);
      const range = req.headers['content-range'] ?? '';
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (m && Number(m[2]) + 1 === Number(m[3])) {
        if (at(session.path)) { res.statusCode = 409; res.end(); return; }
        put(session.path, Buffer.concat(session.chunks));
        uploadSessions.delete(sessionId);
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({}));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  const view = (entry: DriveEntry, includeDownloadUrl = false) => {
    if (entry.deleted) {
      // OneDrive for Business flattens deleted items' parentReference to root and omits file/name.
      return kind === 'business'
        ? { id: entry.id, deleted: { state: 'deleted' }, parentReference: { id: 'root' } }
        : { id: entry.id, name: entry.name, deleted: { state: 'deleted' }, parentReference: { id: entry.parent } };
    }
    const base: Record<string, unknown> = {
      id: entry.id,
      name: entry.name,
      eTag: eTag(entry),
      parentReference: entry.parent ? { id: entry.parent } : undefined,
      ...(entry.bytes ? { file: {}, size: entry.bytes.length } : { folder: {} }),
    };
    if (includeDownloadUrl && kind === 'business' && entry.bytes) {
      base['@microsoft.graph.downloadUrl'] = `${sharePoint.url}/personal/alex/_layouts/15/download.aspx/${entry.id}`;
    }
    return base;
  };

  const graph = await listen(async (req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    const route = decodeURIComponent(url.pathname);
    const send = (value: unknown, status = 200) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(value));
    };
    if (!req.headers.authorization?.startsWith('Bearer ')) return send({ error: 'unauthorized' }, 401);

    if (route === "/me/drive/root/search(q='desk.json')") {
      const prefix = kind === 'business' ? '/drives/b!uni-drive/root:' : '/drive/root:';
      const matches = items
        .filter((i) => !i.deleted && i.bytes && i.name === 'desk.json')
        .map((i) => {
          const parentEntry = items.find((p) => p.id === i.parent)!;
          const folderRel = pathOf(parentEntry);
          const encoded = folderRel ? '/' + folderRel.split('/').map(encodeURIComponent).join('/') : '';
          return { id: i.id, name: i.name, file: {}, parentReference: { id: i.parent, path: prefix + encoded } };
        });
      return send({ value: matches });
    }

    if (route === '/me/drive/root/delta') {
      return send({
        value: items.filter((i) => i.id !== 'root').map((i) => view(i, false)),
        '@odata.deltaLink': `${graph.url}/me/drive/root/delta`,
      });
    }

    if (route === '/me/drive/root/children' && req.method === 'GET') {
      return send({ value: items.filter((i) => !i.deleted && i.parent === 'root').map((i) => view(i)) });
    }

    const childrenPath = /^\/me\/drive\/root:\/(.+):\/children$/.exec(route)?.[1];
    if (childrenPath && req.method === 'GET') {
      const folder = at(childrenPath);
      if (!folder || folder.bytes) return send({}, 404);
      return send({ value: items.filter((i) => !i.deleted && i.parent === folder.id).map((i) => view(i)) });
    }

    const sessionPath = /^\/me\/drive\/root:\/(.+):\/createUploadSession$/.exec(route)?.[1];
    if (sessionPath && req.method === 'POST') {
      if (kind === 'business' && req.headers['if-none-match'] === '*') {
        rejectedIfNoneMatch++;
        return send({ error: { code: 'invalidRequest', message: 'If-None-Match not supported' } }, 400);
      }
      if (at(sessionPath)) return send({ error: { code: 'nameAlreadyExists' } }, 409);
      const id = `s-${nextId++}`;
      uploadSessions.set(id, { path: sessionPath, chunks: [] });
      return send({ uploadUrl: `${sharePoint.url}/personal/alex/_api/v2.0/upload/${id}` });
    }

    const putPath = /^\/me\/drive\/root:\/(.+):\/content$/.exec(route)?.[1];
    if (putPath && req.method === 'PUT') {
      if (kind === 'business' && req.headers['if-none-match'] === '*') {
        rejectedIfNoneMatch++;
        return send({ error: { code: 'invalidRequest', message: 'If-None-Match not supported' } }, 400);
      }
      if (at(putPath)) return send({ error: { code: 'nameAlreadyExists' } }, 409);
      put(putPath, await readBody(req));
      return send(view(at(putPath)!));
    }

    const itemContent = /^\/me\/drive\/items\/([^/]+)\/content$/.exec(route)?.[1];
    if (itemContent && req.method === 'GET') {
      const entry = items.find((i) => i.id === itemContent && !i.deleted && i.bytes);
      if (!entry) return send({}, 404);
      downloads.push(pathOf(entry));
      res.end(entry.bytes);
      return;
    }

    const itemChildren = /^\/me\/drive\/items\/([^/]+)\/children$/.exec(route)?.[1];
    if (itemChildren && req.method === 'POST') {
      const parent = items.find((i) => i.id === itemChildren && !i.deleted && !i.bytes);
      if (!parent) return send({}, 404);
      const { name } = JSON.parse((await readBody(req)).toString('utf8')) as { name: string };
      if (child(parent.id, name)) return send({}, 409);
      return send(view(add(parent.id, name)));
    }

    const itemId = /^\/me\/drive\/items\/([^/]+)$/.exec(route)?.[1];
    if (itemId && req.method === 'PATCH') {
      const entry = items.find((i) => i.id === itemId && !i.deleted);
      if (!entry) return send({}, 404);
      const ifMatch = req.headers['if-match'];
      if (ifMatch && ifMatch !== eTag(entry)) return send({}, 412);
      const move = JSON.parse((await readBody(req)).toString('utf8')) as { name: string; parentReference: { id: string } };
      if (child(move.parentReference.id, move.name)) return send({}, 409);
      entry.parent = move.parentReference.id;
      entry.name = move.name;
      entry.rev++;
      return send(view(entry));
    }

    const rootPath = /^\/me\/drive\/root(?::\/(.+))?$/.exec(route);
    if (rootPath && req.method === 'GET') {
      const entry = at(rootPath[1] ?? '');
      if (!entry) return send({}, 404);
      return send(view(entry, true));
    }

    return send({}, 404);
  });

  return {
    url: graph.url,
    put,
    del,
    at,
    downloads,
    stats: () => ({ rejectedIfNoneMatch, sharePointRequests, sharePointHadAuth }),
    close: async () => { await Promise.all([graph.close(), sharePoint.close()]); },
  };
}

let temp: string;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'phone-onedrive-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await rm(temp, { recursive: true, force: true });
});

describe('PhoneOneDriveAuth (PKCE, secrets, refresh, interrupted sign-in, university accounts)', () => {
  test('PKCE sign-in requests Files.ReadWrite only, verifies state, builds MSAL homeAccountId, and persists via secrets', async () => {
    const authServer = await startFakeAuth();
    const secrets = memorySecrets(true);
    try {
      const auth = new PhoneOneDriveAuth('client-123', {
        storage: secrets,
        openBrowser: authServer.openBrowser,
        authority: authServer.url,
        cacheDir: join(temp, 'state'),
      });
      const name = await auth.signIn();
      expect(name).toBe('alex@uni.example');

      // Scopes: strictly Files.ReadWrite (never Files.ReadWrite.All or Sites.*).
      const req = authServer.authRequests[0]!;
      const scopes = (req.searchParams.get('scope') ?? '').split(' ');
      expect(scopes).toEqual(['Files.ReadWrite', 'offline_access', 'openid', 'profile']);
      expect(scopes.some((s) => /All|Sites/i.test(s))).toBe(false);
      expect(req.searchParams.get('prompt')).toBe('select_account');
      expect(req.searchParams.get('code_challenge_method')).toBe('S256');
      expect(req.searchParams.get('redirect_uri')).toBe('app.notebook://signin');

      // Stable homeAccountId matching MSAL's uid.utid format.
      expect(auth.remote('Notebook').id).toBe('onedrive:11111111-2222-3333-4444-555555555555.aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee:Notebook');

      // Reloads encrypted tokens from secrets in a fresh instance.
      const reloaded = new PhoneOneDriveAuth('client-123', {
        storage: secrets,
        openBrowser: authServer.openBrowser,
        authority: authServer.url,
        cacheDir: join(temp, 'state'),
      });
      expect(await reloaded.accountName()).toBe('alex@uni.example');
      expect(await reloaded.token()).toBe('access-1');
    } finally {
      await authServer.close();
    }
  });

  test('rejects mismatched state on callback', async () => {
    const authServer = await startFakeAuth();
    try {
      const auth = new PhoneOneDriveAuth('client-state', {
        storage: memorySecrets(true),
        openBrowser: async () => 'app.notebook://signin?code=code-1&state=wrong-state',
        authority: authServer.url,
        cacheDir: join(temp, 'state'),
      });
      await expect(auth.signIn()).rejects.toThrow('Could not sign in to OneDrive.');
      expect(await auth.accountName()).toBeNull();
    } finally {
      await authServer.close();
    }
  });

  test('refreshes proactively one request at a time; refused refresh clears tokens but leaves desk untouched', async () => {
    const authServer = await startFakeAuth();
    const secrets = memorySecrets(true);
    const deskDir = join(temp, 'desk');
    await mkdir(join(deskDir, 'Thoughts'), { recursive: true });
    await writeFile(join(deskDir, 'desk.json'), JSON.stringify({ version: 1, id: 'phone-desk' }));
    await writeFile(join(deskDir, 'Thoughts', 'Note.md'), '---\nid: n1\ndate: 2026-12-24\n---\nKept on phone\n');
    try {
      authServer.setExpiresIn(30); // Already inside 60s refresh window.
      const auth = new PhoneOneDriveAuth('client-refresh', {
        storage: secrets,
        openBrowser: authServer.openBrowser,
        authority: authServer.url,
        cacheDir: join(temp, 'state'),
      });
      await auth.signIn();

      authServer.setExpiresIn(3600);
      authServer.setRefreshDelay(40);
      const tokens = await Promise.all([auth.token(), auth.token(), auth.token(), auth.token()]);
      expect(tokens).toEqual(['access-2', 'access-2', 'access-2', 'access-2']);
      expect(authServer.tokenRequests.filter((r) => r['grant_type'] === 'refresh_token')).toHaveLength(1);

      // Force another expiry and refuse refresh -> plain message, desk untouched.
      authServer.setExpiresIn(10);
      await auth.signIn();
      authServer.setRefreshDelay(0);
      authServer.setRefuseRefresh({ status: 400, body: { error: 'invalid_grant', error_description: 'Token revoked' } });
      await expect(auth.token()).rejects.toThrow('Sign in to OneDrive again.');
      expect(await auth.accountName()).toBeNull();
      expect(await readFile(join(deskDir, 'Thoughts', 'Note.md'), 'utf8')).toContain('Kept on phone');
    } finally {
      await authServer.close();
    }
  });

  test('offline refresh keeps refresh token so retry succeeds when network returns', async () => {
    const authServer = await startFakeAuth();
    const secrets = memorySecrets(true);
    let offline = false;
    try {
      authServer.setExpiresIn(10);
      const auth = new PhoneOneDriveAuth('client-offline', {
        storage: secrets,
        openBrowser: authServer.openBrowser,
        authority: authServer.url,
        cacheDir: join(temp, 'state'),
        fetch: (...args) => (offline ? Promise.reject(new TypeError('network down')) : fetch(...args)),
      });
      await auth.signIn();
      offline = true;
      await expect(auth.token()).rejects.toMatchObject({ code: 'ENETDOWN' });
      expect(await auth.accountName()).toBe('alex@uni.example');
      offline = false;
      authServer.setExpiresIn(3600);
      expect(await auth.token()).toBe('access-2');
    } finally {
      await authServer.close();
    }
  });

  test('sign-in resumes after Android stops the app while the browser was open', async () => {
    const authServer = await startFakeAuth();
    const secrets = memorySecrets(true);
    let capturedAuthUrl = '';
    try {
      const first = new PhoneOneDriveAuth('client-kill', {
        storage: secrets,
        openBrowser: async (url) => {
          capturedAuthUrl = url;
          // Simulate OS killing the app before browser returns (promise never resolves).
          return new Promise<string>(() => undefined);
        },
        authority: authServer.url,
        cacheDir: join(temp, 'state'),
      });
      void first.signIn();
      await vi.waitFor(() => expect(capturedAuthUrl).toContain('/authorize?'));

      // User finishes sign-in in browser -> Android restarts app and signInAnswer() delivers callback URL once at start.
      const callbackUrl = await authServer.openBrowser(capturedAuthUrl);
      const restarted = new PhoneOneDriveAuth('client-kill', {
        storage: secrets,
        openBrowser: authServer.openBrowser,
        signInAnswer: () => callbackUrl,
        authority: authServer.url,
        cacheDir: join(temp, 'state'),
      });
      expect(await restarted.accountName()).toBe('alex@uni.example');
      expect(await restarted.token()).toBe('access-1');
    } finally {
      await authServer.close();
    }
  });

  test.each([
    'AADSTS65001: user or administrator has not consented',
    'AADSTS90094: admin consent required',
    'AADSTS90095: admin consent request',
    'Need admin approval for this application',
  ])('university admin approval error (%s) says so plainly and offers Save a copy', async (description) => {
    const authServer = await startFakeAuth();
    try {
      const auth = new PhoneOneDriveAuth('client-uni', {
        storage: memorySecrets(true),
        openBrowser: async () => `app.notebook://signin?error=access_denied&error_description=${encodeURIComponent(description)}`,
        authority: authServer.url,
        cacheDir: join(temp, 'state'),
      });
      await expect(auth.signIn()).rejects.toThrow('Your university needs to approve this app. Ask your administrator, or use Save a copy on your computer instead.');
    } finally {
      await authServer.close();
    }
  });
});

describe.each(['business', 'personal'] as const)('OneDrive sync with fake %s Graph', (kind) => {
  test('discovers desks, previews notes & bytes without downloading, uploads/downloads, and handles delta deletions', async () => {
    const authServer = await startFakeAuth();
    const graph = await startFakeGraph(kind);
    try {
      const auth = new PhoneOneDriveAuth(`client-${kind}`, {
        storage: memorySecrets(true),
        openBrowser: authServer.openBrowser,
        authority: authServer.url,
        graph: graph.url,
        cacheDir: join(temp, 'state'),
      });
      await auth.signIn();

      const marker = Buffer.from(JSON.stringify({ version: 1, id: 'uni-desk-1' }));
      const noteA = Buffer.from('---\nid: a\ndate: 2026-12-24\n---\nHello from university OneDrive\n');
      const pic = Buffer.alloc(12_345, 7);
      graph.put('Research Desk/desk.json', marker);
      graph.put('Research Desk/Thoughts/Field notes.md', noteA);
      graph.put('Research Desk/Media/chart.png', pic);
      graph.put('Research Desk/.notebook-trash/old/desk.json', marker);
      graph.put('Archive/Lab/desk.json', Buffer.from(JSON.stringify({ version: 1, id: 'other-desk' })));

      // Finds folders with desk.json automatically (ignoring .notebook-trash).
      expect(await auth.findDesks()).toEqual(['Archive/Lab', 'Research Desk']);

      // Preview counts notes and total bytes WITHOUT downloading note or picture bytes.
      const previewSvc = new SyncService(null, {
        deviceName: 'Test phone',
        oneDrive: (t) => auth.remote(t.path),
      });
      const preview = await previewSvc.previewStorage({ kind: 'onedrive', path: 'Research Desk' });
      expect(preview).toEqual({
        ok: true,
        value: {
          upload: 0,
          download: 2,
          differ: 0,
          remoteIsNew: false,
          notes: 1,
          bytes: noteA.length + pic.length,
        },
      });
      expect(graph.downloads.filter((p) => !p.endsWith('desk.json'))).toEqual([]);

      // Download desk and sync back a new note + large (> 4 MB) attachment.
      const localDir = join(temp, `local-${kind}`);
      const remote = auth.remote('Research Desk');
      const dl = await downloadDesk(remote, localDir);
      expect(dl.ok).toBe(true);
      if (!dl.ok) return;

      const sync = new SyncService(dl.value, {
        deviceName: 'Test phone',
        target: { kind: 'onedrive', path: 'Research Desk' },
        oneDrive: () => remote,
        backgroundTimer: false,
      });
      await writeFile(join(localDir, 'Thoughts', 'On phone.md'), '---\nid: p1\ndate: 2026-12-24\n---\nTyped on phone\n');
      await writeFile(join(localDir, 'Media', 'big.pdf'), Buffer.alloc(5 * 1024 * 1024, 9));
      expect((await sync.syncNow(false)).ok).toBe(true);
      expect(graph.at('Research Desk/Thoughts/On phone.md')?.bytes?.toString('utf8')).toContain('Typed on phone');
      expect(graph.at('Research Desk/Media/big.pdf')?.bytes?.length).toBe(5 * 1024 * 1024);

      if (kind === 'business') {
        // Business Graph rejected If-None-Match: *, fell back cleanly, and sent SharePoint requests without Bearer auth.
        expect(graph.stats().rejectedIfNoneMatch).toBeGreaterThan(0);
        expect(graph.stats().sharePointRequests).toBeGreaterThan(0);
        expect(graph.stats().sharePointHadAuth).toBe(false);
      }

      // Remote deletion in delta (even with flattened Business parentReference) removes local file cleanly.
      graph.del('Research Desk/Thoughts/Field notes.md');
      expect((await sync.syncNow(false)).ok).toBe(true);
      await expect(readFile(join(localDir, 'Thoughts', 'Field notes.md'))).rejects.toThrow();
    } finally {
      await Promise.all([authServer.close(), graph.close()]);
    }
  });
});

test('downloadDesk reports progress, can be cancelled, and resumes without re-downloading completed files', async () => {
  const authServer = await startFakeAuth();
  const graph = await startFakeGraph('business');
  try {
    const auth = new PhoneOneDriveAuth('client-resume', {
      storage: memorySecrets(true),
      openBrowser: authServer.openBrowser,
      authority: authServer.url,
      graph: graph.url,
      cacheDir: join(temp, 'state'),
    });
    await auth.signIn();

    graph.put('Desk/desk.json', Buffer.from(JSON.stringify({ version: 1, id: 'resume-desk' })));
    for (let i = 1; i <= 6; i++) {
      graph.put(`Desk/Thoughts/Note ${i}.md`, Buffer.from(`---\nid: n${i}\ndate: 2026-12-24\n---\nBody ${i}\n`));
    }

    const remote = auth.remote('Desk');
    const localDir = join(temp, 'resumed-desk');
    const controller = new AbortController();
    const seenProgress: Array<[number, number]> = [];
    const first = await downloadDesk(remote, localDir, undefined, {
      signal: controller.signal,
      onProgress(completed, total) {
        seenProgress.push([completed, total]);
        if (completed >= 3) controller.abort();
      },
    });
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.problem.message).toContain('paused');
    expect(seenProgress.length).toBeGreaterThanOrEqual(2);
    const downloadedBeforeCancel = graph.downloads.filter((p) => p.includes('Note '));
    expect(downloadedBeforeCancel.length).toBeGreaterThan(0);
    expect(downloadedBeforeCancel.length).toBeLessThan(6);

    // Resume: must NOT re-download the notes already saved before cancel, nor keep what a kill left half written.
    const staging = (await readdir(temp)).find(name => name.startsWith('.notebook-download-'))!;
    await writeFile(join(temp, staging, 'Thoughts', '.notebook-tmp-cut'), 'ha');
    graph.downloads.length = 0;
    const second = await downloadDesk(remote, localDir);
    expect(second.ok).toBe(true);
    const downloadedOnResume = graph.downloads.filter((p) => p.includes('Note '));
    expect(downloadedOnResume.length).toBeLessThan(6);
    expect(new Set([...downloadedBeforeCancel, ...downloadedOnResume]).size).toBe(6);
    for (let i = 1; i <= 6; i++) {
      expect(await readFile(join(localDir, 'Thoughts', `Note ${i}.md`), 'utf8')).toContain(`Body ${i}`);
    }
    expect((await readdir(join(localDir, 'Thoughts'))).sort()).toEqual([1, 2, 3, 4, 5, 6].map(i => `Note ${i}.md`));
  } finally {
    await Promise.all([authServer.close(), graph.close()]);
  }
});

test('phone with an existing desk: same desk id connects; another desk id is refused cleanly', async () => {
  const authServer = await startFakeAuth();
  const graph = await startFakeGraph('business');
  try {
    const auth = new PhoneOneDriveAuth('client-existing', {
      storage: memorySecrets(true),
      openBrowser: authServer.openBrowser,
      authority: authServer.url,
      graph: graph.url,
      cacheDir: join(temp, 'state'),
    });
    await auth.signIn();

    graph.put('SameDesk/desk.json', Buffer.from(JSON.stringify({ version: 1, id: 'shared-id' })));
    graph.put('SameDesk/Thoughts/From PC.md', Buffer.from('---\nid: pc1\ndate: 2026-12-24\n---\nFrom computer\n'));
    graph.put('OtherDesk/desk.json', Buffer.from(JSON.stringify({ version: 1, id: 'different-id' })));
    graph.put('OtherDesk/Thoughts/Other.md', Buffer.from('---\nid: o1\ndate: 2026-12-24\n---\nOther desk\n'));

    const phoneDir = join(temp, 'phone-desk');
    await mkdir(join(phoneDir, 'Thoughts'), { recursive: true });
    await writeFile(join(phoneDir, 'desk.json'), JSON.stringify({ version: 1, id: 'shared-id' }));
    await writeFile(join(phoneDir, 'Thoughts', 'From Phone.md'), '---\nid: ph1\ndate: 2026-12-24\n---\nFrom phone\n');

    const desk = createDesk({ who: 'user', oneDrive: auth });
    expect((await desk.openDesk(phoneDir)).ok).toBe(true);

    // Different desk id: refused with otherDesk, never mixed.
    const wrong = await desk.previewStorage({ kind: 'onedrive', path: 'OtherDesk' });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.problem.code).toBe('otherDesk');

    // Same desk id (as brought in from a copy): connects cleanly and merges both sides.
    const right = await desk.previewStorage({ kind: 'onedrive', path: 'SameDesk' });
    expect(right.ok).toBe(true);
    expect((await desk.connectStorage({ kind: 'onedrive', path: 'SameDesk' })).ok).toBe(true);
    expect(await readFile(join(phoneDir, 'Thoughts', 'From PC.md'), 'utf8')).toContain('From computer');
    expect(graph.at('SameDesk/Thoughts/From Phone.md')?.bytes?.toString('utf8')).toContain('From phone');
  } finally {
    await Promise.all([authServer.close(), graph.close()]);
  }
});

test('phone automatic sync has no background timer, syncs on open/return/change/leave, and retries quietly when back online', async () => {
  const localDir = join(temp, 'lifecycle-desk');
  await mkdir(join(localDir, 'Thoughts'), { recursive: true });
  await writeFile(join(localDir, 'desk.json'), JSON.stringify({ version: 1, id: 'life-desk' }));
  await writeFile(join(localDir, 'Thoughts', 'Note.md'), '---\nid: l1\ndate: 2026-12-24\n---\nInitial\n');

  let online = true;
  let syncCalls = 0;
  const store = new Map<string, Buffer>([
    ['desk.json', Buffer.from(JSON.stringify({ version: 1, id: 'life-desk' }))],
    ['Thoughts/Note.md', Buffer.from('---\nid: l1\ndate: 2026-12-24\n---\nInitial\n')],
  ]);
  const remote: Remote = {
    id: 'onedrive:test:Desk',
    reliableHints: true,
    list: async () => {
      syncCalls++;
      if (!online) throw Object.assign(new Error('OneDrive is offline.'), { code: 'ENETDOWN' });
      return [...store.keys()].sort();
    },
    hints: async (names) => Object.fromEntries(names.map((n) => [n, createHash('sha256').update(store.get(n)!).digest('hex')])),
    read: async (rel) => {
      if (!online) throw Object.assign(new Error('OneDrive is offline.'), { code: 'ENETDOWN' });
      const bytes = store.get(rel);
      if (!bytes) return null;
      const version = createHash('sha256').update(bytes).digest('hex');
      return { bytes, version, revision: version };
    },
    replace: async (rel, bytes) => {
      if (!online) throw Object.assign(new Error('OneDrive is offline.'), { code: 'ENETDOWN' });
      store.set(rel, bytes);
      return true;
    },
    remove: async (rel) => { store.delete(rel); return true; },
  };

  const states: string[] = [];
  const sync = new SyncService({ root: localDir, deskId: 'life-desk' }, {
    deviceName: 'Test phone',
    target: { kind: 'onedrive', path: 'Desk' },
    remote: () => remote,
    backgroundTimer: false,
    changeDelay: 30,
    onChange: (s) => states.push(s.status),
  });

  // 1. Open -> syncs once, and does NOT schedule a background interval.
  const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
  sync.start();
  await vi.waitFor(() => expect(syncCalls).toBe(1));
  expect(setIntervalSpy).not.toHaveBeenCalled();
  setIntervalSpy.mockRestore();

  // 2. Local change -> syncs after debounce delay.
  await writeFile(join(localDir, 'Thoughts', 'Note.md'), '---\nid: l1\ndate: 2026-12-24\n---\nChanged\n');
  sync.localChanged();
  await vi.waitFor(() => expect(store.get('Thoughts/Note.md')?.toString('utf8')).toContain('Changed'));

  // 3. Go underground (offline) on leave -> quiet offline state, no crash.
  online = false;
  await writeFile(join(localDir, 'Thoughts', 'Note.md'), '---\nid: l1\ndate: 2026-12-24\n---\nUnderground edit\n');
  // The sync before may still be ending: then there is nothing to start yet.
  let offlineRes: Awaited<ReturnType<typeof sync.trigger>> = null;
  await vi.waitFor(async () => { offlineRes = await sync.trigger('leave'); expect(offlineRes).not.toBeNull(); }, 5000);
  expect(offlineRes).toMatchObject({ ok: false });
  expect((await sync.getSyncState()).status).toBe('offline');

  // 4. Network returns -> retries automatically and sends the underground edit.
  online = true;
  await sync.trigger('online');
  expect((await sync.getSyncState()).status).toBe('idle');
  expect(store.get('Thoughts/Note.md')?.toString('utf8')).toContain('Underground edit');

  // 5. Return to app -> pulls remote edit.
  store.set('Thoughts/Note.md', Buffer.from('---\nid: l1\ndate: 2026-12-24\n---\nFrom laptop\n'));
  await sync.trigger('resume');
  expect(await readFile(join(localDir, 'Thoughts', 'Note.md'), 'utf8')).toContain('From laptop');
  sync.stop();
});

test.runIf(process.env['BENCH_75MB'] === '1')('measure 300 files, 75 MiB desk against a slowed fake Graph server', async () => {
  const { OneDriveRemote } = await import('../../src/node/remotes/onedrive');
  const RTT_MS = 20;
  const BYTES_PER_SEC = 5 * 1024 * 1024; // 5 MiB/s (~40 Mbps)
  const TOTAL_FILES = 300;
  const TARGET_BYTES = 75 * 1024 * 1024;

  type BenchEntry = { id: string; parent: string; name: string; bytes?: Buffer; rev: number };
  const items: BenchEntry[] = [
    { id: 'root', parent: '', name: 'root', rev: 1 },
    { id: 'desk', parent: 'root', name: 'Desk', rev: 1 },
    { id: 'thoughts', parent: 'desk', name: 'Thoughts', rev: 1 },
    { id: 'media', parent: 'desk', name: 'Media', rev: 1 },
  ];
  const byPath = new Map<string, BenchEntry>([
    ['Desk', items[1]!],
    ['Desk/Thoughts', items[2]!],
    ['Desk/Media', items[3]!],
  ]);
  const byId = new Map<string, BenchEntry>(items.map((i) => [i.id, i]));
  let idNum = 10;
  const addFile = (parentId: string, folderPath: string, name: string, bytes: Buffer) => {
    const entry: BenchEntry = { id: `f-${idNum++}`, parent: parentId, name, bytes, rev: 1 };
    items.push(entry);
    byPath.set(`${folderPath}/${name}`, entry);
    byId.set(entry.id, entry);
  };

  const marker = Buffer.from(JSON.stringify({ version: 1, id: 'bench-desk-75mb' }));
  addFile('desk', 'Desk', 'desk.json', marker);
  let usedBytes = marker.length;
  const noteCount = 259;
  for (let i = 1; i <= noteCount; i++) {
    const body = Buffer.from(`---\nid: n-${i}\ndate: 2026-12-24\n---\nInvented research note ${i}.\n` + 'word '.repeat(250) + '\n');
    addFile('thoughts', 'Desk/Thoughts', `Note ${String(i).padStart(3, '0')}.md`, body);
    usedBytes += body.length;
  }
  const mediaCount = TOTAL_FILES - 1 - noteCount;
  const remaining = TARGET_BYTES - usedBytes;
  const perMedia = Math.floor(remaining / mediaCount);
  const template = Buffer.alloc(perMedia, 0x5a);
  for (let i = 1; i <= mediaCount; i++) {
    const size = i === mediaCount ? remaining - perMedia * (mediaCount - 1) : perMedia;
    const bytes = size === perMedia ? Buffer.from(template) : Buffer.alloc(size, 0x5a);
    bytes[0] = i & 0xff;
    addFile('media', 'Desk/Media', `attachment-${String(i).padStart(2, '0')}.pdf`, bytes);
  }

  let httpRequests = 0;
  let downloadedBytes = 0;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const server = await listen(async (req, res) => {
    httpRequests++;
    const url = new URL(req.url!, 'http://127.0.0.1');
    const route = decodeURIComponent(url.pathname);
    await wait(RTT_MS);
    const view = (e: BenchEntry, withUrl = false) => ({
      id: e.id,
      name: e.name,
      eTag: `"{BENCH-${e.id}},${e.rev}"`,
      parentReference: e.parent ? { id: e.parent } : undefined,
      ...(e.bytes ? { file: {}, size: e.bytes.length } : { folder: {} }),
      ...(withUrl && e.bytes ? { '@microsoft.graph.downloadUrl': `${server.url}/sp/dl/${e.id}` } : {}),
    });
    if (route === '/me/drive/root/delta') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ value: items.filter((i) => i.id !== 'root').map((i) => view(i)), '@odata.deltaLink': `${server.url}/me/drive/root/delta` }));
      return;
    }
    const dlMatch = /^\/sp\/dl\/(.+)$/.exec(route);
    if (dlMatch) {
      const entry = byId.get(dlMatch[1]!);
      if (!entry?.bytes) { res.statusCode = 404; res.end(); return; }
      downloadedBytes += entry.bytes.length;
      const transferMs = Math.round((entry.bytes.length / BYTES_PER_SEC) * 1000);
      if (transferMs > 0) await wait(transferMs);
      res.end(entry.bytes);
      return;
    }
    const pathMatch = /^\/me\/drive\/root:\/(.+)$/.exec(route);
    if (pathMatch) {
      const entry = byPath.get(pathMatch[1]!);
      if (!entry) { res.statusCode = 404; res.end(); return; }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(view(entry, true)));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  try {
    const remote = new OneDriveRemote('Desk', 'bench-account', async () => 'fake-token', server.url, join(temp, 'cache'));
    const t0 = performance.now();
    const preview = await new SyncService(null, { deviceName: 'Bench', oneDrive: () => remote }).previewStorage({ kind: 'onedrive', path: 'Desk' });
    const previewMs = performance.now() - t0;
    expect(preview.ok).toBe(true);

    const reqBeforeDl = httpRequests;
    const bytesBeforeDl = downloadedBytes;
    const t1 = performance.now();
    const dl = await downloadDesk(remote, join(temp, 'bench-local'));
    const dlMs = performance.now() - t1;
    expect(dl.ok).toBe(true);
    if (!dl.ok) return;

    const changed = byPath.get('Desk/Thoughts/Note 001.md')!;
    changed.bytes = Buffer.from(changed.bytes!.toString('utf8') + '\nUpdated remotely.\n');
    changed.rev++;
    const reqBeforeInc = httpRequests;
    const bytesBeforeInc = downloadedBytes;
    const t2 = performance.now();
    const sync = new SyncService(dl.value, { deviceName: 'Bench', target: { kind: 'onedrive', path: 'Desk' }, oneDrive: () => remote, backgroundTimer: false });
    const inc = await sync.syncNow(false);
    const incMs = performance.now() - t2;
    expect(inc.ok).toBe(true);

    console.log('BENCH_75MB=' + JSON.stringify({
      files: TOTAL_FILES,
      deskMiB: 75,
      rttMs: RTT_MS,
      bandwidthMiBps: 5,
      previewMs: Math.round(previewMs),
      downloadSec: Number((dlMs / 1000).toFixed(2)),
      downloadRequests: httpRequests - reqBeforeDl,
      downloadedMiB: Number(((downloadedBytes - bytesBeforeDl) / (1024 * 1024)).toFixed(2)),
      incrementalOneNoteMs: Math.round(incMs),
      incrementalRequests: httpRequests - reqBeforeInc,
      incrementalBytes: downloadedBytes - bytesBeforeInc,
    }));
  } finally {
    await server.close();
  }
}, 90_000);
