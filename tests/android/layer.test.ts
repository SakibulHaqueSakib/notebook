import { createHash, randomBytes } from 'node:crypto';
import * as real from 'node:fs/promises';
import { tmpdir } from 'node:os';
import nodePath from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import './bridge';
import { PhoneBuffer } from '../../src/android/buffer';
import * as phoneFs from '../../src/android/fs';
import * as phoneNode from '../../src/android/node';
import * as phonePath from '../../src/android/path';
import { sha256 } from '../../src/android/sha256';
import { argb } from '../../src/android/theme';

let dir: string;
beforeEach(async () => { dir = await real.mkdtemp(nodePath.join(tmpdir(), 'phone-layer-')); });
afterEach(() => real.rm(dir, { recursive: true, force: true }));

test('sha256 is the one Node gives, at every length around a block', () => {
  for (let n = 0; n < 200; n++) {
    const bytes = randomBytes(n);
    expect(sha256(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
  }
});

test('bytes and text come out as from Node', () => {
  for (const text of ['', 'plain', '\uFEFFwith a mark', 'é ✓ 🌱 \r\n']) {
    const ours = PhoneBuffer.from(text);
    expect([...ours]).toEqual([...Buffer.from(text)]);
    expect(ours.toString()).toBe(text);
    expect(PhoneBuffer.fromLatin1(ours.toString('latin1')).equals(ours)).toBe(true);
    expect(ours.toString('base64')).toBe(Buffer.from(text).toString('base64'));
    expect(ours.toString('base64url')).toBe(Buffer.from(text).toString('base64url'));
    expect(ours.toString('hex')).toBe(Buffer.from(text).toString('hex'));
    expect(PhoneBuffer.from(ours.toString('base64url'), 'base64url').equals(ours)).toBe(true);
    expect(PhoneBuffer.from(ours.toString('hex'), 'hex').equals(ours)).toBe(true);
  }
  const bad = [0x61, 0xff, 0xc3, 0x28];
  expect(PhoneBuffer.from(bad).toString()).toBe(Buffer.from(bad).toString());
});

test('phone randomBytes and createHash match Node for hex, base64, and base64url', () => {
  const sample = phoneNode.randomBytes(32);
  expect(sample).toHaveLength(32);
  expect(sample.toString('base64url')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  for (const encoding of ['hex', 'base64', 'base64url'] as const) {
    expect(phoneNode.createHash().update(sample).digest(encoding)).toBe(createHash('sha256').update(sample).digest(encoding));
  }
});

test('paths come out as from Node', () => {
  const some = ['/', '/a', '/a/', '/a/b.md', 'a/b.tar.gz', '.hidden', '/a/.hidden', '/a.b/c', 'x.', '../x', 'a/../../b', 'a/./b/', '..'];
  for (const a of some) {
    for (const fn of ['basename', 'dirname', 'extname'] as const) expect(phonePath[fn](a), `${fn} ${a}`).toBe(nodePath.posix[fn](a));
    for (const b of some) {
      expect(phonePath.join(a, b), `join ${a} ${b}`).toBe(nodePath.posix.join(a, b));
      expect(phonePath.resolve('/root', a, b), `resolve ${a} ${b}`).toBe(nodePath.posix.resolve('/root', a, b));
    }
  }
});

test('what is remembered is what is on the disk, after any order of changes', async () => {
  let seed = 7;
  const pick = <T>(from: T[]): T => from[(seed = (seed * 48271) % 2147483647) % from.length]!;
  const places = ['a', 'b', 'a/x', 'a/y', 'b/x', 'b/x/z'].map((p) => `${dir}/${p}`);
  const settle = (act: Promise<unknown>) => act.then((value) => value, (error: { code: string }) => error.code);
  for (let turn = 0; turn < 1500; turn++) {
    const [at, to] = [pick(places), pick(places)];
    await settle(pick([
      () => phoneFs.writeFile(at, `words ${turn}`),
      () => phoneFs.mkdir(at),
      () => phoneFs.mkdir(at, { recursive: true }),
      () => phoneFs.rename(at, to),
      () => phoneFs.rm(at, { recursive: true, force: true }),
      () => phoneFs.appendFile(at, 'more'),
    ])());
    const see = pick(places);
    const size = async (fs: Pick<typeof real, 'lstat'>) => { const s = await fs.lstat(see); return s.isDirectory() ? 'folder' : s.size; };
    expect(await settle(size(phoneFs as unknown as typeof real)), see).toEqual(await settle(size(real)));
    expect(await settle(phoneFs.readFile(see, 'utf8'))).toEqual(await settle(real.readFile(see, 'utf8')));
    const names = (list: unknown) => (Array.isArray(list) ? list.sort() : list);
    expect(names(await settle(phoneFs.readdir(see)))).toEqual(names(await settle(real.readdir(see))));
  }
});

test('argb expands 3-digit hex (Vite minifies #ffffff to #fff) with opaque alpha', () => {
  expect(argb('#fff')).toBe(0xffffffff | 0);
  expect(argb('#ffffff')).toBe(0xffffffff | 0);
  expect(argb('#1c1b18')).toBe(0xff1c1b18 | 0);
  expect(argb('#10100e')).toBe(0xff10100e | 0);
  expect(argb('#efece5')).toBe(0xffefece5 | 0);
  expect(argb('  #0aF  ')).toBe(0xff00aaff | 0);
  expect(argb('')).toBe(0);
  expect(argb('#12345')).toBe(0);
});

test('out of sight nothing waits for a timer: Android gives a page there one a second, and little time', async () => {
  const file = nodePath.join(dir, 'large.bin');
  await real.writeFile(file, 'x');
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const work = async () => { for (let n = 0, end = performance.now() + 200; performance.now() < end; n++) await phoneFs.readFile(file); };
  await work();
  expect(timers).toHaveBeenCalled();
  timers.mockClear();
  vi.stubGlobal('document', { hidden: true });
  try {
    await work();
    expect(timers).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); timers.mockRestore(); }
});
