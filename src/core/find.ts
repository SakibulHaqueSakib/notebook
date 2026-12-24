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
export type PdfPageText = Required<Folded>;

/** Hyphens and quotes a PDF sets otherwise than a keyboard, and any space as one. */
const typed = (char: string) => (/[\u00ad\u2010\u2011]/.test(char) ? '-' : /[‘’]/.test(char) ? "'" : /[“”]/.test(char) ? '"' : /\s/.test(char) ? ' ' : char);

/**
 * A page to look in. Places are counted in its pieces one after another, as in its text layer.
 * The end of a line is a space; a word cut there by a hyphen is whole. With `hyphens` the hyphen
 * stays, for words that are looked for with one ("self-made").
 */
export function foldPage(pieces: PdfPiece[], capitals: boolean, hyphens: boolean): PdfPageText {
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
  const cut = (letters: number) => {
    text = text.slice(0, text.length - letters);
    from.length = to.length = text.length;
  };
  let at = 0;
  for (const { str, hasEOL } of pieces) {
    for (const char of str) {
      add(plain(typed(char), capitals), at, at + char.length);
      at += char.length;
    }
    if (!hasEOL) continue;
    const broken = /\p{L}\p{M}*(- ?)$/u.exec(text);
    if (!broken) add(' ', at, at);
    else if (!hyphens) cut(broken[1]!.length);
    else if (broken[1] === '- ') cut(1);
  }
  return { text, from, to };
}

/** The words as `foldPage` needs them looked for. */
export const pdfWords = (words: string, capitals: boolean): string => plain([...words].map(typed).join('').replace(/ +/g, ' '), capitals);

export const findInPage = (page: PdfPageText, words: string): Found[] => placesIn(page, words);
