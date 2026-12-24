/** The phone app online: requests, signing in, the safe store, and the real sync against a stand-in for Microsoft (graph.ts). */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { build, type Rollup } from 'vite';
import { APP_ID } from '../../src/shared/app';
import { adb, attach, disconnect, inApp, kill, open, press } from './device';
import { fakeGraph, type FakeGraph } from './graph';
import type * as OnPhone from './onPhone';

type Parts = typeof OnPhone;
/** This computer, seen from the emulator. */
const COMPUTER = '10.0.2.2';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const front = () => adb('dumpsys activity activities | grep topResumedActivity || true');

let parts: string;
let page: Page | undefined;
/** Puts the parts into the page. They take the place of the app's own `fetch`, so they need the browser's back. */
async function equip(fresh: Page): Promise<void> {
  page = fresh;
  await fresh.addInitScript(() => { (window as unknown as { real: typeof fetch }).real = window.fetch.bind(window); });
  await fresh.reload();
  await fresh.evaluate(`window.fetch = window.real; ${parts}; window.parts = parts; 0`);
}
const start = async () => equip(await open());
const onPhone = <T, A>(run: (parts: Parts, arg: A) => Promise<T>, arg: A): Promise<T> => page!.evaluate(`(${run.toString()})(window.parts, ${JSON.stringify(arg)})`);

/** Answers with what it was asked, and does what a bad network or a bad server does. */
const bytes60 = randomBytes(60 * 1024 * 1024);
const seen: string[] = [];
let closed = 0;
const server = createServer((req, res) => {
  const url = new URL(req.url!, 'http://test');
  seen.push(url.pathname);
  const body: Buffer[] = [];
  req.on('data', (part: Buffer) => body.push(part)).on('end', () => {
    const all = Buffer.concat(body);
    const status = Number(url.searchParams.get('status') ?? 200);
    const go = url.searchParams.get('to');
    if (url.pathname === '/loop') return res.writeHead(302, { Location: '/loop' }).end();
    if (url.pathname === '/go') return res.writeHead(status, { Location: go! }).end('moved');
    if (url.pathname === '/large') return res.writeHead(200, { 'Content-Length': bytes60.length }).end(bytes60);
    if (url.pathname === '/cut') return res.writeHead(200, { 'Content-Length': 200_000 }).write(Buffer.alloc(100_000), () => res.destroy());
    if (url.pathname === '/drip') {
      const timer = setInterval(() => res.write(Buffer.alloc(8192)), 50);
      return res.on('close', () => { clearInterval(timer); closed++; });
    }
    setTimeout(() => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': 'spy=1; Path=/', 'Retry-After': '7', 'X-Two': ['a', 'b'] });
      res.end(status === 204 ? undefined : JSON.stringify({ method: req.method, headers: req.headers, size: all.length, sha: sha256(all), text: all.length < 200 ? all.toString() : '' }));
    }, Number(url.searchParams.get('wait') ?? 0));
  });
});
let base: string;
let graph: FakeGraph | undefined;

test.beforeAll(async () => {
  const built = await build({ configFile: resolve('vite.android.config.mts'), logLevel: 'error',
    build: { write: false, minify: false, target: 'chrome114', lib: { entry: resolve('tests/android/onPhone.ts'), formats: ['iife'], name: 'parts' } } });
  parts = ((built as Rollup.RollupOutput[])[0]!.output[0]).code;
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  base = `http://${COMPUTER}:${(server.address() as AddressInfo).port}`;
  adb(`pm clear ${APP_ID}`);
});
test.beforeEach(async () => { if (!page) await start(); });
test.afterEach(async () => { await graph?.close(); graph = undefined; });
test.afterAll(async () => { server.closeAllConnections(); server.close(); await disconnect(); });

