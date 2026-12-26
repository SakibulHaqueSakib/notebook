import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { mergedText, proposeMerge, type Choices } from './mergeNotes';
import { parseNote } from './notes';

const note = (body: string, properties = '') => `---\nid: n1\nstatus: next\n${properties}---\n${body}`;
const merge = (a: string, b: string, choices?: Choices, path = 'Work/Invented.md') => mergedText(proposeMerge(path, a, b)!, choices);
const tasks = (a: string, b: string) => merge(a, b, undefined, 'Tasks.md');
/** Where each line of one side only is in the list, by its text. */
const at = (a: string, b: string, path = 'Work/Invented.md') => {
  const pieces = proposeMerge(path, a, b)!.pieces;
  return (text: string) => pieces.findIndex((p) => 'text' in p && p.text === text);
};
/** Nothing is lost: each line of both is in the result, a ticked task also for the open one. */
function holds(result: string, ...versions: string[]) {
  const words = (line: string) => line.replace(/\[[ xX]\]/, '[]').replace(/ done:\S+/, '').trim();
  const there = new Set(result.split(/\r?\n/).map(words));
  for (const version of versions) {
    for (const line of parseNote('Work/Invented.md', version, '')!.body.split(/\r?\n/)) if (line.trim()) expect(there, line).toContain(words(line));
  }
}

