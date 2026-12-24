import { lines } from './notes';
import { placeIn } from './drafts';
import { linksIn } from './links';
import type { ParsedNote } from './notes';
import type { Task, TaskSourceKind, LineRef } from '../shared/types';

export function tasksIn(note: ParsedNote): Task[] {
  if (note.kind === 'summary') return [];
  const kind: TaskSourceKind = note.kind === 'tasks' ? 'loose' : note.kind === 'aiLog' ? 'ai' : note.kind;
  return lines(note.body).flatMap((line, i, all) => {
    const match = !line.fenced && /^(\s*- \[([ xX])\] )(.*)$/.exec(line.text);
    if (!match) return [];
    let text = match[3]!;
    const due = /(?:^|\s)due:(\d{4}-\d{2}-\d{2})(?=\s|$)/.exec(text)?.[1] ?? null;
    const doneOn = /(?:^|\s)done:(\d{4}-\d{2}-\d{2})(?=\s|$)/.exec(text)?.[1] ?? null;
    const place = note.kind === 'draft' ? placeIn(text, all[i + 1]?.text) : null;
    if (place) text = place.rest;
    const { rest: _rest, ...source } = place ?? { rest: '' };
    void _rest;
    const { links, rest } = linksIn(text);
    text = rest;
    return [{ ref: { noteId: note.id, line: line.line, text: line.text }, ...source, ...(links.length && { links }), text: text.replace(/(?:^|\s)(?:due|done):\d{4}-\d{2}-\d{2}(?=\s|$)/g, '').trim(), done: match[2]!.toLowerCase() === 'x', due, doneOn, source: { kind, noteId: note.id, title: note.title } }];
  });
}
export function changeLine(note: ParsedNote, ref: LineRef, replacement: string): string | null {
  const line = lines(note.body)[ref.line - 1];
  if (note.id !== ref.noteId || !line || line.fenced || line.text !== ref.text) return null;
  return note.raw.slice(0, note.bodyStart + line.start) + replacement + note.raw.slice(note.bodyStart + line.end);
}
/**
 * The note without this one line (and its line ending). `cut` put back at `at` gives the note as it
 * was, byte for byte.
 */
export function removeLine(note: ParsedNote, ref: LineRef): { raw: string; at: number; cut: string } | null {
  const line = lines(note.body)[ref.line - 1];
  if (note.id !== ref.noteId || !line || line.fenced || line.text !== ref.text) return null;
  let at = note.bodyStart + line.start;
  let end = note.bodyStart + line.end;
  // Where the words of a draft's edit came from stands under it, and goes with it.
  if (note.kind === 'draft') end += /^\r?\n {2}<!-- draft-source:\S+ -->/.exec(note.raw.slice(end))?.[0].length ?? 0;
  const after = /^\r?\n/.exec(note.raw.slice(end));
  if (after) end += after[0].length;
  // The last line has no ending of its own: take the one before it.
  else at -= /\r?\n$/.exec(note.raw.slice(note.bodyStart, at))?.[0].length ?? 0;
  return { raw: note.raw.slice(0, at) + note.raw.slice(end), at, cut: note.raw.slice(at, end) };
}
export function changeTask(ref: LineRef, property: 'due' | 'done', value: string | null): string {
  const pattern = new RegExp('(?:^|[ \\t])' + property + ':\\d{4}-\\d{2}-\\d{2}(?=\\s|$)', 'g');
  let text = ref.text.replace(pattern, '');
  if (property === 'done') text = text.replace(/\[[ xX]\]/, value ? '[x]' : '[ ]');
  return text + (value ? ' ' + property + ':' + value : '');
}