test('which addresses: a release refuses the test server, and every look-alike', () => {
  const out = mkdtempSync(join(tmpdir(), 'hosts-'));
  try {
    execFileSync('javac', ['-d', out, 'android/src/main/java/app/notebook/Hosts.java', 'tests/android/HostsCheck.java']);
    execFileSync('java', ['-cp', out, 'app.notebook.HostsCheck']);
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test('fetch: methods, bodies, answers, several at once', async () => {
  type Echo = { method: string; headers: Record<string, string>; size: number; sha: string; text: string };
  const outcome = await onPhone(async (_, base) => {
    const all = Uint8Array.from({ length: 1024 }, (_x, i) => i & 255);
    const echo = async (init?: RequestInit) => await (await fetch(base + '/echo?q=a%20b', init)).json() as Echo;
    const status = async (n: number) => {
      const r = await fetch(`${base}/echo?status=${n}`);
      return [r.status, r.ok, (await r.text()).length > 0];
    };
    const one = await fetch(new URL(base + '/echo'), { headers: { Authorization: 'Bearer k', 'If-None-Match': '*' } });
    const answer = { ok: one.ok, status: one.status, type: one.headers.get('content-type'), retry: one.headers.get('Retry-After'), two: one.headers.get('x-two'), cookie: one.headers.get('set-cookie'), all: [...one.headers.keys()], body: await one.json() as Echo };
    const began = performance.now();
    let [last, gap] = [began, 0];
    const beat = setInterval(() => { gap = Math.max(gap, performance.now() - last); last = performance.now(); }, 10);
    const many = await Promise.all(Array.from({ length: 8 }, (_x, i) => fetch(`${base}/echo?wait=1000`, { method: 'POST', body: `n${i}` }).then((r) => r.json() as Promise<Echo>)));
    clearInterval(beat);
    return {
      answer, many: many.map((m) => m.text), took: performance.now() - began, gap,
      post: await echo({ method: 'POST', body: '{"é":1}', headers: { 'Content-Type': 'application/json' } }),
      form: await echo({ method: 'POST', body: new URLSearchParams({ code: 'a b&c', x: 'é' }) }),
      put: await echo({ method: 'PUT', body: all, headers: { 'Content-Range': 'bytes 0-1023/1024', 'Content-Length': '1024' } }),
      part: await echo({ method: 'PUT', body: all.subarray(3, 10) }),
      patch: await echo({ method: 'PATCH', body: 'p', headers: { 'If-Match': '"{A},1"' } }),
      gone: await echo({ method: 'DELETE' }), empty: await echo({ method: 'POST' }),
      head: await fetch(base + '/echo', { method: 'HEAD' }).then(async (r) => [r.status, (await r.arrayBuffer()).byteLength]),
      codes: [await status(204), await status(400), await status(401), await status(404), await status(412), await status(429), await status(503)],
      bytes: new Uint8Array(await (await fetch(base + '/echo')).arrayBuffer()).length > 0,
    };
  }, base);
  const { answer } = outcome;
  expect(answer).toMatchObject({ ok: true, status: 200, type: 'application/json; charset=utf-8', retry: '7', two: 'a, b', cookie: null });
  expect(answer.all.filter((name) => name.startsWith('x-android'))).toEqual([]);
  expect(answer.body.headers).toMatchObject({ authorization: 'Bearer k', 'if-none-match': '*', 'user-agent': 'Notebook' });
  expect(outcome.many).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7']);
  expect(outcome.took).toBeLessThan(4000);
  expect(outcome.gap).toBeLessThan(500);
  expect(outcome.post).toMatchObject({ method: 'POST', text: '{"é":1}', headers: { 'content-type': 'application/json' } });
  expect(outcome.form).toMatchObject({ text: 'code=a+b%26c&x=%C3%A9', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' } });
  const all = Uint8Array.from({ length: 1024 }, (_x, i) => i & 255);
  expect(outcome.put).toMatchObject({ method: 'PUT', size: 1024, sha: sha256(all), headers: { 'content-range': 'bytes 0-1023/1024', 'content-length': '1024' } });
  expect(outcome.part).toMatchObject({ size: 7, sha: sha256(all.subarray(3, 10)) });
  expect(outcome.patch).toMatchObject({ method: 'PATCH', text: 'p', headers: { 'if-match': '"{A},1"' } });
  expect(outcome.gone).toMatchObject({ method: 'DELETE', size: 0 });
  expect(outcome.empty).toMatchObject({ method: 'POST', size: 0, headers: { 'content-length': '0' } });
  expect(outcome.head).toEqual([200, 0]);
  expect(outcome.codes).toEqual([[204, true, false], ...[400, 401, 404, 412, 429, 503].map((n) => [n, false, true])]);
  // No cookie is kept, neither by Java nor by the page.
  for (const echo of [outcome.post, outcome.put, outcome.gone]) expect(echo.headers).not.toHaveProperty('cookie');
  expect(inApp('grep -rlE "invalid/net/|q=a%20b" cache app_webview; true')).toBe('');
});

test('fetch: time limits, giving up, a cut line, offline', async () => {
  const outcome = await onPhone(async (_, base) => {
    const why = (act: Promise<unknown>) => act.then(() => 'fine', (error: Error) => [error.name, (error.cause as { code?: string } | undefined)?.code].filter(Boolean).join(' '));
    const early = new AbortController();
    setTimeout(() => early.abort(), 100);
    const half = new AbortController();
    const drip = await fetch(base + '/drip', { signal: half.signal });
    setTimeout(() => half.abort(), 200);
    const cancelled = await fetch(base + '/drip');
    await cancelled.body!.cancel();
    return {
      time: await why(fetch(base + '/echo?wait=5000', { signal: AbortSignal.timeout(200) })),
      given: await why(fetch(base + '/echo?wait=5000', { signal: early.signal })),
      before: await why(fetch(base + '/echo', { signal: AbortSignal.abort() })),
      half: await why(drip.arrayBuffer()),
      cut: await why(fetch(base + '/cut').then((r) => r.arrayBuffer())),
      nobody: await why(fetch(`http://${new URL(base).hostname}:1/`)),
    };
  }, base);
  expect(outcome).toEqual({ time: 'TimeoutError', given: 'AbortError', before: 'AbortError', half: 'AbortError', cut: expect.stringContaining('Error') as unknown as string, nobody: 'TypeError ECONNREFUSED' });
  await expect.poll(() => closed).toBe(2);
  adb('cmd connectivity airplane-mode enable');
  try {
    await expect.poll(() => onPhone(() => fetch('https://graph.microsoft.com/v1.0/', { signal: AbortSignal.timeout(3000) })
      .then(() => 'fine', (error: Error) => (error.cause as { code?: string } | undefined)?.code ?? error.name), null), { timeout: 30_000 }).toBe('ENOTFOUND');
  } finally {
    adb('cmd connectivity airplane-mode disable');
    await expect.poll(() => onPhone((_, to) => fetch(to).then((r) => r.status, () => 0), base + '/echo'), { timeout: 30_000 }).toBe(200);
  }
});

test('fetch: redirects are followed, never to a strange host, and the key stays with its own', async () => {
  graph = await fakeGraph('work');
  const other = `http://${COMPUTER}:${graph.port}`;
  graph.put('a.md', 'invented');
  seen.length = 0;
  const outcome = await onPhone(async (_, [base, other]) => {
    const auth = { Authorization: 'Bearer k' };
    const go = (to: string, status = 302) => `${base}/go?status=${status}&to=${encodeURIComponent(to)}`;
    const echo = async (url: string, init: RequestInit = {}) => await (await fetch(url, { headers: auth, ...init })).json() as { method: string; text: string; headers: Record<string, string> };
    const why = (url: string) => fetch(url, { headers: auth }).then(() => 'fine', (error: Error) => (error.cause as { code: string }).code);
    const same = await echo(go('/echo'));
    const kept = await echo(go('/echo', 307), { method: 'POST', body: 'again' });
    const turned = await echo(go('/echo', 303), { method: 'POST', body: 'once' });
    // The other host answers 401 to any request without a key it knows: here that is what we want.
    const away = await fetch(go(`${other}/v1.0/me/drive/root`), { headers: { Authorization: 'Bearer fake' } }).then((r) => r.status);
    const direct = await fetch(`${other}/v1.0/me/drive/root`, { headers: { Authorization: 'Bearer fake' } }).then((r) => r.status);
    return { same, kept, turned, away, direct,
      strange: [await why(go('https://example.com/x')), await why(go('http://localhost/x')), await why(go('file:///data/x')), await why(go('https://graph.microsoft.com@example.com/'))],
      first: [await why('https://example.com/'), await why('http://graph.microsoft.com/'), await why('https://sharepoint.com.example.com/')],
      loop: await why(base + '/loop') };
  }, [base, other]);
  expect(outcome.same).toMatchObject({ method: 'GET', headers: { authorization: 'Bearer k' } });
  expect(outcome.kept).toMatchObject({ method: 'POST', text: 'again' });
  expect(outcome.turned).toMatchObject({ method: 'GET', text: '' });
  expect([outcome.away, outcome.direct]).toEqual([401, 200]);
  expect(outcome.strange).toEqual(['EACCES', 'EACCES', 'EACCES', 'EACCES']);
  expect(outcome.first).toEqual(['EACCES', 'EACCES', 'EACCES']);
  expect(outcome.loop).toBe('ECONNRESET');
});

test('the page itself still reaches nothing', async () => {
  seen.length = 0;
  await onPhone(async (_, base) => {
    const { real } = window as unknown as { real: typeof fetch };
    void real(base + '/page').catch(() => 0);
    const request = new XMLHttpRequest();
    request.open('GET', base + '/page');
    request.send();
    new Image().src = base + '/page';
    try { new WebSocket(base.replace('http', 'ws') + '/page'); } catch { /* Refused at once. */ }
    navigator.sendBeacon(base + '/page', 'x');
    // Long enough: the app's own `fetch` reaches that server in some milliseconds.
    await new Promise((done) => { setTimeout(done, 1000); });
  }, base);
  await page!.evaluate((to) => { location.href = to; }, base + '/page');
  await page!.waitForTimeout(500);
  expect(seen).toEqual([]);
  expect(page!.url()).toBe('https://notebook.invalid/');
});

test('60 MB down and up, not several times in memory', async () => {
  test.setTimeout(180_000);
  await start();
  /** Java's heap in the app, and everything of the page's process, in MB. */
  const web = adb("ps -A -o PID,NAME | grep 'webview:sandboxed'").trim().split(/\s+/)[0]!;
  const memory = () => ({ java: Number(/Java Heap:\s+(\d+)/.exec(adb(`dumpsys meminfo ${APP_ID}`))![1]) / 1024, page: Number(/TOTAL PSS:\s+(\d+)/.exec(adb(`dumpsys meminfo ${web}`))![1]) / 1024 });
  const during = async <T>(act: Promise<T>) => {
    const before = memory();
    const most = { ...before };
    let running = true;
    const done = act.finally(() => { running = false; });
    while (running) {
      const now = memory();
      most.java = Math.max(most.java, now.java);
      most.page = Math.max(most.page, now.page);
      await new Promise((next) => { setTimeout(next, 20); });
    }
    const value = await done;
    const more = { java: Math.round(most.java - before.java), page: Math.round(most.page - before.page) };
    return { value, more };
  };
  const down = await during(onPhone(async (_, base) => {
    const began = performance.now();
    const all = await (await fetch(base + '/large')).arrayBuffer();
    const took = Math.round(performance.now() - began);
    (window as unknown as { all: ArrayBuffer }).all = all;
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
    return { took, sha: Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') };
  }, base));
  expect(down.value.sha).toBe(sha256(bytes60));
  const up = await during(onPhone(async (_, base) => {
    const { all } = window as unknown as { all: ArrayBuffer };
    const began = performance.now();
    const echo = await (await fetch(base + '/echo', { method: 'PUT', body: all })).json() as { sha: string };
    return { took: Math.round(performance.now() - began), sha: echo.sha };
  }, base));
  expect(up.value.sha).toBe(sha256(bytes60));
  console.log('60 MB, most extra memory in MB:', JSON.stringify({ down: { ms: down.value.took, ...down.more }, up: { ms: up.value.took, ...up.more } }));
  expect(down.more.java).toBeLessThan(30);
  expect(down.more.page).toBeLessThan(200);
});

const signInUrl = (g: FakeGraph, state = 'invented-state') => `http://${COMPUTER}:${g.port}/common/oauth2/v2.0/authorize?` + new URLSearchParams({
  client_id: 'x', response_type: 'code', redirect_uri: 'app.notebook://signin', scope: 'Files.ReadWrite offline_access openid profile', state,
  code_challenge: createHash('sha256').update('verifier').digest('base64url'), code_challenge_method: 'S256' }).toString();
const answer = (address: string) => new URL(address).searchParams;

test('sign-in: there and back, given up, and stopped by Android in between', async () => {
  test.setTimeout(180_000);
  graph = await fakeGraph('work');
  // The browser's own first questions are not ours.
  adb('echo "chrome --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line; am set-debug-app --persistent com.android.chrome');
  const url = signInUrl(graph);
  const begin = () => page!.evaluate(`window.outcome = null; window.parts.signInBrowser(${JSON.stringify(url)}).then((a) => { window.outcome = a; }, (e) => { window.outcome = '!' + e.message; }); 0`);
  const outcome = () => page!.evaluate(() => (window as unknown as { outcome: string | null }).outcome);
  await start();

  await test.step('there and back', async () => {
    await begin();
    await press('Accept as Sam');
    await expect.poll(outcome, { timeout: 15_000 }).toMatch(/^app\.notebook:\/\/signin\?/);
    const back = answer((await outcome())!);
    expect(back.get('state')).toBe('invented-state');
    expect(front()).toContain(APP_ID);
    // What it brought opens the account.
    const status = await onPhone(async (_, [base, code]) => {
      const form = new URLSearchParams({ grant_type: 'authorization_code', code: code!, redirect_uri: 'app.notebook://signin', code_verifier: 'verifier' });
      const { access_token: key } = await (await fetch(base + '/common/oauth2/v2.0/token', { method: 'POST', body: form })).json() as { access_token: string };
      return (await fetch(base + '/v1.0/me/drive/root', { headers: { Authorization: 'Bearer ' + key } })).status;
    }, [`http://${COMPUTER}:${graph!.port}`, back.get('code')]);
    expect(status).toBe(200);
  });

  await test.step('the user goes back without it', async () => {
    await begin();
    await expect.poll(front).not.toContain(`${APP_ID}/.MainActivity`);
    expect(await outcome()).toBeNull();
    adb('input keyevent KEYCODE_BACK');
    await expect.poll(outcome).toBe('!Sign-in was not finished. Try again.');
  });

  await test.step('an address nobody waits for is dropped, and other pages are not opened', async () => {
    adb(`am start -W -a android.intent.action.VIEW -d "app.notebook://signin?code=stolen" ${APP_ID}`);
    expect(await onPhone(async (p) => p.signInAnswer(), null)).toBeNull();
    expect(await onPhone((p) => p.signInBrowser('https://example.com/').then(() => '', (e: Error) => e.message), null)).toContain('could not be opened');
    expect(front()).toContain(APP_ID);
  });

  await test.step('the app is stopped while the browser is open', async () => {
    const verifier = await onPhone(async (p) => {
      await p.fs.mkdir('/state', { recursive: true });
      await p.fs.writeFile('/state/waiting', await p.secrets.encrypt('verifier é'));
      return p.fs.readFile('/state/waiting').then((b) => b.length);
    }, null);
    expect(verifier).toBeGreaterThan(20);
    await begin();
    await expect.poll(front).not.toContain(`${APP_ID}/.MainActivity`);
    adb(`run-as ${APP_ID} kill -9 $(pidof ${APP_ID})`);
    await press('Accept as Sam');
    await expect.poll(front, { timeout: 15_000 }).toContain(`${APP_ID}/.MainActivity`);
    await equip(await attach());
    const [address, again, kept] = await onPhone(async (p) => [p.signInAnswer(), p.signInAnswer(), await p.secrets.decrypt(await p.fs.readFile('/state/waiting') as unknown as Buffer)], null);
    expect(answer(address!).get('state')).toBe('invented-state');
    expect(answer(address!).get('code')).toBeTruthy();
    expect([again, kept]).toEqual([null, 'verifier é']);
  });

  await test.step('stopped, and the user comes back without it', async () => {
    await begin();
    await expect.poll(front).not.toContain(`${APP_ID}/.MainActivity`);
    adb(`run-as ${APP_ID} kill -9 $(pidof ${APP_ID})`);
    adb('input keyevent KEYCODE_BACK');
    await start();
    expect(await onPhone(async (p) => p.signInAnswer(), null)).toBeNull();
    adb(`am start -W -a android.intent.action.VIEW -d "app.notebook://signin?code=late" ${APP_ID}`);
    expect(await onPhone(async (p) => p.signInAnswer(), null)).toBeNull();
  });
});

test('secrets: closed on the disk, open after a restart, and "sign in again" once the key is gone', async () => {
  await start();
  const text = 'invented key é ✓ ' + 'x'.repeat(8000);
  const hex = await onPhone(async (p, words) => {
    if (!await p.secrets.available()) return '';
    const [one, two] = [await p.secrets.encrypt(words), await p.secrets.encrypt(words)];
    if (one.equals(two)) return 'the same twice';
    return Array.from(one, (b) => b.toString(16).padStart(2, '0')).join('');
  }, text);
  expect(hex).toHaveLength((Buffer.byteLength(text) + 12 + 16) * 2);
  expect(Buffer.from(hex, 'hex').includes('invented')).toBe(false);
  const reopen = (closed: string) => onPhone((p, h) => p.secrets.decrypt(Uint8Array.from(h.match(/../g)!, (b) => parseInt(b, 16)) as unknown as Buffer).catch((e: Error) => '!' + e.message), closed);
  kill();
  await start();
  expect(await reopen(hex)).toBe(text);
  const again = '!Sign in again: this phone cannot read the saved sign-in.';
  expect(await reopen(hex.slice(0, -2) + (hex.endsWith('00') ? '01' : '00'))).toBe(again);
  expect(await reopen('00')).toBe(again);
  // As on a phone the files were moved to: the key stayed on the old one.
  adb(`pm clear ${APP_ID}`);
  await start();
  expect(await reopen(hex)).toBe(again);
  expect(await onPhone(async (p) => p.secrets.decrypt(await p.secrets.encrypt('new')), null)).toBe('new');
  expect(await reopen(hex)).toBe(again);
});

/** One run of the real sync on the phone. `how`: connect first. */
const sync = (port: number, how: 'connect' | 'run') => onPhone(async (p, [root, how]) => {
  const target = { kind: 'onedrive' as const, path: 'Study/My desk' };
  if (how === 'connect') {
    await p.fs.mkdir('/synced/Media', { recursive: true });
    await p.fs.writeFile('/synced/desk.json', JSON.stringify({ version: 1, id: 'invented-desk' }));
    await p.fs.writeFile('/synced/Media/clip é.mp4', new Uint8Array(6 * 1024 * 1024).fill(120));
    for (let n = 0; n < 20; n++) await p.fs.writeFile(`/synced/From phone ${n}.md`, `phone ${n}`);
  }
  const service = new p.SyncService({ root: '/synced', deskId: 'invented-desk' }, { deviceName: 'phone', target,
    oneDrive: () => new p.OneDriveRemote(target.path, 'account', async () => 'fake', root) });
  const done = how === 'connect' ? await service.connectStorage(target) : await service.syncNow(false);
  return done.ok ? 'ok' : done.problem.message;
}, [`http://${COMPUTER}:${port}/v1.0`, how] as const);
const phoneFiles = () => onPhone(async (p) => {
  const all: Record<string, string> = {};
  const walk = async (folder: string) => {
    for (const entry of await p.fs.readdir('/synced' + folder, { withFileTypes: true })) {
      const path = folder + '/' + entry.name;
      if (entry.isDirectory()) await walk(path);
      else all[path.slice(1)] = await p.fs.readFile('/synced' + path, 'utf8');
    }
  };
  await walk('');
  return all;
}, null);
function fill(g: FakeGraph): void {
  g.put('Study/My desk/desk.json', JSON.stringify({ version: 1, id: 'invented-desk' }));
  for (let n = 0; n < 60; n++) g.put(`Study/My desk/Thoughts/Thought ${n}.md`, `words ${n} é`);
}

for (const kind of ['work', 'personal'] as const) {
  test(`the real sync on the phone, with a ${kind} account`, async () => {
    test.setTimeout(180_000);
    graph = await fakeGraph(kind);
    fill(graph);
    adb(`pm clear ${APP_ID}`);
    await start();
    expect(await sync(graph.port, 'connect')).toBe('ok');
    expect(await sync(graph.port, 'run')).toBe('ok');
    expect(await phoneFiles()).toEqual(graph.files('Study/My desk'));
    expect(Object.keys(graph.files('Study/My desk'))).toHaveLength(82);

    graph.put('Study/My desk/Thoughts/Thought 1.md', 'changed there');
    graph.remove('Study/My desk/Thoughts/Thought 2.md');
    await onPhone(async (p) => { await p.fs.writeFile('/synced/Thoughts/Thought 3.md', 'changed here'); await p.fs.rm('/synced/Thoughts/Thought 4.md'); }, null);
    // A download that breaks off never becomes a file.
    graph.cut = 1;
    await sync(graph.port, 'run');
    expect(await sync(graph.port, 'run')).toBe('ok');
    const now = await phoneFiles();
    expect(now).toEqual(graph.files('Study/My desk'));
    expect(now).toMatchObject({ 'Thoughts/Thought 1.md': 'changed there', 'Thoughts/Thought 3.md': 'changed here' });
    expect(Object.keys(now)).toHaveLength(80);
  });
}

test('leaving the app: a sync goes on for a moment, and being cut off or stopped in the middle loses nothing', async () => {
  test.setTimeout(240_000);
  graph = await fakeGraph('work');
  fill(graph);
  graph.slow = 60;
  adb(`pm clear ${APP_ID}`);
  await start();
  const whole = { ...graph.files('Study/My desk') };
  const cut = sync(graph.port, 'connect');
  await expect.poll(() => graph!.log.length).toBeGreaterThan(20);
  adb('input keyevent KEYCODE_HOME');
  await expect.poll(front).not.toContain(APP_ID);
  const left = graph.log.length;
  await expect.poll(() => graph!.log.length).toBeGreaterThan(left + 15);
  // Another app in front: Android cuts the network after some seconds. Then it freezes the app; this does it at once.
  adb('am start -W -a android.settings.SETTINGS');
  await expect(async () => {
    const now = graph!.log.length;
    await new Promise((done) => { setTimeout(done, 1500); });
    expect(graph!.log.length).toBe(now);
  }).toPass({ timeout: 40_000 });
  adb(`am freeze --sticky ${APP_ID}`);
  await new Promise((done) => { setTimeout(done, 1000); });
  adb(`am unfreeze --sticky ${APP_ID}`);
  graph.slow = 0;
  adb(`am start -W -n ${APP_ID}/.MainActivity`);
  // Back in front it ends soon, well or as if offline.
  const back = Date.now();
  expect(['ok', 'OneDrive is offline.']).toContain(await cut);
  expect(Date.now() - back).toBeLessThan(30_000);
  graph.slow = 60;

  for (let round = 0; round < 4; round++) {
    adb(`run-as ${APP_ID} kill -9 $(pidof ${APP_ID})`);
    await start();
    // Nothing is half, on neither side.
    for (const side of [await phoneFiles(), graph.files('Study/My desk')]) {
      for (const [path, text] of Object.entries(side)) {
        if (path in whole) expect(text, path).toBe(whole[path]);
        else if (path.startsWith('From phone')) expect(text).toBe(path.replace(/^From (phone \d+)\.md$/, '$1'));
        else expect(text.length, path).toBe(6 * 1024 * 1024);
      }
    }
    void sync(graph.port, 'connect').catch(() => undefined);
    await page!.waitForTimeout(1500 + round * 900);
  }
  graph.slow = 0;
  adb(`run-as ${APP_ID} kill -9 $(pidof ${APP_ID})`);
  await start();
  expect(await sync(graph.port, 'connect')).toBe('ok');
  expect(await sync(graph.port, 'run')).toBe('ok');
  const now = await phoneFiles();
  expect(now).toEqual(graph.files('Study/My desk'));
  expect(Object.keys(now)).toHaveLength(82);
});
