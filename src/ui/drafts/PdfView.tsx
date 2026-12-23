/** A PDF drawn with pdf.js, page by page as they come into view. No scripts, no links, no network. */
import { getDocument, PDFWorker, TextLayer, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import PdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Empty, ErrorLine } from '../parts';

let worker: PDFWorker | undefined;

/** Where each PDF was being read, so it is found again after a rebuild or a look at another file. */
const places = new Map<string, { page: number; part: number }>();

const ZOOM = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

export function PdfView({ data, name }: { data: Uint8Array; name: string }) {
  const [doc, setDoc] = useState<{ pdf: PDFDocumentProxy; width: number; height: number }>();
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    worker ??= PDFWorker.create({ port: new PdfWorker() });
    // A copy: the bytes are handed over to the worker.
    const task = getDocument({ data: data.slice(), worker, useWasm: false, enableXfa: false });
    task.promise
      .then(async (pdf) => {
        const first = (await pdf.getPage(1)).getViewport({ scale: 96 / 72 });
        if (alive) {
          setDoc({ pdf, width: first.width, height: first.height });
          setFailed(false);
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
    const measure = new ResizeObserver(() => setWidth(box.clientWidth));
    measure.observe(box);
    return () => measure.disconnect();
  }, []);

  // "Fit width" never blows a narrow page up past its own size by much.
  const scale = zoom ?? (doc && width ? Math.min(2, Math.max(0.3, (width - 24) / doc.width)) : 1);
  const pageBoxes = () => [...(scroller.current?.querySelectorAll<HTMLElement>('[data-page]') ?? [])];

  const onScroll = () => {
    const box = scroller.current!;
    const boxes = pageBoxes();
    let index = 0;
    while (index + 1 < boxes.length && boxes[index + 1]!.offsetTop <= box.scrollTop + 1) index++;
    const top = boxes[index];
    if (!top) return;
    places.set(name, { page: index, part: (box.scrollTop - top.offsetTop) / top.offsetHeight });
    // The page number is of the page filling the upper third.
    let shown = index;
    while (shown + 1 < boxes.length && boxes[shown + 1]!.offsetTop <= box.scrollTop + box.clientHeight / 3) shown++;
    setPage(shown + 1);
  };

  // After a new document or another size, go back to the same place.
  useLayoutEffect(() => {
    const place = places.get(name);
    const boxes = pageBoxes();
    const target = place && boxes[Math.min(place.page, boxes.length - 1)];
    if (target) scroller.current!.scrollTop = target.offsetTop + place.part * target.offsetHeight;
  }, [doc, scale, name]);

  const goTo = (n: number) => {
    const target = pageBoxes()[Math.min(Math.max(n, 1), doc?.pdf.numPages ?? 1) - 1];
    if (target) scroller.current!.scrollTop = target.offsetTop;
  };
  const step = (by: 1 | -1) => {
    const next = by > 0 ? ZOOM.find((z) => z > scale + 0.01) : [...ZOOM].reverse().find((z) => z < scale - 0.01);
    if (next) setZoom(next);
  };

  return (
    <div className="pdf-view">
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
          <Button small aria-pressed={zoom === null} onClick={() => setZoom(null)}>
            Fit width
          </Button>
        </span>
      </div>
      {failed && <ErrorLine>This PDF could not be shown.</ErrorLine>}
      {!doc && !failed && <Empty>Opening…</Empty>}
      {/* Reachable by keyboard, so it can be scrolled with the arrows. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <div className="pdf-pages" ref={scroller} onScroll={onScroll} tabIndex={0} role="region" aria-label="PDF pages">
        {doc &&
          Array.from({ length: doc.pdf.numPages }, (_, i) => (
            <Page key={i} pdf={doc.pdf} number={i + 1} scale={scale} width={doc.width} height={doc.height} />
          ))}
      </div>
    </div>
  );
}

/** One page: an empty box of the right size until it is near, and empty again when it is far. */
function Page({ pdf, number, scale, width, height }: { pdf: PDFDocumentProxy; number: number; scale: number; width: number; height: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [size, setSize] = useState({ width, height });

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
      const viewport = page.getViewport({ scale: scale * (96 / 72) });
      if (!alive) return;
      setSize({ width: viewport.width / scale, height: viewport.height / scale });
      const ratio = window.devicePixelRatio || 1;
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
      if (alive) holder.replaceChildren(canvas, words);
    })().catch(() => undefined);
    return () => {
      alive = false;
      cancel();
    };
  }, [pdf, number, scale, near]);

  useEffect(() => {
    if (!near) box.current!.replaceChildren();
  }, [near]);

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
