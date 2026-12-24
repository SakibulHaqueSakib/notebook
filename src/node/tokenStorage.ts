/** Where sign-in tokens are encrypted: Electron's safeStorage on a computer, the key store on a phone. */
export interface TokenStorage {
  available(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  /** Fails when the key is gone: then the user signs in again. */
  decrypt(bytes: Buffer): Promise<string>;
}
