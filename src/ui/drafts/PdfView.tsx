/** A PDF drawn with pdf.js, page by page as they come into view. No scripts, no links, no network. */
import { getDocument, PDFWorker, TextLayer, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import PdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DraftCapture, DraftSource } from '../../shared/types';
import { PdfComments, type PdfOrigin, type PdfPlace } from './PdfComments';
import { markQuote, rangeForQuote, SelectionBar, selectWithKeys, textOffset, type SelectionActions } from './Selection';
import { spotOn, type PdfSpot } from './latexPlace';
import { usePdfFind, type PdfMatch } from './pdfFind';
import { Button, Empty, ErrorLine, FindBar, FindButton, MAC, markFound, notify, onPhone, rangesIn, reveal, textNodes, useApp, useFind, useMenu } from '../parts';

let worker: PDFWorker | undefined;

interface Place {
  page: number;
  part: number;
}

/** Where each PDF was being read, so it is found again after a rebuild or a look at another file. */
const places = new Map<string, Place>();
const PLACES_KEY = 'notebook:pdf:places';

/** A phone has fine dots and little memory: a page is drawn with at most this many. */
const DOTS = onPhone ? 12e6 : Infinity;

function readPlace(name: string): Place | undefined {
  const local = places.get(name);
  if (local) return local;
  try {
    const raw = JSON.parse(localStorage.getItem(PLACES_KEY) ?? '{}') as Record<string, Place>;
    const saved = raw[name];
    if (saved && Number.isFinite(saved.page) && Number.isFinite(saved.part)) {
      places.set(name, saved);
      return saved;
    }
  } catch {
    // Ignore storage errors.
  }
  return undefined;
}

function savePlace(name: string, place: Place): void {
  places.set(name, place);
  try {
    const raw = JSON.parse(localStorage.getItem(PLACES_KEY) ?? '{}') as Record<string, Place>;
    delete raw[name];
    raw[name] = place;
    const entries = Object.entries(raw).slice(-20);
    localStorage.setItem(PLACES_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage errors.
  }
}

const ZOOM = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3];
type ZoomMode = 'width' | 'page' | number;

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]');
}

