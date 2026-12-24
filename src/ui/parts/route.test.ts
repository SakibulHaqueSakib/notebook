import { expect, test } from 'vitest';
import type { Route } from './context';
import { neighbour, START, step } from './route';

const walk = (...to: Route[]) => to.reduce(step, [START]);

test('back leads to where the user came from, and in the end to Today', () => {
  const tasks: Route = { screen: 'tasks' };
  const work: Route = { screen: 'work', id: 'w1' };
  const paper: Route = { screen: 'papers', paper: { id: 'p1' } };
  expect(walk(tasks, work, paper)).toEqual([START, tasks, work, paper]);
  // Opening the note we came from is going back, not further on.
  expect(walk(tasks, work, paper, work)).toEqual([START, tasks, work]);
  expect(walk(tasks, work, work)).toEqual([START, tasks, work]);
  // Another screen starts over; `id: undefined` is still the screen itself.
  expect(walk(tasks, work, { screen: 'meetings', id: undefined })).toEqual([START, { screen: 'meetings', id: undefined }]);
  expect(walk(tasks, work, START)).toEqual([START]);
});

test('opening a task or note from a graph keeps that graph right behind it', () => {
  const graph: Route = { screen: 'work', graph: 'rig' };
  const looseTask: Route = { screen: 'tasks', fromGraph: true };
  const paper: Route = { screen: 'papers', paper: { id: 'p1' }, fromGraph: true };
  expect(walk({ screen: 'work' }, graph, looseTask)).toEqual([START, { screen: 'work' }, graph, looseTask]);
  expect(walk({ screen: 'work' }, graph, paper)).toEqual([START, { screen: 'work' }, graph, paper]);
});

test('a deleted note gives its place to the next one, or else the one before', () => {
  expect(neighbour(['a', 'b', 'c'], 'b')).toBe('c');
  expect(neighbour(['a', 'b', 'c'], 'c')).toBe('b');
  expect(neighbour(['a'], 'a')).toBeUndefined();
  expect(neighbour(['a'], 'gone')).toBeUndefined();
});
