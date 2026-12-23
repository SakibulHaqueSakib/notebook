import { expect, test } from 'vitest';
import { deskArgs, shellArgs } from './ipc';
import { isAllowedLink } from './links';

test('only https and zotero links are allowed', () => {
  expect(isAllowedLink('https://example.org/a')).toBe(true);
  expect(isAllowedLink('zotero://select/library/items/ABCD1234')).toBe(true);
  for (const bad of ['http://example.org', 'file:///etc/passwd', 'javascript:alert(1)', 'obsidian://open', 'nonsense', '']) {
    expect(isAllowedLink(bad), bad).toBe(false);
  }
});

test('wrong, extra and path-like arguments are refused', () => {
  const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) => schema.safeParse(v).success;

  expect(ok(deskArgs.addTask, [{ text: 'x', due: '2026-01-31' }])).toBe(true);
  expect(ok(deskArgs.addTask, [{ text: 'x', due: '31.01.2026' }])).toBe(false);
  expect(ok(deskArgs.addTask, [{ text: 'x', path: '/etc' }])).toBe(false);
  expect(ok(deskArgs.addTask, [{ text: 'x' }, 'extra'])).toBe(false);
  expect(ok(deskArgs.addTask, [{ text: 'x', paper: { id: 'p' } }])).toBe(true);
  expect(ok(deskArgs.addTask, [{ text: 'x', paper: { id: 'p' }, noteId: 'n' }])).toBe(false);
  expect(ok(deskArgs.getHighlightPicture, ['AB12.png'])).toBe(true);
  for (const name of ['../x.png', 'a/b.png', 'a\\b.png', '..']) {
    expect(ok(deskArgs.getHighlightPicture, [name]), name).toBe(false);
  }
  expect(ok(shellArgs.openLink, [42])).toBe(false);
});
