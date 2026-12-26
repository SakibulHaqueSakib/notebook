/** What every screen needs: the desk, the app-only calls, and where we are. */
import { createContext, useContext } from 'react';
import type { ClockTime, Desk, DraftSource, EditPlace, IsoDate, Meeting, NoteId, NoteKind, PaperRef, PdfWord, Shell } from '../../shared/types';

export type ScreenName = 'today' | 'tasks' | 'papers' | 'work' | 'meetings' | 'calendar' | 'thoughts' | 'summaries' | 'ailog' | 'drafts' | 'settings';

export interface Route {
  screen: ScreenName;
  /** The open note: work, meeting, thought, draft or summary; on calendar, the entry to open. */
  id?: NoteId;
  /** Date to show on the calendar screen. */
  date?: IsoDate;
  /** A file of the open draft to show, at that line. */
  place?: EditPlace;
  quote?: string;
  /** The word clicked on in the PDF, to mark near that line. */
  word?: PdfWord;
  /** The open paper (`papers`). */
  paper?: PaperRef;
  /** Show the graph, with this in the middle: a paper (`papers`), or any dot of the work's graph (`work`). */
  graph?: string;
  /** Opened from a graph: keep the graph behind it so Back returns there. */
  fromGraph?: boolean;
  /** A part of `settings` to show first. */
  section?: 'sync' | 'conflicts' | 'history' | 'desk' | 'calendars';
}

export type QuickKind = 'task' | 'thought' | 'meeting' | 'work' | 'event';

export interface EntryInit {
  /** Existing meeting or plain calendar entry to edit. */
  edit?: Meeting;
  kind?: 'meeting' | 'event';
  title?: string;
  date?: IsoDate;
  time?: ClockTime | null;
  end?: ClockTime | null;
  place?: string;
  with?: string[];
  repeat?: string | null;
  madeFrom?: NoteId | null;
  madeFromTitle?: string;
}

export interface AppValue {
  desk: Desk;
  shell: Shell;
  route: Route;
  go: (route: Route) => void;
  /** To where the user was before. */
  back: () => void;
  quickAdd: (kind?: QuickKind) => void;
  openEntry: (init?: EntryInit) => void;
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
      return paperId ? { screen: 'summaries', id } : { screen: 'settings', section: 'history' };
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

export function sourceRouteForDraft(id: NoteId, { at, quote }: DraftSource): Route {
  if (at.kind === 'paper') return { screen: 'papers', paper: { id: at.id } };
  // Linked files and PDFs are shown on the computer. Kept PDFs can also be read on the phone.
  return { screen: 'drafts', id, place: at, quote };
}
