import type { Note, SearchHit } from '../shared/types';
export function searchNotes(notes: Note[], query: string): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return notes.flatMap(note => {
    const index = note.body.toLowerCase().indexOf(needle);
    if (index < 0 && !note.title.toLowerCase().includes(needle)) return [];
    return [{ id: note.id, ...(note.twin && { twin: note.twin }), kind: note.kind, title: note.title, snippet: note.body.slice(Math.max(0, index - 40), Math.max(0, index) + needle.length + 80).replace(/\s+/g, ' ').trim() }];
  });
}
