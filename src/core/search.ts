import { linkName } from './links';
import type { Note, NoteId, SearchHit, Task } from '../shared/types';

/** 0 = exact name or title, 1 = begins with the words, 2 = holds them, 3 = in body text only. */
export type MatchRank = 0 | 1 | 2 | 3;

export function textRank(text: string, needle: string): MatchRank | null {
  if (!needle) return null;
  const lower = text.toLowerCase();
  if (lower === needle) return 0;
  if (lower.startsWith(needle)) return 1;
  if (lower.includes(needle)) return 2;
  return null;
}

/** Rank a file path against `needle`, checking both its file name and its full path. */
export function fileRank(file: string, needle: string): MatchRank | null {
  const name = linkName(file);
  const a = textRank(name, needle);
  const b = name === file ? null : textRank(file, needle);
  if (a === null) return b;
  if (b === null) return a;
  return a < b ? a : b;
}

export function searchNotes(notes: Note[], query: string): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const found: { hit: SearchHit; rank: MatchRank }[] = [];
  for (const note of notes) {
    const titleRank = textRank(note.title, needle);
    const index = note.body.toLowerCase().indexOf(needle);
    if (titleRank === null && index < 0) continue;
    found.push({
      rank: titleRank ?? 3,
      hit: {
        id: note.id,
        ...(note.twin && { twin: note.twin }),
        kind: note.kind,
        title: note.title,
        snippet: note.body.slice(Math.max(0, index - 40), Math.max(0, index) + needle.length + 80).replace(/\s+/g, ' ').trim(),
      },
    });
  }
  found.sort((a, b) => a.rank - b.rank || (a.rank < 3 ? a.hit.title.length - b.hit.title.length : 0));
  return found.map(f => f.hit);
}

export interface DraftFilesList {
  id: NoteId;
  title: string;
  files: string[];
}

export type PaletteMatch =
  | { kind: 'note'; rank: MatchRank; nameLen: number; hit: SearchHit }
  | { kind: 'task'; rank: MatchRank; nameLen: number; done: boolean; task: Task }
  | { kind: 'draftFile'; rank: MatchRank; nameLen: number; draftId: NoteId; draftTitle: string; file: string }
  | { kind: 'linkedFile'; rank: MatchRank; nameLen: number; file: string; line: number | null; source: Task['source'] }
  | { kind: 'command'; rank: MatchRank; nameLen: number; index: number };

const LIMITS = { notes: 20, tasks: 15, draftFiles: 15, linkedFiles: 10, total: 40 } as const;

const doneOf = (m: PaletteMatch) => (m.kind === 'task' && m.done ? 1 : 0);

/**
 * Rank and combine Ctrl+K results across notes, tasks, draft files, linked files and commands.
 * Best match first (exact -> begins with -> holds -> body text). Each note, task, draft file and
 * linked file appears at most once; a task and the note it stands in are two separate things.
 */
export function rankPalette(
  query: string,
  sources: {
    hits: readonly SearchHit[];
    tasks: readonly Task[];
    draftFiles: readonly DraftFilesList[];
    commands: readonly string[];
  },
): PaletteMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const seenNotes = new Set<string>();
  const notes: PaletteMatch[] = [];
  for (const hit of sources.hits) {
    // Loose tasks from Tasks.md are listed one by one below.
    if (hit.kind === 'tasks' || seenNotes.has(hit.id)) continue;
    seenNotes.add(hit.id);
    const rank = textRank(hit.title, needle) ?? 3;
    notes.push({ kind: 'note', rank, nameLen: hit.title.length, hit });
  }
  notes.sort((a, b) => a.rank - b.rank || (a.rank < 3 ? a.nameLen - b.nameLen : 0));

  const tasks: PaletteMatch[] = [];
  const linkedMap = new Map<string, { file: string; line: number | null; source: Task['source'] }>();
  for (const task of sources.tasks) {
    const rank = textRank(task.text, needle);
    if (rank !== null) tasks.push({ kind: 'task', rank, nameLen: task.text.length, done: task.done, task });
    for (const link of task.links ?? []) {
      if (!('file' in link)) continue;
      // Same file through two tasks is one result; Windows drive paths ignore case.
      const key = /^[A-Za-z]:/.test(link.file) ? link.file.toLowerCase() : link.file;
      const prev = linkedMap.get(key);
      if (!prev) linkedMap.set(key, { file: link.file, line: link.line, source: task.source });
      else if (prev.line !== link.line) prev.line = null;
    }
  }
  tasks.sort((a, b) => a.rank - b.rank || doneOf(a) - doneOf(b) || a.nameLen - b.nameLen);

  const linkedFiles: PaletteMatch[] = [];
  for (const entry of linkedMap.values()) {
    const rank = fileRank(entry.file, needle);
    if (rank !== null) linkedFiles.push({ kind: 'linkedFile', rank, nameLen: linkName(entry.file).length, ...entry });
  }
  linkedFiles.sort((a, b) => a.rank - b.rank || a.nameLen - b.nameLen);

  const seenDraftFiles = new Set<string>();
  const draftFiles: PaletteMatch[] = [];
  for (const { id, title, files } of sources.draftFiles) {
    for (const file of files) {
      const key = id + '\0' + file;
      if (seenDraftFiles.has(key)) continue;
      const rank = fileRank(file, needle);
      if (rank !== null) {
        seenDraftFiles.add(key);
        draftFiles.push({ kind: 'draftFile', rank, nameLen: linkName(file).length, draftId: id, draftTitle: title, file });
      }
    }
  }
  draftFiles.sort((a, b) => a.rank - b.rank || a.nameLen - b.nameLen);

  const commands: PaletteMatch[] = [];
  for (let index = 0; index < sources.commands.length; index++) {
    const label = sources.commands[index]!;
    const rank = textRank(label, needle);
    if (rank !== null) commands.push({ kind: 'command', rank, nameLen: label.length, index });
  }

  const combined = [
    ...notes.slice(0, LIMITS.notes),
    ...tasks.slice(0, LIMITS.tasks),
    ...draftFiles.slice(0, LIMITS.draftFiles),
    ...linkedFiles.slice(0, LIMITS.linkedFiles),
    ...commands,
  ];
  combined.sort((a, b) => a.rank - b.rank || doneOf(a) - doneOf(b) || (a.rank < 3 ? a.nameLen - b.nameLen : 0));
  return combined.slice(0, LIMITS.total);
}