export function PdfView({
  data,
  name,
  onNewWindow,
  standalone = false,
  origin,
  show,
  takeComments,
  pageEdit,
  save,
  onEdit,
  onNotes,
  onLatex,
}: SelectionActions & {
  /** Show the LaTeX of a spot. */
  onLatex?: (spot: PdfSpot) => Promise<boolean>;
  data: Uint8Array;
  name: string;
  onNewWindow?: () => void;
  standalone?: boolean;
  origin: PdfOrigin;
  show?: { at: PdfPlace; quote?: string };
  takeComments?: boolean;
  pageEdit?: boolean;
  save?: (entries: DraftCapture[]) => Promise<boolean>;
}) {
  const { shell } = useApp();
  const [doc, setDoc] = useState<{ pdf: PDFDocumentProxy; data: Uint8Array; width: number; height: number }>();
  const [failed, setFailed] = useState(false);
  const [comments, setComments] = useState(!!takeComments);
  const [headings, setHeadings] = useState<{ page: number; y: number; text: string }[]>([]);
  const [zoom, setZoom] = useState<ZoomMode>('width');
  const [boxSize, setBoxSize] = useState({ w: 0, h: 0 });
  /** While two fingers zoom, pages stretch; they are drawn again when the fingers are gone. */
  const [drawn, setDrawn] = useState<number | null>(null);
  /** The spot of a page that the fingers hold, and where they hold it. */
  const held = useRef<{ page: number; x: number; y: number; at: { x: number; y: number } } | null>(null);
  const now = useRef(1);
  const [page, setPage] = useState(1);
  const [full, setFull] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const fullRef = useRef(false);

  const setFullMode = useCallback(
    (next: boolean) => {
      if (onPhone) return;
      fullRef.current = next;
      setFull(next);
      void shell.setFullScreen(next);
    },
    [shell],
  );

  useEffect(() => () => {
    if (fullRef.current) void shell.setFullScreen(false);
  }, [shell]);

  useEffect(() => {
    let alive = true;
    worker ??= PDFWorker.create({ port: new PdfWorker() });
    // A copy: the bytes are handed over to the worker.
    const task = getDocument({ data: data.slice(), worker, useWasm: false, enableXfa: false });
    task.promise
      .then(async (pdf) => {
        const first = (await pdf.getPage(1)).getViewport({ scale: 96 / 72 });
        if (alive) {
          setDoc({ pdf, data, width: first.width, height: first.height });
          setFailed(false);
          setHeadings([]);
          void pdfHeadings(pdf).then(items => { if (alive) setHeadings(items); }).catch(() => undefined);
        }
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      // Later, so the pages on screen are not torn away while the next one loads.
      setTimeout(() => void task.destroy(), 2000);
    };
  }, [data]);

  useEffect(() => {
    const box = scroller.current!;
    const measure = new ResizeObserver(() => setBoxSize({ w: box.clientWidth, h: box.clientHeight }));
    measure.observe(box);
    return () => measure.disconnect();
  }, []);

  const scale = scaleFor(zoom, boxSize, doc);

  const pageBoxes = () => [...(scroller.current?.querySelectorAll<HTMLElement>('[data-page]') ?? [])];

  const onScroll = () => {
    const box = scroller.current!;
    const boxes = pageBoxes();
    let index = 0;
    while (index + 1 < boxes.length && boxes[index + 1]!.offsetTop <= box.scrollTop + 1) index++;
    const top = boxes[index];
    if (!top) return;
    savePlace(name, { page: index, part: (box.scrollTop - top.offsetTop) / top.offsetHeight });
    // The page number is of the page filling the upper third.
    let shown = index;
    while (shown + 1 < boxes.length && boxes[shown + 1]!.offsetTop <= box.scrollTop + box.clientHeight / 3) shown++;
    setPage(shown + 1);
  };

  useEffect(() => {
    now.current = scale;
  }, [scale]);

  useEffect(() => {
    const box = scroller.current!;
    let start: { apart: number; scale: number } | null = null;
    const middle = ({ touches: [a, b] }: TouchEvent) => {
      const { left, top } = box.getBoundingClientRect();
      return { x: (a!.clientX + b!.clientX) / 2 - left, y: (a!.clientY + b!.clientY) / 2 - top };
    };
    const apart = ({ touches: [a, b] }: TouchEvent) => Math.hypot(a!.clientX - b!.clientX, a!.clientY - b!.clientY);
    const down = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      const at = middle(event);
      const [x, y] = [at.x + box.scrollLeft, at.y + box.scrollTop];
      const boxes = [...box.querySelectorAll<HTMLElement>('[data-page]')];
      const page = Math.max(0, boxes.findLastIndex((p) => p.offsetTop <= y));
      const on = boxes[page];
      if (!on) return;
      start = { apart: Math.max(20, apart(event)), scale: now.current };
      held.current = { page, x: (x - on.offsetLeft) / on.offsetWidth, y: (y - on.offsetTop) / on.offsetHeight, at };
      setDrawn(now.current);
    };
    const move = (event: TouchEvent) => {
      if (!start || event.touches.length !== 2) return;
      event.preventDefault();
      held.current!.at = middle(event);
      setZoom(Math.min(5, Math.max(0.2, (start.scale * apart(event)) / start.apart)));
    };
    const up = () => {
      if (!start) return;
      start = null;
      held.current = null;
      setDrawn(null);
    };
    box.addEventListener('touchstart', down, { passive: true });
    box.addEventListener('touchmove', move, { passive: false });
    box.addEventListener('touchend', up);
    box.addEventListener('touchcancel', up);
    return () => {
      box.removeEventListener('touchstart', down);
      box.removeEventListener('touchmove', move);
      box.removeEventListener('touchend', up);
      box.removeEventListener('touchcancel', up);
    };
  }, []);

  // After a new document, another zoom, or entering/leaving full screen, go back to the same place.
  useLayoutEffect(() => {
    const hold = held.current;
    const on = hold && pageBoxes()[hold.page];
    if (on) {
      scroller.current!.scrollLeft = on.offsetLeft + hold.x * on.offsetWidth - hold.at.x;
      scroller.current!.scrollTop = on.offsetTop + hold.y * on.offsetHeight - hold.at.y;
      return;
    }
    const place = readPlace(name);
    const boxes = pageBoxes();
    const index = place ? Math.min(place.page, boxes.length - 1) : -1;
    const target = index >= 0 ? boxes[index] : undefined;
    if (target && place) {
      scroller.current!.scrollTop = target.offsetTop + place.part * target.offsetHeight;
    }
  }, [doc, scale, name, full]);

  const goTo = useCallback(
    (n: number) => {
      const boxes = pageBoxes();
      const clamped = Math.min(Math.max(n, 1), doc?.pdf.numPages ?? Math.max(1, boxes.length));
      const target = boxes[clamped - 1];
      if (!target) return;
      savePlace(name, { page: clamped - 1, part: 0 });
      scroller.current!.scrollTop = target.offsetTop;
      setPage(clamped);
    },
    [doc, name],
  );

  const find = useFind(root, { lines: true });
  const { matches, byPage, now: match } = usePdfFind(find, doc?.pdf, page, (n) => {
    // A page that is drawn scrolls to the words itself.
    if (!scroller.current!.querySelector(`[data-page="${n}"] .textLayer`)) goTo(n);
  }, () => scroller.current!.focus({ preventScroll: true }));

  // The PDF may have changed since the edit was written: its words are now on another page, or gone.
  const [moved, setMoved] = useState<{ from: NonNullable<typeof show>; to: NonNullable<typeof show> }>();
  const target = moved && moved.from === show ? moved.to : show;
  useEffect(() => {
    const quote = show && (show.at.first ?? show.quote);
    if (!doc || !quote) return;
    let alive = true;
    void pageWith(doc.pdf, quote, show.at.page).then((n) => {
      if (!alive) return;
      if (n === undefined) notify('These words have changed since.');
      else if (n !== show.at.page) setMoved({ from: show, to: { ...show, at: { ...show.at, page: n, offset: undefined } } });
    }, () => undefined);
    return () => {
      alive = false;
    };
  }, [doc, show]);

  useLayoutEffect(() => {
    // Updating the page field together with the scroll keeps both at the linked page.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (target) goTo(target.at.page);
  }, [target, goTo]);

  /** The edit box is beside the PDF, so full screen ends first. */
  const takeEdit = useCallback((source: DraftSource) => {
    if (full && !standalone) setFullMode(false);
    onEdit?.(source);
  }, [full, standalone, setFullMode, onEdit]);

  const selectionSource = (range: Range, quote: string): DraftSource | undefined => {
    const element = (node: Node) => node instanceof Element ? node : node.parentElement;
    const layer = element(range.startContainer)?.closest<HTMLElement>('.textLayer');
    const end = element(range.endContainer)?.closest<HTMLElement>('.textLayer');
    const box = layer?.parentElement;
    const number = Number(box?.dataset['page']);
    if (!layer || !end || !box || !number) return;
    const firstRange = range.cloneRange();
    let spanning: Pick<PdfPlace, 'first' | 'following'> = {};
    if (layer !== end) {
      firstRange.setEnd(layer, layer.childNodes.length);
      const last = Number(end.parentElement?.dataset['page']);
      const following: string[] = [];
      for (let n = number + 1; n <= last; n++) {
        const next = scroller.current?.querySelector<HTMLElement>(`[data-page="${n}"] .textLayer`);
        const part = new Range();
        if (next) part.selectNodeContents(next);
        if (next === end) part.setEnd(range.endContainer, range.endOffset);
        following.push(part.toString());
      }
      spanning = { first: firstRange.toString(), following };
    }
    const y = (firstRange.getBoundingClientRect().top - box.getBoundingClientRect().top) / box.offsetHeight;
    const heading = headings.findLast(item => item.page < number || (item.page === number && item.y <= y))?.text;
    return { at: { ...origin, page: number, heading, offset: textOffset(layer, range), ...spanning }, quote };
  };

  /** Of a spot in the window; full screen ends once it is found. */
  const showLatex = async (x: number, y: number) => {
    const box = pageBoxes().find((p) => {
      const edge = p.getBoundingClientRect();
      return y <= edge.bottom && x >= edge.left && x <= edge.right && y >= edge.top;
    });
    if (doc && doc.data === data && box && onLatex && (await onLatex(await spotOn(doc.pdf, box, x, y))) && fullRef.current) setFullMode(false);
  };
  const pressed = useRef({ x: 0, y: 0 });
  const menu = useMenu('Page', onLatex ? [{ label: 'Show LaTeX', run: () => void showLatex(pressed.current.x, pressed.current.y) }] : [], 'drafts');

  // The hand says that a click opens the LaTeX, for as long as Ctrl is held.
  useEffect(() => {
    if (!onLatex) return;
    const box = scroller.current!;
    const look = (event: KeyboardEvent | MouseEvent) => box.classList.toggle('is-latex', MAC ? event.metaKey : event.ctrlKey);
    const off = () => box.classList.remove('is-latex');
    addEventListener('keydown', look);
    addEventListener('keyup', look);
    box.addEventListener('mousemove', look);
    addEventListener('blur', off);
    return () => {
      off();
      removeEventListener('keydown', look);
      removeEventListener('keyup', look);
      box.removeEventListener('mousemove', look);
      removeEventListener('blur', off);
    };
  }, [onLatex]);

  const step = useCallback(
    (by: 1 | -1) => {
      const next = by > 0 ? ZOOM.find((z) => z > scale + 0.01) : [...ZOOM].reverse().find((z) => z < scale - 0.01);
      if (next) setZoom(next);
    },
    [scale],
  );

  // Ctrl+wheel (and trackpad pinch) zooms the PDF instead of the whole window.
  const stepRef = useRef(step);
  useEffect(() => {
    stepRef.current = step;
  }, [step]);

  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (event.deltaY !== 0) stepRef.current(event.deltaY < 0 ? 1 : -1);
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, []);

  // Keyboard: F / Esc for full screen, Ctrl +/-/0 for zoom, PageUp/PageDown for pages.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape' && full) {
        event.preventDefault();
        event.stopPropagation();
        setFullMode(false);
        return;
      }
      const inside = !!root.current?.contains(event.target as Node | null);
      const typing = isTyping(event.target);
      if (!onPhone && !event.ctrlKey && !event.metaKey && !event.altKey && !typing && (event.key === 'f' || event.key === 'F')) {
        event.preventDefault();
        setFullMode(!full);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && (full || standalone || inside || !typing)) {
        if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          step(1);
        } else if (event.key === '-' || event.key === '_') {
          event.preventDefault();
          step(-1);
        } else if (event.key === '0') {
          event.preventDefault();
          setZoom('width');
        }
        return;
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !typing && (full || standalone || inside)) {
        if (event.key === 'PageDown') {
          event.preventDefault();
          goTo(page + 1);
        } else if (event.key === 'PageUp') {
          event.preventDefault();
          goTo(page - 1);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full, standalone, page, setFullMode, step, goTo]);

  return (
    <div ref={root} className={full ? 'pdf-view pdf-view--full' : 'pdf-view'}>
      <div className="pdf-tools">
        <label className="pdf-page">
          Page
          <input
            className="input num"
            aria-label="Page number"
            inputMode="numeric"
            key={page}
            defaultValue={page}
            onKeyDown={(e) => e.key === 'Enter' && goTo(Number(e.currentTarget.value) || 1)}
          />
          <span className="num">of {doc?.pdf.numPages ?? '…'}</span>
        </label>
        <span className="pdf-zoom">
          <Button small variant="ghost" aria-label="Zoom out" onClick={() => step(-1)}>
            −
          </Button>
          <span className="num pdf-zoom-value" aria-live="polite">
            {Math.round(scale * 100)}%
          </span>
          <Button small variant="ghost" aria-label="Zoom in" onClick={() => step(1)}>
            +
          </Button>
          <Button small aria-pressed={zoom === 'width'} onClick={() => setZoom('width')}>
            Fit width
          </Button>
          <Button small aria-pressed={zoom === 'page'} onClick={() => setZoom('page')}>
            Fit page
          </Button>
        </span>
        <FindButton find={find} />
        {pageEdit && doc && onEdit && (
          <Button small className="pdf-page-edit" onClick={() => takeEdit({ at: { ...origin, page } })}>Add edit on this page</Button>
        )}
        {!onPhone && (
          <span className="pdf-window-actions">
            <Button
              small
              variant="ghost"
              icon={full ? 'shrink' : 'expand'}
              aria-pressed={full}
              title={full ? 'Exit full screen (Esc)' : 'Full screen (F)'}
              onClick={() => setFullMode(!full)}
            >
              {full ? 'Exit full screen' : 'Full screen'}
            </Button>
            {onNewWindow && (
              <Button small variant="ghost" icon="external" onClick={onNewWindow}>
                New window
              </Button>
            )}
          </span>
        )}
        {!onPhone && doc && save && (
          <Button small onClick={() => setComments(true)}>Take in comments from this PDF</Button>
        )}
      </div>
      {find.open && <FindBar find={find} matches={matches} />}
      {failed && <ErrorLine>This PDF could not be shown.</ErrorLine>}
      {!doc && !failed && <Empty>Opening…</Empty>}
      {/* Reachable by keyboard, so it can be scrolled with the arrows. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
      <div className="pdf-pages" ref={scroller} onScroll={onScroll} tabIndex={0} role="region" aria-label="PDF pages"
        onClick={(event) => {
          // Dragging with Ctrl held selects, as ever.
          if (onLatex && (MAC ? event.metaKey : event.ctrlKey) && window.getSelection()?.isCollapsed !== false) void showLatex(event.clientX, event.clientY);
        }}
        onContextMenu={(event) => {
          // From the keyboard: what is in the middle.
          const edge = event.currentTarget.getBoundingClientRect();
          pressed.current = event.button === 2 || event.ctrlKey ? { x: event.clientX, y: event.clientY } : { x: (edge.left + edge.right) / 2, y: (edge.top + edge.bottom) / 2 };
          menu.onContextMenu(event);
        }}
        onKeyDown={event => selectWithKeys(event, scroller.current?.querySelector(`[data-page="${page}"] .textLayer`))}>
        {doc &&
          Array.from({ length: doc.pdf.numPages }, (_, i) => (
            <Page key={i} pdf={doc.pdf} number={i + 1} zoom={zoom} area={boxSize} heldScale={drawn} width={doc.width} height={doc.height} show={target}
              found={byPage.get(i + 1)} now={match?.page === i + 1 ? match : match?.more?.find((part) => part.page === i + 1)} />
          ))}
      </div>
      {menu.menu}
      {(!onPhone || onEdit || onNotes) && <SelectionBar root={scroller} sourceFor={selectionSource}
        onEdit={onEdit && takeEdit} onNotes={onNotes} onLatex={onLatex && ((range) => {
          // The first letter: a selection starts in the word it is about.
          const first = [...range.getClientRects()].find((rect) => rect.width > 0);
          if (first) void showLatex(first.left + 1, (first.top + first.bottom) / 2);
        })} />}
      {comments && doc && save && <PdfComments pdf={doc.pdf} origin={origin} onClose={() => setComments(false)} save={save} />}
    </div>
  );
}

// A rotated or cropped page can be wider than the first one.
function scaleFor(zoom: ZoomMode, box: { w: number; h: number }, sheet?: { width: number; height: number }) {
  if (typeof zoom === 'number') return zoom;
  if (!sheet || !box.w) return 1;
  const width = (box.w - 24) / sheet.width;
  if (zoom === 'page' && box.h) return Math.min(2, Math.max(0.2, Math.min(width, (box.h - 24) / sheet.height)));
  return Math.min(2, Math.max(0.3, width));
}

/** One page: an empty box of the right size until it is near, and empty again when it is far. */
function Page({ pdf, number, zoom, area, heldScale, width, height, show, found, now }: {
  pdf: PDFDocumentProxy; number: number; zoom: ZoomMode; area: { w: number; h: number }; heldScale: number | null;
  width: number; height: number;
  show?: { at: PdfPlace; quote?: string };
  /** What the find bar found here, and the one to show now. */
  found?: PdfMatch[];
  now?: PdfMatch;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState<HTMLDivElement | null>(null);
  const followed = useRef<typeof show>(undefined);
  const [near, setNear] = useState(false);
  const [size, setSize] = useState({ width, height });
  const scale = scaleFor(zoom, area, size);
  const drawn = heldScale ?? scale;

  useEffect(() => {
    const watch = new IntersectionObserver((entries) => setNear(entries.at(-1)!.isIntersecting), {
      root: box.current!.parentElement,
      rootMargin: '100% 0px',
    });
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    let alive = true;
    let cancel = () => {};
    const holder = box.current!;
    void (async () => {
      const page = await pdf.getPage(number);
      if (!alive) return;
      const actual = page.getViewport({ scale: 96 / 72 });
      if (size.width !== actual.width || size.height !== actual.height) {
        setSize({ width: actual.width, height: actual.height });
        return;
      }
      const viewport = page.getViewport({ scale: drawn * (96 / 72) });
      const ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(DOTS / (viewport.width * viewport.height)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      const render = page.render({ canvas, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
      cancel = () => render.cancel();
      await render.promise;
      // The words, unseen over the picture: to select, copy and read aloud.
      const words = document.createElement('div');
      words.className = 'textLayer';
      const layer = new TextLayer({ textContentSource: page.streamTextContent(), container: words, viewport });
      cancel = () => layer.cancel();
      await layer.render();
      if (alive) {
        holder.replaceChildren(canvas, words);
        setRendered(words);
      }
    })().catch(() => undefined);
    return () => {
      alive = false;
      cancel();
    };
  }, [pdf, number, drawn, near, size]);

  useEffect(() => {
    if (!near) box.current!.replaceChildren();
  }, [near]);

  useLayoutEffect(() => {
    if (!near || !rendered?.isConnected || !show?.quote) return;
    const index = number - show.at.page;
    const quote = index === 0 ? show.at.first ?? show.quote : show.at.following?.[index - 1];
    const range = quote && rangeForQuote(rendered, quote, index === 0 ? show.at.offset : undefined);
    if (!range) return;
    const clear = markQuote(range);
    if (index !== 0 || followed.current === show) return clear;
    const frame = requestAnimationFrame(() => {
      const scroll = box.current!.parentElement!;
      scroll.scrollTop += range.getBoundingClientRect().top - scroll.getBoundingClientRect().top - scroll.clientHeight / 4;
      followed.current = show;
    });
    return () => { cancelAnimationFrame(frame); clear(); };
  }, [near, number, rendered, show]);

  useLayoutEffect(() => {
    if (near && rendered?.isConnected && found) return markFound('find', rangesIn(textNodes(rendered), found));
  }, [near, rendered, found]);

  const went = useRef<PdfMatch>(undefined);
  useLayoutEffect(() => {
    if (!near || !rendered?.isConnected || !now) return;
    const [range] = rangesIn(textNodes(rendered), [now]);
    if (!range) return;
    const clear = markFound('find-now', [range]);
    // Only the first page of a phrase should move the view.
    if (went.current === now || found?.includes(now)) return clear;
    const frame = requestAnimationFrame(() => {
      reveal(range);
      went.current = now;
    });
    return () => { cancelAnimationFrame(frame); clear(); };
  }, [near, rendered, now, found]);

  return (
    <div
      ref={box}
      className="pdf-page-box"
      data-page={number}
      role="group"
      aria-label={`Page ${number}`}
      style={{ width: size.width * scale, height: size.height * scale, ['--total-scale-factor' as string]: scale * (96 / 72) }}
    />
  );
}

/** The page that has these words: the one they were on, else the first other one. */
async function pageWith(pdf: PDFDocumentProxy, words: string, first: number): Promise<number | undefined> {
  const needle = words.replace(/\s/g, '');
  for (const n of [first, ...Array.from({ length: pdf.numPages }, (_, i) => i + 1)]) {
    if (n > pdf.numPages) continue;
    const { items } = await (await pdf.getPage(n)).getTextContent();
    if (items.map((item) => ('str' in item ? item.str : '')).join('').replace(/\s/g, '').includes(needle)) return n;
  }
  return undefined;
}

/** Embedded bookmarks supply headings when the PDF has them. */
async function pdfHeadings(pdf: PDFDocumentProxy) {
  const headings: { page: number; y: number; text: string }[] = [];
  type PageRef = Parameters<PDFDocumentProxy['getPageIndex']>[0];
  type Destination = [number | PageRef, { name?: string }?, ...unknown[]];
  interface Bookmark { title: string; dest: string | Destination | null; items: Bookmark[] }
  const outline = await pdf.getOutline() as Bookmark[] | null;
  if (!outline) return headings;
  const queue = [...outline];
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i]!;
    for (const child of item.items) queue.push(child);
    if (!item.dest || !item.title) continue;
    try {
      const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) as Destination | null : item.dest;
      const ref = dest?.[0];
      if (ref == null) continue;
      const index = typeof ref === 'number' ? ref : await pdf.getPageIndex(ref);
      const sheet = await pdf.getPage(index + 1);
      const viewport = sheet.getViewport({ scale: 1 });
      const top = dest?.[1]?.name === 'XYZ' ? dest[3] : dest?.[1]?.name === 'FitH' ? dest[2] : null;
      const y = typeof top === 'number' ? (viewport.convertToViewportPoint(0, top) as number[])[1]! / viewport.height : 0;
      headings.push({ page: index + 1, y, text: item.title });
    } catch { /* A bookmark may point outside this PDF. */ }
  }
  return headings.sort((a, b) => a.page - b.page || a.y - b.y);
}
