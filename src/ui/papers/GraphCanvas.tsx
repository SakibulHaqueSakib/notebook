/**
 * A graph, of papers or of the work, drawn on a canvas so hundreds of dots stay smooth. Mouse: point, drag, wheel, click.
 * Fingers: drag to move, two to zoom, tap to pick, tap again to open. The keyboard and screen reader
 * way is the list beside it (`GraphList`).
 */
import { useEffect, useRef } from 'react';
import { neighbours, type Graph, type GraphNode } from '../../core/graph';
import type { PaperStatus } from '../../shared/types';
import { Button, onPhone } from '../parts';
import { fitting, layout, type Place } from './layout';
import { HUES, SHAPES } from './shapes';

/** Kept for each graph while the window lives. */
interface Memory {
  /** By node id. */
  places: Map<string, Place>;
  /** Where the user was looking. */
  camera: { x: number; y: number; k: number } | null;
  /** The canvas size the camera was set for. */
  seen: { width: number; height: number };
}
const memories = new Map<string, Memory>();
function memoryOf(name: string): Memory {
  const kept = memories.get(name) ?? { places: new Map(), camera: null, seen: { width: 0, height: 0 } };
  memories.set(name, kept);
  return kept;
}

const MIN = 0.1;
const MAX = 4;
/** The names of papers, tasks and the like show from this zoom on, or when this few are shown. */
const NAMES_AT = 1.4;
const FEW = 30;
const TEXT = onPhone ? 13 : 12;

export interface GraphCanvasProps {
  /** Places and zoom are kept under this name. Another graph needs another `key` too. */
  name: string;
  /** For screen readers. */
  label: string;
  /** What the whole graph is about: picked, it does not make the rest step back. */
  centre?: string;
  /** A click picks a dot, and opens it when it is picked already, as a tap does. */
  pickFirst?: boolean;
  graph: Graph;
  shown: Set<string>;
  /** Found by the search: the others step back. null = no search. */
  found: Set<string> | null;
  /** "Show in graph": the paper to put in the middle. */
  focus: string | null;
  /** Tapped: its names and lines stand out until something else is tapped. */
  picked: string | null;
  onPick: (node: GraphNode) => void;
  onOpen: (node: GraphNode) => void;
  /** A click beside every dot. */
  onAway: () => void;
}

interface Actions {
  redraw: () => void;
  zoom: (by: number) => void;
  fit: () => void;
  sync: (focus: string | null) => void;
  /** Bring what was tapped out from under its own names. */
  uncover: () => void;
}

const radius = (node: GraphNode, links: number, k: number) =>
  node.kind === 'work'
    ? Math.min(16, Math.max(7, 12 * Math.sqrt(k)))
    : Math.min(12, Math.max(3, (node.kind === 'tag' ? 4 + Math.sqrt(links) : 6) * Math.sqrt(k)));

const short = (text: string, most: number) => (text.length > most ? text.slice(0, most - 1).trimEnd() + '…' : text);
/** Has its name at every zoom. */
const isNamed = (node: GraphNode) => node.kind === 'tag' || node.kind === 'work';
const shapes = new Map<GraphNode['kind'], Path2D>();
const shapeOf = (kind: GraphNode['kind']) => shapes.get(kind) ?? shapes.set(kind, new Path2D(SHAPES[kind])).get(kind)!;

