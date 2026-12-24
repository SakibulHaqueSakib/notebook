import { expect, test } from 'vitest';
import { buildGraph } from '../../core/graph';
import type { GraphPaper } from '../../shared/types';
import { fitting, layout, type Place } from './layout';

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

test('names never lie over each other: the most used tag wins, the picked one always shows', () => {
  const name = (text: string, x: number, y: number, rank: number, links = 0) => ({ text, left: x, right: x + 50, y, rank, links });
  const shown = fitting([name('rare', 0, 0, 2, 1), name('used', 20, 5, 2, 9), name('apart', 20, 20, 2, 1), name('paper', 60, 0, 3), name('picked', 40, 2, 0)], 14);
  expect(shown.map((n) => n.text)).toEqual(['picked', 'apart']);
  expect(fitting([name('rare', 0, 0, 2, 1), name('used', 20, 5, 2, 9), name('paper', 60, 0, 3)], 14).map((n) => n.text)).toEqual(['used']);
});

test('a name with another place takes it when its own is covered', () => {
  const name = (y: number, links: number) => ({ left: 0, right: 50, y, rank: 2, links, or: [{ y: y - 30 }] });
  expect(fitting([name(0, 9), name(5, 1), name(2, 0)], 14).map((n) => n.y)).toEqual([0, -25]);
  expect(fitting([name(0, 9), name(5, 1), { ...name(2, 0), must: true }], 14)).toHaveLength(3);
  // Not over what is to stay visible.
  expect(fitting([name(0, 9)], 14, [{ left: 10, right: 20, y: 5 }]).map((n) => n.y)).toEqual([-30]);
  // A dot box keeps other names off it, but never blocks its own name; a must-show name still avoids other names.
  const dot = { id: 'file1', left: 10, right: 24, top: -8, bottom: 8 };
  expect(fitting([{ id: 'work1', ...name(0, 9) }], 14, [dot]).map((n) => n.y)).toEqual([-30]);
  expect(fitting([{ id: 'file1', ...name(0, 9) }], 14, [dot]).map((n) => n.y)).toEqual([0]);
  expect(fitting([{ id: 'a', left: 0, right: 50, y: 0, rank: 2, links: 9 }, { id: 'b', left: 0, right: 50, y: 0, rank: 2, links: 1, must: true, or: [{ y: -30 }, { y: 2 }] }], 14, [{ id: 'd', left: 10, right: 20, top: -38, bottom: -28 }]).map((n) => n.y)).toEqual([0, -30]);
});
