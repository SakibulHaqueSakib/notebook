import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite, stateDir } from './files';
import type { TokenStorage } from './onedriveAuth';
import { GoogleDriveApi, GoogleDriveRemote } from './remotes/googledrive';

type Tokens = { access_token: string; refresh_token?: string; expires_in: number; expiresAt: number };
const scope = 'https://www.googleapis.com/auth/drive.file';

export class GoogleDriveAuth {
  private tokens: Tokens | null = null;
  private persistent = false;
  private readonly ready: Promise<void>;
  private readonly cache: string;
  private refreshing?: Promise<string>;
  private remotes = new Map<string, GoogleDriveRemote>();
  constructor(private readonly clientId: string, private readonly clientSecret: string, private readonly storage: TokenStorage,
    private readonly openBrowser: (url: string) => Promise<void>) {
    this.cache = join(stateDir(), 'google-tokens-' + createHash('sha256').update(clientId).digest('hex'));
    this.ready = this.load();
  }
  private async load() {
    try {
      this.persistent = await this.storage.available();
      if (this.persistent) this.tokens = JSON.parse(await this.storage.decrypt(await readFile(this.cache))) as Tokens;
    } catch { /* Sign in again. */ }
  }
  private async exchange(params: Record<string, string>) {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, ...params }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error('Could not sign in to Google Drive.');
    const tokens = await response.json() as Tokens;
    this.tokens = { ...tokens, refresh_token: tokens.refresh_token ?? this.tokens?.refresh_token, expiresAt: Date.now() + tokens.expires_in * 1000 };
    if (this.persistent) {
      try { await atomicWrite(this.cache, await this.storage.encrypt(JSON.stringify(this.tokens))); }
      catch { this.persistent = false; await rm(this.cache, { force: true }); }
    }
    return tokens.access_token;
  }
  async accountName(): Promise<string | null> {
    await this.ready;
    return this.tokens ? (this.persistent ? 'Signed in' : 'Signed in until you close the app; secure storage is unavailable') : null;
  }
  async signIn(): Promise<string> {
    await this.ready;
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(32).toString('base64url');
    let resolveCode!: (value: string) => void;
    let rejectCode!: (error: Error) => void;
    const code = new Promise<string>((resolve, reject) => { resolveCode = resolve; rejectCode = reject; });
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/' || url.searchParams.get('state') !== state) { res.writeHead(400).end('Invalid response.'); return; }
      const value = url.searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end(value ? 'Return to Notebook.' : 'Sign-in was cancelled.');
      if (value) resolveCode(value); else rejectCode(new Error('Google Drive sign-in cancelled.'));
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const address = server.address();
    if (!address || typeof address === 'string') { server.close(); throw new Error('Could not open sign-in.'); }
    const redirect_uri = 'http://127.0.0.1:' + address.port + '/';
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({ client_id: this.clientId, redirect_uri, response_type: 'code', scope,
      access_type: 'offline', prompt: 'consent', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }).toString();
    const timer = setTimeout(() => rejectCode(new Error('Google Drive sign-in timed out.')), 180_000);
    try {
      await Promise.all([this.openBrowser(url.toString()), code]);
      this.tokens = null;
      this.remotes.clear();
      await this.exchange({ grant_type: 'authorization_code', code: await code, code_verifier: verifier, redirect_uri });
      return (await this.accountName())!;
    } finally { clearTimeout(timer); server.close(); }
  }
  async signOut() {
    await this.ready;
    this.tokens = null;
    this.remotes.clear();
    await rm(this.cache, { force: true });
  }
  async token(): Promise<string> {
    await this.ready;
    if (!this.tokens) throw new Error('Sign in to Google Drive first.');
    if (this.tokens.expiresAt > Date.now() + 60_000) return this.tokens.access_token;
    if (!this.tokens.refresh_token) throw new Error('Sign in to Google Drive again.');
    this.refreshing ??= this.exchange({ grant_type: 'refresh_token', refresh_token: this.tokens.refresh_token }).finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }
  private api() { return new GoogleDriveApi(() => this.token()); }
  remote(id: string) {
    let remote = this.remotes.get(id);
    if (!remote) { remote = new GoogleDriveRemote(id, this.api()); this.remotes.set(id, remote); }
    return remote;
  }
  async folders(): Promise<{ id: string; name: string }[]> {
    return (await this.api().folders()).map(({ id, name }) => ({ id, name }));
  }
  async createFolder(): Promise<string> { return this.api().createFolder(); }
}
