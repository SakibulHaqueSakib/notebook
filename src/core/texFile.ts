/** Text of a LaTeX file: its lines, their ends, and where a word of the PDF stands in it. */
import { diffLines } from './diff';
import type { PdfWord } from '../shared/types';

/** As the editor and TeX count them. */
const END = /\r\n?|\n/;
export const splitLines = (text: string): string[] => text.split(END);

/** `edited` (plain ends) with the line ends of `original`: lines that stayed keep theirs, new ones get the usual one. */
export function keepLineEnds(original: string, edited: string): string {
  const ends = original.match(new RegExp(END, 'g')) ?? [];
  const count = (end: string) => ends.filter(e => e === end).length;
  const usual = ['\n', '\r\n', '\r'].reduce((a, b) => count(b) > count(a) ? b : a);
  if (count(usual) === ends.length) return edited.replace(/\n/g, usual);

  const lines = edited.split('\n');
  const diff = diffLines(splitLines(original), lines);
  // Pair replacements in order. For a very large rewrite the diff is bounded, so pair by position.
  const result = ends.slice();
  if (diff) {
    result.length = 0;
    let at = 0;
    let removed = 0;
    for (const { kind } of diff) {
      if (kind === 'remove') {
        removed++;
      } else if (kind === 'add') {
        result.push(removed ? ends[at++] ?? usual : usual);
        if (removed) removed--;
      } else {
        at += removed;
        removed = 0;
        result.push(ends[at++] ?? usual);
      }
    }
  }
  return lines.map((text, i) => i ? (result[i - 1] ?? usual) + text : text).join('');
}

export const WORDS = /[\p{L}\p{M}\p{N}]+/gu;
/** One letter for two ("ﬁ") in the PDF is two in the source. */
const plain = (word: string) => word.normalize('NFKC');

/**
 * The word in the line SyncTeX gave, or in one of the two around it. A paragraph is often one long
 * line that has the word many times: the one with the same words around it is taken.
 */
export function findWord(lines: string[], line: number, { word, before, after }: PdfWord): { line: number; from: number; to: number } | null {
  const tokens: { text: string; line: number; from: number; to: number }[] = [];
  for (let n = Math.max(1, line - 4); n <= Math.min(lines.length, line + 4); n++) {
    for (const match of lines[n - 1]!.matchAll(WORDS)) tokens.push({ text: plain(match[0]), line: n, from: match.index, to: match.index + match[0].length });
  }
  // The first half of a word broken at the end of a line.
  const half = word.endsWith('-');
  const wanted = plain(half ? word.slice(0, -1) : word);
  let best: { token: (typeof tokens)[number]; rank: number } | undefined;
  for (const [at, token] of tokens.entries()) {
    const away = Math.abs(token.line - line);
    if (away > 2 || !(half ? token.text.startsWith(wanted) : token.text === wanted)) continue;
    // Commands stand between the words, so a neighbour may be a few further.
    const near = (words: string[], from: number, to: number) => words.filter(w => tokens.slice(Math.max(0, from), to).some(t => t.text === plain(w))).length;
    const adjacent = Number(!!before.length && tokens[at - 1]?.text === before.at(-1)) + Number(!!after.length && tokens[at + 1]?.text === after[0]);
    const rank = 10 * (near(before, at - 5, at) + near(after, at + 1, at + 6)) + 3 * adjacent - away;
    if (!best || rank > best.rank) best = { token, rank };
  }
  return best ? { line: best.token.line, from: best.token.from, to: best.token.to } : null;
}
