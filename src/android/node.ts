/**
 * The other `node:*` modules src/node imports, all from this one file: crypto, os, util,
 * timers/promises, child_process and zlib. Only what is used. vite.android.config.mts sends the
 * imports here; a name that is missing stops the build.
 */
import { deflateSync, inflateSync } from 'fflate';
import { PhoneBuffer } from './buffer';
import { phone } from './native';
import { sha256Bytes } from './sha256';

export const randomUUID = () => crypto.randomUUID();
export function randomBytes(size: number): PhoneBuffer {
  const bytes = PhoneBuffer.alloc(size);
  for (let at = 0; at < size; at += 65_536) crypto.getRandomValues(bytes.subarray(at, Math.min(at + 65_536, size)));
  return bytes;
}
/** Saving a file asks for the hash of the same bytes several times, and nothing changes them. */
const hashes = new WeakMap<Uint8Array, PhoneBuffer>();
/** Always sha256, the only one src/node asks for. */
export function createHash() {
  let bytes: Uint8Array = PhoneBuffer.alloc(0);
  const hash = {
    update(data: Uint8Array | string) {
      const more = typeof data === 'string' ? PhoneBuffer.from(data) : data;
      if (!bytes.length) bytes = more;
      else bytes = PhoneBuffer.concat([bytes, more]);
      return hash;
    },
    digest(encoding?: 'hex' | 'base64' | 'base64url'): string | PhoneBuffer {
      const known = hashes.get(bytes) ?? sha256Bytes(bytes);
      hashes.set(bytes, known);
      return encoding ? known.toString(encoding) : known;
    },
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

/** node:zlib, for the ZIP of a copy. */
const buffer = (bytes: Uint8Array) => new PhoneBuffer(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.length);
export const deflateRawSync = (bytes: Uint8Array) => buffer(deflateSync(bytes));
/** Never makes more than `maxOutputLength`: what does not fit is dropped, and the caller's checksum tells. */
export const inflateRawSync = (bytes: Uint8Array, { maxOutputLength }: { maxOutputLength: number }) =>
  buffer(inflateSync(bytes, { out: new Uint8Array(maxOutputLength) }));
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
export function crc32(bytes: Uint8Array): number {
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]!) & 255]! ^ (crc >>> 8);
  return ~crc >>> 0;
}

// files.ts asks other systems for the start of a process this way; the phone's app is one process.
const no = (): never => { throw new Error('This works on a computer only.'); };
export const execFile = no;
export const promisify = () => no;

// node:net: only the Windows lock uses it.
const noNet = (): never => { throw new Error('There are no pipes on a phone.'); };
export const connect = noNet;
export const createServer = noNet;
