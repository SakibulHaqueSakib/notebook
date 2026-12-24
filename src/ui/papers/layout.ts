/** Where the dots go. Computed once, then shown still: nothing drifts, and nothing to reduce for reduced motion. */
import { forceCollide, forceLink, forceManyBody, forceRadial, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force';
import type { GraphLink, GraphNode } from '../../core/graph';

export interface Place {
  x: number;
  y: number;
}
type Dot = SimulationNodeDatum & { id: string; node: GraphNode };

/** Tags and work items always carry their name: more room for them. */
const ROOM: Partial<Record<GraphNode['kind'], number>> = { tag: 28, work: 40 };

/** Rings around the dot in the middle, each wide enough for what is on it. */
function ringsOf(nodes: GraphNode[]): number[] {
  const rings = [0];
  for (let step = 1; ; step++) {
    const count = nodes.filter((n) => n.step === step).length;
    if (!count) return rings;
    rings.push(Math.max(rings[step - 1]! + 110, (count * 44) / (2 * Math.PI)));
  }
}

export interface KeepBox {
  id?: string;
  left: number;
  right: number;
  y?: number;
  top?: number;
  bottom?: number;
}

/**
 * The names that cover no other, best rank first, then the most used. Rank 0 is always there. One with other
 * places or shorter words (`or`) takes the first that is free, and the last if none is
 * and it `must` be there. `kept`: what no name should cover.
 */
export function fitting<T extends { id?: string; left: number; right: number; y: number; rank: number; links: number; or?: Partial<T>[]; must?: boolean }>(names: T[], height: number, kept: KeepBox[] = []): T[] {
  const taken: T[] = [];
  const hits = (a: T, b: KeepBox) => {
    if (b.id && a.id === b.id) return false;
    if (b.left >= a.right || a.left >= b.right) return false;
    return b.top !== undefined && b.bottom !== undefined
      ? b.top < a.y + 2 && a.y - height < b.bottom
      : Math.abs((b.y ?? 0) - a.y) < height;
  };
  const clearOfNames = (name: T) => !taken.some((t) => hits(name, t));
  const clear = (name: T) => clearOfNames(name) && !kept.some((k) => hits(name, k));
  for (const name of [...names].sort((a, b) => a.rank - b.rank || b.links - a.links)) {
    const places = [name, ...(name.or ?? []).map((other) => ({ ...name, ...other }))];
    const place = places.find(clear) ?? (name.must || !name.rank ? places.find(clearOfNames) : undefined) ?? (!name.rank ? name : name.must ? places.at(-1) : null);
    if (place) taken.push(place);
  }
  return taken;
}

/** Work items push each other apart until the name under each has room. */
function nameRoom(works: Dot[], dots: number): (alpha: number) => void {
  // A big graph is seen from further away, and its names stay the same size.
  const far = Math.max(1, Math.sqrt(dots / 110));
  const [wide, high] = [165 * far, 85 * far];
  return (alpha) => {
    works.forEach((a, i) => {
      for (const b of works.slice(i + 1)) {
        const [dx, dy] = [b.x! - a.x!, b.y! - a.y!];
        const [across, down] = [wide - Math.abs(dx), high - Math.abs(dy)];
        if (across <= 0 || down <= 0) continue;
        // The way that is shorter, as names are wide and low.
        const [axis, gap, way] = across / wide < down / high ? (['vx', across, dx] as const) : (['vy', down, dy] as const);
        const by = gap * 0.55 * Math.max(alpha, 0.12) * (way < 0 ? -1 : 1);
        a[axis] = (a[axis] ?? 0) - by;
        b[axis] = (b[axis] ?? 0) + by;
      }
    });
  };
}

/**
 * Give every node without a place one. A node that has a place keeps it, so a refresh after any
 * change on the desk, or coming back from a paper, moves nothing.
 */
export function layout(nodes: GraphNode[], links: GraphLink[], places: Map<string, Place>, upright = false): void {
  if (nodes.every((n) => places.has(n.id))) return;
  const dots: Dot[] = nodes.map((node) => {
    const { id, step } = node;
    const at = places.get(id) ?? (step === 0 ? { x: 0, y: 0 } : undefined);
    return at ? { id, node, ...at, fx: at.x, fy: at.y } : { id, node };
  });
  const rings = ringsOf(nodes);
  // A new dot starts beside a placed neighbour, not wherever the middle is.
  const byId = new Map(dots.map((d) => [d.id, d]));
  links.forEach(({ source, target }, i) => {
    for (const [from, to] of [[source, target], [target, source]] as const) {
      const dot = byId.get(to)!;
      const at = places.get(from);
      if (at && dot.x === undefined) Object.assign(dot, { x: at.x + 20 * Math.cos(i), y: at.y + 20 * Math.sin(i) });
    }
  });
  const simulation = forceSimulation(dots)
    .force('link', forceLink<Dot, { source: string; target: string }>(links.map(({ source, target }) => ({ source, target }))).id((d) => d.id).distance(80))
    .force('charge', forceManyBody().strength(-200).distanceMax(500))
    // Gentle gravity keeps papers without any tag or link in view. A little wider than high, like a window; or `upright`, like a phone.
    .force('x', forceX(0).strength(upright ? 0.07 : 0.04))
    .force('y', forceY(0).strength(upright ? 0.04 : 0.07))
    .force('collide', forceCollide<Dot>(({ node }) => ROOM[node.kind] ?? 14))
    .stop();
  const works = dots.filter((d) => d.node.kind === 'work');
  if (works.length > 1) simulation.force('names', nameRoom(works, dots.length));
  if (rings.length > 1) simulation.force('rings', forceRadial<Dot>(({ node }) => rings[node.step ?? 0]!, 0, 0).strength(0.8));
  // ponytail: blocks the window while it runs, about a second for 750 dots. A worker if that is felt.
  simulation.tick(300);
  for (const { id, x, y } of dots) places.set(id, { x: x!, y: y! });
}
