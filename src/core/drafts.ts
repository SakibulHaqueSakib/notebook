/** The text of a draft note (`## Notes`, `## Edits`) and the `at:` place of an edit. */
import { appendSection, lines, newline, section } from './notes';
import type { EditPlace } from '../shared/types';

const headings = ['Notes', 'Edits'];

/** `at:chapters/intro.tex:120`. Spaces in a file name are written as `%20`. */
const PLACE = /(?:^|\s)at:(\S+?\.[A-Za-z0-9]+)(?::([1-9]\d*))?(?=\s|$)/;

export function writePlace({ file, line }: EditPlace): string {
  return 'at:' + file.replace(/%/g, '%25').replace(/\s/g, c => encodeURIComponent(c)) + (line ? ':' + line : '');
}

export function placeIn(text: string): { at: EditPlace; rest: string } | null {
  const match = PLACE.exec(text);
  if (!match) return null;
  let file = match[1]!;
  try { file = decodeURIComponent(file); } catch { /* A lone % stays as typed. */ }
  return { at: { file, line: match[2] ? Number(match[2]) : null }, rest: (text.slice(0, match.index) + text.slice(match.index + match[0].length)).trim() };
}

export function draftNotes(body: string): string {
  const target = section(body, 'Notes', headings);
  return target ? body.slice(target.start, target.end) : '';
}

/** Replace only `## Notes`; the edits and everything else stay byte for byte. */
export function setDraftNotes(body: string, text: string): string {
  if (lines(text + '\n').at(-1)?.fenced) throw new Error('Close the code block before saving.');
  // A heading of the page typed into the notes becomes a smaller one, so it cannot cut them short.
  for (const line of lines(text).reverse()) {
    if (!line.fenced && headings.some(h => line.text.trimEnd() === '## ' + h)) text = text.slice(0, line.start) + '#' + text.slice(line.start);
  }
  const target = section(body, 'Notes', headings);
  if (!target) return appendSection(body, 'Notes', text, headings);
  const eol = newline(body);
  let head = body.slice(0, target.start);
  if (!head.endsWith('\n')) head += eol;
  if (target.end < body.length && text && !text.endsWith('\n')) text += eol;
  return head + text + body.slice(target.end);
}

export const addEditLine = (body: string, line: string) => appendSection(body, 'Edits', line, headings);
