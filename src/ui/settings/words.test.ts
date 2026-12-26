import { expect, test } from 'vitest';
import { readLine, readable } from './words';

const paper = (extra: string, words = 'mine') => `---\nid: p1\ntitle: Invented\nzoteroKeys: [ABCD1234]\n${extra}---\n${words}`;

test('a note is shown as properties by name and its words', () => {
  const { properties, words } = readable('Papers/a.md', paper('status: read\ntags: [a, b]\n'), paper('status: planned\nwhy: "useful"\n'));
  expect(words).toBe('mine');
  expect(properties.map(({ label, value, changed }) => [label, value, changed])).toEqual([
    ['Status', 'Read', true], ['Tags', 'a, b', true], ['Title', 'Invented', false], ['Why', 'None', true],
  ]);
});
test('links are only named where they differ, never shown as ids', () => {
  const { properties } = readable('Papers/a.md', paper('similar: [p2, p3]\n'), paper(''));
  expect(properties.find((p) => p.key === 'similar')).toMatchObject({ label: 'Similar papers', value: '2 links', changed: true });
  expect(properties.map((p) => p.key)).not.toContain('zoteroKeys');
});
test('a conflict copy reads as the note it was made from; the rest is all words', () => {
  expect(readable('Papers/a (conflict Laptop 2030-01-01 1000 abcdef).md', paper(''), paper('')).words).toBe('mine');
  expect(readable('Papers/a.md', '---\nid: [\n---\nx', paper(''))).toEqual({ properties: [], words: '---\nid: [\n---\nx' });
  expect(readable('Tasks.md', '- [ ] one\n', '')).toEqual({ properties: [], words: '- [ ] one\n' });
});

test('shows a line of a note as it reads; tables and code as they are', () => {
  const read = (line: string) => readLine(line).text;
  expect(read('- [ ] weigh the samples')).toBe('Task · weigh the samples');
  expect(read('  * [x] send it due:2030-12-31 done:2030-12-01')).toBe('  Done task · send it due 31 Dec 2030 done 1 Dec 2030');
  expect(read('- [ ] plot link:~/My%20code/plot.py:4 link:desk/w1')).toBe('Task · plot link to ~/My code/plot.py:4 link to note w1');
  expect(readLine('### To do ##')).toEqual({ text: 'To do', heading: true });
  expect(read('  - a point')).toBe('  • a point');
  for (const line of ['- - -', '**bold** words', '#tag', '1. first']) expect(read(line)).toBe(line);
  for (const line of ['| - [ ] | x |', '```\n- [ ] in code\n```']) expect(readLine(line)).toEqual({ text: line, raw: true });
});
