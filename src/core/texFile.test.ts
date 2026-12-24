import { expect, test } from 'vitest';
import { findWord, keepLineEnds, splitLines } from './texFile';

test('line ends stay as they were', () => {
  for (const end of ['\n', '\r\n', '\r']) {
    const text = ['one', 'two', 'three', ''].join(end);
    expect(splitLines(text)).toEqual(['one', 'two', 'three', '']);
    expect(keepLineEnds(text, 'one\n2\nmore\nthree\n')).toBe(['one', '2', 'more', 'three', ''].join(end));
  }
  // Mixed: only the changed lines are touched.
  expect(keepLineEnds('a\r\nb\nc\r\nd\r\ne', 'a\nb\nnew\nc\nd\ne')).toBe('a\r\nb\nnew\r\nc\r\nd\r\ne');
  expect(keepLineEnds('a\r\nb\nc\r\nlast', 'b\nc\nlast\n')).toBe('b\nc\r\nlast\r\n');
  expect(keepLineEnds('a\r\nb\nc', '')).toBe('');
  const mixed = '\ufeffone\r\ntwo \t\rthree\nfour';
  expect(keepLineEnds(mixed, '\ufeffone\nTWO \t\nthree\nfour')).toBe(mixed.replace('two', 'TWO'));
  expect(keepLineEnds(mixed, '\ufeffONE\nTWO \t\nthree\nfour')).toBe(mixed.replace('one', 'ONE').replace('two', 'TWO'));
  const long = 'x'.repeat(300_000);
  expect(keepLineEnds(long + '\r\nnext\nend', long + '!\nnext\nend')).toBe(long + '!\r\nnext\nend');
  expect(keepLineEnds('', 'a\nb')).toBe('a\nb');
});

test('the clicked word is found in its line or one near it, by the words around it', () => {
  const lines = ['The probe.', '', 'We put the probe in soil, and \\emph{the} other probe under glass.', 'A finer coeﬃcient.', '', '', 'probe'];
  const at = (line: number, word: string, before: string[] = [], after: string[] = []) => {
    const found = findWord(lines, line, { word, before, after });
    return found && [found.line, lines[found.line - 1]!.slice(found.from, found.to), found.from];
  };
  expect(at(3, 'probe', ['the', 'put'], ['in', 'soil'])).toEqual([3, 'probe', 11]);
  expect(at(3, 'probe', ['other', 'the'], ['under', 'glass'])).toEqual([3, 'probe', 47]);
  expect(at(3, 'the', ['soil', 'and'], ['other'])).toEqual([3, 'the', 36]);
  expect(at(3, 'coefficient')).toEqual([4, 'coeﬃcient', 8]);
  expect(at(3, 'gla-')).toEqual([3, 'glass', 59]);
  expect(findWord(['a probe next to a probe in water.'], 1, { word: 'probe', before: ['a'], after: ['in'] })?.from).toBe(18);
  // Whole words only, and not from far away.
  expect(at(3, 'prob')).toBeNull();
  expect(at(4, 'We')).toEqual([3, 'We', 0]);
  expect(findWord(lines, 90, { word: 'probe', before: [], after: [] })).toBeNull();
});
