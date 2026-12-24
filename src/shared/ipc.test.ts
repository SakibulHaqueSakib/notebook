import { expect, test } from 'vitest';
import { deskArgs, shellArgs } from './ipc';
import { isAllowedLink } from './links';

test('only web and zotero links are allowed', () => {
  expect(isAllowedLink('https://example.org/a')).toBe(true);
  expect(isAllowedLink('http://example.org/a')).toBe(true);
  expect(isAllowedLink('zotero://select/library/items/ABCD1234')).toBe(true);
  expect(isAllowedLink('zotero://open-pdf/groups/42/items/FILE0001?page=2&annotation=ANNO0001')).toBe(true);
  for (const bad of ['ftp://example.org', 'file:///etc/passwd', 'javascript:alert(1)', 'obsidian://open', 'nonsense', '', 'zotero://unexpected/unchecked', 'zotero://select/groups/0/items/ABCD1234', 'zotero://select/library/items/ABCD1234?bad=1', 'zotero://select/library/items/ABCD1234\n', 'zotero://select/groups/9007199254740992/items/ABCD1234', 'zotero://open-pdf/library/items/ABCD1234?page=0&annotation=ANNO0001', 'zotero://open-pdf/library/items/ABCD1234?page=1&annotation=ANNO0001&bad=1']) {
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
  expect(ok(deskArgs.listZoteroPapers, [{ groupId: 42, key: 'COLL0001' }])).toBe(true);
  expect(ok(deskArgs.listZoteroPapers, [{ groupId: 0, key: 'COLL0001' }])).toBe(false);
  expect(ok(deskArgs.listZoteroPapers, [{ groupId: null, key: '../bad' }])).toBe(false);
  expect(ok(shellArgs.openLink, [42])).toBe(false);
  expect(ok(shellArgs.openDraftPdfWindow, ['draft-1', null, null])).toBe(true);
  expect(ok(shellArgs.openDraftPdfWindow, ['draft-1', 'kept-1', null])).toBe(true);
  expect(ok(shellArgs.openDraftPdfWindow, ['', null, null])).toBe(false);
  expect(ok(shellArgs.openDraftPdfWindow, ['draft-1', null, null, 'extra'])).toBe(false);
  expect(ok(shellArgs.setFullScreen, [true])).toBe(true);
  expect(ok(shellArgs.setFullScreen, ['yes'])).toBe(false);
});

test('malformed https links and control characters are refused', () => {
  for (const bad of ['https:///etc/passwd', 'https://\\\\host', 'https://', 'https://?q', 'https://[', 'https://example.invalid/\u0000', 'https://example.invalid/\u001b[31m', 'https://example.invalid/a b', 'https://example.invalid/\u007f']) {
    expect(isAllowedLink(bad), JSON.stringify(bad)).toBe(false);
  }
  for (const good of ['HTTPS://Example.org', 'https://example.org/Müller?a=1&b=%20#c', 'https://[::1]:8080/x']) {
    expect(isAllowedLink(good), good).toBe(true);
  }
});