export function GraphCanvas(props: GraphCanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  const actions = useRef<Actions | null>(null);
  const { name, label, graph, shown, found, focus, picked } = props;

  useEffect(() => {
    latest.current = props;
  });

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext('2d')!;
    const memory = memoryOf(name);
    const { places } = memory;
    let near = new Map<string, Set<string>>();
    let linked: Graph | null = null;
    let hover: string | null = null;
    let focused: string | null = null;
    let centred: string | null = null;
    let frame = 0;
    let press: { x: number; y: number; node: GraphNode | null; moved: boolean } | null = null;
    const fingers = new Map<number, { x: number; y: number }>();

    const size = () => ({ width: el.clientWidth, height: el.clientHeight });
    const toScreen = (p: Place) => ({ x: p.x * memory.camera!.k + memory.camera!.x, y: p.y * memory.camera!.k + memory.camera!.y });

    const fit = () => {
      const { width, height } = size();
      const spots = latest.current.graph.nodes.filter((n) => latest.current.shown.has(n.id)).map((n) => places.get(n.id)!);
      if (!spots.length || !width) return;
      const xs = spots.map((p) => p.x);
      const ys = spots.map((p) => p.y);
      let [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const middle = latest.current.centre && places.get(latest.current.centre);
      if (middle) {
        const [across, down] = [Math.max(right - middle.x, middle.x - left), Math.max(bottom - middle.y, middle.y - top)];
        [left, right, top, bottom] = [middle.x - across, middle.x + across, middle.y - down, middle.y + down];
      }
      // Room for names at the sides.
      const k = Math.min(1.6, Math.max(MIN, Math.min((width - (onPhone ? 90 : latest.current.name === 'papers' ? 220 : 150)) / (right - left || 1), (height - 80) / (bottom - top || 1))));
      memory.camera = { k, x: width / 2 - ((left + right) / 2) * k, y: height / 2 - ((top + bottom) / 2) * k };
    };

    const draw = () => {
      const { width, height } = size();
      const { graph, shown, found, picked: tapped, centre } = latest.current;
      if (!width || !memory.camera) return;
      const ratio = window.devicePixelRatio || 1;
      if (el.width !== Math.round(width * ratio) || el.height !== Math.round(height * ratio)) {
        el.width = Math.round(width * ratio);
        el.height = Math.round(height * ratio);
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const style = getComputedStyle(el);
      const colour = (name: string) => style.getPropertyValue(name).trim();
      const paint: Record<PaperStatus | 'none', string> = {
        planned: colour('--status-planned-border'),
        reading: colour('--status-reading-border'),
        read: colour('--status-read-border'),
        none: colour('--border-strong'),
      };
      const surface = colour('--bg-surface');
      // The look without hues for kinds: here too the shapes alone say it.
      const plain = document.documentElement.dataset['look'] === 'plain';

      // What the pointer, the search or "Show in graph" picks out; the rest steps back.
      const around = (id: string) => new Set([id, ...(near.get(id) ?? [])]);
      const visible = (id: string | null) => (id && shown.has(id) ? id : null);
      const main = visible(hover) ?? (tapped === centre ? null : tapped) ?? (found ? null : visible(focused));
      const lit = main ? around(main) : found;

      const faintDots = new Set(lit ? [] : graph.nodes.filter((n) => n.faint).map((n) => n.id));
      for (const similar of [false, true]) {
        ctx.strokeStyle = colour(similar ? '--accent' : '--border-default');
        ctx.lineWidth = similar ? 2 : 1;
        for (const [faint, loose] of [[true, false], [true, true], [false, false], [false, true]] as const) {
          ctx.globalAlpha = faint ? (lit ? 0.2 : 0.45) : 1;
          ctx.setLineDash(loose ? [4, 3] : []);
          ctx.beginPath();
          for (const link of graph.links) {
            if (link.similar !== similar || !!link.loose !== loose || !shown.has(link.source) || !shown.has(link.target)) continue;
            const on = !lit ? !faintDots.has(link.source) && !faintDots.has(link.target) : (main ? link.source === main || link.target === main : lit.has(link.source) && lit.has(link.target));
            if (on === faint) continue;
            const a = toScreen(places.get(link.source)!);
            const b = toScreen(places.get(link.target)!);
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
          }
          ctx.stroke();
        }
      }

      ctx.setLineDash([]);

      let others = 0;
      for (const n of graph.nodes) if (!isNamed(n) && shown.has(n.id)) others++;
      const names = memory.camera.k >= NAMES_AT || others <= FEW;
      const isWorkGraph = latest.current.name !== 'papers';
      const labels: { id: string; text: string; x: number; y: number; strong: boolean; alpha: number; rank: number; links: number; r: number; work: boolean }[] = [];
      const obstacles: { id: string; left: number; right: number; top: number; bottom: number }[] = [];
      for (const node of graph.nodes) {
        if (!shown.has(node.id)) continue;
        const { x, y } = toScreen(places.get(node.id)!);
        if (x < -200 || x > width + 200 || y < -40 || y > height + 40) continue;
        const on = !lit || lit.has(node.id);
        const links = near.get(node.id)?.size ?? 0;
        const r = radius(node, links, memory.camera.k);
        if (isWorkGraph && (node.kind === 'work' || others <= FEW)) obstacles.push({ id: node.id, left: x - r - 3, right: x + r + 3, top: y - r - 3, bottom: y + r + 3 });
        const alpha = !on ? 0.2 : node.faint && !lit ? 0.55 : 1;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = 1.5;
        if (node.kind !== 'tag' && !node.paper) {
          // The work's graph: a shape for each kind, filled if it is still to be done.
          const hue = colour(plain ? '--text-secondary' : `--kind-${HUES[node.kind]}`);
          ctx.save();
          ctx.translate(x, y);
          ctx.scale(r, r);
          ctx.lineWidth = 1.5 / r;
          ctx.strokeStyle = hue;
          ctx.fillStyle = surface;
          ctx.fill(shapeOf(node.kind));
          if (node.kind === 'work' && !node.faint) {
            ctx.fillStyle = hue;
            ctx.fill(shapeOf(node.kind));
          }
          ctx.stroke(shapeOf(node.kind));
          ctx.restore();
        } else if (!node.paper) {
          // Tags are squares, papers round.
          ctx.fillStyle = surface;
          ctx.strokeStyle = colour('--text-secondary');
          ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
          ctx.strokeRect(x - r, y - r, 2 * r, 2 * r);
        } else {
          // The same shapes as the status marks: dashed, half, full. No status: an empty ring.
          const status = node.paper.status;
          const tone = paint[status ?? 'none'];
          ctx.strokeStyle = tone;
          ctx.fillStyle = status === 'read' ? tone : surface;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, 2 * Math.PI);
          ctx.fill();
          ctx.setLineDash(status === 'planned' ? [3, 2] : []);
          ctx.stroke();
          ctx.setLineDash([]);
          if (status === 'reading') {
            ctx.fillStyle = tone;
            ctx.beginPath();
            ctx.arc(x, y, r, Math.PI / 2, -Math.PI / 2);
            ctx.fill();
          }
        }
        if (node.id === (tapped ?? visible(focused))) {
          ctx.strokeStyle = colour('--focus-ring');
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(x, y, r + 4, 0, 2 * Math.PI);
          ctx.stroke();
        }
        const picked = node.id === main || (!!lit && on && (!!main || lit.size <= FEW));
        const strong = isNamed(node);
        if (strong || names || picked) {
          const rank = node.id === main || node.id === centre ? 0 : picked ? 1 : strong ? 2 : 3;
          labels.push({ id: node.id, text: short(node.label, strong || node.paper ? 32 : 24), x, y: y + r + TEXT + (node.kind === 'work' && node.id === (tapped ?? visible(focused)) ? 4 : 0), strong, alpha, rank, links, r, work: node.kind === 'work' });
        }
      }

      // Names last, over every line, with a rim of the background so they stay readable.
      ctx.textAlign = 'center';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = surface;
      const family = colour('--font-sans');
      // The one picked always; another name only where it covers none: neighbours, then tags and work items, the most used first.
      const font = (strong: boolean) => `${strong ? 600 : 400} ${TEXT}px ${family}`;
      const boxes = labels.map((label) => {
        ctx.font = font(label.strong);
        const at = (x: number, y: number, text: string) => {
          const half = ctx.measureText(text).width / 2;
          const mid = x + Math.sign(x - label.x) * half;
          return { text, x: mid, y, left: mid - half, right: mid + half };
        };
        /** Under the dot, over it, or beside it. */
        const around = (text: string) => {
          const { x, y, r } = label;
          const middle = y - r - TEXT / 1.6;
          return [at(x, y, text), at(x, y - 2 * r - TEXT - 5, text), at(x + r + 4, middle, text), at(x - r - 4, middle, text)];
        };
        const all = label.work
          ? [...around(label.text), ...around(short(label.text, 16)), ...around(short(label.text, 10))]
          : isWorkGraph
            ? around(label.text)
            : [at(label.x, label.y, label.text)];
        // Not where the edge of the window cuts it, if there is another place.
        const whole = all.filter(({ left, right }) => left > 2 && right < width - 2);
        const [first, ...others] = whole.length ? whole : all;
        return { ...label, ...first!, or: others, must: label.work };
      });
      for (const label of fitting(boxes, TEXT + 2, obstacles)) {
        ctx.font = font(label.strong);
        ctx.globalAlpha = label.alpha;
        ctx.fillStyle = colour(label.strong ? '--text-primary' : '--text-secondary');
        ctx.strokeText(label.text, label.x, label.y);
        ctx.fillText(label.text, label.x, label.y);
      }
      ctx.globalAlpha = 1;
    };
    const redraw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    };

    /** Zoom about a point of the canvas. */
    const zoom = (by: number, at = { x: size().width / 2, y: size().height / 2 }) => {
      if (!memory.camera) return;
      const k = Math.min(MAX, Math.max(MIN, memory.camera.k * by));
      const f = k / memory.camera.k;
      memory.camera = { k, x: at.x - (at.x - memory.camera.x) * f, y: at.y - (at.y - memory.camera.y) * f };
      redraw();
    };

    const sync = (focus: string | null) => {
      const now = latest.current.graph;
      if (linked !== now) {
        linked = now;
        near = neighbours(now.links);
        layout(now.nodes, now.links, places, onPhone && size().height > size().width);
      }
      focused = focus;
      if (hover && !latest.current.shown.has(hover)) hover = null;
      const { width, height } = size();
      if (!width) return;
      // The window changed size: what was in the middle stays there.
      if (memory.camera) memory.camera = { ...memory.camera, x: memory.camera.x + (width - memory.seen.width) / 2, y: memory.camera.y + (height - memory.seen.height) / 2 };
      else fit();
      memory.seen = { width, height };
      const spot = focus && places.get(focus);
      if (spot && centred !== focus && memory.camera) {
        centred = focus;
        const k = Math.max(memory.camera.k, NAMES_AT);
        memory.camera = { k, x: width / 2 - spot.x * k, y: height / 2 - spot.y * k };
      }
      redraw();
    };

    const uncover = () => {
      const spot = latest.current.picked && places.get(latest.current.picked);
      const names = el.closest('.graph-main')?.querySelector('.graph-picked');
      if (spot && names && memory.camera) {
        const [panel, stage] = [names.getBoundingClientRect(), el.getBoundingClientRect()];
        // Beside the graph it covers nothing.
        const over = panel.left < stage.right ? toScreen(spot).y + 40 - (panel.top - stage.top) : 0;
        if (over > 0) memory.camera = { ...memory.camera, y: memory.camera.y - over };
      }
      redraw();
    };

    const point = (event: MouseEvent) => {
      const box = el.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const under = ({ x, y }: { x: number; y: number }, reach = 5): GraphNode | null => {
      let best: GraphNode | null = null;
      let closest = Infinity;
      for (const node of latest.current.graph.nodes) {
        if (!latest.current.shown.has(node.id) || !memory.camera) continue;
        const spot = toScreen(places.get(node.id)!);
        const distance = Math.hypot(spot.x - x, spot.y - y);
        if (distance < closest && distance <= radius(node, near.get(node.id)?.size ?? 0, memory.camera.k) + reach) {
          best = node;
          closest = distance;
        }
      }
      return best;
    };

    const down = (event: PointerEvent) => {
      if (event.button !== 0) return;
      el.setPointerCapture(event.pointerId);
      const at = point(event);
      if (event.pointerType === 'mouse') press = { ...at, node: under(at), moved: false };
      else {
        fingers.set(event.pointerId, at);
        // A second finger: neither of them is a tap any more.
        press = { ...at, node: under(at, 18), moved: fingers.size > 1 };
      }
    };
    /** One finger moves the graph, two also zoom it. */
    const drag = (event: PointerEvent) => {
      const from = fingers.get(event.pointerId);
      if (!from || !press || !memory.camera) return;
      const at = point(event);
      if (!press.moved && Math.hypot(at.x - press.x, at.y - press.y) < 10) return;
      press.moved = true;
      const other = [...fingers].find(([id]) => id !== event.pointerId)?.[1];
      fingers.set(event.pointerId, at);
      // Of two fingers each moves the middle by half.
      const part = other ? 2 : 1;
      memory.camera = { ...memory.camera, x: memory.camera.x + (at.x - from.x) / part, y: memory.camera.y + (at.y - from.y) / part };
      if (other) {
        const apart = (p: typeof at) => Math.max(20, Math.hypot(p.x - other.x, p.y - other.y));
        zoom(apart(at) / apart(from), { x: (at.x + other.x) / 2, y: (at.y + other.y) / 2 });
      }
      redraw();
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return drag(event);
      const at = point(event);
      if (!press) {
        const node = under(at);
        el.style.cursor = node ? 'pointer' : 'grab';
        el.title = node?.label ?? '';
        if (hover !== (node?.id ?? null)) {
          hover = node?.id ?? null;
          redraw();
        }
        return;
      }
      if (!press.moved && Math.hypot(at.x - press.x, at.y - press.y) < 4) return;
      press.moved = true;
      el.style.cursor = 'grabbing';
      if (!memory.camera) return;
      if (press.node) {
        places.set(press.node.id, { x: (at.x - memory.camera.x) / memory.camera.k, y: (at.y - memory.camera.y) / memory.camera.k });
      } else {
        memory.camera = { ...memory.camera, x: memory.camera.x + at.x - press.x, y: memory.camera.y + at.y - press.y };
        press.x = at.x;
        press.y = at.y;
      }
      redraw();
    };
    const up = (event: PointerEvent) => {
      const finger = fingers.delete(event.pointerId);
      if (fingers.size) return;
      const was = press;
      press = null;
      el.style.cursor = 'grab';
      if (!was || was.moved) return;
      if (was.node && (finger || latest.current.pickFirst) && was.node.id !== (latest.current.picked ?? focused)) latest.current.onPick(was.node);
      else if (was.node) latest.current.onOpen(was.node);
      else latest.current.onAway();
    };
    const leave = () => {
      if (press || hover === null) return;
      hover = null;
      redraw();
    };
    const cancel = (event: PointerEvent) => {
      fingers.delete(event.pointerId);
      press = null;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      zoom(Math.exp(-event.deltaY * (event.deltaMode ? 0.05 : 0.0015)), point(event));
    };

    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('wheel', wheel, { passive: false });
    const resized = new ResizeObserver(() => sync(focused));
    resized.observe(el);
    // The colours are read while drawing: draw again when the theme changes.
    const themed = new MutationObserver(redraw);
    themed.observe(document.documentElement, { attributeFilter: ['data-theme', 'data-look'] });
    const dark = matchMedia('(prefers-color-scheme: dark)');
    dark.addEventListener('change', redraw);

    actions.current = {
      redraw,
      sync,
      uncover,
      zoom,
      fit: () => {
        fit();
        redraw();
      },
    };
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('wheel', wheel);
      resized.disconnect();
      themed.disconnect();
      dark.removeEventListener('change', redraw);
    };
  }, [name]);

  useEffect(() => {
    actions.current!.sync(focus);
  }, [graph, focus]);

  useEffect(() => {
    actions.current!.redraw();
  }, [shown, found]);

  useEffect(() => {
    actions.current!.uncover();
  }, [picked]);

  return (
    <div className="graph-stage">
      <canvas
        ref={canvas}
        className="graph-canvas"
        role="img"
        aria-label={label}
      />
      <div className="graph-zoom">
        <Button small aria-label="Zoom in" onClick={() => actions.current?.zoom(1.4)}>
          +
        </Button>
        <Button small aria-label="Zoom out" onClick={() => actions.current?.zoom(1 / 1.4)}>
          −
        </Button>
        <Button small onClick={() => actions.current?.fit()}>
          Fit
        </Button>
      </div>
    </div>
  );
}
