/** From a spot on a drawn PDF page to what SyncTeX is asked: the page, points, and the word there. */
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { WORDS } from '../../core/texFile';
import type { PdfWord } from '../../shared/types';

export interface PdfSpot {
  page: number;
  x: number;
  y: number;
  word?: PdfWord;
}

const away = (at: number, from: number, to: number) => Math.max(from - at, 0, at - to);

/**
 * The middle of the word at a spot of the window. SyncTeX knows the boxes around words; between them it
 * gives the box of the whole column, with a line that means nothing. Far from any word (a figure) the spot itself.
 */
function wordAt(layer: Element | null, x: number, y: number): { x: number; y: number; word?: PdfWord } {
  const spans = [...(layer?.querySelectorAll('span') ?? [])].filter((span) => span.firstChild instanceof Text && span.textContent.trim());
  let best: { at: number; box: DOMRect; far: number } | undefined;
  spans.forEach((span, at) => {
    const box = span.getBoundingClientRect();
    const far = Math.hypot(away(x, box.left, box.right), away(y, box.top, box.bottom));
    if (!best || far < best.far) best = { at, box, far };
  });
  if (!best || best.far > 1.5 * Math.min(best.box.height, best.box.width)) return { x, y };
  const text = spans[best.at]!.firstChild as Text;
  const range = new Range();
  let near: { box: DOMRect; from: number; to: number; far: number } | undefined;
  for (const match of text.data.matchAll(WORDS)) {
    range.setStart(text, match.index);
    range.setEnd(text, match.index + match[0].length);
    const box = range.getBoundingClientRect();
    const far = Math.hypot(away(x, box.left, box.right), away(y, box.top, box.bottom));
    if (!near || far < near.far) near = { box, from: match.index, to: match.index + match[0].length, far };
  }
  if (!near) return { x, y };
  const middle = { x: (near.box.left + near.box.right) / 2, y: (near.box.top + near.box.bottom) / 2 };
  const words = (part: string) => part.match(WORDS) ?? [];
  const first = text.data.slice(near.from, near.to);
  const line = (at: number) => spans[at]?.textContent ?? '';
  const half = /^[-\u00ad\u2010]\s*$/.test(text.data.slice(near.to));
  return {
    ...middle,
    word: {
      word: half ? first + '-' : first,
      before: words(line(best.at - 1) + ' ' + text.data.slice(0, near.from)).slice(-3),
      after: words(text.data.slice(near.to) + ' ' + line(best.at + 1)).slice(0, 3),
    },
  };
}

/** `box` is the page as drawn, at any zoom and rotation. */
export async function spotOn(pdf: PDFDocumentProxy, box: HTMLElement, clientX: number, clientY: number): Promise<PdfSpot> {
  const number = Number(box.dataset['page']);
  const { x, y, word } = wordAt(box.querySelector('.textLayer'), clientX, clientY);
  const edge = box.getBoundingClientRect();
  const page = await pdf.getPage(number);
  const viewport = page.getViewport({ scale: 1 });
  const [left, up] = viewport.convertToPdfPoint(((x - edge.left) / edge.width) * viewport.width, ((y - edge.top) / edge.height) * viewport.height) as [number, number];
  // TeX counts from the top of the unrotated sheet. pdf.js exposes the crop only.
  // For a cropped page use the full sheet of the first page when it contains this one.
  const first = await pdf.getPage(1);
  const top = page.view[1] && !first.view[1] && first.view[3]! >= page.view[3]!
    ? first.view[3]! : page.view[1]! + page.view[3]!;
  return { page: number, x: Math.max(0, left), y: Math.max(0, top - up), word };
}
