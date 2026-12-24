/** Find in all pages of a PDF, also those that are not drawn yet. */
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { findInPage, foldPage, pdfWords, type Found, type PdfPiece } from '../../core/find';
import type { Finder, Matches } from '../parts';

export interface PdfMatch extends Found {
  page: number;
}

/** Page by page, so that drawing what is on the screen goes on in between. */
async function readPages(pdf: PDFDocumentProxy, going: () => boolean): Promise<PdfPiece[][]> {
  const pages: PdfPiece[][] = [];
  for (let n = 1; n <= pdf.numPages && going(); n++) {
    const pieces = await pdf.getPage(n).then((page) => page.getTextContent()).then(({ items }) => items.filter((item) => 'str' in item), () => []);
    pages.push(pieces);
  }
  return pages;
}

/** Where some selected words begin: the page, and the letters before them in its text layer. */
function placeOf(start: Range): { page: number; from: number } | null {
  const layer = start.startContainer.parentElement?.closest<HTMLElement>('.textLayer');
  if (!layer) return null;
  const before = new Range();
  before.selectNodeContents(layer);
  before.setEnd(start.startContainer, start.startOffset);
  return { page: Number(layer.parentElement!.dataset['page']), from: before.toString().length };
}

/** `page` is the one being read; `goTo` brings another one. */
export function usePdfFind(find: Finder, pdf: PDFDocumentProxy | undefined, page: number, goTo: (page: number) => void, home: () => void) {
  const { open, words, capitals, seek, start, connect } = find;
  const [read, setRead] = useState<{ pdf: PDFDocumentProxy; pages: PdfPiece[][] }>();
  const pages = pdf && read?.pdf === pdf ? read.pages : null;

  useEffect(() => {
    if (!open || !pdf || pages) return;
    let going = true;
    void readPages(pdf, () => going).then((pages) => going && setRead({ pdf, pages }));
    return () => { going = false; };
  }, [open, pdf, pages]);

  const hyphens = /[-\u2010\u2011]/.test(words);
  const folded = useMemo(() => pages?.map((pieces) => foldPage(pieces, capitals, hyphens)), [pages, capitals, hyphens]);
  const found = useMemo(() => {
    if (!open || !folded) return [];
    const wanted = pdfWords(words, capitals);
    return folded.flatMap((text, i): PdfMatch[] => (wanted.trim() ? findInPage(text, wanted).map((match) => ({ ...match, page: i + 1 })) : []));
  }, [open, folded, words, capitals]);
  const byPage = useMemo(() => {
    const map = new Map<number, PdfMatch[]>();
    for (const match of found) {
      const own = map.get(match.page);
      if (own) own.push(match);
      else map.set(match.page, [match]);
    }
    return map;
  }, [found]);

  // A new object each time: the page goes there again.
  const [chosen, setChosen] = useState<{ of: PdfMatch[]; at: number; match: PdfMatch }>();
  const now = chosen?.of === found ? chosen : undefined;
  const sought = useRef(seek);
  const lastPlace = useRef<{ page: number; from: number }>(null);

  const choose = (at: number) => {
    const match = { ...found[at]! };
    lastPlace.current = match;
    setChosen({ of: found, at, match });
    goTo(match.page);
  };
  /** The first one from there on. */
  const first = (from: { page: number; from: number }) => Math.max(0, found.findIndex((m) => m.page > from.page || (m.page === from.page && m.from >= from.from)));

  useEffect(() => {
    if (sought.current === seek || !folded) return;
    sought.current = seek;
    // Typing on goes on from the match that is marked.
    if (found.length) choose(first((start && placeOf(start)) ?? lastPlace.current ?? { page, from: 0 }));
  });
  useEffect(() => { if (!open) lastPlace.current = null; }, [open]);

  useEffect(() => connect({
    step: (by) => {
      if (!found.length) return;
      const next = now ? now.at + by : first({ page, from: 0 }) + Math.min(by, 0);
      choose((next + found.length) % found.length);
    },
    home,
  }));

  const matches: Matches = { count: open && !pages && words ? null : found.length, at: now?.at ?? -1 };
  return { matches, byPage, now: open ? now?.match : undefined };
}
