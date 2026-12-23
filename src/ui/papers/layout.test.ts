import { expect, test } from 'vitest';
import { buildGraph } from '../../core/graph';
import type { GraphPaper } from '../../shared/types';
import { layout, type Place } from './layout';

const paper = (i: number, tags: string[]): GraphPaper => ({ id: 'p' + i, title: 'Paper', authors: [], year: null, status: null, tags, zoteroTags: [] });

test('a refresh keeps every place; only what is new gets one, beside its neighbour', () => {
  const places = new Map<string, Place>();
  const first = [paper(0, ['a']), paper(1, ['a']), paper(2, [])];
  const before = buildGraph({ papers: first, similar: [] }, true);
  layout(before.nodes, before.links, places);
  const kept = structuredClone(places);
  expect(places.size).toBe(4);

  const after = buildGraph({ papers: [...first, paper(3, ['a'])], similar: [['p0', 'p2']] }, true);
  layout(after.nodes, after.links, places);
  for (const [id, at] of kept) expect(places.get(id)).toEqual(at);
  const [added, tag] = [places.get('p3')!, places.get('tag:a')!];
  expect(Math.hypot(added.x - tag.x, added.y - tag.y)).toBeLessThan(200);
});

test('600 papers and 150 tags are placed quickly', () => {
  const papers = Array.from({ length: 600 }, (_, i) => paper(i, ['t' + (i % 150), 't' + ((i * 7) % 150)]));
  const graph = buildGraph({ papers, similar: Array.from({ length: 100 }, (_, i): [string, string] => ['p' + i, 'p' + (i + 300)]) }, true);
  const places = new Map<string, Place>();
  const start = performance.now();
  layout(graph.nodes, graph.links, places);
  console.log('layout of', graph.nodes.length, 'dots:', Math.round(performance.now() - start), 'ms');
  expect([...places.values()].every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
}, 20_000);
