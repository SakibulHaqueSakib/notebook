/** Ctrl+F: one find bar for files, PDFs and notes, and which of them it opens in. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { findAll, type Found } from '../../core/find';
import { Button } from './bits';
import { MAC, MOD } from './data';
import { onPhone } from './phone';

/** What the text that is looked in can do. */
interface Surface {
  step: (by: 1 | -1) => void;
  /** Give the keyboard back to the text. */
  home: () => void;
}

export interface Find {
  open: boolean;
  words: string;
  capitals: boolean;
  /** To put in the place of the words. */
  instead: string;
  /** Goes up when the view should go to the words: they were typed, or picked in the text. */
  seek: number;
  /** Where the words were picked. */
  start: Range | null;
}
export type Finder = Find & ReturnType<typeof makeFinder>['finder'];

/** What the bar says: how many there are, and which one is marked (-1: none). `null`: still looking. */
export interface Matches {
  count: number | null;
  at: number;
}
export const NONE: Matches = { count: 0, at: -1 };

interface Place extends Pick<Surface, 'step'> {
  root: () => HTMLElement | null;
  now: () => Find | undefined;
  inBar: () => boolean;
  show: () => void;
  close: (focus?: boolean) => void;
}
/** What is on the screen to find in. */
const places = new Set<Place>();
let last: Place | undefined;

const inside = (place: Place, node: Node | null) => !!place.root()?.contains(node);
const size = (place: Place) => (place.root()?.clientWidth ?? 0) * (place.root()?.clientHeight ?? 0);
/** The one that fills the screen or has the focus, else the one last used, else the largest. */
function here(): Place | undefined {
  const seen = [...places].filter((place) => place.root()?.getClientRects().length);
  return seen.find((place) => place.root()?.matches('.pdf-view--full')) ?? seen.find((place) => inside(place, document.activeElement)) ?? seen.find((place) => place === last) ?? seen.sort((a, b) => size(b) - size(a))[0];
}

/** The keys, once for each window. `search` opens the app's own search, for where there is nothing to find in. */
export function useFindKeys(search?: (words: string) => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const asked = mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f';
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
      if (!asked && !(plain && (event.key === 'F3' || event.key === 'Escape'))) return;
      if (event.isComposing || document.querySelector('dialog[open], :popover-open')) return;
      const place = here();
      const open = !!place?.now()?.open;
      if (event.key === 'Escape') {
        if (!place || !open || !(inside(place, document.activeElement) || document.activeElement === document.body)) return;
        place.close();
      } else if (asked) {
        if (!place && !search) return;
        // Held down is not pressed again.
        if (!event.repeat) {
          if (!place) search?.('');
          else if (search && open && place.inBar()) search(place.now()?.words ?? '');
          else place.show();
        }
      } else if (!place) return;
      else if (open) place.step(event.shiftKey ? -1 : 1);
      else place.show();
      event.preventDefault();
      event.stopPropagation();
    };
    const use = (event: Event) => {
      last = [...places].find((place) => inside(place, event.target as Node | null)) ?? last;
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('focusin', use, true);
    window.addEventListener('pointerdown', use, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('focusin', use, true);
      window.removeEventListener('pointerdown', use, true);
    };
  }, [search]);
}

/** Words selected in the text, on one line. In a PDF (`lines`) also over the end of a line. */
function selected(root: HTMLElement | null, lines: boolean): { words: string; start: Range } | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const start = selection.getRangeAt(0).cloneRange();
  if (!root?.contains(start.commonAncestorContainer)) return null;
  const words = (lines ? selection.toString().replace(/\s+/g, ' ') : selection.toString()).trim();
  return words && words.length <= 200 && !/[\r\n]/.test(words) ? { words, start } : null;
}

/** What stays the same while a text is looked through. */
function makeFinder(setFind: (change: (old: Find) => Find) => void, lines: boolean) {
  let root = (): HTMLElement | null => null;
  let now: Find | undefined;
  let bar: HTMLDivElement | null = null;
  let surface: Surface | undefined;
  let wanted = false;
  const inBar = () => !!bar?.contains(document.activeElement);
  const finder = {
    set: (part: Partial<Pick<Find, 'words' | 'capitals' | 'instead'>>) => setFind((old) => ({ ...old, ...part, start: null, seek: old.seek + ('instead' in part ? 0 : 1) })),
    show: () => {
      // Moving from a file to a note must not pull the focus back to the file.
      for (const other of places) if (other !== place && other.now()?.open) other.close(false);
      const picked = inBar() ? null : selected(root(), lines);
      wanted = true;
      setFind((old) => (picked ? { ...old, ...picked, open: true, seek: old.seek + 1 } : { ...old, open: true, start: null }));
    },
    close: (focus = true) => {
      setFind((old) => ({ ...old, open: false }));
      if (focus) surface?.home();
    },
    step: (by: 1 | -1) => surface?.step(by),
    /** Put the cursor in the bar, if that was asked for and it is on screen. */
    focus: () => {
      const input = bar?.querySelector('input');
      if (!wanted || !input?.isConnected) return;
      wanted = false;
      input.focus();
      input.select();
    },
    attach: (element: HTMLDivElement | null) => { bar = element; },
    connect: (next: Surface) => { surface = next; },
  };
  const place: Place = { ...finder, inBar, root: () => root(), now: () => now };
  return {
    finder,
    keep: (find: Find) => { now = find; },
    /** On the screen, until the answer is called. */
    enter: (holder: () => HTMLElement | null) => {
      root = holder;
      places.add(place);
      return () => void places.delete(place);
    },
  };
}

