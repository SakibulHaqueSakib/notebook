/**
 * OneDrive sign-in and tokens on Android, without MSAL.
 * Authorization code + PKCE against Microsoft's v2.0 common endpoint, tokens kept in Android's keystore.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isAdminApprovalError, type OneDriveAccount } from '../node/auth';
import { atomicWrite, stateDir } from '../node/files';
import { OneDriveRemote } from '../node/remotes/onedrive';
import type { TokenStorage } from '../node/tokenStorage';

const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';
/** Only `Files.ReadWrite` (never `Files.ReadWrite.All` or `Sites.*`) so university users can consent under default rules. */
const SCOPE = 'Files.ReadWrite offline_access openid profile';
const ADMIN_MESSAGE = 'Your university needs to approve this app. Ask your administrator, or use Save a copy on your computer instead.';
const PENDING_TTL = 30 * 60_000;

interface StoredTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  homeAccountId: string;
  username: string;
}

interface PendingAuth {
  state: string;
  verifier: string;
  redirectUri: string;
  at: number;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  client_info?: string;
  error?: string;
  error_description?: string;
}

export interface PhoneOneDriveOptions {
  storage: TokenStorage;
  openBrowser: (url: string) => Promise<string>;
  signInAnswer?: () => string | null;
  redirectUri?: string;
  authority?: string;
  graph?: string;
  fetch?: typeof fetch;
  cacheDir?: string;
}

function decodeBase64UrlJson(part: string): Record<string, unknown> | null {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function jwtClaims(token?: string): Record<string, unknown> | null {
  const parts = token?.split('.');
  return parts && parts.length >= 2 ? decodeBase64UrlJson(parts[1]!) : null;
}

/** Stable account identity matching MSAL's `homeAccountId` (`uid.utid` from `client_info`). */
function accountIdentity(data: TokenResponse, fallback?: StoredTokens | null): { homeAccountId: string; username: string } {
  const info = data.client_info ? decodeBase64UrlJson(data.client_info) : null;
  const claims = jwtClaims(data.id_token);
  const uid = typeof info?.['uid'] === 'string' && info['uid'] ? info['uid'] : null;
  const utid = typeof info?.['utid'] === 'string' && info['utid'] ? info['utid'] : null;
  const oid = typeof claims?.['oid'] === 'string' && claims['oid'] ? claims['oid']
    : typeof claims?.['sub'] === 'string' && claims['sub'] ? claims['sub'] : null;
  const tid = typeof claims?.['tid'] === 'string' && claims['tid'] ? claims['tid'] : null;
  const homeAccountId = uid && utid ? `${uid}.${utid}` : oid && tid ? `${oid}.${tid}` : fallback?.homeAccountId ?? '';
  const username = (['preferred_username', 'email', 'upn', 'name'] as const)
    .map((key) => claims?.[key])
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0) ?? fallback?.username ?? 'Signed in';
  return { homeAccountId, username };
}

export class PhoneOneDriveAuth implements OneDriveAccount {
  private tokens: StoredTokens | null = null;
  private persistent = false;
  private refreshing?: Promise<string>;
  private readonly cache: string;
  private readonly pendingFile: string;
  private readonly ready: Promise<void>;
  private readonly storage: TokenStorage;
  private readonly openBrowser: (url: string) => Promise<string>;
  private readonly getSignInAnswer: () => string | null;
  private readonly redirectUri: string;
  private readonly authority: string;
  private readonly graph: string;
  private readonly http: typeof fetch;
  private readonly cacheDir?: string;

  constructor(private readonly clientId: string, options: PhoneOneDriveOptions) {
    this.storage = options.storage;
    this.openBrowser = options.openBrowser;
    this.getSignInAnswer = options.signInAnswer ?? (() => null);
    this.redirectUri = options.redirectUri ?? 'app.notebook://signin';
    this.authority = (options.authority ?? AUTHORITY).replace(/\/$/, '');
    this.graph = (options.graph ?? GRAPH).replace(/\/$/, '');
    this.http = options.fetch ?? ((...args) => globalThis.fetch(...args));
    this.cacheDir = options.cacheDir;
    const tag = createHash('sha256').update(clientId).digest('hex').slice(0, 32);
    const dir = options.cacheDir ?? stateDir();
    this.cache = join(dir, 'onedrive-tokens-' + tag);
    this.pendingFile = join(dir, 'onedrive-pending-' + tag);
    this.ready = this.load();
  }

