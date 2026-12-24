import { expect, test } from 'vitest';
import { allWork, around, deskGraph, hideDone, linkWords, onlyKind, type NoteLinks } from './deskGraph';
import { linksIn } from './links';
import type { Task, TaskSourceKind } from '../shared/types';

const task = (text: string, noteId = 'tasks', kind: TaskSourceKind = 'loose', done = false): Task => {
  const { links, rest } = linksIn(text);
  return { ref: { noteId, line: 1, text }, text: rest, links, done, due: null, doneOn: null, source: { kind, noteId, title: noteId } };
};
const notes: NoteLinks[] = [
  { id: 'A', kind: 'work', title: 'Rig', links: [{ note: 'p1' }, { file: '~/code/plot.py', line: 40 }, { note: 'gone' }] },
  { id: 'B', kind: 'work', title: 'Chapter', links: [{ note: 'p2' }] },
  { id: 'C', kind: 'work', title: 'Old', finished: true, links: [{ note: 'p1' }] },
  { id: 'D', kind: 'work', title: 'Lonely' },
  { id: 'p1', kind: 'paper', title: 'One', similar: ['p2'] },
  { id: 'p2', kind: 'paper', title: 'Two', similar: ['p1'] },
  { id: 'p3', kind: 'paper', title: 'Unlinked' },
  { id: 'd', kind: 'draft', title: 'Draft', work: 'B' },
  { id: 'm', kind: 'meeting', title: 'Lab' },
  { id: 'log', kind: 'aiLog', title: 'AI' },
];
const tasks = [
  task('Fix it', 'A', 'work'),
  // The same file, another line and the path in full.
  task('Plot link:/home/sam/code/plot.py:7 link:desk/B'),
  task('Ask link:desk/B link:~/notes.txt', 'm', 'meeting'),
  task('Was done', 'A', 'work', true),
  task('Loose'),
];
const desk = deskGraph(notes, tasks, '/home/sam');
const PLOT = 'file:~/code/plot.py';
const ids = (graph: { nodes: { id: string }[] } | null) => graph!.nodes.map((n) => n.id).sort();

test('one file is one dot whatever its line and spelling; the lines say what they are', () => {
  expect(desk.dots.filter((d) => d.kind === 'file').map((d) => d.id)).toEqual([PLOT, 'file:~/notes.txt']);
  expect(desk.dots.map((d) => d.id)).not.toContain('log');
  const lines = desk.lines.map((l) => `${l.from} ${l.kind} ${l.to}`);
  expect(lines).toContain(`${PLOT} belongs A`);
  expect(lines).toContain('task:tasks:Plot belongs B');
  expect(lines).toContain(`task:tasks:Plot links ${PLOT}`);
  expect(lines).toContain('task:m:Ask writtenIn m');
  expect(lines).toContain('d belongs B');
  expect(lines.filter((l) => l.includes('similar'))).toEqual(['p1 similar p2']);
  expect(desk.lines.some((l) => l.to === 'gone' || l.from === 'gone')).toBe(false);
});

test('a note in two files is one dot; tasks with the same words are two', () => {
  const twice = deskGraph([{ id: 'A', kind: 'work', title: 'x' }, { id: 'A?file=Work/y.md', kind: 'work', title: 'y' }], [task('Same', 'A', 'work'), task('Same', 'A?file=Work/y.md', 'work')], '');
  expect(twice.dots.map((d) => d.id)).toEqual(['A', 'task:A:Same', 'task:A:Same:2']);
  expect(twice.lines.every((l) => l.to === 'A')).toBe(true);
});

test('two files of one name also say their folder', () => {
  const two = deskGraph([], [task('Both link:~/a/main.tex link:~/b/main.tex link:~/b/fig.py')], '');
  expect(two.dots.filter((d) => d.kind === 'file').map((d) => d.label)).toEqual(['a/main.tex', 'b/main.tex', 'fig.py']);
});

test('done tasks and finished work only when wanted, but never the one in the middle', () => {
  const has = (show: { tasks: boolean; work: boolean }, keep?: string) => hideDone(desk, show, keep).dots.filter((d) => d.done).map((d) => d.id);
  expect(has({ tasks: false, work: false })).toEqual([]);
  expect(has({ tasks: true, work: false })).toEqual(['task:A:Was done']);
  expect(has({ tasks: false, work: false }, 'C')).toEqual(['C']);
});

