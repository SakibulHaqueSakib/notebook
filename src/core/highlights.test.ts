import { expect, test } from 'vitest';
import { annotationIdentity, carryImportedPictures } from './highlights';
import type { ZoteroAnnotation } from '../shared/types';

const make = (key: string, picture: string | null, page = 4): ZoteroAnnotation => ({
  key, attachment: { groupId: null, key: 'FILEAAAA' }, type: 'image', color: 'yellow', colorHex: '#ffd400', text: '', comment: '',
  pageLabel: String(page), page, sortIndex: '00003|000010|00100', link: '', picture, tags: [],
});
const own = (key: string) => `0-${key}-0a1b2c3d.png`;
const placed = (x: number, y: number, page = 4) => `${'a'.repeat(64)}-image-${page}-x${x}-y${y}.png`;
const corner = (key: string, x: number, y: number): Record<string, [number, number]> => ({ ['FILEAAAA/' + key]: [x, y] });
const shown = (list: ZoteroAnnotation[]) => list.map((a) => [a.key, a.picture]);

test('gives an imported picture to the annotation at the same place, once', () => {
  const previous = [make('0AAAAAAA', placed(10, 20)), make('0BBBBBBB', placed(50, 60))];
  const corners = { ...corner('REALBBBB', 49.6, 60.4), ...corner('REALAAAA', 10.4, 19.6) };
  const first = carryImportedPictures(previous, [make('REALBBBB', null), make('REALAAAA', null)], corners);
  expect(shown(first.annotations)).toEqual([['REALBBBB', placed(50, 60)], ['REALAAAA', placed(10, 20)]]);
  expect([...first.replaced]).toEqual([['FILEAAAA/0AAAAAAA', 'REALAAAA'], ['FILEAAAA/0BBBBBBB', 'REALBBBB']]);
  // Again: the same. Deleted in Zotero: it goes, like a text highlight.
  const again = carryImportedPictures(first.annotations, [make('REALBBBB', null), make('REALAAAA', null)], corners);
  expect(shown(again.annotations)).toEqual(shown(first.annotations));
  expect(shown(carryImportedPictures(again.annotations, [make('REALAAAA', null)], corners).annotations)).toEqual([['REALAAAA', placed(10, 20)]]);
});

test("Zotero's own picture replaces the imported one", () => {
  const result = carryImportedPictures([make('0AAAAAAA', placed(10, 20))], [make('REALAAAA', own('REALAAAA'))], corner('REALAAAA', 10, 20));
  expect(shown(result.annotations)).toEqual([['REALAAAA', own('REALAAAA')]]);
});

test('without a position, matches only one against one on a page', () => {
  const plain = `${'a'.repeat(64)}-figure.png`;
  expect(shown(carryImportedPictures([make('0AAAAAAA', plain)], [make('REALAAAA', null)], {}).annotations)).toEqual([['REALAAAA', plain]]);
  const two = carryImportedPictures([make('0AAAAAAA', plain)], [make('REALAAAA', null), make('REALBBBB', null)], {});
  expect(shown(two.annotations)).toEqual([['REALAAAA', null], ['REALBBBB', null], ['0AAAAAAA', plain]]);
});

test('keeps an unmatched picture until Zotero shows its own for the whole page', () => {
  const previous = [make('0AAAAAAA', placed(10, 20))];
  const ids = (next: ZoteroAnnotation[]) => carryImportedPictures(previous, next, {}).annotations.map(annotationIdentity);
  expect(ids([make('REALAAAA', null), make('REALBBBB', own('REALBBBB'))])).toContain('FILEAAAA/0AAAAAAA');
  expect(ids([make('REALAAAA', own('REALAAAA'))])).toEqual(['FILEAAAA/REALAAAA']);
  // Nothing on that page in Zotero: it is the only picture there is.
  expect(ids([make('REALAAAA', own('REALAAAA'), 9)])).toContain('FILEAAAA/0AAAAAAA');
  // A borrowed picture is not Zotero's own.
  const borrowed = carryImportedPictures([make('0AAAAAAA', placed(10, 20)), make('0BBBBBBB', placed(50, 60))], [make('REALAAAA', null)], corner('REALAAAA', 10, 20));
  expect(shown(borrowed.annotations)).toEqual([['REALAAAA', placed(10, 20)], ['0BBBBBBB', placed(50, 60)]]);
});

test('keeps an imported picture that names no page, also when Zotero has its own pictures', () => {
  const plain = `${'a'.repeat(64)}-diagram.png`;
  const previous = [{ ...make('0AAAAAAA', plain), pageLabel: '', page: undefined }];
  const next = [make('REALAAAA', own('REALAAAA'), 10)];
  expect(carryImportedPictures(previous, next, {}).annotations.map((a) => a.picture)).toContain(plain);
});

test('a picture named with page "undefined" uses its page label, not any page', () => {
  const name = `${'a'.repeat(64)}-image-undefined-x30-y40.png`;
  const previous = [make('0AAAAAAA', name, 5)];
  const corners = { ...corner('REALAAAA', 30, 40), ...corner('REALBBBB', 30, 40) };
  const result = carryImportedPictures(previous, [make('REALAAAA', null, 1), make('REALBBBB', null, 5)], corners);
  expect(shown(result.annotations)).toEqual([['REALAAAA', null], ['REALBBBB', name]]);
});
