import { PublicClientApplication } from '@azure/msal-node';
import type { AccountInfo } from '@azure/msal-node';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite, stateDir } from './files';
import { isAdminApprovalError, type OneDriveAccount } from './auth';
import { OneDriveRemote } from './remotes/onedrive';
import type { TokenStorage } from './tokenStorage';

export type { OneDriveAccount, TokenStorage };

const scopes = ['Files.ReadWrite', 'offline_access'];

export class OneDriveAuth implements OneDriveAccount {
  private client: PublicClientApplication;
  private account: AccountInfo | null = null;
  private persistent = false;
  private readonly cache: string;
  private readonly ready: Promise<void>;
  constructor(clientId: string, private readonly storage: TokenStorage, private readonly openBrowser: (url: string) => Promise<void>) {
    this.client = new PublicClientApplication({ auth: { clientId, authority: 'https://login.microsoftonline.com/common' } });
    this.cache = join(stateDir(), 'onedrive-tokens-' + clientId);
    this.ready = this.load();
  }
  private async load(): Promise<void> {
    try {
      this.persistent = await this.storage.available();
      if (this.persistent) {
        this.client.getTokenCache().deserialize(await this.storage.decrypt(await readFile(this.cache)));
        this.account = (await this.client.getTokenCache().getAllAccounts())[0] ?? null;
      }
    } catch { /* Sign in again if the cache is unavailable. */ }
  }
  private async save(): Promise<void> {
    if (!this.persistent) return;
    try { await atomicWrite(this.cache, await this.storage.encrypt(this.client.getTokenCache().serialize())); }
    catch { this.persistent = false; await rm(this.cache, { force: true }); }
  }
  async accountName(): Promise<string | null> {
    await this.ready;
    return this.account ? this.account.username + (this.persistent ? '' : ' (until you close the app; secure storage is unavailable)') : null;
  }
  async signIn(): Promise<string> {
    await this.ready;
    try {
      const result = await this.client.acquireTokenInteractive({ scopes, openBrowser: this.openBrowser, prompt: 'select_account' });
      this.account = result.account;
      await this.save();
      return (await this.accountName()) ?? 'Signed in';
    } catch (error) {
      if (isAdminApprovalError(error)) {
        throw new Error('Your university needs to approve this app. Ask your administrator.');
      }
      throw new Error('Could not sign in to OneDrive.');
    }
  }
  async signOut(): Promise<void> {
    await this.ready;
    for (const account of await this.client.getTokenCache().getAllAccounts()) await this.client.getTokenCache().removeAccount(account);
    this.account = null;
    await rm(this.cache, { force: true });
  }
  async token(): Promise<string> {
    await this.ready;
    if (!this.account) throw new Error('Sign in to OneDrive first.');
    const token = await this.client.acquireTokenSilent({ scopes, account: this.account });
    await this.save();
    return token.accessToken;
  }
  remote(path: string): OneDriveRemote {
    if (!this.account) throw new Error('Sign in to OneDrive first.');
    const account = this.account.homeAccountId;
    return new OneDriveRemote(path, account, async () => {
      if (this.account?.homeAccountId !== account) throw new Error('OneDrive account changed.');
      return this.token();
    });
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
