/** Ctrl+F: every place of some words in a text, or in a page of a PDF. */

export interface Found {
  from: number;
  to: number;
}

/** A text as it is compared. Letter `i` of `text` was `from[i]` to `to[i]`; without these, nothing moved. */
interface Folded {
  text: string;
  from?: number[];
  to?: number[];
}

/** One letter for two ("ﬁ") becomes two, an accent a letter of its own. As CodeMirror's search does it. */
const plain = (text: string, capitals: boolean) => {
  const same = text.normalize('NFKD');
  return capitals ? same : same.toLowerCase();
};

const SIMPLE = /^\p{ASCII}*$/u;

function fold(source: string, capitals: boolean): Folded {
  if (SIMPLE.test(source)) return { text: capitals ? source : source.toLowerCase() };
  const letters: string[] = [];
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  for (const char of source) {
    const same = char < '\x80' && capitals ? char : plain(char, capitals);
    letters.push(same);
    for (let i = 0; i < same.length; i++) {
      from.push(at);
      to.push(at + char.length);
    }
    at += char.length;
  }
  return { text: letters.join(''), from, to };
}

function placesIn({ text, from, to }: Folded, words: string): Found[] {
  const found: Found[] = [];
  if (!words) return found;
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + words.length)) {
    const last = at + words.length;
    found.push(from && to ? { from: from[at]!, to: to[last - 1]! } : { from: at, to: last });
  }
  return found;
}

/**
 * Whole letters only: not "e" in "é" (one letter, or "e" with an accent `after` it), nor "f" in "ﬁ".
 * CodeMirror's Replace leaves those, so they are neither counted nor marked.
 */
export const whole = (match: string, after: string, words: string, capitals: boolean): boolean =>
  !/^\p{M}/u.test(match) && !/^\p{M}/u.test(after) && plain(match, capitals) === plain(words, capitals);

/** In order, none over another. */
export function findAll(text: string, words: string, capitals: boolean): Found[] {
  const folded = fold(text, capitals);
  const wanted = plain(words, capitals);
  if (!folded.from || !folded.to || !wanted) return placesIn(folded, wanted);
  const found: Found[] = [];
  for (let at = 0; (at = folded.text.indexOf(wanted, at)) >= 0;) {
    const from = folded.from[at]!;
    const to = folded.to[at + wanted.length - 1]!;
    // A rejected part of a ligature must not consume the next whole match.
    if (whole(text.slice(from, to), text.slice(to, to + 2), words, capitals)) {
      found.push({ from, to });
      at += wanted.length;
    } else at++;
  }
  return found;
}

/** A piece of a line, as pdf.js gives it. */
export interface PdfPiece {
  str: string;
  hasEOL: boolean;
}
interface PdfText extends Required<Folded> {
  breaks: Set<number>;
  ends: number[];
}

/** Hyphens and quotes a PDF sets otherwise than a keyboard, and any space as one. */
const typed = (char: string) => (/[\u00ad\u2010\u2011]/.test(char) ? '-' : /[‘’]/.test(char) ? "'" : /[“”]/.test(char) ? '"' : /\s/.test(char) ? ' ' : char);

/**
 * Page ends behave like line ends. Keep the original text-layer offsets so a
 * phrase over a page break can be marked in each layer separately.
 */
export function foldPdf(pages: PdfPiece[][], capitals: boolean): PdfText {
  const breaks = new Set<number>();
  const ends: number[] = [];
  let text = '';
  const from: number[] = [];
  const to: number[] = [];
  const add = (letters: string, start: number, end: number) => {
    // Several spaces, also around the end of a line, are one.
    if (letters === ' ' && (!text || text.endsWith(' '))) return;
    text += letters;
    for (let i = 0; i < letters.length; i++) {
      from.push(start);
      to.push(end);
    }
  };
  const endLine = (at: number) => {
    if ((!text.endsWith('-') && !text.endsWith('- ')) || !/\p{L}\p{M}*- ?$/u.test(text)) return add(' ', at, at);
    if (text.endsWith(' ')) {
      text = text.slice(0, -1);
      from.pop();
      to.pop();
    }
    breaks.add(text.length - 1);
  };
  let at = 0;
  for (const pieces of pages) {
    for (const { str, hasEOL } of pieces) {
      for (const char of str) {
        add(plain(typed(char), capitals), at, at + char.length);
        at += char.length;
      }
      if (hasEOL) endLine(at);
    }
    endLine(at);
    ends.push(at);
  }
  return { text, from, to, breaks, ends };
}

/** The words as `foldPdf` needs them looked for. */
export const pdfWords = (words: string, capitals: boolean): string => plain([...words].map(typed).join('').replace(/ +/g, ' '), capitals);

export interface PdfMatch extends Found {
  page: number;
  more?: PdfMatch[];
}

/** A line-end hyphen may be part of the word or just the line break. */
export function findInPdf({ text, breaks, ends, from, to }: PdfText, words: string): PdfMatch[] {
  const matches: PdfMatch[] = [];
  if (!words.trim()) return matches;
  let page = 0;
  for (let i = 0; (i = text.indexOf(words[0]!, i)) >= 0;) {
    let at = i;
    let n = 0;
    while (n < words.length && at < text.length) {
      if (text[at] === words[n]) n++;
      else if (!breaks.has(at)) break;
      at++;
    }
    if (n < words.length) {
      i++;
      continue;
    }
    const start = from[i]!;
    const end = to[at - 1]!;
    i = at;
    if (end <= start) continue;
    while (ends[page]! <= start) page++;
    const parts: PdfMatch[] = [];
    for (let p = page; p < ends.length; p++) {
      const base = ends[p - 1] ?? 0;
      const stop = ends[p]!;
      if (stop > base) parts.push({ page: p + 1, from: Math.max(start - base, 0), to: Math.min(stop, end) - base });
      if (stop >= end) break;
    }
    const first = parts[0]!;
    if (parts.length > 1) first.more = parts.slice(1);
    matches.push(first);
  }
  return matches;
}
