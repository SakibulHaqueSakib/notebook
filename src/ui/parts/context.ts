/** What every screen needs: the desk, the app-only calls, and where we are. */
import { createContext, useContext } from 'react';
import type { Desk, EditPlace, NoteId, NoteKind, PaperRef, Shell } from '../../shared/types';

export type ScreenName = 'today' | 'tasks' | 'papers' | 'work' | 'meetings' | 'thoughts' | 'ailog' | 'drafts' | 'settings';

export interface Route {
  screen: ScreenName;
  /** The open note: work, meeting, thought or draft. */
  id?: NoteId;
  /** A file of the open draft to show, at that line. */
  place?: EditPlace;
  /** The open paper (`papers`). */
  paper?: PaperRef;
  /** Show the graph, with this paper in the middle (`papers`). */
  graph?: NoteId;
  /** A part of `settings` to show first. */
  section?: 'sync' | 'conflicts' | 'history' | 'desk';
}

export type QuickKind = 'task' | 'thought' | 'meeting' | 'work';

export interface AppValue {
  desk: Desk;
  shell: Shell;
  route: Route;
  go: (route: Route) => void;
  quickAdd: (kind?: QuickKind) => void;
}

export const AppContext = createContext<AppValue | null>(null);

export function useApp(): AppValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('No app around this screen.');
  return value;
}

/** "Open source note": where a note of this kind is shown. */
export function noteRoute(kind: NoteKind, id: NoteId, paperId?: NoteId): Route {
  switch (kind) {
    case 'work':
      return { screen: 'work', id };
    case 'meeting':
      return { screen: 'meetings', id };
    case 'thought':
      return { screen: 'thoughts', id };
    case 'summary':
      return paperId ? { screen: 'papers', paper: { id: paperId } } : { screen: 'settings', section: 'history' };
    case 'paper':
      return { screen: 'papers', paper: { id } };
    case 'aiLog':
      return { screen: 'ailog', id };
    case 'draft':
      return { screen: 'drafts', id };
    case 'tasks':
      return { screen: 'tasks' };
  }
}
