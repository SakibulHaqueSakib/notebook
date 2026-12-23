/**
 * The other `node:*` modules src/node imports, all from this one file: crypto, os, util,
 * timers/promises, child_process and sqlite. Only what is used. vite.android.config.mts sends the
 * imports here; a name that is missing stops the build.
 */
import { PhoneBuffer } from './buffer';
import { phone } from './native';
import { sha256 } from './sha256';

export const randomUUID = () => crypto.randomUUID();
/** Always sha256, the only one src/node asks for. */
export function createHash() {
  let bytes: Uint8Array = PhoneBuffer.alloc(0);
  const hash = {
    update(data: Uint8Array | string) {
      const more = typeof data === 'string' ? PhoneBuffer.from(data) : data;
      if (!bytes.length) bytes = more;
      else {
        const both = PhoneBuffer.alloc(bytes.length + more.length);
        both.set(bytes);
        both.set(more, bytes.length);
        bytes = both;
      }
      return hash;
    },
    digest: () => sha256(bytes),
  };
  return hash;
}

export const platform = () => 'android' as const;
export const hostname = () => phone().device();
export const homedir = () => '/';
export const tmpdir = () => '/';

/** node:timers/promises */
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
export { wait as setTimeout };

// The rest belongs to Zotero and to other processes, which a phone does not have. Its screens hide them.
const no = (): never => { throw new Error('This works on a computer only.'); };
export const execFile = no;
export const promisify = () => no;
export class DatabaseSync { constructor() { no(); } }
