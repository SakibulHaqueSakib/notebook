import { afterEach, beforeEach, expect, test } from 'vitest';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { COUNT_LIMIT, writeZip, Zip } from '../../src/node/zip';

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(tmpdir(), 'notebook-zip-')); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

const make = async (name: string, names: string[], words = (name: string) => name) => {
  const file = path.join(dir, name);
  await writeZip(file, (async function* () { for (const name of names) yield { name, bytes: Buffer.from(words(name)) }; })());
  return file;
};
const entries = async (file: string, overOld: boolean) => {
  const zip = await Zip.open(file, overOld);
  try { return zip.entries.size; } finally { await zip.close(); }
};

test('as many files as a ZIP of ours may hold are read, also from the front', async () => {
  const file = await make('most.zip', Array.from({ length: COUNT_LIMIT + 2 }, (_, i) => 'n' + i));
  expect(await entries(file, false)).toBe(COUNT_LIMIT + 2);
  expect(await entries(file, true)).toBe(COUNT_LIMIT + 2);
}, 20_000);

test('a file cut short inside and filled with an older one is not opened', async () => {
  const names = ['a.txt', 'b.txt'];
  const older = await fs.readFile(await make('older.zip', names, name => 'old ' + name));
  const newer = await fs.readFile(await make('newer.zip', names, name => 'new ' + name));
  // Inside the second file, where both have the same length.
  const cut = newer.indexOf('b.txt') - 20;
  const mixed = path.join(dir, 'mixed.zip');
  await fs.writeFile(mixed, Buffer.concat([newer.subarray(0, cut), older.subarray(cut)]));
  await expect(Zip.open(mixed, true)).rejects.toThrow('damaged');
});
