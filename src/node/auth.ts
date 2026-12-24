import type { OneDriveRemote } from './remotes/onedrive';

export interface TokenStorage {
  available(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  decrypt(bytes: Buffer): Promise<string>;
}

/** Shared OneDrive account interface for desktop (MSAL) and Android (direct PKCE). */
export interface OneDriveAccount {
  accountName(): Promise<string | null>;
  signIn(): Promise<string>;
  signOut(): Promise<void>;
  token(): Promise<string>;
  remote(path: string): OneDriveRemote;
  folders(path: string): Promise<string[]>;
  findDesks(): Promise<string[]>;
}

const ADMIN_APPROVAL = /AADSTS(?:65001|90094|90095)|admin.*(?:consent|approval)|need admin approval|consent_required/i;

export function isAdminApprovalError(error: unknown): boolean {
  return ADMIN_APPROVAL.test(String(error));
}
