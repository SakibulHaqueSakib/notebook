/** The phone's network, sign-in window and safe store, for the storage accounts. The Java side: Net, SignIn and Secrets. */
import type { TokenStorage } from '../node/tokenStorage';
import { PhoneBuffer } from './buffer';
import { PIECE, phone } from './native';

const own = globalThis.fetch.bind(globalThis);
/** As Node's: `fetch failed`, and the system's name for it in `cause.code`. */
const failed = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

/**
 * `fetch` for src/node on the phone: http(s) through the app, only to the storage services (Hosts.java).
 * Also installed as globalThis.fetch. Redirects are always followed; `url` of the response is the app's own.
 */
export const phoneFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const { signal } = request;
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const stop = () => phone().netStop(id);
  // Not taken away at the end: it can still stop the content on its way.
  signal.addEventListener('abort', stop, { once: true });
  try {
    const body = new Uint8Array(await request.arrayBuffer());
    for (let at = 0; at < body.length; at += PIECE) {
      // A large body must not hold up the page.
      if (at) await new Promise((done) => { setTimeout(done); });
      const piece = body.subarray(at, at + PIECE);
      if (!phone().netBody(id, new PhoneBuffer(piece.buffer, piece.byteOffset, piece.length).toString('latin1'))) throw failed('EFBIG');
    }
    signal.throwIfAborted();
    await new Promise<void>((done, fail) => {
      const told = (event: Event) => {
        const [of, problem] = (event as CustomEvent<[string, string]>).detail;
        if (of === id) end(problem ? () => fail(failed(problem)) : done);
      };
      const gone = () => end(() => fail(signal.reason as Error));
      const end = (act: () => void) => {
        removeEventListener('phonenet', told);
        signal.removeEventListener('abort', gone);
        act();
      };
      addEventListener('phonenet', told);
      signal.addEventListener('abort', gone);
      phone().net(id, request.method, request.url, [...request.headers].map((header) => header.join(': ')).join('\n'));
    });
    // Status, headers and content as the service gave them.
    return await own('/net/' + id, { method: request.method === 'HEAD' ? 'HEAD' : 'GET', signal, cache: 'no-store' });
  } catch (error) {
    stop();
    throw error;
  }
};
globalThis.fetch = phoneFetch;

/** Where the sign-in page sends the user back to: the manifest gives it to this app. */
export const REDIRECT = 'app.notebook://signin';

/**
 * Opens the sign-in page in the phone's browser and resolves with the whole address it came back to
 * (`app.notebook://signin?...`). Rejects with plain words when the user comes back without it.
 * Android may stop the app meanwhile, and this promise with it: see `signInAnswer`.
 */
export function signInBrowser(url: string): Promise<string> {
  return new Promise((done, fail) => {
    const back = () => {
      const address = phone().signedIn();
      if (address) done(address);
      else fail(new Error('Sign-in was not finished. Try again.'));
    };
    addEventListener('phonesignin', back, { once: true });
    if (phone().signIn(url)) return;
    removeEventListener('phonesignin', back);
    fail(new Error('The sign-in page could not be opened. Is there a browser on this phone?'));
  });
}
/**
 * Ask once when the app starts: the address a sign-in came back to after Android had stopped the app
 * behind the browser. Null: none. What is needed to go on with it (verifier, `state`) must be kept
 * before `signInBrowser` is called, encrypted with `secrets`.
 */
export const signInAnswer = (): string | null => phone().signedIn() || null;

/** Never more than a few kilobytes: one call. */
function turn(answer: string): PhoneBuffer {
  if (!answer.startsWith('=')) throw new Error('Sign in again: this phone cannot read the saved sign-in.');
  return PhoneBuffer.fromLatin1(answer.slice(1));
}
/** Encrypted with a key that never leaves the phone's key store. `decrypt` fails when that key is gone (a restored phone). */
export const secrets: TokenStorage = {
  available: async () => phone().seal('').startsWith('='),
  encrypt: async (text) => turn(phone().seal(PhoneBuffer.from(text).toString('latin1'))) as unknown as Buffer,
  decrypt: async (bytes) => turn(phone().unseal(PhoneBuffer.from(bytes).toString('latin1'))).toString(),
};
