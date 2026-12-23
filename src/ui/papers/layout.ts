/** Where the dots go. Computed once, then shown still: nothing drifts, and nothing to reduce for reduced motion. */
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force';
import type { GraphLink, GraphNode } from '../../core/graph';

export interface Place {
  x: number;
  y: number;
}
type Dot = SimulationNodeDatum & { id: string };

/** The names that cover no other, best rank first, then the most used. Rank 0 is always there. */
export function fitting<T extends { left: number; right: number; y: number; rank: number; links: number }>(names: T[], height: number): T[] {
  const taken: T[] = [];
  for (const name of [...names].sort((a, b) => a.rank - b.rank || b.links - a.links)) {
    if (name.rank && taken.some((t) => Math.abs(t.y - name.y) < height && t.left < name.right && name.left < t.right)) continue;
    taken.push(name);
  }
  return taken;
}

/**
 * Give every node without a place one. A node that has a place keeps it, so a refresh after any
 * change on the desk, or coming back from a paper, moves nothing.
 */
export function layout(nodes: GraphNode[], links: GraphLink[], places: Map<string, Place>, upright = false): void {
  if (nodes.every((n) => places.has(n.id))) return;
  const dots: Dot[] = nodes.map(({ id }) => {
    const at = places.get(id);
    return at ? { id, ...at, fx: at.x, fy: at.y } : { id };
  });
  // A new dot starts beside a placed neighbour, not wherever the middle is.
  const byId = new Map(dots.map((d) => [d.id, d]));
  links.forEach(({ source, target }, i) => {
    for (const [from, to] of [[source, target], [target, source]] as const) {
      const dot = byId.get(to)!;
      const at = places.get(from);
      if (at && dot.x === undefined) Object.assign(dot, { x: at.x + 20 * Math.cos(i), y: at.y + 20 * Math.sin(i) });
    }
  });
  forceSimulation(dots)
    .force('link', forceLink<Dot, { source: string; target: string }>(links.map(({ source, target }) => ({ source, target }))).id((d) => d.id).distance(80))
    .force('charge', forceManyBody().strength(-200).distanceMax(500))
    // Gentle gravity keeps papers without any tag or link in view. A little wider than high, like a window; or `upright`, like a phone.
    .force('x', forceX(0).strength(upright ? 0.07 : 0.04))
    .force('y', forceY(0).strength(upright ? 0.04 : 0.07))
    // Tags always carry their name: more room for them.
    .force('collide', forceCollide<Dot>((d) => (d.id.startsWith('tag:') ? 28 : 14)))
    .stop()
    // ponytail: blocks the window while it runs, about a second for 750 dots. A worker if that is felt.
    .tick(300);
  for (const { id, x, y } of dots) places.set(id, { x: x!, y: y! });
}
