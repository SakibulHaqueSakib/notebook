/** The part of Node's Buffer that src/node uses, on top of Uint8Array. */
const encoder = new TextEncoder();
// Node keeps a byte order mark; so must we, or a note would change by being read.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

export class PhoneBuffer extends Uint8Array<ArrayBuffer> {
  static override from(source: string | Iterable<number> | ArrayLike<number> | ArrayBuffer): PhoneBuffer {
    if (typeof source === 'string') source = encoder.encode(source);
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
  override toString(encoding: 'utf8' | 'base64' | 'latin1' = 'utf8'): string {
    if (encoding === 'utf8') return decoder.decode(this);
    const parts: string[] = [];
    for (let i = 0; i < this.length; i += 8192) parts.push(String.fromCharCode(...this.subarray(i, i + 8192)));
    return encoding === 'base64' ? btoa(parts.join('')) : parts.join('');
  }
  /** One character per byte, as the phone's file calls give it. */
  static fromLatin1(text: string): PhoneBuffer {
    const bytes = PhoneBuffer.alloc(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes;
  }
}