  private async load(): Promise<void> {
    try {
      this.persistent = await this.storage.available();
      if (this.persistent) {
        const raw = await this.storage.decrypt(await readFile(this.cache));
        const parsed = JSON.parse(raw) as Partial<StoredTokens>;
        if (parsed.accessToken && parsed.homeAccountId) {
          this.tokens = {
            accessToken: parsed.accessToken,
            refreshToken: parsed.refreshToken ?? null,
            expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
            homeAccountId: parsed.homeAccountId,
            username: parsed.username ?? 'Signed in',
          };
        }
      }
    } catch { /* Sign in again if the cache is missing or unreadable. */ }
    // Ask once at start: a sign-in may have returned after Android stopped the app behind the browser.
    try {
      const answer = this.getSignInAnswer();
      if (answer) {
        const pending = await this.readPending();
        if (pending) await this.complete(answer, [pending]);
      }
    } catch { /* Leave the user able to retry sign-in cleanly. */ }
  }

  private async saveTokens(): Promise<void> {
    if (!this.persistent || !this.tokens) return;
    try {
      await atomicWrite(this.cache, await this.storage.encrypt(JSON.stringify(this.tokens)));
    } catch {
      this.persistent = false;
      await rm(this.cache, { force: true });
    }
  }

  private async readPending(): Promise<PendingAuth | null> {
    try {
      const bytes = await readFile(this.pendingFile);
      const text = this.persistent ? await this.storage.decrypt(bytes) : bytes.toString('utf8');
      const parsed = JSON.parse(text) as Partial<PendingAuth>;
      if (parsed.state && parsed.verifier && parsed.redirectUri && typeof parsed.at === 'number' && Date.now() - parsed.at < PENDING_TTL) {
        return parsed as PendingAuth;
      }
    } catch { /* No pending sign-in. */ }
    return null;
  }

  private async savePending(pending: PendingAuth): Promise<void> {
    const json = JSON.stringify(pending);
    const bytes = this.persistent ? await this.storage.encrypt(json) : Buffer.from(json, 'utf8');
    await atomicWrite(this.pendingFile, bytes);
  }

  private async clearPending(): Promise<void> {
    await rm(this.pendingFile, { force: true }).catch(() => undefined);
  }

