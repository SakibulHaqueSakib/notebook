import { describe, expect, it } from 'vitest';
import { fileRank, rankPalette, searchNotes, textRank } from './search';
import type { Note, Task } from '../shared/types';

const note = (id: string, title: string, body: string, kind: Note['kind'] = 'paper'): Note => ({
  id, kind, title, path: `Papers/${id}.md`, body, version: 'v1',
});

const task = (id: string, text: string, extra?: Partial<Task>): Task => ({
  ref: { noteId: extra?.source?.noteId ?? 'tasks', line: 1, text: `- [ ] ${text}` },
  text,
  done: false,
  due: null,
  doneOn: null,
  source: extra?.source ?? { kind: 'loose', noteId: 'tasks', title: 'Tasks' },
  ...extra,
});

describe('search ranking', () => {
  it('ranks exact, prefix, substring and body text in order', () => {
    expect(textRank('amber.tex', 'amber.tex')).toBe(0);
    expect(textRank('amber.tex.bak', 'amber.tex')).toBe(1);
    expect(textRank('old amber.tex', 'amber.tex')).toBe(2);
    expect(textRank('unrelated', 'amber.tex')).toBeNull();

    expect(fileRank('chapters/intro.tex', 'intro.tex')).toBe(0);
    expect(fileRank('chapters/intro.tex', 'chapters/intro.tex')).toBe(0);
    expect(fileRank('chapters/intro.tex', 'intro')).toBe(1);
    expect(fileRank('chapters/intro.tex', 'tro')).toBe(2);

    const hits = searchNotes([
      note('n1', 'Paper 0', 'Mentions amber in text'),
      note('n2', 'Notes about amber', 'Body'),
      note('n3', 'Amber calibration', 'Body'),
      note('n4', 'Amber', 'Body'),
    ], 'amber');
    expect(hits.map(h => h.id)).toEqual(['n4', 'n3', 'n2', 'n1']);
  });

  it('puts an exact draft file ahead of 500 papers and 400 tasks mentioning it', () => {
    const notes = Array.from({ length: 500 }, (_, i) => note(`p-${i}`, `Paper ${i}`, 'A reading of amber.tex'));
    const tasks = Array.from({ length: 400 }, (_, i) => task(`t-${i}`, `Test amber.tex sample ${i}`));
    const draftFiles = Array.from({ length: 5 }, (_, d) => ({
      id: `d-${d}`,
      title: `Project ${d}`,
      files: Array.from({ length: 300 }, (_, n) => (d === 4 && n === 299 ? 'amber.tex' : `amber-${n}.tex`)),
    }));
    const hits = searchNotes(notes, 'amber.tex');
    const results = rankPalette('amber.tex', { hits, tasks, draftFiles, commands: [] });
    expect(results[0]).toMatchObject({ kind: 'draftFile', file: 'amber.tex', draftTitle: 'Project 4', rank: 0 });
    expect(results[1]).toMatchObject({ kind: 'task', rank: 2 });
    const firstNote = results.findIndex(r => r.kind === 'note');
    const lastTask = results.map(r => r.kind).lastIndexOf('task');
    expect(firstNote).toBeGreaterThan(lastTask);
  });

  it('keeps a task and its source note separate, while deduplicating a file linked from two tasks', () => {
    const meeting = note('m1', 'Trial title', '## Notes\n- [ ] Check the spectrometer\n', 'meeting');
    const t1 = task('t1', 'Check the spectrometer', {
      source: { kind: 'meeting', noteId: 'm1', title: 'Trial title' },
      links: [{ file: '~/code/sensor.py', line: 10 }],
    });
    const t2 = task('t2', 'Recalibrate probe', {
      links: [{ file: '~/code/sensor.py', line: 40 }],
    });
    const paper = note('p1', 'Lab report', 'See sensor.py for details');

    // A task and the note it stands in are two distinct results, task first.
    const byTask = rankPalette('Check the spectrometer', {
      hits: searchNotes([meeting, paper], 'Check the spectrometer'),
      tasks: [t1, t2],
      draftFiles: [],
      commands: [],
    });
    expect(byTask.map(r => r.kind)).toEqual(['task', 'note']);

    // The same file through two tasks appears once, ahead of the paper mentioning it.
    const byFile = rankPalette('sensor.py', {
      hits: searchNotes([meeting, paper], 'sensor.py'),
      tasks: [t1, t2],
      draftFiles: [],
      commands: [],
    });
    expect(byFile).toHaveLength(2);
    expect(byFile[0]).toMatchObject({ kind: 'linkedFile', file: '~/code/sensor.py', line: null, rank: 0 });
    expect(byFile[1]).toMatchObject({ kind: 'note', rank: 3 });
  });

  it('keeps open tasks ahead of done tasks at the same rank and skips Tasks.md note', () => {
    const looseNote = note('tasks', 'Tasks', '- [ ] Calibrate rig', 'tasks');
    const doneTask = task('t1', 'Calibrate rig', { done: true });
    const openTask = task('t2', 'Calibrate rig', { done: false });
    const results = rankPalette('Calibrate rig', {
      hits: searchNotes([looseNote], 'Calibrate rig'),
      tasks: [doneTask, openTask],
      draftFiles: [],
      commands: [],
    });
    expect(results).toHaveLength(2);
    expect(results.every(r => r.kind === 'task')).toBe(true);
    expect(results[0]).toMatchObject({ kind: 'task', done: false });
    expect(results[1]).toMatchObject({ kind: 'task', done: true });
  });
});
