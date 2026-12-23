import { expect, test } from 'vitest';
import { findMaths } from './maths';

const found = (text: string) => findMaths(text).map((m) => [m.tex, m.display]);

test('all four ways of writing maths, also in headings and over several lines', () => {
  expect(found('a $x_1$ b $$y$$ c \\(z\\) d \\[w\\]')).toEqual([['x_1', false], ['y', true], ['z', false], ['w', true]]);
  expect(found('## Energy $E=mc^2$\n\n$$\na\n= b\n- c\n$$\n\n\\[\nd\n\\]')).toEqual([['E=mc^2', false], ['\na\n= b\n- c\n', true], ['\nd\n', true]]);
  expect(found('two\n$a +\nb$ lines')).toEqual([['a +\nb', false]]);
  expect(found('> $$\n> a\n> $$')).toEqual([['\na\n', true]]);
  expect(found('cost $\\$5$ exactly')).toEqual([['\\$5', false]]);
  expect(found('$$\r\na\r\n$$')).toEqual([['\r\na\r\n', true]]);
});

test('money, code, addresses and loose marks stay text', () => {
  for (const text of [
    '$5 and $6',
    'from $5,000 to $10,000',
    'between $5-$6',
    '| $5 | $10 |',
    'a lone $ sign',
    'escaped \\$x\\$',
    '`$x$` and ``a ` $y$``',
    '```\n$x$\n```',
    '~~~\n$$\nx\n$$\n~~~',
    '[words](https://example.org/a$b$c)',
    '$$\n\nnot across an empty line\n\n$$',
    '# Price $\nand more$',
    '$$$$',
  ]) {
    expect(found(text), text).toEqual([]);
  }
  expect(found('It costs $5. Then $x$ holds.')).toEqual([['x', false]]);
});

test('positions cover the whole of what was typed', () => {
  const text = 'a \\(z\\) b';
  const [maths] = findMaths(text);
  expect(text.slice(maths!.from, maths!.to)).toBe('\\(z\\)');
  expect(maths!.source).toBe('\\(z\\)');
});
