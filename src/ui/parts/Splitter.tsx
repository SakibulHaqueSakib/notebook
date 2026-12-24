/** One resizable border between two panes: pointer capture, keyboard, double-click reset, desktop only. */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { onPhone } from './phone';

const PREFIX = 'notebook:pane:';
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

interface Stored {
  value: number | null;
  folded: boolean;
}

function readStored(key: string): Stored {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return { value: null, folded: false };
    if (raw === 'folded') return { value: null, folded: true };
    if (raw.startsWith('folded:')) {
      const n = Number(raw.slice(7));
      return { value: Number.isFinite(n) && n > 0 ? n : null, folded: true };
    }
    const n = Number(raw);
    return { value: Number.isFinite(n) && n > 0 ? n : null, folded: false };
  } catch {
    return { value: null, folded: false };
  }
}

function writeStored(key: string, next: Stored): void {
  try {
    if (!next.folded && next.value === null) localStorage.removeItem(PREFIX + key);
    else if (next.folded) localStorage.setItem(PREFIX + key, next.value === null ? 'folded' : `folded:${next.value}`);
    else localStorage.setItem(PREFIX + key, String(next.value));
  } catch {
    // Ignore storage quota or disabled storage.
  }
}

export interface PaneOptions {
  /** 'px' for fixed-width sidebars/heights, 'ratio' (0..1) for proportional splits. */
  mode: 'px' | 'ratio';
  /** Standard size (px or 0..1 ratio) when nothing is saved. */
  defaultSize: number;
  /** Minimum size in px of the first pane. */
  min: number;
  /** Maximum size in px for 'px' mode. */
  max?: number;
  /** Minimum size in px of the second pane (0 if the pane does not share a fixed container). */
  otherMin?: number;
  /** Optional fold-to-icons threshold for the left bar. */
  fold?: { width: number; below: number };
}

export interface PaneState {
  id: string;
  options: PaneOptions;
  /** Saved value, or null when using the standard size. */
  value: number | null;
  folded: boolean;
  /** Current effective value (px or ratio) for ARIA. */
  current: number;
  /** CSS value for the custom property, or undefined when standard (unless folded). */
  cssValue: string | undefined;
  set: (value: number | null, folded?: boolean) => void;
  toggleFold: () => void;
  reset: () => void;
  /** Helper to build an inline CSS custom property object (empty on phone). */
  varStyle: (name: string) => CSSProperties | undefined;
}

export function usePane(id: string, options: PaneOptions): PaneState {
  const [stored, setStored] = useState<Stored>(() => (onPhone ? { value: null, folded: false } : readStored(id)));
  const set = useCallback(
    (value: number | null, folded = false) => {
      if (onPhone) return;
      const clean = value === null ? null : options.mode === 'ratio' ? Number(value.toFixed(4)) : Math.round(value);
      const next: Stored = { value: clean, folded };
      setStored(next);
      writeStored(id, next);
    },
    [id, options.mode],
  );
  const toggleFold = useCallback(() => {
    if (onPhone || !options.fold) return;
    setStored((prev) => {
      const next: Stored = { value: prev.value, folded: !prev.folded };
      writeStored(id, next);
      return next;
    });
  }, [id, options.fold]);
  const reset = useCallback(() => set(null, false), [set]);

  const folded = !onPhone && !!options.fold && stored.folded;
  const value = onPhone ? null : stored.value;
  const current = folded && options.fold ? options.fold.width : (value ?? options.defaultSize);
  const cssValue = onPhone
    ? undefined
    : folded && options.fold
      ? `${options.fold.width}px`
      : value === null
        ? undefined
        : options.mode === 'ratio'
          ? `${(value * 100).toFixed(2)}%`
          : `${value}px`;
  const varStyle = (name: string): CSSProperties | undefined => (cssValue ? { [name]: cssValue } : undefined);

  return { id, options, value, folded, current, cssValue, set, toggleFold, reset, varStyle };
}

interface SplitterProps {
  pane: PaneState;
  /** 'vertical' separates left | right; 'horizontal' separates top / bottom. */
  orientation: 'vertical' | 'horizontal';
  label: string;
  className?: string;
}

interface Drag {
  pointerId: number;
  startPos: number;
  startSize: number;
  containerSize: number;
  moved: boolean;
}