  private async exchange(params: Record<string, string>, isRefresh: boolean): Promise<StoredTokens> {
    let response: Response;
    try {
      response = await this.http(`${this.authority}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: this.clientId, scope: SCOPE, client_info: '1', ...params }).toString(),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw Object.assign(new Error('OneDrive is offline.'), { code: 'ENETDOWN' });
    }
    const text = await response.text();
    let data: TokenResponse = {};
    try { data = JSON.parse(text) as TokenResponse; } catch { /* Non-JSON error body. */ }
    if (!response.ok || !data.access_token) {
      const detail = `${data.error ?? ''} ${data.error_description ?? ''} ${text}`;
      if (isAdminApprovalError(detail)) throw new Error(ADMIN_MESSAGE);
      if (isRefresh && response.status >= 500) {
        throw Object.assign(new Error('OneDrive is temporarily unavailable.'), { code: 'ENETDOWN' });
      }
      if (isRefresh) {
        this.tokens = null;
        await rm(this.cache, { force: true }).catch(() => undefined);
        throw new Error('Sign in to OneDrive again.');
      }
      throw new Error('Could not sign in to OneDrive.');
    }
    const { homeAccountId, username } = accountIdentity(data, isRefresh ? this.tokens : null);
    if (!homeAccountId) throw new Error('Could not sign in to OneDrive.');
    const next: StoredTokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? (isRefresh ? this.tokens?.refreshToken ?? null : null),
      expiresAt: Date.now() + (typeof data.expires_in === 'number' ? data.expires_in : 3600) * 1000,
      homeAccountId,
      username,
    };
    this.tokens = next;
    await this.saveTokens();
    return next;
  }

  private async complete(callbackUrl: string, candidates: PendingAuth[]): Promise<string> {
    let url: URL;
    try { url = new URL(callbackUrl); }
    catch { throw new Error('Could not sign in to OneDrive.'); }
    const err = url.searchParams.get('error');
    const desc = url.searchParams.get('error_description') ?? '';
    if (err) {
      await this.clearPending();
      if (isAdminApprovalError(`${err} ${desc}`)) throw new Error(ADMIN_MESSAGE);
      if (err === 'access_denied') throw new Error('OneDrive sign-in was cancelled.');
      throw new Error('Could not sign in to OneDrive.');
    }
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const matched = state ? candidates.find((c) => c.state === state) : undefined;
    if (!code || !matched) {
      throw new Error('Could not sign in to OneDrive.');
    }
    await this.clearPending();
    await this.exchange({
      grant_type: 'authorization_code',
      code,
      redirect_uri: matched.redirectUri,
      code_verifier: matched.verifier,
    }, false);
    return this.currentAccountName() ?? 'Signed in';
  }

  private currentAccountName(): string | null {
    return this.tokens
      ? this.tokens.username + (this.persistent ? '' : ' (until you close the app; secure storage is unavailable)')
      : null;
  }

  async accountName(): Promise<string | null> {
    await this.ready;
    return this.currentAccountName();
  }

  async signIn(): Promise<string> {
    await this.ready;
    const previous = await this.readPending();
    const pending: PendingAuth = {
      state: randomBytes(32).toString('base64url'),
      verifier: randomBytes(32).toString('base64url'),
      redirectUri: this.redirectUri,
      at: Date.now(),
    };
    await this.savePending(pending);
    const url = new URL(`${this.authority}/authorize`);
    url.search = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: pending.redirectUri,
      response_mode: 'query',
      scope: SCOPE,
      prompt: 'select_account',
      state: pending.state,
      code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    let callbackUrl: string;
    try {
      callbackUrl = await this.openBrowser(url.toString());
    } catch (error) {
      await this.clearPending();
      if (isAdminApprovalError(error)) throw new Error(ADMIN_MESSAGE);
      const text = error instanceof Error ? error.message : '';
      throw new Error(text || 'Could not sign in to OneDrive.');
    }
    return this.complete(callbackUrl, previous ? [pending, previous] : [pending]);
  }

  /** Finish a sign-in whose app process was stopped by Android while the browser was open. */
  async finishSignIn(callbackUrl: string): Promise<string> {
    await this.ready;
    const pending = await this.readPending();
    if (!pending) throw new Error('Could not sign in to OneDrive.');
    return this.complete(callbackUrl, [pending]);
  }

  async signOut(): Promise<void> {
    await this.ready;
    this.tokens = null;
    this.refreshing = undefined;
    await Promise.all([rm(this.cache, { force: true }).catch(() => undefined), this.clearPending()]);
  }

  async token(): Promise<string> {
    await this.ready;
    if (!this.tokens) throw new Error('Sign in to OneDrive first.');
    if (this.tokens.expiresAt > Date.now() + 60_000) return this.tokens.accessToken;
    const refreshToken = this.tokens.refreshToken;
    if (!refreshToken) {
      this.tokens = null;
      await rm(this.cache, { force: true }).catch(() => undefined);
      throw new Error('Sign in to OneDrive again.');
    }
    this.refreshing ??= this.exchange({ grant_type: 'refresh_token', refresh_token: refreshToken }, true)
      .then((t) => t.accessToken)
      .finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  remote(path: string): OneDriveRemote {
    if (!this.tokens) throw new Error('Sign in to OneDrive first.');
    const account = this.tokens.homeAccountId;
    return new OneDriveRemote(
      path,
      account,
      async () => {
        if (this.tokens?.homeAccountId !== account) throw new Error('OneDrive account changed.');
        return this.token();
      },
      this.graph,
      this.cacheDir,
    );
  }

  async folders(path: string): Promise<string[]> {
    await this.ready;
    return this.remote(path).folders();
  }

  async findDesks(): Promise<string[]> {
    await this.ready;
    return this.remote('').findDesks();
  }
}
