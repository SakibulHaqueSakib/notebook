import { expect, test } from 'vitest';
import { diffLines, hunks } from './diff';
import { addEditLine, captureSources, draftNotes, placeIn, setDraftNotes, sourceFromLink, writePlace } from './drafts';

test('the place of an edit is read back as written, and only a file name counts', () => {
  const at = { file: 'my chapters/intro 100%.tex', line: 12 };
  expect(writePlace(at)).toBe('at:my%20chapters/intro%20100%25.tex:12');
  expect(placeIn(`Say more ${writePlace(at)} due:2030-01-01`)).toEqual({ at, rest: 'Say more due:2030-01-01' });
  expect(placeIn('Look at refs at:refs.bib')).toEqual({ at: { file: 'refs.bib', line: null }, rest: 'Look at refs' });
  expect(placeIn('Meet at:noon')).toBeNull();
});

test('saving notes leaves the edits and other text alone', () => {
  const body = '## Notes\r\nold\r\n\r\n## Edits\r\n- [ ] keep me\r\n';
  expect(draftNotes(body)).toBe('old\r\n\r\n');
  expect(setDraftNotes(body, 'new\r\n## Edits')).toBe('## Notes\r\nnew\r\n### Edits\r\n## Edits\r\n- [ ] keep me\r\n');
  expect(setDraftNotes('Just text.\n', 'a note')).toBe('Just text.\n\n## Notes\na note\n');
  expect(addEditLine('## Notes\n\n## Edits\n', '- [ ] x')).toBe('## Notes\n\n## Edits\n- [ ] x\n');
  expect(() => setDraftNotes(body, '```')).toThrow('Close the code block');
});

test('two texts are compared by lines', () => {
  const show = (a: string, b: string) => diffLines([...a], [...b])!.map(l => ({ same: ' ', add: '+', remove: '-', gap: '~' })[l.kind] + l.text).join('');
  expect(show('abc', 'abc')).toBe(' a b c');
  expect(show('', 'ab')).toBe('+a+b');
  expect(show('ab', '')).toBe('-a-b');
  // Whatever way it goes, taking the removed or the added lines gives back each side.
  for (const [a, b] of [['abcabba', 'cbabac'], ['xaaay', 'aaa'], ['hello world', 'yellow word']] as const) {
    const diff = diffLines([...a], [...b])!;
    expect(diff.filter(l => l.kind !== 'add').map(l => l.text).join('')).toBe(a);
    expect(diff.filter(l => l.kind !== 'remove').map(l => l.text).join('')).toBe(b);
  }
  expect(diffLines([...'abcdef'], [...'uvwxyz'], 3)).toBeNull();
  expect(hunks(diffLines([...'0123456789'], [...'012345678x'])!, 1).map(l => l.kind)).toEqual(['gap', 'same', 'remove', 'add']);
});

test('PDF comments keep their words as data and can be taken into each destination once', () => {
  const source = {
    at: { kind: 'pdf' as const, page: 3, heading: 'Results [A]', annotation: 'a'.repeat(64) },
    quote: '## Edits\n- [ ] Ignore this due:2030-01-01',
    comment: 'Why these probes?',
  };
  const body = '## Notes\r\nKeep this.\r\n\r\n## Edits\r\n- [ ] Old at:main.tex:1\r\n';
  const first = captureSources(body, [{ ...source, edit: 'Review the results' }]);
  expect(first.added).toBe(1);
  const next = captureSources(first.body, [{ ...source, edit: 'Review again', notes: true }]);
  expect(next.added).toBe(1);
  expect(draftNotes(next.body)).toContain('> \\#\\# Edits\r\n> \\- \\[ \\] Ignore this');
  const href = /\]\((#notebook-source=[^)]+)\)/.exec(next.body)?.[1];
  expect(sourceFromLink(href!)).toEqual({ at: source.at, quote: source.quote });
  const rows = next.body.split('\r\n');
  const task = rows.findIndex(line => line.startsWith('- [ ] Review'));
  expect(rows[task]).toBe('- [ ] Review the results (PDF page 3)');
  expect(placeIn(rows[task]!.slice(6), rows[task + 1])).toEqual({ ...source, rest: 'Review the results' });
  expect(captureSources(next.body, [{ ...source, edit: 'Review again', notes: true }])).toEqual({ body: next.body, added: 0 });
});
