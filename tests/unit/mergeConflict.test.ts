/** Merge in a sync conflict: one note made of both, through the desk service. */
import { expect, test } from 'vitest';
import { mergedText, proposeMerge } from '../../src/core/mergeNotes';
import { hashBytes, readHistory } from '../../src/node/files';
import type { SyncConflict } from '../../src/shared/types';
import { files, must, pair, read, thought, write, type Computer } from './computers';

const merged = (c: SyncConflict) => mergedText(proposeMerge(c.path, c.text, c.copyText)!);
const merge = async (c: Computer, found: SyncConflict, text = merged(found)) =>
  c.use().resolveConflict(found.id, 'merge', found.version, found.copyVersion, text);
const found = async (c: Computer) => (await c.use().listConflicts())[0]!;
const rel = 'Thoughts/alpha.md';

/** Both changed one note; `a` synced first, so `b` has the conflict. */
async function both(): Promise<[Computer, Computer]> {
  const [a, b] = await pair(async (_desk, ctx) => write({ ctx }, rel, thought('t1', '- [ ] shared')));
  await write(a, rel, thought('t1', '- [ ] shared\n- [ ] from a'));
  await write(b, rel, thought('t1', '- [ ] shared\n- [ ] from b'));
  await a.sync();
  await b.sync();
  return [a, b];
}
const words = thought('t1', '- [ ] shared\n- [ ] from a\n- [ ] from b');

test('one note of both goes under the first name; both versions stay in history', async () => {
  const [a, b] = await both();
  const conflict = await found(b);
  must(await merge(b, conflict));
  expect(await files(b, 'Thoughts')).toEqual([rel]);
  expect(await read(b, rel)).toBe(words);
  b.use();
  for (const text of [conflict.text, conflict.copyText]) expect((await readHistory(b.ctx, hashBytes(Buffer.from(text))))?.toString()).toBe(text);
  await b.sync();
  await a.sync();
  expect(await read(a, rel)).toBe(words);
  expect(await files(a, 'Thoughts')).toEqual([rel]);
});

test('refused where a version changed since it was shown', async () => {
  const [, b] = await both();
  const conflict = await found(b);
  await write(b, rel, thought('t1', 'typed meanwhile'));
  expect(await merge(b, conflict)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  expect(await read(b, rel)).toBe(thought('t1', 'typed meanwhile'));
  expect(await files(b, 'Thoughts')).toHaveLength(2);
});

test.each([
  ['no properties', 'words'],
  ['another id', thought('t2', 'x')],
  ['not a thought', '---\nid: t1\n---\nno date'],
  ['too large', thought('t1', 'x'.repeat(5 * 1024 * 1024))],
  ['no text at all', undefined],
])('refused and nothing changed: %s', async (_what, text) => {
  const [, b] = await both();
  const conflict = await found(b);
  expect(await b.use().resolveConflict(conflict.id, 'merge', conflict.version, conflict.copyVersion, text)).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  expect(await read(b, rel)).toBe(conflict.text);
  expect(await found(b)).toEqual(conflict);
});

test('two different notes under one name are not merged', async () => {
  const [a, b] = await pair(async (_desk, ctx) => write({ ctx }, rel, thought('t0', 'before')));
  await write(a, rel, thought('t1', 'from a'));
  await write(b, rel, thought('t2', 'from b'));
  await a.sync();
  await b.sync();
  const conflict = await found(b);
  expect(proposeMerge(conflict.path, conflict.text, conflict.copyText)).toBeNull();
  expect(await merge(b, conflict, conflict.text)).toMatchObject({ ok: false, problem: { code: 'invalid', message: 'These are two different notes. Keep both.' } });
  expect(await read(b, rel)).toBe(conflict.text);
  expect(await found(b)).toEqual(conflict);
});

test('merged the same way on two computers before they sync: one note, no new conflict', async () => {
  const [a, b] = await both();
  await a.sync();
  const [onA, onB] = [await found(a), await found(b)];
  must(await merge(a, onA));
  must(await merge(b, onB));
  for (const c of [a, b, a]) await c.sync();
  for (const c of [a, b]) {
    expect(await c.use().listConflicts()).toEqual([]);
    expect(await read(c, rel)).toBe(words);
    expect(await files(c, 'Thoughts')).toEqual([rel]);
  }
});

test('one note, two names: the merged one keeps the first name', async () => {
  const [a, b] = await pair(async (_desk, ctx) => write({ ctx }, rel, thought('t1', 'first')));
  const [note] = await a.use().listThoughts();
  must(await a.use().updateThought(note!.id, { title: 'beta' }));
  const there = (await b.use().readNote(note!.id))!;
  must(await b.use().updateThought(note!.id, { body: { text: 'second', version: there.version } }));
  for (const c of [a, b, a]) await c.sync();
  const conflict = await found(a);
  expect(conflict.twin).toBeTruthy();
  expect(await a.use().resolveConflict(conflict.id, 'merge', conflict.version, conflict.copyVersion, 'words')).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  const text = merged(conflict);
  must(await merge(a, conflict, text));
  for (const c of [a, b]) await c.sync();
  for (const c of [a, b]) {
    expect(await files(c, 'Thoughts')).toEqual([conflict.path]);
    expect(await read(c, conflict.path)).toBe(text);
    expect(text).toContain('first');
    expect(text).toContain('second');
    expect(await c.use().listConflicts()).toEqual([]);
  }
  a.use();
  for (const old of [conflict.text, conflict.copyText]) expect((await readHistory(a.ctx, hashBytes(Buffer.from(old))))?.toString()).toBe(old);
});
