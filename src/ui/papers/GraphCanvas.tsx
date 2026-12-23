/**
 * The graph, drawn on a canvas so hundreds of papers stay smooth. Pointer and wheel only:
 * the keyboard and screen reader way is the list beside it (`GraphList`).
 */
import { useEffect, useRef } from 'react';
import { neighbours, type Graph, type GraphNode } from '../../core/graph';
import type { PaperStatus } from '../../shared/types';
import { Button } from '../parts';
import { layout, type Place } from './layout';

/** Kept while the window lives: places by node id, and where the user was looking. */
const places = new Map<string, Place>();
let camera: { x: number; y: number; k: number } | null = null;
/** The canvas size the camera was set for. */
let seen = { width: 0, height: 0 };

const MIN = 0.1;
const MAX = 4;
/** Paper names show from this zoom on, or when this few papers are shown. */
const NAMES_AT = 1.4;
const FEW = 30;

export interface GraphCanvasProps {
  graph: Graph;
  shown: Set<string>;
  /** Found by the search: the others step back. null = no search. */
  found: Set<string> | null;
  /** "Show in graph": the paper to put in the middle. */
  focus: string | null;
  onOpen: (node: GraphNode) => void;
  /** A click beside every dot. */
  onAway: () => void;
}

interface Actions {
  redraw: () => void;
  zoom: (by: number) => void;
  fit: () => void;
  sync: (focus: string | null) => void;
}

const radius = (node: GraphNode, links: number, k: number) =>
  Math.min(12, Math.max(3, (node.paper ? 6 : 4 + Math.sqrt(links)) * Math.sqrt(k)));

const short = (text: string) => (text.length > 32 ? text.slice(0, 31).trimEnd() + '…' : text);

