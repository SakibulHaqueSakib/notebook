import { expect, test } from 'vitest';
import { syncPlan, removalLimit, ignoredPath } from '../../src/core/syncPlan';

test('all 27 combinations of absent and two versions follow the ordered rules', () => {
  const states = [null, 'a', 'b'];
  const expected = [
    ['equal', 'download', 'download', 'upload', 'equal', 'conflict', 'upload', 'conflict', 'equal'],
    ['equal', 'removeRemote', 'download', 'removeLocal', 'equal', 'download', 'upload', 'upload', 'equal'],
    ['equal', 'download', 'removeRemote', 'upload', 'equal', 'upload', 'removeLocal', 'download', 'equal'],
  ];
  for (const [index, base] of states.entries()) {
    for (const [l, local] of states.entries()) {
      for (const [r, remote] of states.entries()) {
        expect(syncPlan('a.md', base, local, remote)).toBe(expected[index]![l * 3 + r]);
      }
    }
  }
  expect(syncPlan('Highlights/p.json', 'old', 'a', 'b')).toBe('highlights');
  expect(syncPlan('Highlights/pictures/p.png', 'old', 'a', 'b')).toBe('conflict');
  expect(removalLimit(1)).toBe(5);
  expect(removalLimit(100)).toBe(10);
  expect(removalLimit(1000)).toBe(20);
  for (const ignored of ['.git/x', 'a/node_modules/x', '.thesis-desk-trash/x', '.trash/x', 'a/__pycache__/x', '.thesis-desk-tmp-test', 'a.tmp']) {
    expect(ignoredPath(ignored)).toBe(true);
  }
});
