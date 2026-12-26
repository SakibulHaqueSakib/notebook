import { originalPath, parseNote } from '../../core/notes';
import { plural, shortDate } from '../parts/format';

/** `Meetings/Lab meeting.md` as `Lab meeting (Meetings)`: the user picks by these, so they must be told apart. */
export function friendlyName(path: string): string {
  const version = /^Drafts\/versions\/[^/]+\/([^/]+)$/.exec(path);
  if (version) return `${version[1]} (kept version of a draft)`;
  const parts = path.split('/');
  const name = parts.pop()!.replace(/\.(md|json)$/, '');
  return parts.length ? `${name} (${parts.join(', ')})` : name;
}

const LABELS: Record<string, string> = {
  aiNotes: 'Summarise my notes',
  aiFullText: 'Summarise the paper',
  citekeys: 'Citation keys',
  doi: 'DOI',
  similar: 'Similar papers',
  zoteroKeys: 'Zotero',
  work: 'Linked work',
  at: 'Made',
  of: 'Summary of',
  when: 'When',
};
/** Ids and hashes: nothing to read, so only that they are there, and only where the two differ. */
const INNER = ['similar', 'zoteroKeys', 'work', 'paper', 'source'];
const isEmpty = (value: unknown) => value == null || value === '' || (Array.isArray(value) && !value.length);
export const propertyName = (key: string) => LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
export function shown(key: string, value: unknown): string {
  if (isEmpty(value)) return 'None';
  if (INNER.includes(key)) return Array.isArray(value) ? plural(value.length, 'link') : 'Set';
  const text = Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : JSON.stringify(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return shortDate(text);
  return key === 'status' || key === 'kind' ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}
export interface Readable {
  properties: { key: string; label: string; value: string; changed: boolean }[];
  words: string;
}
/** A note as people read it, beside another version of it. What is no note, or cannot be read, is all words. */
export function readable(path: string, text: string, other: string): Readable {
  const note = parseNote(originalPath(path), text, '');
  if (!note) return { properties: [], words: text };
  const there = parseNote(originalPath(path), other, '')?.properties ?? {};
  const properties = [...new Set([...Object.keys(note.properties), ...Object.keys(there)])].sort().flatMap((key) => {
    const [value, theirs] = [note.properties[key], there[key]];
    const changed = !(isEmpty(value) && isEmpty(theirs)) && JSON.stringify(value) !== JSON.stringify(theirs);
    if (key === 'id' || (INNER.includes(key) ? !changed : isEmpty(value) && isEmpty(theirs))) return [];
    return [{ key, label: propertyName(key), value: shown(key, value), changed }];
  });
  return { properties, words: note.body };
}

export const AGENT_CHOICES = [
  ['off', 'Off', 'Agents cannot see or change anything.'],
  ['read', 'Can read', 'Agents can read your notes and may send what they read to their AI provider.'],
  [
    'write',
    'Can read and change',
    'Agents can read and change notes, never delete. You can undo changes in the AI log. What they read may go to their AI provider.',
  ],
  [
    'full',
    'Full access',
    'Agents can also remove notes and tasks, edit every note, and add drafts with their folders. What they remove is kept in Older versions, and you can undo it in the AI log. What they read may go to their AI provider.',
  ],
] as const;