export function GraphCanvas(props: GraphCanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  const actions = useRef<Actions | null>(null);
  const { graph, shown, found, focus } = props;

  useEffect(() => {
    latest.current = props;
  });

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext('2d')!;
    let near = new Map<string, Set<string>>();
    let linked: Graph | null = null;
    let hover: string | null = null;
    let focused: string | null = null;
    let centred: string | null = null;
    let frame = 0;
    let press: { x: number; y: number; node: GraphNode | null; moved: boolean } | null = null;

    const size = () => ({ width: el.clientWidth, height: el.clientHeight });
    const toScreen = (p: Place) => ({ x: p.x * camera!.k + camera!.x, y: p.y * camera!.k + camera!.y });

    const fit = () => {
      const { width, height } = size();
      const spots = latest.current.graph.nodes.filter((n) => latest.current.shown.has(n.id)).map((n) => places.get(n.id)!);
      if (!spots.length || !width) return;
      const xs = spots.map((p) => p.x);
      const ys = spots.map((p) => p.y);
      const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      // Room for names at the sides.
      const k = Math.min(1.6, Math.max(MIN, Math.min((width - 220) / (right - left || 1), (height - 80) / (bottom - top || 1))));
      camera = { k, x: width / 2 - ((left + right) / 2) * k, y: height / 2 - ((top + bottom) / 2) * k };
    };

    const draw = () => {
      const { width, height } = size();
      const { graph, shown, found } = latest.current;
      if (!width || !camera) return;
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

      // What the pointer, the search or "Show in graph" picks out; the rest steps back.
      const around = (id: string) => new Set([id, ...(near.get(id) ?? [])]);
      const lit = hover ? around(hover) : (found ?? (focused ? around(focused) : null));
      const main = hover ?? (found ? null : focused);

      for (const similar of [false, true]) {
        ctx.strokeStyle = colour(similar ? '--accent' : '--border-default');
        ctx.lineWidth = similar ? 2 : 1;
        for (const faint of [true, false]) {
          ctx.globalAlpha = faint ? 0.2 : 1;
          ctx.beginPath();
          for (const link of graph.links) {
            if (link.similar !== similar || !shown.has(link.source) || !shown.has(link.target)) continue;
            const on = !lit || (main ? link.source === main || link.target === main : lit.has(link.source) && lit.has(link.target));
            if (on === faint) continue;
            const a = toScreen(places.get(link.source)!);
            const b = toScreen(places.get(link.target)!);
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
          }
          ctx.stroke();
        }
      }

      let papers = 0;
      for (const n of graph.nodes) if (n.paper && shown.has(n.id)) papers++;
      const names = camera.k >= NAMES_AT || papers <= FEW;
      const labels: { text: string; x: number; y: number; tag: boolean; on: boolean; picked: boolean }[] = [];
      for (const node of graph.nodes) {
        if (!shown.has(node.id)) continue;
        const { x, y } = toScreen(places.get(node.id)!);
        if (x < -200 || x > width + 200 || y < -40 || y > height + 40) continue;
        const on = !lit || lit.has(node.id);
        const r = radius(node, near.get(node.id)?.size ?? 0, camera.k);
        ctx.globalAlpha = on ? 1 : 0.2;
        ctx.lineWidth = 1.5;
        if (!node.paper) {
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
        if (node.id === focused) {
          ctx.strokeStyle = colour('--focus-ring');
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(x, y, r + 4, 0, 2 * Math.PI);
          ctx.stroke();
        }
        const picked = node.id === main || (!!lit && on && (!!main || lit.size <= FEW));
        if (!node.paper || names || picked) labels.push({ text: short(node.label), x, y: y + r + 12, tag: !node.paper, on, picked });
      }

      // Names last, over every line, with a rim of the background so they stay readable.
      ctx.textAlign = 'center';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = surface;
      const family = colour('--font-sans');
      // What is picked out and every tag always; another paper's name only where it covers none.
      const rank = (l: (typeof labels)[number]) => (l.picked ? 0 : l.tag ? 1 : 2);
      const taken: { left: number; right: number; y: number }[] = [];
      for (const label of labels.sort((a, b) => rank(a) - rank(b))) {
        ctx.font = `${label.tag ? 600 : 400} 12px ${family}`;
        const half = ctx.measureText(label.text).width / 2;
        const box = { left: label.x - half, right: label.x + half, y: label.y };
        if (rank(label) === 2 && taken.some((t) => Math.abs(t.y - box.y) < 14 && t.left < box.right && box.left < t.right)) continue;
        taken.push(box);
        ctx.globalAlpha = label.on ? 1 : 0.2;
        ctx.fillStyle = colour(label.tag ? '--text-primary' : '--text-secondary');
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
      if (!camera) return;
      const k = Math.min(MAX, Math.max(MIN, camera.k * by));
      const f = k / camera.k;
      camera = { k, x: at.x - (at.x - camera.x) * f, y: at.y - (at.y - camera.y) * f };
      redraw();
    };

    const sync = (focus: string | null) => {
      const now = latest.current.graph;
      if (linked !== now) {
        linked = now;
        near = neighbours(now.links);
        layout(now.nodes, now.links, places);
      }
      focused = focus;
      const { width, height } = size();
      if (!width) return;
      // The window changed size: what was in the middle stays there.
      if (camera) camera = { ...camera, x: camera.x + (width - seen.width) / 2, y: camera.y + (height - seen.height) / 2 };
      else fit();
      seen = { width, height };
      const spot = focus && places.get(focus);
      if (spot && centred !== focus && camera) {
        centred = focus;
        const k = Math.max(camera.k, NAMES_AT);
        camera = { k, x: width / 2 - spot.x * k, y: height / 2 - spot.y * k };
      }
      redraw();
    };

    const point = (event: MouseEvent) => {
      const box = el.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const under = ({ x, y }: { x: number; y: number }): GraphNode | null => {
      let best: GraphNode | null = null;
      let closest = Infinity;
      for (const node of latest.current.graph.nodes) {
        if (!latest.current.shown.has(node.id) || !camera) continue;
        const spot = toScreen(places.get(node.id)!);
        const distance = Math.hypot(spot.x - x, spot.y - y);
        if (distance < closest && distance <= radius(node, near.get(node.id)?.size ?? 0, camera.k) + 5) {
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
      press = { ...at, node: under(at), moved: false };
    };
    const move = (event: PointerEvent) => {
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
      if (!camera) return;
      if (press.node) {
        places.set(press.node.id, { x: (at.x - camera.x) / camera.k, y: (at.y - camera.y) / camera.k });
      } else {
        camera = { ...camera, x: camera.x + at.x - press.x, y: camera.y + at.y - press.y };
        press.x = at.x;
        press.y = at.y;
      }
      redraw();
    };
    const up = () => {
      const was = press;
      press = null;
      el.style.cursor = 'grab';
      if (!was || was.moved) return;
      if (was.node) latest.current.onOpen(was.node);
      else latest.current.onAway();
    };
    const leave = () => {
      if (press || hover === null) return;
      hover = null;
      redraw();
    };
    const cancel = () => {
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
    themed.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    const dark = matchMedia('(prefers-color-scheme: dark)');
    dark.addEventListener('change', redraw);

    actions.current = {
      redraw,
      sync,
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
  }, []);

  useEffect(() => {
    actions.current!.sync(focus);
  }, [graph, focus]);

  useEffect(() => {
    actions.current!.redraw();
  }, [shown, found]);

  return (
    <div className="graph-stage">
      <canvas
        ref={canvas}
        className="graph-canvas"
        role="img"
        aria-label="Graph of papers and tags. The same links are under As a list."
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
