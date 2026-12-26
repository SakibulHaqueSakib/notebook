/** A calendar that was removed stays removed, between two computers and a phone. */
import { expect, test } from 'vitest';
import { a, b, conflicts, drop, phone, quiet, same, start, text, type } from './boxDesks';

const path = 'Calendar/11111111-1111-1111-1111-111111111111.json';
const file = (name: string) => JSON.stringify({ name }) + '\n';

test('removed on the phone while a computer read it anew: gone on all', async () => {
  await start(async () => type(a, path, file('first')));
  await drop(phone, path);
  await phone.sync();
  await type(a, path, file('read anew'));
  await a.sync();
  await quiet();
  expect((await same())[path]).toBeUndefined();
});

test('removed on a computer while the other renamed it: gone on all', async () => {
  await start(async () => type(a, path, file('first')));
  await drop(a, path);
  await type(b, path, file('renamed'));
  await a.sync();
  await b.sync();
  await quiet();
  expect((await same())[path]).toBeUndefined();
});

test('renamed on the phone after a computer removed it: gone on all', async () => {
  await start(async () => type(a, path, file('first')));
  await drop(a, path);
  await a.sync();
  await type(phone, path, file('renamed'));
  await phone.sync();
  await quiet();
  expect((await same())[path]).toBeUndefined();
});

test('renamed on the phone, which sends it, then removed on a computer', async () => {
  await start(async () => type(a, path, file('first')));
  await type(phone, path, file('renamed'));
  await phone.sync();
  await drop(a, path);
  await a.sync();
  await quiet();
  expect((await same())[path]).toBeUndefined();
  expect(await text(b, path)).toBeNull();
  expect(await conflicts(a)).toEqual([]);
});
