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
      { key: 'status', first: 'next', second: 'now', list: false, preselected: 'first' },
      { key: 'started', first: undefined, second: '2030-02-01', list: false, preselected: 'second' },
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

  it('every line of both is there, for texts put together at random', () => {
    const bank = ['', 'words', 'more words', '- [ ] a', '- [x] a', '- [ ] b', '  - [ ] sub', '- item', '## One', '## Two', '### Deep', '```', '| x | y |', '| - | - |', '| 1 | 2 |', '  indented'];
    let seed = 1;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 500; round++) {
      const body = () => Array.from({ length: random(12) }, () => bank[random(bank.length)]!).join('\n');
      const a = note(body()), b = note(body());
      holds(merge(a, b), a, b);
    }
  });
});
