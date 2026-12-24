/** The text of a draft note (`## Notes`, `## Edits`) and the `at:` place of an edit. */
import { appendSection, lines, newline, ownId, section } from './notes';
import { draftSource } from '../shared/draftSource';
import type { DraftCapture, DraftSource, EditPlace } from '../shared/types';

const headings = ['Notes', 'Edits'];

/** `at:chapters/intro.tex:120`. Spaces in a file name are written as `%20`. */
const PLACE = /(?:^|\s)at:(\S+?\.[A-Za-z0-9]+)(?::([1-9]\d*))?(?=\s|$)/;

export function writePlace(at: EditPlace): string {
  if (at.kind === 'pdf') return `(PDF page ${at.page})`;
  if (at.kind === 'paper') return '(paper reference)';
  return 'at:' + at.file.replace(/%/g, '%25').replace(/\s/g, c => encodeURIComponent(c)) + (at.line ? ':' + at.line : '');
}

const lasting = ({ at, ...words }: DraftSource): DraftSource => ({ at: at.kind === 'paper' ? { ...at, id: ownId(at.id) } : at, ...words });
const pack = (source: DraftSource) => encodeURIComponent(JSON.stringify(lasting(source))).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16));
function unpack(value: string): DraftSource | null {
  try {
    const result = draftSource.safeParse(JSON.parse(decodeURIComponent(value)));
    return result.success ? result.data : null;
  } catch { return null; }
}

export function editLine(text: string, source?: DraftSource, due?: string): string {
  return '- [ ] ' + text + (source ? ' ' + writePlace(source.at) : '') + (due ? ' due:' + due : '');
}

export function editEntry(text: string, source?: DraftSource, due?: string): string {
  const line = editLine(text, source, due);
  const extra = source && (source.at.kind === 'pdf' || source.at.kind === 'paper' || source.at.kept || source.at.offset !== undefined || source.quote || source.comment || source.citation);
  return line + (extra ? '\n  <!-- draft-source:' + pack(source) + ' -->' : '');
}

export function placeIn(text: string, nextLine?: string): (DraftSource & { rest: string }) | null {
  const rich = nextLine?.match(/^ {2}<!-- draft-source:(\S+) -->$/);
  const source = rich && unpack(rich[1]!);
  if (source) {
    const hint = ' ' + writePlace(source.at);
    const index = text.lastIndexOf(hint);
    return { ...source, rest: index < 0 ? text : (text.slice(0, index) + text.slice(index + hint.length)).trim() };
  }
  const match = PLACE.exec(text);
  if (!match) return null;
  let file = match[1]!;
  try { file = decodeURIComponent(file); } catch { /* A lone % stays as typed. */ }
  return { at: { file, line: match[2] ? Number(match[2]) : null }, rest: (text.slice(0, match.index) + text.slice(match.index + match[0].length)).trim() };
}

export function sourceLabel(at: EditPlace, short = false): string {
  if (at.kind === 'paper') return at.page ? `Paper, page ${at.page}` : 'Open paper';
  if (at.kind === 'pdf') {
    const page = at.following?.length ? `Pages ${at.page}–${at.page + at.following.length}` : `Page ${at.page}`;
    return page + (at.heading ? ' · ' + at.heading : '');
  }
  const file = short ? at.file.slice(at.file.lastIndexOf('/') + 1) : at.file;
  return at.line ? `${file}, line ${at.line}` : file;
}

const LINK = '#notebook-source=';
const escapeMarkdown = (text: string) => text.replace(/[!-/:-@[-`{-~]/g, '\\$&');
export function sourceFromLink(link: string): DraftSource | null {
  return link.startsWith(LINK) ? unpack(link.slice(LINK.length)) : null;
}

export function sourceNote(source: DraftSource): string {
  const { at, quote, comment, citation } = source;
  const credit = at.kind === 'pdf' && [at.author, at.color && 'Colour ' + at.color].filter(Boolean).join(' · ');
  const quoted = [citation, quote, comment && 'Comment: ' + comment, credit].filter(Boolean).join('\n\n');
  const excerpt = quoted ? quoted.split(/\r?\n/).map(line => '> ' + escapeMarkdown(line)).join('\n') + '\n>\n' : '';
  // Only the quote is needed in the link to find the words again.
  return excerpt + `> [${escapeMarkdown(sourceLabel(at).replace(/\s+/g, ' '))}](${LINK}${pack({ at, ...(quote && { quote }) })})`;
}

export function captureSources(body: string, entries: DraftCapture[]): { body: string; added: number } {
  let added = 0;
  const annotations = new Set(lines(body).flatMap((line, i, all) => {
    if (line.fenced || !/^\s*- \[[ xX]\] /.test(line.text)) return [];
    const at = placeIn(line.text, all[i + 1]?.text)?.at;
    return at?.kind === 'pdf' && at.annotation ? [at.annotation] : [];
  }));
  const notes = draftNotes(body);
  const noted = new Set([...notes.matchAll(/\]\((#notebook-source=[^)]+)\)/g)].flatMap(match => {
    const at = sourceFromLink(match[1]!)?.at;
    return at?.kind === 'pdf' && at.annotation ? [at.annotation] : [];
  }));
  for (const { edit, notes: toNotes, ...source } of entries) {
    const key = source.at.kind === 'pdf' ? source.at.annotation : undefined;
    if (edit?.trim() && (!key || !annotations.has(key))) {
      body = addEditLine(body, editEntry(edit.trim(), source));
      if (key) annotations.add(key);
      added++;
    }
    if (toNotes && (!key || !noted.has(key))) {
      const text = '\n' + sourceNote(source);
      body = appendSection(body, 'Notes', text.replace(/\n/g, newline(body)), headings);
      if (key) noted.add(key);
      added++;
    }
  }
  return { body, added };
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

export const addEditLine = (body: string, line: string) => appendSection(body, 'Edits', line.replace(/\n/g, newline(body)), headings);