/** `root` holds the text and the bar. Not `on`: there is nothing to find in now. */
export function useFind(root: RefObject<HTMLElement | null>, { on = true, lines = false } = {}): Finder {
  const [find, setFind] = useState<Find>({ open: false, words: '', capitals: false, instead: '', seek: 0, start: null });
  const [still] = useState(() => makeFinder(setFind, lines));
  useEffect(() => still.keep(find));
  useEffect(() => (on ? still.enter(() => root.current) : undefined), [on, root, still]);
  return useMemo(() => ({ ...find, ...still.finder }), [find, still]);
}

export function FindButton({ find }: { find: Finder }) {
  return <Button small variant="ghost" className="find-button" icon="search" aria-label="Find" title={onPhone ? 'Find' : `Find (${MOD}F)`} aria-expanded={find.open} onClick={() => (find.open ? find.close() : find.show())} />;
}

export function FindBar({ find, matches: { count, at }, replace, more, children }: {
  find: Finder;
  matches: Matches;
  /** In a text that can be changed. */
  replace?: { one: () => void; all: () => void };
  /** Further buttons, before Close. */
  more?: ReactNode;
  children?: ReactNode;
}) {
  const { attach } = find;
  useEffect(() => find.focus());
  const none = !count;
  const said = !find.words ? '' : count === null ? 'Searching…' : !count ? 'Not found' : at < 0 ? `${count.toLocaleString('en')} found` : `${(at + 1).toLocaleString('en')} of ${count.toLocaleString('en')}`;
  return (
    <div className="find-bar" ref={attach} role="search" aria-label="Find in this text">
      <div className="find-row">
        <input className="input" aria-label="Find" placeholder="Find" spellCheck={false} autoComplete="off" value={find.words}
          onChange={(event) => find.set({ words: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            find.step(event.shiftKey ? -1 : 1);
          }} />
        <button type="button" className="btn btn-sm find-capitals" aria-pressed={find.capitals} aria-label="Match capitals" title="Match capitals" onClick={() => find.set({ capitals: !find.capitals })}>
          Aa
        </button>
        <Button small variant="ghost" aria-label="Previous match" title={onPhone ? undefined : 'Previous (Shift+Enter)'} disabled={none} onClick={() => find.step(-1)}>↑</Button>
        <Button small variant="ghost" aria-label="Next match" title={onPhone ? undefined : 'Next (Enter)'} disabled={none} onClick={() => find.step(1)}>↓</Button>
        <span className="find-count num" role="status">{said}</span>
        <span className="find-more">
          {more}
          <Button small variant="ghost" aria-label="Close find" title={onPhone ? undefined : 'Close (Esc)'} onClick={() => find.close()}>×</Button>
        </span>
      </div>
      {replace && (
        <div className="find-row">
          <input className="input" aria-label="Replace with" placeholder="Replace with" spellCheck={false} autoComplete="off" value={find.instead}
            onChange={(event) => find.set({ instead: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              replace.one();
            }} />
          <Button small disabled={none} onClick={replace.one}>Replace</Button>
          <Button small disabled={none} onClick={replace.all}>Replace all</Button>
        </div>
      )}
      {children}
    </div>
  );
}

// ---------- Marks in text that is only shown ----------

/** The words someone can see: not line numbers, nor the copy of a formula for screen readers. */
export function textNodes(root: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
    node instanceof Text ? NodeFilter.FILTER_ACCEPT
      : node instanceof Element && node.matches('.line-number, .katex-mathml') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

/** Places counted in the nodes one after another, with `gap` letters between two. */
export function rangesIn(nodes: Text[], found: Found[], gap = 0): StaticRange[] {
  let n = 0;
  let start = 0;
  const go = (at: number, end: 0 | 1) => {
    while (n < nodes.length - 1 && at >= start + nodes[n]!.length + end) start += nodes[n++]!.length + gap;
    return [nodes[n]!, Math.min(at - start, nodes[n]!.length)] as const;
  };
  return nodes.length ? found.map(({ from, to }) => {
    const [startContainer, startOffset] = go(from, 0);
    const [endContainer, endOffset] = go(to, 1);
    return new StaticRange({ startContainer, startOffset, endContainer, endOffset });
  }) : [];
}

/** Colour them (style.css): every match, or the one that is shown now. */
export function markFound(name: 'find' | 'find-now', ranges: StaticRange[]): () => void {
  const mark = CSS.highlights.get(name) ?? new Highlight();
  if (name === 'find-now') mark.priority = 1;
  CSS.highlights.set(name, mark);
  for (const range of ranges) mark.add(range);
  return () => { for (const range of ranges) mark.delete(range); };
}

/** Scroll there if it is not in sight, or lies under the bar. */
export function reveal({ startContainer, startOffset, endContainer, endOffset }: StaticRange) {
  if (!startContainer.isConnected) return;
  const range = new Range();
  range.setStart(startContainer, startOffset);
  range.setEnd(endContainer, endOffset);
  let box = startContainer.parentElement;
  while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
  if (!box) return;
  const at = range.getBoundingClientRect();
  const view = box.getBoundingClientRect();
  const top = Math.max(view.top, box.querySelector('.find-bar')?.getBoundingClientRect().bottom ?? 0);
  if (at.top < top + 8 || at.bottom > view.top + box.clientHeight - 8) box.scrollTop += at.top - top - (view.bottom - top) / 3;
  if (at.left < view.left || at.right > view.left + box.clientWidth) box.scrollLeft += at.left - view.left - box.clientWidth / 3;
}

/**
 * Find in what is shown in `root`. `text` is what it shows: another one is looked through again,
 * `null` when there is none. `gap`: the nodes are lines of their own. `from`: where to start when
 * nothing was picked.
 */
export function useFindShown(find: Finder, root: RefObject<HTMLElement | null>, text: string | null, { gap = '', from }: { gap?: string; from?: () => Node | null | undefined } = {}): Matches {
  const [found, setFound] = useState<{ ranges: StaticRange[]; at: number }>({ ranges: [], at: -1 });
  const sought = useRef(find.seek);
  const begin = useRef(from);
  useEffect(() => { begin.current = from; });
  const { open, words, capitals, seek, start, connect } = find;
  const shown = useRef<StaticRange>(null);

  /** The first one from there on. */
  const first = useCallback((ranges: StaticRange[], picked: AbstractRange | null) => {
    const start = new Range();
    const node = begin.current?.();
    if (picked?.startContainer.isConnected) start.setStart(picked.startContainer, picked.startOffset);
    else if (node) start.setStart(node, 0);
    else return 0;
    const probe = new Range();
    const at = ranges.findIndex(({ startContainer, startOffset }) => {
      probe.setStart(startContainer, startOffset);
      return probe.compareBoundaryPoints(Range.START_TO_START, start) >= 0;
    });
    return Math.max(0, at);
  }, []);

  useEffect(() => {
    const asked = sought.current !== seek;
    sought.current = seek;
    if (!open) shown.current = null;
    // The matches are places in what was drawn, so they are known only now.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!open || text === null || !root.current) return setFound((old) => (old.ranges.length ? { ranges: [], at: -1 } : old));
    const nodes = textNodes(root.current);
    const ranges = rangesIn(nodes, findAll(nodes.map((node) => node.data).join(gap), words, capitals), gap.length);
    const at = asked && ranges.length ? first(ranges, start ?? shown.current) : -1;
    setFound({ ranges, at });
    if (at >= 0) reveal(ranges[at]!);
    return markFound('find', ranges);
  }, [open, words, capitals, seek, start, text, root, gap, first]);

  const now = found.ranges[found.at];
  useEffect(() => {
    if (!now) return;
    shown.current = now;
    return markFound('find-now', [now]);
  }, [now]);

  const reading = text !== null;
  // While it is being changed, the editor has the keys.
  useEffect(() => (reading ? connect({
    step: (by) => {
      const { ranges } = found;
      if (!ranges.length) return;
      const next = found.at >= 0 ? found.at + by : first(ranges, null) + Math.min(by, 0);
      const at = (next + ranges.length) % ranges.length;
      setFound({ ranges, at });
      reveal(ranges[at]!);
    },
    home: () => root.current?.focus({ preventScroll: true }),
  }) : undefined), [reading, connect, found, first, root]);

  return { count: found.ranges.length, at: found.at };
}
