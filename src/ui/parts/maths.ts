/**
 * Where a note holds maths: `$..$`, `$$..$$`, `\(..\)`, `\[..\]`. The editor and the read view both
 * ask here, so they agree. Code is left alone, and a price like `$5 and $6` stays text.
 */
import { lines } from '../../core/notes';

export interface Maths {
  from: number;
  to: number;
  /** As typed, delimiters and all. */
  source: string;
  tex: string;
  display: boolean;
}

const QUOTE = /^ {0,3}(?:>[ \t]?)+/;
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;

/** Maths never crosses an empty line, a heading or a code fence: each piece is read on its own. */
function pieces(text: string): [number, number][] {
  const found: [number, number][] = [];
  let open: [number, number] | null = null;
  const close = () => {
    if (open) found.push(open);
    open = null;
  };
  for (const line of lines(text)) {
    const words = line.text.replace(QUOTE, '');
    if (line.fenced || !words.trim()) close();
    else if (HEADING.test(words)) {
      close();
      found.push([line.start, line.end]);
    } else if (open) open[1] = line.end;
    else open = [line.start, line.end];
  }
  close();
  return found;
}

/** The next `mark` that no backslash stands before, or -1. */
function next(text: string, mark: string, from: number, end: number): number {
  for (let i = from; i <= end - mark.length; i++) {
    if (text.startsWith(mark, i)) return i;
    if (text[i] === '\\') i++;
  }
  return -1;
}

export function findMaths(text: string): Maths[] {
  const found: Maths[] = [];
  for (const [start, end] of pieces(text)) {
    const add = (from: number, open: number, close: number, display: boolean): number => {
      const to = close + open;
      let tex = text.slice(from + open, close);
      const line = text.slice(text.lastIndexOf('\n', from) + 1, from);
      if (QUOTE.test(line)) tex = tex.replace(/\n {0,3}(?:>[ \t]?)+/g, '\n');
      if (tex.trim()) found.push({ from, to, source: text.slice(from, to), tex, display });
      return to;
    };
    let i = start;
    while (i < end) {
      const c = text[i];
      if (c === '\\') {
        const mark = text[i + 1] === '(' ? '\\)' : text[i + 1] === '[' ? '\\]' : '';
        const close = mark ? next(text, mark, i + 2, end) : -1;
        i = close < 0 ? i + 2 : add(i, 2, close, mark === '\\]');
      } else if (c === '`') {
        // Code: on to the same number of backticks, if there are any.
        const run = /`+/y;
        run.lastIndex = i;
        const ticks = run.exec(text)![0];
        const again = new RegExp(`(?<!\`)${ticks}(?!\`)`, 'g');
        again.lastIndex = i + ticks.length;
        const close = again.exec(text);
        i += close && close.index + ticks.length <= end ? close.index + ticks.length - i : ticks.length;
      } else if (c === ']' && text[i + 1] === '(') {
        // The address of a link.
        let depth = 0;
        let at = i + 1;
        for (; at < end && text[at] !== '\n'; at++) {
          if (text[at] === '(') depth++;
          else if (text[at] === ')' && !--depth) break;
        }
        i = depth ? i + 1 : at + 1;
      } else if (c === '$' && text[i + 1] === '$') {
        const close = next(text, '$$', i + 2, end);
        i = close < 0 ? i + 2 : add(i, 2, close, true);
      } else if (c === '$' && /\S/.test(text[i + 1] ?? ' ')) {
        // A closing `$` follows a word and is not followed by a figure: `$5 and $6` is money.
        const close = next(text, '$', i + 1, end);
        const good = close > 0 && /\S/.test(text[close - 1]!) && !/\d/.test(text[close + 1] ?? '');
        i = good ? add(i, 1, close, false) : i + 1;
      } else i++;
    }
  }
  return found;
}
