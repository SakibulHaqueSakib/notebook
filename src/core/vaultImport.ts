import { parseDocument } from 'yaml';
import { appendSection, closeFence, lines, paperSection, paperSectionText, type Properties } from './notes';
import { annotationIdentity, annotationLink } from './highlights';
import type { HighlightColor, ImportedNote, VaultCounts, ZoteroAnnotation } from '../shared/types';

export const emptyCounts = (): VaultCounts => ({ thoughts: 0, meetings: 0, work: 0, papers: 0, toExplore: 0, aiLog: 0, tasks: 0, highlights: 0, pictures: 0 });
export const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
export const list = (value: unknown): string[] => Array.isArray(value) ? value.map(text).filter(Boolean) : text(value).split(',').map(s => s.trim()).filter(Boolean);
export const wikiTarget = (value: unknown) => text(value).replace(/^\[\[|\]\]$/g, '').split('|')[0]!.replace(/\.md$/, '');
/** `2026-12-23 093000 Lab visit`: the date and time belong in the date field, not in the title. */
export function datedName(stem: string) {
  const found = /^(\d{4}-\d\d-\d\d)(?:[ _T-]+(\d\d)(\d\d)(\d\d))?(?:[ _-]+|$)/.exec(stem);
  return { title: (found && stem.slice(found[0].length)) || stem, date: found?.[1] ?? null, time: found?.[2] ? `${found[2]}:${found[3]}:${found[4]}` : null };
}
const blankStart = /^(?:[ \t]*\r?\n)+/;
/** My notes does not start with empty lines. */
export function tidyMyNotes(body: string): string {
  const target = paperSection(body, 'My notes');
  return target ? body.slice(0, target.start) + body.slice(target.start).replace(blankStart, '') : body;
}
/** Notes from a `literature_notes` file, under one quiet line, after what My notes already says. */
export function addOldNotes(body: string, notes: string): string {
  if (!notes.trim()) return body;
  const block = '*From your old notes*\n\n' + paperSectionText(closeFence(notes));
  const target = paperSection(body, 'My notes');
  if (!target) return appendSection(body, 'My notes', block);
  const head = body.slice(0, target.start);
  const before = body.slice(target.start, target.end).replace(blankStart, '').trimEnd();
  const rest = body.slice(target.end);
  return head + (head.endsWith('\n') ? '' : '\n') + (before ? before + '\n\n' : '') + block + '\n' + (rest ? '\n' + rest : '');
}
export function splitVaultNote(raw: string): { properties: Properties; body: string } {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(raw);
  if (!match || match.index !== 0) {
    if (/^\uFEFF?---\s*\n/.test(raw)) throw new Error('Cannot read properties.');
    return { properties: {}, body: raw };
  }
  const doc = parseDocument(match[1]!);
  const props: unknown = doc.toJS();
  if (doc.errors.length || !props || typeof props !== 'object' || Array.isArray(props)) throw new Error('Cannot read properties.');
  return { properties: props as Properties, body: raw.slice(match[0].length) };
}
export function convertTasks(body: string): string {
  const replacements = lines(body).filter(l => !l.fenced && /^\s*- \[[ xX]\] /.test(l.text));
  for (const line of replacements.reverse()) {
    const converted = line.text.replace(/📅\s*(\d{4}-\d{2}-\d{2})/gu, 'due:$1').replace(/✅\s*(\d{4}-\d{2}-\d{2})/gu, 'done:$1');
    body = body.slice(0, line.start) + converted + body.slice(line.end);
  }
  return body;
}
export function paperStatus(value: unknown) {
  return ({ 'want to read': 'planned', reading: 'reading', read: 'read' } as Record<string, string>)[text(value).toLowerCase()] ?? null;
}
// A key with a 0 in it cannot be a real Zotero key. Same picture, same key.
function pictureKey(path: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193) >>> 0;
  return '0' + hash.toString(36).toUpperCase().padStart(7, '0');
}
const colors: Record<HighlightColor, string> = { yellow: '#ffd400', orange: '#f19837', gray: '#aaaaaa', red: '#ff6666', green: '#5fb236', blue: '#2ea8e5', purple: '#a28ae5', magenta: '#e56eee' };
export function literatureNote(raw: string, paperId: string, importedAt: string) {
  const { properties, body } = splitVaultNote(raw);
  const meta = { ...properties };
  const notes: string[] = [];
  const annotations = new Map<string, ZoteroAnnotation>();
  const pictures = new Map<string, string>();
  const omitted = new Set<string>();
  const template = () => omitted.add('Template lines not brought in.');
  // Lines in the annotation list that no link has claimed yet: the start of a longer comment, or the user's own text.
  let pending: string[] = [];
  const flush = () => { notes.push(...pending); pending = []; };
  let blanks = 0;
  let inLegend = false;
  let commented: ZoteroAnnotation | undefined; // the last thing read, if it was a comment without a highlight
  let pdf: { line: string; groupId: number | null; key: string } | undefined;
  let persistent = false;
  let inAnnotations = false;
  let last: ZoteroAnnotation | undefined;
  const sourceLines = lines(body);
  for (let index = 0; index < sourceLines.length; index++) {
    const line = sourceLines[index]!;
    let s = line.text.trim();
    if (s === '%% begin notes %%') { persistent = true; continue; }
    if (s === '%% end notes %%') { persistent = false; continue; }
    if (persistent) {
      if (s === 'Write notes here!') omitted.add('Empty notes placeholder.');
      else notes.push(line.text);
      continue;
    }
    if (!s) {
      if (++blanks > 1) flush();
      else if (pending.length) pending.push('');
      continue;
    }
    const gap = blanks;
    blanks = 0;
    const above = commented;
    commented = undefined;
    if (s === '### Persistent Notes') { template(); continue; }
    if (/^###\s+Highlighter legends$/i.test(s)) { inLegend = true; template(); continue; }
    if (/^#+\s/.test(s)) inLegend = false;
    if (inLegend && /^(?:yellow|orange|gray|red|green|blue|purple|magenta)\s*-/i.test(s)) continue;
    if (s === 'Related::') { template(); continue; }
    const pdfLink = /^Zotero PDF Link:\s*\[[^\]]*\]\(zotero:\/\/select\/(?:library|groups\/([1-9]\d*))\/items\/([A-Z0-9]{8})\)$/.exec(s);
    if (pdfLink) { pdf = { line: line.text, groupId: pdfLink[1] ? Number(pdfLink[1]) : null, key: pdfLink[2]! }; continue; }
    const field = /^(?:[-*] )?(?:\*\*)?(Title|Year|Authors|Tags|DOI|Zotero|Zotero key|Venue|Citation key)(?:\*\*)?::?\s*(?:\*\*)?\s*(.*)$/i.exec(s);
    if (!inAnnotations && field) { meta[field[1]!.toLowerCase()] = field[2]!.replace(/^\[|\]$/g, ''); continue; }
    if (/^###\s+In-text annotations/i.test(s)) { inAnnotations = true; continue; }
    const date = /^%% Import Date:\s*(.*?)\s*%%$/.exec(s);
    if (date) { flush(); if (/^\d{4}-\d\d-\d\dT/.test(date[1]!)) importedAt = date[1]!; continue; }
    if (/<mark\b/i.test(s) && !/<\/mark>/i.test(s)) {
      const end = sourceLines.findIndex((candidate, i) => i > index && /<\/mark>/i.test(candidate.text));
      if (end >= 0) {
        const block = sourceLines.slice(index, end + 1).map(l => l.text).join('\n').trim();
        if (block.includes('zotero://open-pdf/')) { s = block; index = end; }
      }
    }
    // The label may not hold brackets: highlighted text often ends in "[12". The page may be "iv".
    const link = /\[([^[\]]+)\]\(zotero:\/\/open-pdf\/(library|groups\/(\d+))\/items\/([A-Z0-9]{8})\?page=([^&)\s]+)&annotation=([A-Z0-9]{8})\)/.exec(s);
    if (link && (!link[3] || Number(link[3]) > 0)) {
      const page = /^[1-9]\d*$/.test(link[5]!) ? Number(link[5]) : 1;
      const attachment = { groupId: link[3] ? Number(link[3]) : null, key: link[4]! };
      const key = link[6]!;
      const identity = (attachment.groupId === null ? '' : attachment.groupId + '/') + attachment.key + '/' + key;
      const mark = /<mark\s+class=["']hltr-([a-z]+)["']>([\s\S]*?)<\/mark>/i.exec(s);
      const color = mark && Object.hasOwn(colors, mark[1]!) ? mark[1] as HighlightColor : 'yellow';
      const content = s.replace(link[0], '').trim();
      last = annotations.get(identity) ?? { key, attachment, type: mark ? 'highlight' : 'note', color, colorHex: colors[color], text: '', comment: '', pageLabel: link[1]!.replace(/^Page\s+/i, ''), sortIndex: String(annotations.size).padStart(8, '0'), link: annotationLink(attachment, key, page), picture: null, tags: [] };
      if (mark) { last.text += (last.text ? '\n' : '') + mark[2]!.replace(/^"|"$/g, ''); last.type = 'highlight'; last.color = color; last.colorHex = colors[color]; }
      if (mark) flush();
      const comment = [...pending, (mark ? content.replace(mark[0], '') : content).replace(/!\[\[[^\]]+\]\]/g, '').trim()].join('\n').trim();
      pending = [];
      if (comment) last.comment += (last.comment ? '\n' : '') + comment;
      annotations.set(identity, last);
      const picture = /!\[\[([^\]]+\.(?:png|jpe?g|webp))\]\]/i.exec(content);
      if (picture) { pictures.set(identity, picture[1]!); last.type = 'image'; }
      else if (!mark && last.type === 'note') commented = last;
      continue;
    }
    const picture = /^!\[\[([^\]]+\.(?:png|jpe?g|webp))\]\]$/i.exec(s);
    if (picture) {
      // Directly under a comment: the comment is about this picture. Otherwise it is an annotation of its own.
      if (above && gap <= 1) { pictures.set(annotationIdentity(above), picture[1]!); above.type = 'image'; continue; }
      flush();
      const attachment = last?.attachment ?? (pdf && { groupId: pdf.groupId, key: pdf.key });
      if (!attachment) { omitted.add('Picture without a page link stayed as text.'); notes.push(line.text); continue; }
      const key = pictureKey(picture[1]!);
      const found = /image-(\d+)-[^/]*$/.exec(picture[1]!)?.[1];
      last = { key, attachment, type: 'image', color: 'yellow', colorHex: colors.yellow, text: '', comment: '', pageLabel: found ?? '', sortIndex: String(annotations.size).padStart(8, '0'), link: annotationLink(attachment, key, Number(found) || 1), picture: null, tags: [] };
      annotations.set(annotationIdentity(last), last);
      pictures.set(annotationIdentity(last), picture[1]!);
      continue;
    }
    if (last && /^Tags?\s*:/i.test(s)) { flush(); last.tags.push(...list(s.replace(/^Tags?\s*:\s*/i, ''))); continue; }
    (inAnnotations ? pending : notes).push(s.includes('\n') ? s : line.text);
  }
  flush();
  if (pdf && !annotations.size) notes.unshift(pdf.line);
  const imported: ImportedNote = { paperId, importedAt, tags: list(meta['tags'] ?? meta['Tags']), annotations: [...annotations.values()] };
  return { meta, imported, pictures, notes: notes.join('\n').trim(), omitted: [...omitted] };
}
