import { describe, expect, it } from 'vitest';
import { cleanLink, linksIn, parseLink, withLinks, writeLink } from './links';
import { parseNote } from './notes';
import { changeTask, tasksIn } from './tasks';
import type { TaskLink } from '../shared/types';

const home = '/home/kim';

describe('task links', () => {
  it('reads files with and without a line, and notes, out of the text', () => {
    const note = parseNote('Tasks.md', '- [ ] Fix the axis link:~/code/My%20plots/fig2.py:40 link:desk/abc due:2030-01-02\n', 'v')!;
    expect(tasksIn(note)[0]).toMatchObject({
      text: 'Fix the axis',
      due: '2030-01-02',
      links: [{ file: '~/code/My plots/fig2.py', line: 40 }, { note: 'abc' }],
    });
  });

  it('leaves old lines and lookalikes as words', () => {
    const lines = ['Read the link: section', 'See link:important', 'link:file:///etc/passwd', 'link://server/share/a.pdf',
      'link:\\\\server\\a.pdf', 'link:/\\server/a', 'link:%5C%5Cserver%5Ca', 'link:https://example.org/a', 'link:relative/a.py'];
    for (const text of lines) expect(linksIn(text)).toEqual({ links: [], rest: text });
  });

  it('writes what it reads back', () => {
    const links: TaskLink[] = [{ file: '~/a b/100% sure.pdf', line: null }, { file: '/data/run:3', line: null },
      { file: '/data/run:3', line: 7 }, { file: 'C:/Users/kim/x.txt', line: 2 }, { note: 'a note id' }];
    for (const link of links) expect(linksIn(writeLink(link))).toEqual({ links: [link], rest: '' });
  });

  it('keeps home as ~ and refuses servers and addresses', () => {
    expect(cleanLink({ file: '/home/kim/code/a.py', line: 3 }, home)).toEqual({ file: '~/code/a.py', line: 3 });
    expect(cleanLink({ file: '/home/kimberly/a.py', line: null }, home)).toEqual({ file: '/home/kimberly/a.py', line: null });
    expect(cleanLink({ file: 'C:\\Users\\Kim\\a.py', line: null }, 'c:\\users\\kim')).toEqual({ file: '~/a.py', line: null });
    for (const file of ['\\\\server\\a', '//server/a', 'file:///a', 'a.py', '/a\nb']) expect(cleanLink({ file, line: null }, home)).toBeNull();
  });

  it('changes only the links of a line, and dates keep them', () => {
    const line = '  - [x] Fix it link:~/old.py due:2030-01-02 done:2030-01-03';
    expect(withLinks(line, [{ file: '~/new.py', line: 1 }])).toBe('  - [x] Fix it link:~/new.py:1 due:2030-01-02 done:2030-01-03');
    expect(withLinks(line, [])).toBe('  - [x] Fix it due:2030-01-02 done:2030-01-03');
    expect(changeTask({ noteId: 'n', line: 1, text: '- [ ] Fix link:~/a.py' }, 'due', '2030-01-02')).toBe('- [ ] Fix link:~/a.py due:2030-01-02');
  });

  it('parses single YAML link entries with spaces, % and Windows drives, refusing unsafe entries', () => {
    expect(parseLink('~/My Folder/50% plot.py:12')).toEqual({ file: '~/My Folder/50% plot.py', line: 12 });
    expect(parseLink('C:\\Users\\kim\\My Plots\\fig.py:7')).toEqual({ file: 'C:/Users/kim/My Plots/fig.py', line: 7 });
    expect(parseLink('desk/w1')).toEqual({ note: 'w1' });
    for (const bad of ['', 'see link:desk/w1', '\\\\server\\a', '//server/a', '/\\server/a', 'file:///a', '~/a\nb']) {
      expect(parseLink(bad), bad).toBeNull();
    }
  });
});
