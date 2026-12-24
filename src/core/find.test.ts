import { expect, test } from 'vitest';
import { findAll, findInPdf, foldPdf, pdfWords, whole, type PdfPiece } from './find';

const words = (text: string, wanted: string, capitals = false) => findAll(text, wanted, capitals).map(({ from, to }) => text.slice(from, to));

test('finds words with and without capitals, as typed', () => {
  expect(words('Probe, probe, PROBE', 'probe')).toEqual(['Probe', 'probe', 'PROBE']);
  expect(words('Probe, probe, PROBE', 'probe', true)).toEqual(['probe']);
  expect(words('aaaa', 'aa')).toHaveLength(2);
  expect(words('a \\newline (b)* c', '\\newline (b)*')).toEqual(['\\newline (b)*']);
  expect(words('text', '')).toEqual([]);
  expect(words('text', 'none')).toEqual([]);
});

test('places are right behind letters that change their length', () => {
  expect(words('İİ 😀 eﬃcient ﬁt, Größe here', 'here')).toEqual(['here']);
  expect(words('😀 a ﬁt and a fit', 'FIT')).toEqual(['ﬁt', 'fit']);
  expect(words('Größe', 'größe')).toEqual(['Größe']);
  expect(words('cafe\u0301 café', 'café')).toEqual(['cafe\u0301', 'café']);
});

test('only whole letters: no part of é or ﬁ, as Replace changes only those', () => {
  expect(words('café cafe\u0301 cafe', 'cafe')).toEqual(['cafe']);
  expect(words('ﬁt fit', 'f')).toEqual(['f']);
  expect(words('İstanbul istanbul', 'i')).toEqual(['i']);
  expect(words('cafe\u0301', '\u0301')).toEqual([]);
  expect(words('ﬁii', 'ii')).toEqual(['ii']);
  expect(words('中文的中文', '中文')).toEqual(['中文', '中文']);
  expect(whole('ﬁ', '', 'FI', false)).toBe(true);
  expect(whole('e', '\u0301', 'e', false)).toBe(false);
});

test('one MB is quick', () => {
  const text = 'A line about probes and glass, with é in it.\n'.repeat(24_000);
  const start = performance.now();
  expect(findAll(text, 'glass', false)).toHaveLength(24_000);
  expect(performance.now() - start).toBeLessThan(500);
});

const line = (str: string): PdfPiece => ({ str, hasEOL: true });
function inPage(pieces: PdfPiece[], wanted: string, capitals = false) {
  const text = pieces.map((p) => p.str).join('');
  return findInPdf(foldPdf([pieces], capitals), pdfWords(wanted, capitals)).map(({ from, to }) => text.slice(from, to));
}

test('PDF: words over the end of a line, cut by a hyphen or not', () => {
  const page = [line('The measure-'), line('ment of a self-'), line('made probe'), { str: 'under', hasEOL: false }, { str: ' ', hasEOL: false }, line('glass')];
  expect(inPage(page, 'measurement')).toEqual(['measure-ment']);
  expect(inPage(page, 'self-made')).toEqual(['self-made']);
  expect(inPage(page, 'probe under glass')).toEqual(['probeunder glass']);
  expect(inPage(page, 'Made', true)).toEqual([]);
  // The hyphen comes as a piece of its own, or with a space behind it.
  expect(inPage([{ str: 'cali', hasEOL: false }, { str: '\u2010 ', hasEOL: false }, line(''), line('bration')], 'calibration')).toEqual(['cali\u2010 bration']);
  // A dash between numbers is not a cut word.
  expect(inPage([line('pages 3-'), line('4 there')], '34')).toEqual([]);
});

test('PDF: ligatures and curly quotes', () => {
  expect(inPage([line('An eﬃcient ﬂow, the probe’s “ﬁeld”')], 'efficient flow')).toEqual(['eﬃcient ﬂow']);
  expect(inPage([line('An eﬃcient ﬂow, the probe’s “ﬁeld”')], 'probe\'s "field"')).toEqual(['probe’s “ﬁeld”']);
});

test('PDF: each broken word can keep or lose its own hyphen', () => {
  const page = [line('A long measure-'), line('ment with a self-'), line('made instru-'), line('ment.')];
  expect(inPage(page, 'measurement with a self-made instrument')).toEqual(['measure-ment with a self-made instru-ment']);
});

test('PDF: one match with offsets on both pages', () => {
  const pages = [[line('An experi-')], [line('ment under')], [line('glass')]];
  expect(findInPdf(foldPdf(pages, false), 'experiment under glass')).toEqual([
    { page: 1, from: 3, to: 10, more: [{ page: 2, from: 0, to: 10 }, { page: 3, from: 0, to: 5 }] },
  ]);
});
