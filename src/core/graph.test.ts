import { expect, test } from 'vitest';
import { buildGraph, searchNodes, similarPairs, visibleNodes } from './graph';
import type { GraphPaper } from '../shared/types';

const paper = (id: string, more: Partial<GraphPaper> = {}): GraphPaper => ({ id, title: 'Paper ' + id, authors: [], year: null, status: null, tags: [], zoteroTags: [], ...more });

test('similar counts from either side, once; links to gone papers are left out', () => {
  expect(similarPairs([{ id: 'b', similar: ['a', 'gone', 'b'] }, { id: 'a', similar: ['b'] }, { id: 'c', similar: ['a'] }])).toEqual([['a', 'b'], ['a', 'c']]);
});

test('tags become dots, Zotero tags only when switched on; filters and search', () => {
  const data = { papers: [paper('a', { status: 'read', tags: ['soil'], zoteroTags: ['soil', 'water'] }), paper('b', { tags: ['wind'] }), paper('c')], similar: [['a', 'b']] as [string, string][] };
  const graph = buildGraph(data, true);
  expect(graph.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c', 'tag:soil', 'tag:water', 'tag:wind']);
  expect(graph.links).toHaveLength(4);
  expect(buildGraph(data, false).nodes.map((n) => n.id)).not.toContain('tag:water');

  expect([...visibleNodes(graph, null, null)]).toHaveLength(6);
  expect([...visibleNodes(graph, 'read', null)].sort()).toEqual(['a', 'tag:soil', 'tag:water']);
  expect([...visibleNodes(graph, null, 'wind')].sort()).toEqual(['b', 'tag:wind']);

  expect(searchNodes(graph, ' ')).toBeNull();
  expect([...searchNodes(graph, 'paper C')!]).toEqual(['c']);
  expect([...searchNodes(graph, 'wat')!].sort()).toEqual(['a', 'tag:water']);
});