describe('merge of two versions of a note', () => {
  it('a work note changed on the computer and on the phone', () => {
    const computer = note('## To do\n- [ ] order the filters\n- [ ] book the room\n- [ ] mail Sam\n');
    const phone = `---\nid: n1\nstatus: now\nstarted: 2030-02-01\n---\n## To do\n- [ ] weigh the samples\n- [ ] label the jars\n- [ ] read the manual\n- [ ] ask Kim\n- [ ] charge the logger\n`;
    const proposal = proposeMerge('Work/Invented.md', computer, phone)!;
    expect(proposal.properties).toEqual([
      { key: 'status', first: 'next', second: 'now', list: false, preselected: 'first', takes: ['first', 'second'] },
      { key: 'started', first: undefined, second: '2030-02-01', list: false, preselected: 'second', takes: ['first', 'second'] },
    ]);
    const result = mergedText(proposal);
    expect(result).toBe('---\nid: n1\nstatus: next\nstarted: "2030-02-01"\n---\n## To do\n- [ ] order the filters\n- [ ] book the room\n- [ ] mail Sam\n'
      + '- [ ] weigh the samples\n- [ ] label the jars\n- [ ] read the manual\n- [ ] ask Kim\n- [ ] charge the logger\n');
    expect(parseNote('Work/Invented.md', mergedText(proposal, { properties: { status: 'second' } }), '')!.properties['status']).toBe('now');
    expect(mergedText(proposal, { properties: { started: 'first' } })).not.toContain('started');
  });

  it('a task ticked in one is one line, ticked', () => {
    const open = '- [ ] one\n- [ ] two\n', done = '- [ ] one\n- [x] two done:2030-01-02\n';
    expect(tasks(open, done)).toBe(done);
    expect(tasks(done, open)).toBe(done);
  });

  it('another due date on the same task is a choice, not two tasks', () => {
    const a = '- [ ] send it due:2030-01-02\n', b = '- [x] send it due:2030-03-04 done:2030-01-01\n';
    const proposal = proposeMerge('Tasks.md', a, b)!;
    expect(proposal.pieces).toEqual([{ kind: 'task', first: '- [x] send it due:2030-01-02 done:2030-01-01', second: b.trim(), preselected: 'first' }]);
    expect(mergedText(proposal, { tasks: { 0: 'second' } })).toBe(b);
  });

  it('links that differ on the same task: the one that has some is preselected', () => {
    const proposal = proposeMerge('Tasks.md', '- [ ] plot\n', '- [ ] plot link:~/code/plot.py:4\n')!;
    expect(proposal.pieces).toMatchObject([{ kind: 'task', preselected: 'second' }]);
    expect(mergedText(proposal)).toBe('- [ ] plot link:~/code/plot.py:4\n');
  });

  it('the same text is returned as it is: CRLF, a mark at the start, no last newline', () => {
    for (const text of ['\uFEFF- [ ] one\r\n\r\n## Later\r\n- [ ] two', 'one', '', '\n\n- a\n\n\n## B\n\n- b\n\n', '---\r\nid: n1\r\nstatus: next\r\n---\r\n\r\nwords\r\n']) {
      expect(merge(text, text, undefined, text.includes('id:') ? 'Work/Invented.md' : 'Tasks.md')).toBe(text);
    }
  });

  it('CRLF stays CRLF, and a missing last newline stays missing', () => {
    expect(tasks('- [ ] a\r\n- [ ] b', '- [ ] a\r\n- [ ] c')).toBe('- [ ] a\r\n- [ ] b\r\n- [ ] c');
    expect(tasks('- [ ] a\r\n', '- [ ] a\n- [ ] c\n')).toBe('- [ ] a\r\n- [ ] c\r\n');
  });

  it('lines go under the heading they stand under, also a heading only one has', () => {
    const a = note('## Notes\nfrom a\n\n## To do\n- [ ] one\n');
    const b = note('## Notes\nfrom b\n\n## To do\n- [ ] one\n- [ ] two\n\n## Decided\n- yes\n');
    expect(merge(a, b)).toBe(note('## Notes\nfrom a\n\nfrom b\n\n## To do\n- [ ] one\n- [ ] two\n\n## Decided\n- yes\n'));
    // Leaving out all under it takes the heading along.
    expect(merge(a, b, { omit: new Set([at(a, b)('- yes')]) })).not.toContain('Decided');
    holds(merge(a, b), a, b);
  });

  it('a new heading does not take the smaller ones of the heading before it', () => {
    const a = note('## X\n### Under X\nx\n');
    const b = note('## X\n## Y\ny\n');
    expect(merge(a, b)).toBe(note('## X\n### Under X\nx\n\n## Y\ny\n'));
  });

  it('leaving out one line leaves the others', () => {
    const a = '- [ ] a\n- [ ] b\n', b = '- [ ] a\n- [ ] c\n- [ ] d\n';
    expect(merge(a, b, { omit: new Set([at(a, b, 'Tasks.md')('- [ ] c')]) }, 'Tasks.md')).toBe('- [ ] a\n- [ ] b\n- [ ] d\n');
  });

  it('leaving out all of the second gives the first', () => {
    const a = note('## Notes\n\nFirst words.\n\n- [ ] mine\n'), b = note('## Notes\n\nOther words.\n\n## Decided\n- theirs\n');
    const omit = new Set(proposeMerge('Work/Invented.md', a, b)!.pieces.flatMap((p, i) => (p.kind === 'only' && p.side === 'second' ? [i] : [])));
    expect(merge(a, b, { omit })).toBe(a);
  });

  it('a task moved in one version is there once', () => {
    expect(tasks('- [ ] a\n- [ ] b\n- [ ] c\n', '- [ ] c\n- [ ] a\n- [ ] b\n')).toBe('- [ ] a\n- [ ] b\n- [ ] c\n');
  });

  it('a subtask stays with its parent, also where both have one of the same words', () => {
    const a = '- [ ] trip\n  - [ ] book\n', b = '- [ ] talk\n  - [ ] book\n';
    expect(tasks(a, b)).toBe(a + b);
    expect(tasks('- [ ] trip\n', '- [ ] trip\n  - [ ] book\n- [ ] other\n')).toBe('- [ ] trip\n  - [ ] book\n- [ ] other\n');
    expect(tasks('- [ ] trip\n- [ ] sibling\n', '- [ ] trip\n  - [ ] book\n')).toBe('- [ ] trip\n  - [ ] book\n- [ ] sibling\n');
  });

  it('a code block stays whole, and a heading inside it is no heading', () => {
    const a = note('```sh\n# one\nrun a\n```\n'), b = note('```sh\n# one\nrun b\n```\n');
    expect(merge(a, b)).toBe(note('```sh\n# one\nrun a\n```\n\n```sh\n# one\nrun b\n```\n'));
  });

  it('a code block that was left open does not swallow the other version', () => {
    expect(merge(note('```\nrun a\n'), note('words\n'))).toBe(note('```\nrun a\n```\n\nwords\n'));
  });

  it('a table with the same head gets the rows of both; another table stays a table of its own', () => {
    const head = '| day | rain |\n| --- | --- |\n';
    expect(merge(note(head + '| 1 | 3 |\n| 2 | 0 |\n'), note(head + '| 1 | 3 |\n| 3 | 9 |\n'))).toBe(note(head + '| 1 | 3 |\n| 2 | 0 |\n| 3 | 9 |\n'));
    const other = '| site | n |\n|---|---|\n| A | 2 |\n';
    expect(merge(note(head + '| 1 | 3 |\n'), note(other))).toBe(note(head + '| 1 | 3 |\n\n' + other));
  });

  it('unknown properties of both stay, lists are joined, id is no choice', () => {
    const a = '---\nid: n1\n# kept\ndate: 2030-01-01\nwith: [Sam]\nroom: "4"\n---\nx\n';
    const b = '---\nid: n1\ndate: 2030-01-01\nwith: [Sam, Kim]\nskip:\n  - 2030-02-01\nweather: { wind: 3 }\n---\nx\n';
    const result = merge(a, b, undefined, 'Meetings/Invented.md');
    expect(result).toContain('# kept');
    expect(parseDocument(result.split('---')[1]!).toJS()).toEqual({ id: 'n1', date: '2030-01-01', with: ['Sam', 'Kim'], room: '4', skip: ['2030-02-01'], weather: { wind: 3 } });
    expect(proposeMerge('Meetings/Invented.md', a, b)!.properties.map((p) => p.key)).toEqual(['with', 'room', 'skip', 'weather']);
    expect(merge(a, b, { properties: { with: 'first' } }, 'Meetings/Invented.md')).toContain('with: [Sam]');
  });

  it('an empty value gives way to the other one', () => {
    const a = '---\nid: n1\nstatus: now\nstarted:\n---\nx\n', b = '---\nid: n1\nstatus: now\nstarted: 2030-01-05\n---\nx\n';
    expect(parseNote('Work/Invented.md', merge(a, b), '')!.properties['started']).toBe('2030-01-05');
  });

  it('nothing for a note whose properties cannot be read, or what is no note', () => {
    expect(proposeMerge('Work/Invented.md', note('x'), 'no properties')).toBeNull();
    expect(proposeMerge('Work/Invented.md', '---\nid: [\n---\n', note('x'))).toBeNull();
    expect(proposeMerge('Drafts/notes.tex', 'a', 'b')).toBeNull();
    // Two notes that only share a name.
    expect(proposeMerge('Work/Invented.md', note('x'), note('x').replace('n1', 'n2'))).toBeNull();
  });

  it('under the second of two headings of the same words stays under the second', () => {
    const a = note('## Notes\n### Sub\nfrom first\n## Notes\nsecond A\n'), b = note('## Notes\nfirst B\n## Notes\n### Sub\nfrom second\n');
    const result = merge(a, b);
    expect(result).toMatch(/## Notes\nfrom second|### Sub\n\n?from second/);
    expect(result.indexOf('second A')).toBeLessThan(result.indexOf('from second'));
    for (const again of [a, b]) expect(merge(result, again)).toBe(result);
    // Also where the other has them the other way round.
    const x = note('## Z\n## Notes\nmine\n'), y = note('## Notes\nfirst\n## Z\n## Notes\nlast\n');
    for (const again of [x, y]) expect(merge(merge(x, y), again)).toBe(merge(x, y));
  });

  it('an indented line keeps its parent, and one without a parent gets none', () => {
    const cases: [string, string, string][] = [
      ['- parent\n- otherA\n', '- parent\n\n  - childB\n', '- parent\n\n  - childB\n- otherA\n'],
      ['- bullet two\n', '\t- tab item\n', '\t- tab item\n- bullet two\n'],
      // An empty line that both have does not part a child from its parent.
      ['- P\n- Q\n\n', '- P\n\n  - k\n', '- P\n\n  - k\n- Q\n\n'],
      // A moved line does not come between them.
      ['- O\n- P\n- X\n- Q\n', '- X\n- O\n- P\n  - k\n- Q\n', '- O\n- P\n  - k\n- X\n- Q\n'],
      // The more indented child of the other comes before the less indented one.
      ['- p\n  - near\n', '- p\n    - far\n', '- p\n    - far\n  - near\n'],
    ];
    for (const [a, b, merged] of cases) {
      expect(merge(note(a), note(b))).toBe(note(merged));
      for (const again of [a, b]) expect(merge(note(merged), note(again))).toBe(note(merged));
    }
  });

  it('a code block that was left open is the same one in the merged note', () => {
    for (const open of ['~~~py\nx = 1\n', '```\nx = 1\n', '````\nx = 1\n\n']) {
      const a = note(open), b = note('after\n'), result = merge(a, b);
      expect(merge(result, a)).toBe(result);
      expect(merge(result, b)).toBe(result);
    }
  });

  it('the day a task was done is not lost when only the second has it', () => {
    expect(tasks('- [x] buy\n', '- [x] buy done:2030-01-02\n')).toBe('- [x] buy done:2030-01-02\n');
  });

  it('a heading that only one has takes its empty lines along', () => {
    const b = note('x\n## Decided\n\n- yes\n');
    expect(merge(note('x\n'), b, { omit: new Set([at(note('x\n'), b)('- yes')]) })).toBe(note('x\n'));
    const a = note('x\n## Mine\n\n- item\n\n');
    expect(merge(a, note('x\n'), { omit: new Set([at(a, note('x\n'))('- item')]) })).toBe(note('x\n'));
  });

  /** Every choice that is offered for this property can be written. */
  const offered = (a: string, b: string, key: string) => {
    const property = proposeMerge('Work/Invented.md', a, b)!.properties.find((p) => p.key === key)!;
    for (const take of property.takes) expect(parseNote('Work/Invented.md', merge(a, b, { properties: { [key]: take } }), ''), take).not.toBeNull();
    return property.takes;
  };

  it('nothing on one side and a list on the other', () => {
    const a = note('x\n', 'custom: ""\n'), b = note('x\n', 'custom: [a, b]\n');
    expect(offered(a, b, 'custom')).toEqual(['both', 'first', 'second']);
    expect(parseNote('Work/Invented.md', merge(a, b), '')!.properties['custom']).toEqual(['a', 'b']);
  });

  it('a map is cleared or replaced, and no comment is lost', () => {
    const map = note('x\n', 'meta:\n  # why\n  a: 1\n');
    expect(offered(map, note('x\n'), 'meta')).toEqual(['first', 'second']);
    expect(merge(map, note('x\n'), { properties: { meta: 'second' } })).toContain('# why');
    const other = merge(map, note('x\n', 'meta: { b: 2 }\n'), { properties: { meta: 'second' } });
    expect(other).toContain('# why');
    expect(parseNote('Work/Invented.md', other, '')!.properties['meta']).toEqual({ b: 2 });
    for (const [mine, theirs, take] of [
      ['with:\n  - Sam # lead\n  - Alex\n', 'with: [Alex]\n', 'second'],
      ['items:\n  - a: 1 # first\n', 'items: [a: 1, b: 2]\n', 'both'],
    ] as const) {
      const [a, b] = [note('x\n', mine), note('x\n', theirs)], key = mine.split(':')[0]!;
      expect(offered(a, b, key)).toContain(take);
      expect(merge(a, b, { properties: { [key]: take } })).toMatch(/# (lead|first)/);
    }
  });

  it('a choice that would break the note is not offered', () => {
    // Another property is made of this one: changed, that one would be lost.
    const a = note('x\n', 'mine: &m [a]\nalso: *m\n'), b = note('x\n', 'mine: [b]\nalso: [a]\n');
    expect(offered(a, b, 'mine')).toEqual(['first']);
    expect(proposeMerge('Work/Invented.md', a, b)!.properties[0]!.preselected).toBe('first');
    expect(merge(a, b)).toBe(a);
  });

  it('pairs put together at random: every line of both, the same id, and merged again with either nothing changes', () => {
    const bank = ['', '', 'words', 'more words', '- [ ] a', '- [x] a done:2030-01-02', '- [x] a', '- [ ] b', '  - [ ] sub', '    - deep', '- item', '- other', '\t- tab', '  indented',
      '## One', '## Two', '## One', '### Deep', '# Top', '```\ncode\n```', '```', '~~~py', '| x | y |\n| - | - |\n| 1 | 2 |', '| x | y |\n| - | - |\n| 3 | 4 |'];
    const properties = ['', '', 'with: [Sam]\n', 'with: [Kim, Sam]\n', 'custom: ""\n', 'custom: [a]\n', 'meta:\n  a: 1\n', 'meta: two # why\n'];
    let seed = 1;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const version = () => note(Array.from({ length: random(12) }, () => bank[random(bank.length)]!).join('\n') + (random(2) ? '\n' : ''), properties[random(properties.length)]);
    for (let round = 0; round < 500; round++) {
      const a = version(), b = version(), result = merge(a, b), shown = JSON.stringify([a, b]);
      holds(result, a, b);
      expect(parseNote('Work/Invented.md', result, '')?.id, shown).toBe('n1');
      for (const again of [a, b]) expect(merge(result, again), shown).toBe(result);
    }
  });
});