test('around a work item: the other work items its papers and files lead to, and no further', () => {
  const open = hideDone(desk, { tasks: false, work: true });
  // B is reached through the shared file; its own draft is a step too far.
  expect(ids(around(open, 'A'))).toEqual(['A', 'B', 'C', PLOT, 'p1', 'p2', 'task:A:Fix it', 'task:tasks:Plot'].sort());
  expect(around(open, 'A')!.nodes.find((n) => n.id === 'B')!.step).toBe(3);
  expect(ids(around(open, 'D'))).toEqual(['D']);
  // Nor what belongs to B, though a task shared by both leads straight to it.
  const shared = deskGraph(notes, [task('Shared link:desk/A link:desk/B')], '');
  expect(ids(around(shared, 'A'))).toContain('B');
  expect(ids(around(shared, 'A'))).not.toContain('d');
  expect(ids(around(shared, 'p2'))).toContain('d');
  // From a file to both work items.
  expect(ids(around(open, PLOT))).toEqual(expect.arrayContaining(['A', 'B']));
  expect(around(open, 'nothing')).toBeNull();
});

test('all work: what connects stands out, what hangs on one steps back, the rest is not there', () => {
  const graph = allWork(hideDone(desk, { tasks: false, work: false }));
  const faint = graph.nodes.filter((n) => n.faint).map((n) => n.id).sort();
  expect(ids(graph)).toEqual(['A', 'B', 'D', PLOT, 'file:~/notes.txt', 'd', 'm', 'p1', 'p2', 'task:A:Fix it', 'task:m:Ask', 'task:tasks:Plot'].sort());
  expect(faint).toEqual(['d', 'file:~/notes.txt', 'm', 'task:A:Fix it', 'task:m:Ask'].sort());
});

test('only files: a file still hangs on the work item whose task links to it', () => {
  const { graph, shown } = onlyKind(allWork(desk), 'file');
  expect([...shown].sort()).toEqual(['A', 'B', 'C', 'D', PLOT, 'file:~/notes.txt'].sort());
  expect(graph.links).toContainEqual({ source: 'B', target: PLOT, similar: false, loose: true });
  expect([...onlyKind(allWork(desk), 'note').shown]).toContain('m');
});

test('the links in words, from both ends', () => {
  const words = (id: string) => linkWords(desk)(id).map(([label, dots]) => [label, ...dots.map((d) => d.label)]);
  expect(words('A')).toEqual([['Tasks', 'Fix it', 'Was done'], ['Papers', 'One'], ['Files', 'plot.py']]);
  expect(words('p1')).toEqual([['Belongs to', 'Rig', 'Old'], ['Similar papers', 'Two']]);
  expect(words(PLOT)).toEqual([['Belongs to', 'Rig'], ['Linked from', 'Plot']]);
  expect(words('m')).toEqual([['Tasks in it', 'Ask']]);
  expect(words('D')).toEqual([]);
});

test('two work items inside each other show both directions in words, and one line on the graph', () => {
  const mutual = deskGraph([
    { id: 'A', kind: 'work', title: 'Alpha', links: [{ note: 'B' }] },
    { id: 'B', kind: 'work', title: 'Beta', links: [{ note: 'A' }] },
  ], [], '');
  const words = (id: string) => linkWords(mutual)(id).map(([label, dots]) => [label, ...dots.map((d) => d.label)]);
  expect(words('A')).toEqual([['Belongs to', 'Beta'], ['Work items', 'Beta']]);
  expect(words('B')).toEqual([['Belongs to', 'Alpha'], ['Work items', 'Alpha']]);
  expect(allWork(mutual).links).toHaveLength(1);
  expect(around(mutual, 'A')!.links).toHaveLength(1);
});

test('around and hideDone find a note by its second-file id (?file=) and can keep a picked done task', () => {
  expect(around(desk, 'A?file=Work/Rig-copy.md')?.nodes.some((n) => n.id === 'A')).toBe(true);
  expect(hideDone(desk, { tasks: false, work: false }, 'C?file=Work/Old-copy.md').dots.map((d) => d.id)).toContain('C');
  expect(hideDone(desk, { tasks: false, work: false }, ['C', 'task:A:Was done']).dots.map((d) => d.id)).toEqual(
    expect.arrayContaining(['C', 'task:A:Was done']),
  );
});
