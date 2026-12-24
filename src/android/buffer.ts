/** The part of Node's Buffer that src/node uses, on top of Uint8Array. */
const encoder = new TextEncoder();
// Node keeps a byte order mark; so must we, or a note would change by being read.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

export class PhoneBuffer extends Uint8Array<ArrayBuffer> {
  static override from(
    source: string | Iterable<number> | ArrayLike<number> | ArrayBuffer,
    encoding?: unknown,
  ): PhoneBuffer {
    if (typeof source === 'string') {
      if (encoding === 'latin1') return PhoneBuffer.fromLatin1(source);
      if (encoding === 'hex') {
        const bytes = PhoneBuffer.alloc(source.length >> 1);
        for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(source.slice(i * 2, i * 2 + 2), 16);
        return bytes;
      }
      if (encoding === 'base64' || encoding === 'base64url') {
        const std = encoding === 'base64url' ? source.replace(/-/g, '+').replace(/_/g, '/') : source;
        return PhoneBuffer.fromLatin1(atob(std + '='.repeat((4 - (std.length % 4)) % 4)));
      }
      return new PhoneBuffer(encoder.encode(source) as unknown as ArrayBuffer);
    }
    return new PhoneBuffer(source as ArrayBuffer);
  }
  static alloc(size: number): PhoneBuffer {
    return new PhoneBuffer(size as unknown as ArrayBuffer);
  }
  static concat(parts: readonly Uint8Array[]): PhoneBuffer {
    const all = PhoneBuffer.alloc(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  }
  equals(other: Uint8Array): boolean {
    return this.length === other.length && this.every((byte, i) => byte === other[i]);
  }
  override toString(encoding: 'utf8' | 'base64' | 'base64url' | 'hex' | 'latin1' = 'utf8'): string {
    if (encoding === 'utf8') return decoder.decode(this);
    if (encoding === 'hex') return Array.from(this, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const parts: string[] = [];
    for (let i = 0; i < this.length; i += 8192) parts.push(String.fromCharCode(...this.subarray(i, i + 8192)));
    if (encoding === 'latin1') return parts.join('');
    const b64 = btoa(parts.join(''));
    return encoding === 'base64url' ? b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : b64;
  }
  /** One character per byte, as the phone's file calls give it. */
  static fromLatin1(text: string): PhoneBuffer {
    const bytes = PhoneBuffer.alloc(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes;
  }
}
