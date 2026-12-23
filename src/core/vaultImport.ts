import { parseDocument } from 'yaml';
import { lines, type Properties } from './notes';
import { annotationLink } from './highlights';
import type { HighlightColor, ImportedNote, VaultCounts, ZoteroAnnotation } from '../shared/types';

export const emptyCounts = (): VaultCounts => ({ thoughts: 0, meetings: 0, work: 0, papers: 0, toExplore: 0, aiLog: 0, tasks: 0, highlights: 0, pictures: 0 });
export const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
export const list = (value: unknown): string[] => Array.isArray(value) ? value.map(text).filter(Boolean) : text(value).split(',').map(s => s.trim()).filter(Boolean);
export const wikiTarget = (value: unknown) => text(value).replace(/^\[\[|\]\]$/g, '').split('|')[0]!.replace(/\.md$/, '');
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
const colors: Record<HighlightColor, string> = { yellow: '#ffd400', orange: '#f19837', gray: '#aaaaaa', red: '#ff6666', green: '#5fb236', blue: '#2ea8e5', purple: '#a28ae5', magenta: '#e56eee' };
export function literatureNote(raw: string, paperId: string, importedAt: string) {
  const { properties, body } = splitVaultNote(raw);
  const meta = { ...properties };
  const notes: string[] = [];
  const annotations = new Map<string, ZoteroAnnotation>();
  const pictures = new Map<string, string>();
  const omitted: string[] = [];
  let persistent = false;
  let inAnnotations = false;
  let last: ZoteroAnnotation | undefined;
  for (const line of lines(body)) {
    const s = line.text.trim();
    if (s === '%% begin notes %%') { persistent = true; continue; }
    if (s === '%% end notes %%') { persistent = false; continue; }
    if (persistent) {
      if (s === 'Write notes here!') omitted.push('Empty notes placeholder.');
      else notes.push(line.text);
      continue;
    }
    const field = /^(?:[-*] )?(?:\*\*)?(Title|Year|Authors|Tags)(?:\*\*)?::?\s*(?:\*\*)?\s*(.*)$/i.exec(s);
    if (!inAnnotations && field) { meta[field[1]!.toLowerCase()] = field[2]!.replace(/^\[|\]$/g, ''); continue; }
    if (/^###\s+In-text annotations/i.test(s)) { inAnnotations = true; continue; }
    const date = /^%% Import Date:\s*(.*?)\s*%%$/.exec(s);
    if (date) { if (/^\d{4}-\d\d-\d\dT/.test(date[1]!)) importedAt = date[1]!; continue; }
    const link = /\[([^\]]+)\]\(zotero:\/\/open-pdf\/(library|groups\/(\d+))\/items\/([A-Z0-9]{8})\?page=(\d+)&annotation=([A-Z0-9]{8})\)/.exec(s);
    if (link && Number(link[5]) > 0 && (!link[3] || Number(link[3]) > 0)) {
      const attachment = { groupId: link[3] ? Number(link[3]) : null, key: link[4]! };
      const key = link[6]!;
      const identity = link[2] + '/' + key;
      const mark = /<mark class="hltr-([a-z]+)">([\s\S]*?)<\/mark>/.exec(s);
      const color = mark && Object.hasOwn(colors, mark[1]!) ? mark[1] as HighlightColor : 'yellow';
      const content = s.replace(link[0], '').trim();
      last = annotations.get(identity) ?? { key, attachment, type: mark ? 'highlight' : 'note', color, colorHex: colors[color], text: '', comment: '', pageLabel: link[1]!.replace(/^Page\s+/i, ''), sortIndex: String(annotations.size).padStart(8, '0'), link: annotationLink(attachment, key, Number(link[5])), picture: null, tags: [] };
      if (mark) { last.text += (last.text ? '\n' : '') + mark[2]!.replace(/^"|"$/g, ''); last.type = 'highlight'; }
      else if (content) last.comment += (last.comment ? '\n' : '') + content;
      annotations.set(identity, last);
      const picture = /!\[\[([^\]]+\.(?:png|jpe?g|webp))\]\]/i.exec(content);
      if (picture) { pictures.set(identity, picture[1]!); last.type = 'image'; }
      continue;
    }
    const picture = /^!\[\[([^\]]+\.(?:png|jpe?g|webp))\]\]$/i.exec(s);
    if (picture && last) { pictures.set([...annotations.entries()].find(([, a]) => a === last)![0], picture[1]!); last.type = 'image'; continue; }
    if (last && /^Tags?\s*:/i.test(s)) { last.tags.push(...list(s.replace(/^Tags?\s*:\s*/i, ''))); continue; }
    if (s) notes.push(line.text);
  }
  const imported: ImportedNote = { paperId, importedAt, tags: list(meta['tags'] ?? meta['Tags']), annotations: [...annotations.values()] };
  return { meta, imported, pictures, notes: notes.join('\n'), omitted };
}
