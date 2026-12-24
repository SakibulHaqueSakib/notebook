/**
 * Stand-in for the phone's network, sign-in browser and keystore (provided by Android agent 90).
 * Replaced when 90 merges; keeps the exact contract both sides agreed on.
 */
import type { TokenStorage } from '../node/auth';

export const REDIRECT = 'app.notebook://signin';

/** `fetch` for src/node on the phone: http(s) through the app, only to the storage services. Also installed as globalThis.fetch. */
export const phoneFetch: typeof fetch = (...args) => globalThis.fetch(...args);

/** Opens the sign-in page in the phone's browser and resolves with the whole address it came back to (`app.notebook://signin?...`). Rejects with plain words when the user comes back without it. */
export async function signInBrowser(url: string): Promise<string> {
  void url;
  throw new Error('Sign-in is not available in this build.');
}

/** Encrypted with a key that never leaves the phone's key store. */
export const secrets: TokenStorage = {
  available: async () => false,
  encrypt: async () => { throw new Error('Secure storage is unavailable.'); },
  decrypt: async () => { throw new Error('Secure storage is unavailable.'); },
};