export function Splitter({ pane, orientation, label, className }: SplitterProps) {
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);
  const vertical = orientation === 'vertical';
  const { mode, min, max = 900, otherMin = 0, fold } = pane.options;

  const stopDrag = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    delete document.documentElement.dataset['resizing'];
  }, []);

  useEffect(() => stopDrag, [stopDrag]);

  if (onPhone) return null;

  const measure = (el: HTMLElement) => {
    const prev = el.previousElementSibling as HTMLElement | null;
    const parent = el.parentElement;
    const prevRect = prev?.getBoundingClientRect();
    const parentRect = parent?.getBoundingClientRect();
    const size = prevRect ? (vertical ? prevRect.width : prevRect.height) : pane.current;
    const total = parentRect ? (vertical ? parentRect.width : parentRect.height) : 0;
    return { size, total };
  };

  const applyPx = (px: number, total: number) => {
    if (fold && px < fold.below) {
      // Keep the user's previous unfolded width so unfolding restores it.
      pane.set(pane.value, true);
      return;
    }
    if (mode === 'px') {
      const cap = otherMin > 0 && total > 0 ? Math.min(max, total - otherMin - 1) : max;
      pane.set(clamp(px, min, cap), false);
    } else if (total > 0) {
      const clamped = clamp(px, min, total - otherMin - 1);
      pane.set(clamp(clamped / total, 0.05, 0.95), false);
    }
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const el = event.currentTarget;
    const { size, total } = measure(el);
    drag.current = {
      pointerId: event.pointerId,
      startPos: vertical ? event.clientX : event.clientY,
      startSize: size,
      containerSize: total,
      moved: false,
    };
    setDragging(true);
    document.documentElement.dataset['resizing'] = vertical ? 'col' : 'row';
    try {
      el.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may not have an active pointer.
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const delta = (vertical ? event.clientX : event.clientY) - active.startPos;
    if (!active.moved && Math.abs(delta) < 2) return;
    active.moved = true;
    applyPx(active.startSize + delta, active.containerSize);
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return;
    stopDrag();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const dec = vertical ? 'ArrowLeft' : 'ArrowUp';
    const inc = vertical ? 'ArrowRight' : 'ArrowDown';
    if (![dec, inc, 'Home', 'End', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    const { size, total } = measure(event.currentTarget);
    const step = event.shiftKey ? 48 : 20;

    if (event.key === 'Enter') {
      if (fold) pane.toggleFold();
      else pane.reset();
      return;
    }
    if (event.key === 'Home') {
      if (fold) pane.set(pane.value, true);
      else applyPx(min, total);
      return;
    }
    if (event.key === 'End') {
      const cap = mode === 'px' ? (otherMin > 0 && total > 0 ? Math.min(max, total - otherMin - 1) : max) : total - otherMin - 1;
      applyPx(cap, total);
      return;
    }
    if (event.key === dec) {
      if (fold && !pane.folded && size <= min) pane.set(pane.value, true);
      else if (!pane.folded) applyPx(size - step, total);
      return;
    }
    if (event.key === inc) {
      if (fold && pane.folded) pane.set(pane.value ?? pane.options.defaultSize, false);
      else applyPx(size + step, total);
    }
  };

  const valueMin = mode === 'px' ? (fold ? fold.width : min) : 5;
  const valueMax = mode === 'px' ? max : 95;
  const valueNow = mode === 'px' ? clamp(Math.round(pane.current), valueMin, valueMax) : clamp(Math.round(pane.current * 100), valueMin, valueMax);
  const valueText = pane.folded ? 'Collapsed' : mode === 'px' ? `${valueNow} px` : `${valueNow}%`;

  return (
    // A window splitter is a focusable separator (WAI-ARIA APG Window Splitter pattern).
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role="separator"
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={label}
      aria-valuemin={valueMin}
      aria-valuemax={valueMax}
      aria-valuenow={valueNow}
      aria-valuetext={valueText}
      data-dragging={dragging || undefined}
      className={['splitter', `splitter--${orientation}`, className].filter(Boolean).join(' ')}
      title={`${label} (double-click to reset)`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onLostPointerCapture={stopDrag}
      onDoubleClick={() => pane.reset()}
      onKeyDown={onKeyDown}
    />
  );
}
