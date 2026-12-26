import { isMap, isScalar, isSeq, parseDocument, stringify } from 'yaml';
import { ignoredPath } from './syncPlan';
import { LOOSE_TASKS_ID } from '../shared/app';
import type { Note, NoteKind } from '../shared/types';

const folders: Record<string, NoteKind> = { Thoughts: 'thought', Meetings: 'meeting', Work: 'work', Papers: 'paper', 'AI log': 'aiLog', Summaries: 'summary', Drafts: 'draft' };
export const kindOf = (path: string): NoteKind | undefined => path === 'Tasks.md' ? 'tasks' : /^(?:[^/]+)\/[^/]+\.md$/.test(path) && !path.includes('(conflict ') && !ignoredPath(path) ? folders[path.split('/')[0]!] : undefined;
/** The file a sync conflict copy was made from; other paths stay as they are. */
export const originalPath = (path: string) => path.replace(/ \(conflict [^/]*\)(?=\.[^./]*$|$)/, '');
/** The id a second file of one note has on the screens (`Twin`), and the id in the file. */
export const twinId = (id: string, path: string) => id + '?file=' + path;
export const ownId = (id: string) => id.split('?file=')[0]!;
export type Properties = Record<string, unknown>;
export interface ParsedNote extends Note {
  raw: string;
  properties: Properties;
  bodyStart: number;
  yamlStart: number;
  yamlEnd: number;
  /** Of two files with the same words, one goes with the next sync: nothing to choose. */
  settling?: boolean;
}
export const newline = (text: string) => text.includes('\r\n') ? '\r\n' : '\n';
const string = (v: unknown) => typeof v === 'string';
const strings = (v: unknown) => Array.isArray(v) && v.every(string);
const date = (v: unknown) => string(v) && /^\d{4}-\d{2}-\d{2}$/.test(v);
function valid(kind: NoteKind, p: Properties): boolean {
  // The id of Tasks.md would make a note the first file of the task list.
  if (!string(p['id']) || !p['id'] || p['id'] === LOOSE_TASKS_ID) return false;
  const optional = (key: string, predicate: (v: unknown) => boolean) => p[key] == null || predicate(p[key]);
  switch (kind) {
    case 'thought': return date(p['date']);
    case 'meeting': return date(p['date']) && optional('with', strings);
    case 'work': return ['now', 'next', 'later', 'done'].includes(String(p['status'])) && ['about', 'area'].every(k => optional(k, string)) && ['started', 'finished'].every(k => optional(k, date)) && optional('links', strings);
    case 'summary': return string(p['paper']) && ['notes', 'fullText'].includes(String(p['of'])) && string(p['at']) && string(p['source']);
    case 'paper': return optional('aiNotes', v => v === 'wanted') && optional('aiFullText', v => v === 'wanted') && string(p['title']) && ['authors', 'zoteroKeys', 'citekeys', 'tags', 'similar'].every(k => optional(k, strings)) && ['venue', 'doi', 'why'].every(k => optional(k, string)) && optional('year', v => Number.isInteger(v)) && optional('added', date) && optional('status', v => ['planned', 'reading', 'read'].includes(String(v)));
    case 'draft': return optional('kind', v => ['paper', 'report', 'thesis', 'slides', 'other'].includes(String(v))) && optional('status', v => ['writing', 'review', 'submitted', 'done'].includes(String(v))) && ['venue', 'work'].every(k => optional(k, string)) && optional('due', date);
    case 'aiLog': return string(p['when']) && string(p['done']) && ['check', 'project'].every(k => optional(k, string));
    default: return true;
  }
}
/** The title derived from a note's file name, without any id suffix used to separate equal names. */
export function fileTitle(path: string, id: string): string {
  const stem = path.split('/').at(-1)!.slice(0, -3);
  const suffix = id.length >= 8 ? ' ' + id.slice(0, 8) : '';
  return suffix && stem.length > suffix.length && stem.endsWith(suffix) ? stem.slice(0, -suffix.length) : stem;
}
export function parseNote(path: string, raw: string, version: string): ParsedNote | null {
  const kind = kindOf(path);
  if (!kind) return null;
  const stem = path.split('/').at(-1)!.slice(0, -3);
  const bom = raw.startsWith('\uFEFF') ? 1 : 0;
  if (kind === 'tasks') return { id: LOOSE_TASKS_ID, title: stem, kind, path, raw, body: raw.slice(bom), version, properties: {}, bodyStart: bom, yamlStart: 0, yamlEnd: 0 };
  const match = /^\uFEFF?---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(raw);
  if (!match || match.index !== 0) return null;
  const yamlStart = raw.indexOf('\n') + 1;
  const yamlEnd = yamlStart + match[1]!.length;
  const doc = parseDocument(match[1]!, { uniqueKeys: true });
  if (doc.errors.length || !isMap(doc.contents) || doc.contents.items.some(p => !isScalar(p.key) || typeof p.key.value !== 'string')) return null;
  let properties: Properties;
  try { properties = doc.toJS() as Properties; } catch { return null; }
  if (!valid(kind, properties)) return null;
  const id = properties['id'] as string;
  const shown = fileTitle(path, id);
  const named = kind === 'thought' || kind === 'meeting' || kind === 'work' || kind === 'draft';
  const title = kind === 'paper'
    ? properties['title'] as string
    : named && typeof properties['title'] === 'string' && properties['title']
      ? properties['title']
      : shown;
  return { id, title, kind, path, raw, version, properties, bodyStart: match[0].length, yamlStart, yamlEnd, body: raw.slice(match[0].length) };
}
export function createNote(properties: Properties, body: string): string {
  return '---\n' + stringify(properties) + '---\n' + body;
}
/** Only replace the value range. Missing properties are inserted before the closing marker. */
export function setProperty(note: ParsedNote, key: string, value: unknown): string {
  if (JSON.stringify(note.properties[key]) === JSON.stringify(value)) return note.raw;
  const yaml = note.raw.slice(note.yamlStart, note.yamlEnd);
  const doc = parseDocument(yaml, { keepSourceTokens: true });
  const pair = isMap(doc.contents) ? doc.contents.items.find(p => isScalar(p.key) && p.key.value === key) : undefined;
  const encode = (value: unknown, style?: string) => {
    if (typeof value === 'string' && style === 'QUOTE_SINGLE' && !/[\r\n]/.test(value)) return "'" + value.replace(/'/g, "''") + "'";
    if (typeof value === 'string' && style === 'PLAIN') {
      const candidate = stringify(value).trimEnd();
      if (!candidate.includes('\n')) return candidate;
    }
    return JSON.stringify(value);
  };
  const encoded = encode(value, isScalar(pair?.value) ? pair.value.type : undefined);
  const eol = newline(note.raw);
  if (!pair) return note.raw.slice(0, note.yamlEnd) + (/^[\w-]+$/.test(key) ? key : JSON.stringify(key)) + ': ' + encoded + eol + note.raw.slice(note.yamlEnd);
  const commentInRange = (start: number, end: number, token: unknown): boolean => {
    if (!token || typeof token !== 'object') return false;
    const source = token as { type?: string; offset?: number };
    if (source.type === 'comment' && source.offset !== undefined) return source.offset >= start && source.offset < end;
    return Object.values(source).some(child => commentInRange(start, end, child));
  };
  if (isSeq(pair.value) && Array.isArray(value) && pair.value.items.every(isScalar)) {
    const seq = pair.value;
    const items = seq.items.filter(isScalar);
    const range = seq.range;
    if (value.length && (items.length || seq.flow)) {
      let raw = note.raw;
      if (value.length > items.length) {
        const extra = value.slice(items.length).map(v => encode(v));
        const offset = seq.flow ? (items.at(-1)?.range[1] ?? range[1] - 1) : range[1];
        const indent = yaml.slice(yaml.lastIndexOf('\n', range[0] - 1) + 1, range[0]);
        const insertion = seq.flow ? (items.length ? ', ' : '') + extra.join(', ') : extra.map(v => indent + '- ' + v + eol).join('');
        raw = raw.slice(0, note.yamlStart + offset) + insertion + raw.slice(note.yamlStart + offset);
      } else if (value.length < items.length) {
        const kept: number[] = [];
        for (let i = 0, j = 0; i < items.length && j < value.length; i++) {
          const item = items[i];
          if (isScalar(item) && item.value === value[j]) { kept.push(i); j++; }
        }
        const blockCuttable = seq.flow || items.every((item, i) => kept.includes(i) || yaml.slice(yaml.lastIndexOf('\n', item.range[0] - 1) + 1, item.range[0]).includes('-'));
        if (kept.length === value.length && blockCuttable) {
          const keep = new Set(kept);
          for (let i = items.length - 1; i >= 0; i--) {
            if (keep.has(i)) continue;
            const start = seq.flow
              ? (kept.some(k => k > i) ? items[i]!.range[0] : items[i - 1]!.range[1])
              : yaml.lastIndexOf('\n', items[i]!.range[0] - 1) + 1;
            const end = seq.flow
              ? (kept.some(k => k > i) ? items[i + 1]!.range[0] : items[i]!.range[1])
              : (yaml.indexOf('\n', items[i]!.range[1]) + 1 || range[1]);
            if (commentInRange(start, end, pair.srcToken)) throw new Error('Cannot change this list without losing its comments.');
            raw = raw.slice(0, note.yamlStart + start) + raw.slice(note.yamlStart + end);
          }
          return raw;
        }
        const start = seq.flow ? items[value.length - 1]!.range[1] : yaml.lastIndexOf('\n', items[value.length]!.range[0] - 1) + 1;
        const end = seq.flow ? items.at(-1)!.range[1] : range[1];
        if (commentInRange(start, end, pair.srcToken)) throw new Error('Cannot change this list without losing its comments.');
        raw = raw.slice(0, note.yamlStart + start) + raw.slice(note.yamlStart + end);
      }
      for (let i = Math.min(items.length, value.length) - 1; i >= 0; i--) {
        const item = items[i]!;
        if (!isScalar(item) || !item.range || item.value === value[i]) continue;
        // Inside [ ], a plain comma or bracket would split the item: quote those.
        const style = seq.flow && item.type === 'PLAIN' && /[,[\]{}]/.test(String(value[i])) ? undefined : item.type;
        raw = raw.slice(0, note.yamlStart + item.range[0]) + encode(value[i], style) + raw.slice(note.yamlStart + item.range[1]);
      }
      return raw;
    }
  }
  const range = pair.value && 'range' in pair.value ? pair.value.range : undefined;
  if (!range) throw new Error('Cannot edit this property.');
  const [start, end] = range;
  if (isSeq(pair.value) && commentInRange(start, end, pair.srcToken)) throw new Error('Cannot change this list without losing its comments.');
  const keyEnd = isScalar(pair.key) ? pair.key.range[1] : start;
  const prefix = yaml.slice(keyEnd, start);
  // Block values start on a new line. Keep the key and its comments, with an indented flow value.
  // A list may stand at the margin (`- a`); what replaces it may not.
  const replacement = (start === end && !prefix.endsWith(' ') || prefix.endsWith('\n') ? ' ' : '') + encoded + (start === end && yaml[start] === '#' ? ' ' : '') + (yaml.slice(start, end).endsWith('\n') ? eol : '');
  return note.raw.slice(0, note.yamlStart + start) + replacement + note.raw.slice(note.yamlStart + end);
}
/** Remove an optional property without serializing its neighbours or dropping comments. */
export function unsetProperty(note: ParsedNote, key: string): string {
  const yaml = note.raw.slice(note.yamlStart, note.yamlEnd);
  const doc = parseDocument(yaml, { keepSourceTokens: true });
  if (!isMap(doc.contents)) return note.raw;
  const items = doc.contents.items;
  const index = items.findIndex(p => isScalar(p.key) && p.key.value === key);
  if (index < 0) return note.raw;
  const pair = items[index]!;
  if (!isScalar(pair.key) || (!isScalar(pair.value) && !isSeq(pair.value) && !isMap(pair.value))) throw new Error('Cannot clear this property.');
  let start = pair.key.range[0], end = pair.value.range[1];
  // A flow map needs one comma removed with the pair.
  if (doc.contents.flow) {
    const before = pair.srcToken?.start.find(t => t.type === 'comma');
    const after = items[index + 1]?.srcToken?.start.find(t => t.type === 'comma');
    if (before) start = before.offset;
    else if (after) end = after.offset + 1;
  } else {
    const lineEnd = /^[ \t]*\r?\n/.exec(yaml.slice(end));
    if (lineEnd) end += lineEnd[0].length;
  }
  const comments: string[] = [];
  function keepComments(token: unknown) {
    if (!token || typeof token !== 'object') return;
    const t = token as { type?: string; offset?: number; source?: string };
    if (t.type === 'comment' && t.offset !== undefined && t.offset >= start && t.offset < end && t.source) comments.push(t.source);
    else Object.values(token).forEach(keepComments);
  }
  keepComments(pair.srcToken);
  const replacement = comments.length ? comments.join(newline(note.raw)) + newline(note.raw) : '';
  return note.raw.slice(0, note.yamlStart + start) + replacement + note.raw.slice(note.yamlStart + end);
}
export const setBody = (note: ParsedNote, body: string) => note.raw.slice(0, note.bodyStart) + body;
export interface BodyLine { line: number; text: string; start: number; end: number; fenced: boolean }
export function lines(body: string): BodyLine[] {
  let fence = '';
  let offset = 0;
  return body.split(/\r?\n/).map((text, i) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    const fenced = !!fence || !!marker;
    if (marker) {
      if (!fence) fence = marker[1]!;
      else if (marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = '';
    }
    const start = offset;
    const end = start + text.length;
    offset = end + (body.slice(end, end + 2) === '\r\n' ? 2 : 1);
    return { line: i + 1, text, start, end, fenced };
  });
}
const paperHeadings = ['My notes', 'To do', 'To explore'];
const appHeadings = [...paperHeadings, 'Notes', 'Decided'];
export function section(body: string, heading: string, headings = heading === 'My notes' || heading === 'To explore' ? paperHeadings : appHeadings): { start: number; end: number } | null {
  const all = lines(body);
  const index = all.findIndex(l => !l.fenced && l.text.trimEnd() === '## ' + heading);
  if (index < 0) return null;
  const start = all[index + 1]?.start ?? body.length;
  const end = all.slice(index + 1).find(l => !l.fenced && headings.some(h => h !== heading && l.text.trimEnd() === '## ' + h))?.start ?? body.length;
  return { start, end };
}
export function appendSection(body: string, heading: string | null, text: string, headings = heading === 'My notes' || heading === 'To explore' ? paperHeadings : appHeadings): string {
  const eol = newline(body);
  const target = heading ? section(body, heading, headings) : { start: 0, end: body.length };
  if (!target) return body + (body ? (body.endsWith('\n') ? eol : eol + eol) : '') + '## ' + heading + eol + text + eol;
  const before = body.slice(0, target.end);
  return before + (before && !before.endsWith('\n') ? eol : '') + text + eol + body.slice(target.end);
}

export function paperSection(body: string, heading: string) {
  return section(body, heading, paperHeadings);
}
export function paperSectionText(text: string): string {
  if (lines(text + '\n').at(-1)?.fenced) throw new Error('Close the code block before saving.');
  let result = text;
  for (const line of lines(text).reverse()) {
    if (!line.fenced && paperHeadings.some(h => line.text.trimEnd() === '## ' + h)) {
      result = result.slice(0, line.start) + '#' + result.slice(line.start);
    }
  }
  return result;
}
/** Old notes may leave a code block open, which would swallow every part after it. */
export function closeFence(text: string): string {
  if (!lines(text + '\n').at(-1)?.fenced) return text;
  for (const [marker] of text.matchAll(/(?<=^ {0,3})(`{3,}|~{3,})/gm)) {
    const closed = text + '\n' + marker;
    if (!lines(closed + '\n').at(-1)?.fenced) return closed;
  }
  return text;
}
export function appendPaperSection(body: string, heading: string, text: string): string {
  return appendSection(body, heading, paperSectionText(text), paperHeadings);
}
