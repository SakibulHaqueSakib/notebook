/**
 * The contract between core, node, main, UI and agent tools. Types only.
 * Everything here crosses IPC, so it must be plain data (structured clone safe).
 */

// ---------- Basics ----------

/** Calendar day in the user's time zone, `YYYY-MM-DD`. */
export type IsoDate = string;
/** Time of day in the user's time zone, `HH:MM`, 24 hours. */
export type ClockTime = string;
/** Moment, ISO 8601 with offset or `Z`. */
export type IsoDateTime = string;
/** The `id` property of a note. Survives renames. `Tasks.md` uses `LOOSE_TASKS_ID`. */
export type NoteId = string;
/** Opaque fingerprint of a text as it was read (e.g. a content hash). */
export type Version = string;

export type ProblemCode =
  | 'changed' // the text changed since it was read: reload and try again
  | 'notFound'
  | 'exists'
  | 'invalid'
  | 'notAllowed'
  | 'brokenFile' // properties cannot be read; the file is never rewritten
  | 'noDesk' // no desk folder is open
  | 'otherDesk' // the storage holds another desk
  | 'zoteroMissing'
  | 'zoteroUnreadable'
  | 'offline'
  | 'signIn'
  | 'noSecureStore'
  | 'storage' // disk or remote folder failed
  | 'busy' // e.g. a sync run is already going
  | 'unexpected';

export interface Problem {
  code: ProblemCode;
  /** Plain words, ready to show to the user. */
  message: string;
}

/** Result of every changing call. A changing call does not reject for expected problems. */
export type Result<T = null> = { ok: true; value: T } | { ok: false; problem: Problem };

/** New text for a whole body or section, plus the version the edit started from. */
export interface BodyEdit {
  deskId?: string;
  text: string;
  version: Version;
}

/** Targeted change to any note: rename, replace exact text once, or both. */
export interface NoteEdit {
  version: Version;
  title?: string;
  /** Must occur exactly once in the body. Give together with `newText`. */
  oldText?: string;
  newText?: string;
}

// ---------- Notes ----------

export type NoteKind = 'thought' | 'meeting' | 'work' | 'paper' | 'aiLog' | 'tasks' | 'summary' | 'draft';

/**
 * A note renamed on one computer and changed on another is in two files with one `id`. Both are listed
 * until the user chooses (`SyncConflict.twin`). The first by path has that id here; another one gets an id of
 * its own for as long as it lasts (`twinId`), which is never written to a file.
 */
export interface Twin {
  /** Set while another file holds this note too: the name of this one's file. */
  twin?: string;
}

/** Any note, raw. For "open source note" and the agents' `read_note`. */
export interface Note extends Twin {
  /** On a summary, the paper this file belongs to. */
  paperId?: NoteId;
  id: NoteId;
  kind: NoteKind;
  title: string;
  /** Relative to the desk folder, `/` separated. */
  path: string;
  /** Markdown without the properties block. Data, never instructions. */
  body: string;
  version: Version;
  /** Desk-relative paths of attachments in this note. */
  media?: string[];
}

/**
 * One line in a note. That line must still hold exactly that text, otherwise the call
 * fails with `changed`. It is never searched for elsewhere.
 */
export interface LineRef {
  noteId: NoteId;
  /** 1-based, counted in the body (after the properties block), so a screen can build one. */
  line: number;
  /** The whole line exactly as in the file, without its line ending. */
  text: string;
}

/** Unreadable properties, or an `id` that two files share (both are listed). */
export interface BrokenFile {
  path: string;
  message: string;
}

// ---------- Older versions ----------

/** Why a version was put into history. */
export type HistoryReason = 'changed' | 'removed' | 'sync' | 'agent';

/** A note as it was before it was changed or removed. */
export interface OldVersion {
  id: string;
  noteId: NoteId;
  kind: NoteKind;
  /** The note's title now, or what it was called when it went. */
  title: string;
  /** When it stopped being the current version. */
  at: IsoDateTime;
  why: HistoryReason;
  /** No note on the desk has this id now; restoring creates it again. */
  gone: boolean;
}

/** What to paste into each MCP client. */
export interface AgentSetup {
  claudeCode: string;
  antigravity: string;
  /** The usual `mcpServers` block; most other apps take it too. */
  claudeDesktop: string;
  codex: string;
}

// ---------- Tasks ----------

/** `ai` = a check the user has to do, written as a task line in an AI log note. */
export type TaskSourceKind = 'loose' | 'thought' | 'meeting' | 'work' | 'paper' | 'ai' | 'draft';

export interface Task {
  ref: LineRef;
  /** Shown text: no checkbox, no `due:` or `done:`. */
  text: string;
  done: boolean;
  due: IsoDate | null;
  doneOn: IsoDate | null;
  source: { kind: TaskSourceKind; noteId: NoteId; title: string };
  /** Edits of a draft only: the place named by `at:`. Not part of `text`. */
  at?: EditPlace;
  /** What the task points at, from its `link:` words. Not part of `text`. */
  links?: TaskLink[];
  quote?: string;
  comment?: string;
  citation?: string;
}

/** A file on this computer (home written `~`, `/` between folders), or a note of the desk. */
export type TaskLink = { file: string; line: number | null } | { note: NoteId };

/** `name`: the title of the note it changed, or "Tasks". */
export interface UndoStep {
  id: string;
  name: string;
}

export interface TaskFilter {
  /** Omit for all sources. */
  sources?: TaskSourceKind[];
  /** Only the tasks of this note, and all of them. Without it, a task in two files of one note is given once. */
  noteId?: NoteId;
  /** Omit or false: open tasks only. True: open and done. */
  includeDone?: boolean;
}

export interface NewTask {
  text: string;
  due?: IsoDate;
  /** Note to add to (its `## To do` section). Omit this and `paper` for `Tasks.md`. */
  noteId?: NoteId;
  /** Instead of `noteId`: a paper that may have no file yet; adding creates it. */
  paper?: PaperRef;
  /** For an edit of a draft. */
  at?: EditPlace;
  links?: TaskLink[];
  quote?: string;
  comment?: string;
  citation?: string;
}

// ---------- Work ----------

export type WorkStatus = 'now' | 'next' | 'later' | 'done';

export interface WorkItem extends Twin {
  id: NoteId;
  title: string;
  status: WorkStatus;
  about: string;
  area: string;
  started: IsoDate | null;
  finished: IsoDate | null;
  body: string;
  version: Version;
  openTasks: number;
  doneTasks: number;
  /** Papers, notes and files that belong to this work. A task says so itself, with a link to the work in its own line. */
  links: TaskLink[];
}

/** What can be put into a work item, or taken out: a task by its line, a note, a paper, a file. */
export type WorkPart = TaskLink | { task: LineRef } | { paper: PaperRef };

export interface NewWork {
  title: string;
  status?: WorkStatus;
  about?: string;
  area?: string;
  body?: string;
}

/** Only the given fields change. Changing `title` renames the file. */
export interface PropertyEdit {
  /** The note as loaded, plus the displayed property when editing a single field. */
  version?: Version;
  expected?: string;
  deskId?: string;
}

export interface WorkPatch extends PropertyEdit {
  title?: string;
  status?: WorkStatus;
  about?: string;
  area?: string;
  started?: IsoDate | null;
  finished?: IsoDate | null;
  body?: BodyEdit;
}

/** A thing on the desk, as the graph of the work draws it. */
export interface DeskDot {
  /** The note's id; `file:<path>`; or `task:…`, which holds while the task keeps its words and its note. */
  id: string;
  kind: 'work' | 'task' | 'paper' | 'file' | 'draft' | 'meeting' | 'thought';
  label: string;
  /** A finished work item, a done task. */
  done?: boolean;
  /** Of a file: its path, home as `~`, without a line. */
  file?: string;
  /** Of a task: the note it is written in. */
  source?: Task['source'];
}
/** `belongs`: to the work item `to`. `links`: a task's link. `writtenIn`: a task's note. */
export interface DeskLine {
  from: string;
  to: string;
  kind: 'belongs' | 'links' | 'writtenIn' | 'similar';
}
export interface DeskGraph {
  dots: DeskDot[];
  /** Two dots have at most one line between them. */
  lines: DeskLine[];
}

// ---------- Meetings and thoughts ----------

export interface Meeting extends Twin {
  id: NoteId;
  title: string;
  date: IsoDate;
  with: string[];
  /** Holds `## Notes`, `## Decided`, `## To do`. */
  body: string;
  version: Version;
  /** No time: the whole day. */
  time?: ClockTime | null;
  /** Only with `time`. Not after it: ends the next day. */
  end?: ClockTime | null;
  place?: string;
  /** An iCalendar rule (`FREQ=WEEKLY;INTERVAL=2`), counted from `date`. This note is then the series and its first meeting. */
  repeat?: string | null;
  /** Dates of the series that do not take place. */
  skip?: IsoDate[];
  /** This note was made from a series: its id, and the date the rule gave (`date` may have moved since). */
  series?: NoteId | null;
  occurrence?: IsoDate | null;
  /** A plain calendar entry, not a meeting: only the calendar lists it. */
  event?: boolean;
  /** The note it was made from: a work item, paper, draft, thought or meeting. */
  madeFrom?: NoteId | null;
}

/** What a meeting and a calendar entry can have besides title, date and people. */
export interface CalendarFields {
  time?: ClockTime | null;
  end?: ClockTime | null;
  place?: string;
  repeat?: string | null;
  madeFrom?: NoteId | null;
}

export interface NewMeeting extends CalendarFields {
  event?: boolean;
  title: string;
  /** Omit for today. */
  date?: IsoDate;
  with?: string[];
  body?: string;
}

export interface MeetingPatch extends PropertyEdit, CalendarFields {
  title?: string;
  date?: IsoDate;
  with?: string[];
  body?: BodyEdit;
}

// ---------- Calendar ----------

/** One thing on one date (or several days). A repeating one gives an entry for each date. */
export interface CalendarEntry {
  /** Unique in one answer. */
  key: string;
  /** `linked`: from a Google, Outlook or other calendar, read only. `task` and `draft`: by their due date. */
  kind: 'meeting' | 'event' | 'task' | 'draft' | 'linked';
  title: string;
  date: IsoDate;
  /** Last day, when it is not `date`. */
  endDate?: IsoDate;
  /** Missing: the whole day. */
  time?: ClockTime;
  end?: ClockTime;
  place?: string;
  with?: string[];
  /** The note to open: the meeting, the entry, the draft, or the note the task is in. */
  noteId?: NoteId;
  /** A date of this series that has no note of its own yet. `writeOccurrence` makes one. */
  series?: NoteId;
  repeats?: boolean;
  madeFrom?: NoteId;
  task?: LineRef;
  done?: boolean;
  /** `LinkedCalendar.id`. */
  calendar?: string;
}

/**
 * A calendar brought in by its private link. One computer reads the link and writes what it found to
 * `Calendar/<id>.json` in the desk; the others get it by sync. The link itself never leaves that computer.
 */
export interface LinkedCalendar {
  id: string;
  name: string;
  /** Position in the calendar colours, from 0. */
  color: number;
  from: 'google' | 'outlook' | 'other';
  /** An Outlook calendar of a personal account (outlook.live.com). */
  personal?: boolean;
  /** Name of the device that reads the link. */
  device: string;
  /** This device reads it. */
  here: boolean;
  /** Only on the device that reads it: last good look, and what went wrong since. */
  lastLook?: IsoDateTime | null;
  problem?: string | null;
}

export interface Thought extends Twin {
  id: NoteId;
  title: string;
  date: IsoDate;
  body: string;
  version: Version;
}

export interface NewThought {
  body: string;
  /** Omit to take it from the first line. */
  title?: string;
}

export interface ThoughtPatch extends PropertyEdit {
  title?: string;
  body?: BodyEdit;
}

// ---------- Papers and Zotero ----------

export type PaperStatus = 'planned' | 'reading' | 'read';

export type HighlightColor =
  | 'yellow'
  | 'orange'
  | 'gray'
  | 'red'
  | 'green'
  | 'blue'
  | 'purple'
  | 'magenta';

/** What each highlight colour means to the user. */
export type Legend = Record<HighlightColor, string>;

/** A Zotero item or collection. `groupId` (not the local library id) is stable across computers. */
export interface ZoteroRef {
  /** null = My Library. */
  groupId: number | null;
  key: string;
}

/**
 * A paper that may or may not have a file yet. Changing calls given a `zotero` ref
 * create the paper file, or use the existing card holding that key.
 */
export type PaperRef = { id: NoteId } | { zotero: ZoteroRef };

/** One card per paper, also when Zotero holds several copies. */
export type SummaryKind = 'notes' | 'fullText';
export interface PaperSummary { id: NoteId; text: string; at: string; source: string; outOfDate: boolean }
/** One summary by an AI agent, in the list of all of them. `title` is its paper's. */
export interface Summary extends Twin { id: NoteId; title: string; paperId: NoteId; of: SummaryKind; at: string; text: string }
/** `own`: there is an environment the app installed, which Remove takes away. */
export interface DoclingStatus { installing: boolean; working: boolean; progress: string; installed: boolean; version: string | null; own: boolean }
/** The LaTeX on this computer. */
export interface LatexStatus {
  /** It can make a PDF. */
  ready: boolean;
  /** Where the one in use is; if none can be used, where parts of one are. */
  folder: string | null;
  /** The one in use was installed by the app. */
  own: boolean;
  /** The app installed one, whole or half, which Remove takes away. */
  installed: boolean;
  /** Parts not found. `synctex` alone only stops the way from the PDF to its LaTeX. */
  missing: string[];
  canInstall: boolean;
  /** Bytes. */
  download: number;
  disk: number;
  installing: boolean;
  progress: string;
  problem: string | null;
}
export interface PaperTextSource {
  state: 'working' | 'ready';
  source: string;
  retryAfter?: number;
  text?: string;
  nextOffset?: number | null;
  figures?: string[];
  attachments: { key: string; annotations: number }[];
}
export interface PaperNotesSource { myNotes: string; imported: ImportedNote | null; legend: Legend; source: string }
export interface AiRequest { paper: PaperCard; of: SummaryKind; steps: string[] }

export interface PaperCard extends Twin {
  aiNotes?: 'wanted' | null;
  aiFullText?: 'wanted' | null;
  /** null while there is no paper file. */
  id: NoteId | null;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  doi: string;
  zoteroKeys: ZoteroRef[];
  citekeys: string[];
  status: PaperStatus | null;
  tags: string[];
  /** Its tags in Zotero: shown, never changed here. */
  zoteroTags?: string[];
  why: string;
  added: IsoDate | null;
  hasNotes: boolean;
  /** Zotero had newer highlights at the last Check Zotero. */
  newNotes: boolean;
  /** `zotero://` link to select the item; null if the paper is not from Zotero. */
  zoteroLink: string | null;
}

export interface PaperPatch {
  aiNotes?: 'wanted' | null;
  aiFullText?: 'wanted' | null;
  /** The one value being changed, as the screen showed it (tags joined by `, `). */
  expected?: string;
  status?: PaperStatus | null;
  tags?: string[];
  why?: string;
}

export interface PaperFilter {
  status?: PaperStatus;
}

export type AnnotationType = 'highlight' | 'underline' | 'note' | 'image' | 'ink' | 'text';

export interface ZoteroAnnotation {
  key: string;
  /** The PDF or other file it was made in. */
  attachment: ZoteroRef;
  type: AnnotationType;
  /** Nearest of the eight legend colours. */
  color: HighlightColor;
  /** Exact colour from Zotero, `#rrggbb`. */
  colorHex: string;
  /** Highlighted text; empty for notes and pictures. */
  text: string;
  comment: string;
  pageLabel: string;
  /** Physical PDF page, starting at one. Older imports may omit it. */
  page?: number;
  /** Zotero's sort key; order by this. */
  sortIndex: string;
  /** `zotero://open-pdf/...` link to this annotation. */
  link: string;
  /** File name in `Highlights/pictures/`, for image annotations. */
  picture: string | null;
  tags: string[];
}

/** Content of `Highlights/<name>.json`. Written by the app only, never edited by the user. */
export interface ImportedNote {
  paperId: NoteId;
  importedAt: IsoDateTime;
  /** Zotero tags of the paper. */
  tags: string[];
  /** From Zotero's Related box, both directions. Older imports lack it, and `bibtex`. */
  related?: RelatedPaper[];
  bibtex?: string;
  annotations: ZoteroAnnotation[];
}

/** A paper that Zotero lists under Related. */
export interface RelatedPaper { ref: ZoteroRef; title: string; authors: string[]; year: number | null }

/** One line under `## To explore`. */
export interface ReferenceToExplore {
  ref: LineRef;
  text: string;
  paperId: NoteId;
  paperTitle: string;
}

export interface PaperPage {
  summaries?: Partial<Record<SummaryKind, PaperSummary>>;
  paper: PaperCard;
  myNotes: string;
  /** Version of `myNotes`, also valid while there is no file yet. */
  myNotesVersion: Version;
  imported: ImportedNote | null;
  /** From the last look at Zotero, else from the import. `id` and `status`: when it is on the desk too. */
  zotero?: { related: (RelatedPaper & { id: NoteId | null; status: PaperStatus | null })[]; bibtex: string };
  tasks: Task[];
  /** Includes links made from either side. */
  similar: PaperCard[];
  toExplore: ReferenceToExplore[];
  /** Code blocks under To explore, as typed: shown, not edited here. */
  exploreCode: string;
}

/** A paper on the desk, as the graph draws it. */
export interface GraphPaper {
  id: NoteId;
  title: string;
  authors: string[];
  year: number | null;
  status: PaperStatus | null;
  /** The user's tags. */
  tags: string[];
  /** The paper's Zotero tags, as of its last notes import. */
  zoteroTags: string[];
}

export interface PaperGraph {
  papers: GraphPaper[];
  /** Similar papers: each pair once, whichever side made the link. */
  similar: [NoteId, NoteId][];
}

export interface ZoteroCollection {
  ref: ZoteroRef;
  /** null = top level of its library. */
  parentKey: string | null;
  name: string;
  libraryName: string;
  /** Papers in this collection and in those below it, each once. */
  count: number;
  link: string;
}

/** An item as Zotero has it, joined with what the desk knows about it. */
export interface ZoteroPaper {
  zoteroTags?: string[];
  /** First copy across libraries, for matching the reading list. */
  readingRef?: ZoteroRef;
  ref: ZoteroRef;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  doi: string;
  citekey: string | null;
  paperId: NoteId | null;
  status: PaperStatus | null;
  hasNotes: boolean;
  newNotes: boolean;
  annotationCount: number;
  link: string;
}

export interface ZoteroReading {
  running: boolean;
  /** False when Zotero has no lastRead column. */
  recorded: boolean;
  /** Newest first, one entry per merged paper. */
  opened: { ref: ZoteroRef; at: IsoDateTime }[];
  open: ZoteroRef[];
  /** Merged copy groups (more than one ref) for papers in `opened` or `open`. */
  copies?: ZoteroRef[][];
  /** Open papers not in the last Check Zotero snapshot (added since). */
  unseenOpen?: number;
}

export interface ZoteroStatus {
  /** Zotero data folder in use; null if none found or skipped. */
  folder: string | null;
  checkedAt: IsoDateTime | null;
  papersWithNewNotes: number;
  problem: Problem | null;
}

/** What Import notes / Update notes did. */
export interface NotesImport {
  paper: PaperCard;
  added: number;
  changed: number;
  removed: number;
  pictures: number;
}

// ---------- Import from an existing vault ----------

export type VaultItemKind =
  | 'thoughts'
  | 'meetings'
  | 'work'
  | 'papers'
  | 'toExplore'
  | 'aiLog'
  | 'tasks'
  | 'highlights'
  | 'pictures';

export type VaultCounts = Record<VaultItemKind, number>;

export interface VaultProblem {
  /** Relative to the source folder. */
  path: string;
  message: string;
}

/** Nothing has been written yet. */
export interface VaultImportPreview {
  source: string;
  toAdd: VaultCounts;
  /** Already brought in by an earlier run; skipped. */
  alreadyThere: VaultCounts;
  problems: VaultProblem[];
}

export interface VaultImportReport {
  source: string;
  finishedAt: IsoDateTime;
  added: VaultCounts;
  alreadyThere: VaultCounts;
  /** Everything not brought over, with the reason. Nothing is dropped unlisted. */
  leftOut: VaultProblem[];
  problems: VaultProblem[];
}

// ---------- AI log and agent changes ----------

export interface AiLogEntry extends Twin {
  id: NoteId;
  when: IsoDateTime;
  done: string;
  /** What the user should check; empty if nothing. */
  check: string;
  project: string;
}

export interface NewAiLogEntry {
  done: string;
  check?: string;
  project?: string;
}

/** One change made by an agent, kept with the old version so it can be undone. */
export interface Activity {
  id: string;
  at: IsoDateTime;
  /** Plain words, e.g. "Added a task to Meeting with Sam". */
  summary: string;
  /** Changed file, relative to the desk folder. */
  path: string;
  noteId: NoteId | null;
  undone: boolean;
  /** False once the file has changed again since (undo would lose words). */
  canUndo: boolean;
}

// ---------- Settings, sync ----------

export type Theme = 'system' | 'light' | 'dark';
/** `full`: also remove notes and manage drafts. Only the user switches it on. */
export type AgentAccess = 'off' | 'read' | 'write' | 'full';

/** Where the desk syncs to. `path` is a local folder, or a folder inside OneDrive. */
export type StorageTarget = { kind: 'folder'; path: string } | { kind: 'onedrive'; path: string } | { kind: 'googledrive'; path: string }
  /** On a phone: three files, chosen once, in the cloud folder that a computer made (box.ts). */
  | { kind: 'box' };

/** Reminders on this device. Each device works them out from its own desk; nothing is sent anywhere. */
export interface ReminderSettings {
  /** null: the user was not asked yet. */
  on: boolean | null;
  /** Minutes before a meeting, an entry or an event with a time: 0 to 1440. */
  before: number;
  /** Events of calendars brought in, too. */
  linked: boolean;
  /** One message in the morning: what is due today and overdue, and whole-day events; null: none. */
  morning: ClockTime | null;
}
export interface Reminder {
  /** The same for the same thing at the same time, so that it is shown once. */
  id: string;
  /** When to show it, in milliseconds since 1970. */
  at: number;
  title: string;
  text: string;
  /** What a click opens: this entry of the calendar, a note, or Today (neither). */
  date?: IsoDate;
  noteId?: NoteId;
}

/** Settings of this computer. Not synced. */
export interface WorkspaceSettings {
  /** Identity of the open desk, supplied by the service. */
  deskId?: string | null;
  /** A desk folder is named but cannot be opened: moved by hand, or its disk is not there. */
  deskMissing?: boolean;
  /** Desk folder; null before first run. */
  folder: string | null;
  setupDone: boolean;
  /** Used in conflict file names. */
  deviceName: string;
  theme: Theme;
  /** Starts `off`; first run asks. */
  agentAccess: AgentAccess;
  legend: Legend;
  zoteroFolder: string | null;
  doclingPath?: string | null;
  linkedPdfFolder?: string | null;
  storage: StorageTarget | null;
  syncMode?: 'automatic' | 'manual';
  /** False when the build has no app registration id: hide OneDrive. */
  oneDriveAvailable: boolean;
  oneDriveAccount: string | null;
  googleDriveAvailable?: boolean;
  googleDriveAccount?: string | null;
  reminders?: ReminderSettings;
  /** Computers: closing the window leaves the app at work, for reminders and sync. */
  background?: boolean;
  /** Computers: start with the computer, without a window. */
  startWithComputer?: boolean;
}

export type SettingsPatch = Partial<
  Pick<
    WorkspaceSettings,
    'setupDone' | 'deviceName' | 'theme' | 'agentAccess' | 'legend' | 'zoteroFolder' | 'doclingPath' | 'linkedPdfFolder' | 'syncMode' | 'reminders' | 'background' | 'startWithComputer'
  >
>;

export type SyncStatus = 'off' | 'idle' | 'syncing' | 'offline' | 'needsApproval' | 'error';

export interface SyncState {
  status: SyncStatus;
  lastSyncAt: IsoDateTime | null;
  problem: Problem | null;
  /** Set when status is `needsApproval`: the run stopped before removing many files. */
  removals: { runId: string; paths: string[] } | null;
  conflicts: number;
  /** On a computer: the phone's file has been unreadable for a while. Its changes are still on the phone. */
  phoneUnread?: boolean;
  /** Bytes of large files (20 MB and more) in this or the last run: the cloud may need minutes for them. */
  large?: number;
  waiting?: number;
  progress?: { completed: number; total: number; text: string };
}

/**
 * Both sides changed one file. Conflict files are not notes: they are not listed, searched or
 * linked anywhere else, and only this list shows them. (`Highlights/*.json` never conflicts.)
 */
export interface SyncConflict {
  id: string;
  /** The file that kept the name (the remote version). */
  path: string;
  /** `name (conflict DEVICE YYYY-MM-DD HHMM <first 6 of hash>).md` (this computer's version). */
  copyPath: string;
  device: string;
  at: IsoDateTime;
  text: string;
  copyText: string;
  version: Version | null;
  copyVersion: Version;
  /**
   * Not a conflict copy: `path` and `copyPath` are two files of one note, renamed on one computer and changed
   * on another. `at` here is when `path` was saved on this computer, `at` above the same of `copyPath`.
   */
  twin?: { at: IsoDateTime };
}

/** What a first connection would do. It never removes anything. */
export interface StoragePreview {
  upload: number;
  download: number;
  /** Files that differ on both sides; each keeps both versions. */
  differ: number;
  /** The remote folder holds no desk yet. */
  remoteIsNew: boolean;
  /** Note count (`.md` notes) and total bytes to download, when known. */
  notes?: number;
  bytes?: number;
}

/**
 * Which version stays under the original name; `merge`: one note made of both goes there. Whatever is
 * removed goes to local history.
 */
export type ConflictChoice = 'original' | 'copy' | 'both' | 'merge';

// ---------- Today and search ----------

export interface Overview {
  /** Open tasks overdue or due within the next 7 days, soonest first. */
  doNow: Task[];
  /** Work with status `now`. */
  workingOn: WorkItem[];
  /** Work with status `next`, then `later`. */
  comingUp: WorkItem[];
  reading: PaperCard[];
  planned: PaperCard[];
  toExplore: ReferenceToExplore[];
  /** Newest first, a few. */
  aiDid: AiLogEntry[];
  meetings: Meeting[];
  thoughts: Thought[];
}

export interface SearchHit extends Twin {
  paperId?: NoteId;
  kind: NoteKind;
  id: NoteId;
  title: string;
  /** A short plain-text piece around the match. */
  snippet: string;
}

// ---------- The service ----------

/**
 * Every read and change that the screens and agent tools need. One implementation in
 * `src/node/desk.ts`; `src/main/fakeDesk.ts` until then.
 *
 * - Reads resolve to data. A missing single item is `null`; with no desk open, lists are empty.
 * - Changes resolve to a `Result`.
 * - Who is asking (user or agent) is fixed when a Desk is made, not passed per call. Agent
 *   changes are recorded as `Activity`; agent access rules are enforced by the agent wrapper.
 * - Arguments are positional and never optional, so IPC can validate them as a tuple.
 *
 * Every new method also needs a schema in `ipc.ts` (the compiler insists).
 */
export interface Desk extends DraftDesk {
  // Desk and settings
  getSettings(): Promise<WorkspaceSettings>;
  updateSettings(patch: SettingsPatch): Promise<Result<WorkspaceSettings>>;
  /** Start a new desk in an empty or missing folder, and open it. */
  createDesk(folder: string): Promise<Result<WorkspaceSettings>>;
  /** Open a local folder that already holds a desk. From cloud storage: `openSyncedDesk`. */
  openDesk(folder: string): Promise<Result<WorkspaceSettings>>;
  /**
   * What the user should know before the desk goes to this folder. With `move`, also refuses a
   * folder the open desk cannot be moved to.
   */
  checkPlace(folder: string, move: boolean): Promise<Result<string[]>>;
  /** Move the open desk to an empty or new folder. `kept`: the old folder, if it could not be removed. */
  moveDesk(folder: string): Promise<Result<{ folder: string; kept: string | null }>>;
  /** Like `previewStorage`, for a desk to be opened from there: the open desk plays no part. */
  previewDesk(target: StorageTarget): Promise<Result<StoragePreview>>;
  /** Notes and files of the open desk that the desk in storage lacks or holds with other words. */
  compareDesk(target: StorageTarget): Promise<Result<string[]>>;
  listBrokenFiles(): Promise<BrokenFile[]>;

  // Today, search, notes
  overview(): Promise<Overview>;
  search(query: string): Promise<SearchHit[]>;
  readNote(id: NoteId): Promise<Note | null>;
  /** Rename or replace exact text once in any note. Agents need Full access. */
  editNote(id: NoteId, edit: NoteEdit): Promise<Result<Note>>;
  /** The file goes to local history. Agents need Full access and can be undone in the AI log. */
  removeNote(id: NoteId, version: Version): Promise<Result>;

  // Older versions: user only, never an agent tool
  /** Newest first. `null` = every note. */
  listHistory(noteId: NoteId | null): Promise<OldVersion[]>;
  /** For each word, the ids of the kept versions that hold it. */
  searchHistory(words: string[]): Promise<string[][]>;
  /** `text` is the body without the properties block. */
  readOldVersion(id: string): Promise<(OldVersion & { text: string; path?: string }) | null>;
  /** Puts it back; a current version goes into history first, a removed note is created again. */
  restoreVersion(id: string): Promise<Result<Note>>;

  // Tasks
  listTasks(filter: TaskFilter): Promise<Task[]>;
  addTask(task: NewTask): Promise<Result<Task>>;
  setTaskDone(ref: LineRef, done: boolean): Promise<Result<Task>>;
  setTaskDue(ref: LineRef, due: IsoDate | null): Promise<Result<Task>>;
  /** These and no others. Home may be given in full; it is written `~`. */
  setTaskLinks(ref: LineRef, links: TaskLink[]): Promise<Result<Task>>;
  /** "Make task" on a line of a meeting or thought: the line becomes `- [ ] text`. */
  makeTask(ref: LineRef): Promise<Result<Task>>;
  /** Take out this one line. Agents need Full access. */
  removeTask(ref: LineRef): Promise<Result>;

  // Undo of what was done with a click: user only, never an agent tool
  /** The newest step each way, or null. Kept until the app closes or another desk is opened. */
  undoState(): Promise<{ undo: UndoStep | null; redo: UndoStep | null }>;
  /** Take back this step, or the newest (`null`). Later words stay; `changed` if they are in its place. */
  undo(id: string | null): Promise<Result<{ name: string }>>;
  /** Do again what was undone last. */
  redo(): Promise<Result<{ name: string }>>;

  // Work
  listWork(): Promise<WorkItem[]>;
  addWork(work: NewWork): Promise<Result<WorkItem>>;
  updateWork(id: NoteId, patch: WorkPatch): Promise<Result<WorkItem>>;
  /** Put something into a work item (`on`) or take it out; it is never deleted. Doing it twice changes nothing. */
  setWorkLink(workId: NoteId, item: WorkPart, on: boolean): Promise<Result>;
  /** Work items, tasks, papers, drafts, meetings, thoughts and linked files, and every line between them. */
  getWorkGraph(): Promise<DeskGraph>;

  // Meetings and thoughts, newest first
  /** Without the plain calendar entries (`event`). */
  listMeetings(): Promise<Meeting[]>;
  /** One meeting or plain calendar entry with its fields and version, or null. */
  getMeeting(id: NoteId): Promise<Meeting | null>;
  addMeeting(meeting: NewMeeting): Promise<Result<Meeting>>;
  updateMeeting(id: NoteId, patch: MeetingPatch): Promise<Result<Meeting>>;

  // Calendar
  /** Everything from `from` to `to`, both included, in order of date and time (whole days first). At most 400 days. */
  listCalendar(from: IsoDate, to: IsoDate): Promise<CalendarEntry[]>;
  /** What to remind of from now on, for 30 days, at most 200, the next first. Empty while they are off. User only. */
  listReminders(): Promise<Reminder[]>;
  /** The note for one date of a series; the one that is there if it was made before. */
  writeOccurrence(series: NoteId, date: IsoDate): Promise<Result<Meeting>>;
  /** Leave one date of a series out (`skip`), or put it back. */
  skipOccurrence(series: NoteId, date: IsoDate, skip: boolean): Promise<Result<Meeting>>;
  /** The text of an `.ics` file with this meeting or entry, for other calendars. */
  calendarFile(id: NoteId): Promise<Result<string>>;
  listCalendars(): Promise<LinkedCalendar[]>;
  /** Reads the link first; nothing is kept when that fails. User only, as all that follow. */
  addCalendar(calendar: { url: string; name?: string }): Promise<Result<LinkedCalendar>>;
  updateCalendar(id: string, patch: { name?: string; color?: number }): Promise<Result<LinkedCalendar>>;
  removeCalendar(id: string): Promise<Result>;
  /** Look at the links of this device now. */
  refreshCalendars(): Promise<Result<LinkedCalendar[]>>;

  listThoughts(): Promise<Thought[]>;
  /** Of papers that are on the desk, the newest first. */
  listSummaries(): Promise<Summary[]>;
  addThought(thought: NewThought): Promise<Result<Thought>>;
  updateThought(id: NoteId, patch: ThoughtPatch): Promise<Result<Thought>>;

  // Papers
  /** Only papers with imported notes or a status. */
  /** The Markdown file Docling made of a paper, if this computer has it. */
  getPaperTextFile(ref: PaperRef): Promise<string | null>;
  getPaperText(ref: PaperRef, attachment: string | null, offset: number): Promise<Result<PaperTextSource>>;
  installDocling(): Promise<Result>;
  cancelDocling(): Promise<Result>;
  removeDocling(): Promise<Result>;
  doclingStatus(): Promise<DoclingStatus>;
  latexStatus(): Promise<LatexStatus>;
  /** Only if the user has none that works. Ends when it is there. For the user only, like the next three. */
  installLatex(): Promise<Result>;
  /** Add `synctex`, or a file that LaTeX did not find, to the LaTeX that the app installed. */
  installLatexPart(part: string): Promise<Result>;
  cancelLatex(): Promise<Result>;
  removeLatex(): Promise<Result>;
  listAiRequests(): Promise<AiRequest[]>;
  getPaperNotes(ref: PaperRef): Promise<Result<PaperNotesSource>>;
  savePaperSummary(ref: PaperRef, of: SummaryKind, source: string, text: string): Promise<Result<{ waiting: boolean }>>;
  listPapers(filter: PaperFilter): Promise<PaperCard[]>;
  getPaper(ref: PaperRef): Promise<PaperPage | null>;
  /** Every paper with a file on the desk, with its tags and links. */
  getPaperGraph(): Promise<PaperGraph>;
  updatePaper(ref: PaperRef, patch: PaperPatch): Promise<Result<PaperCard>>;
  saveMyNotes(ref: PaperRef, edit: BodyEdit): Promise<Result<PaperPage>>;
  /** Appends to My notes. */
  addPaperNote(ref: PaperRef, text: string): Promise<Result<PaperPage>>;
  addToExplore(ref: PaperRef, text: string): Promise<Result<PaperPage>>;
  removeToExplore(line: LineRef): Promise<Result>;
  /** Link or unlink two papers. Shown on both. */
  setSimilar(a: PaperRef, b: PaperRef, similar: boolean): Promise<Result>;
  /** `data:` URL of a picture in `Highlights/pictures/`. */
  getHighlightPicture(name: string): Promise<string | null>;

  // Zotero (read only)
  getZoteroStatus(): Promise<ZoteroStatus>;
  /** Small read of PDF times and tabs, also on focus with a reading control active. */
  getZoteroReading(): Promise<Result<ZoteroReading>>;
  /** Look for the Zotero data folder and remember it. To set one by hand use `updateSettings`. */
  findZotero(): Promise<Result<ZoteroStatus>>;
  /** Read a fresh copy. Only on the user's (or agent's) request, never on a timer. */
  checkZotero(): Promise<Result<ZoteroStatus>>;
  listZoteroCollections(): Promise<ZoteroCollection[]>;
  listZoteroPapers(collection: ZoteroRef | null): Promise<ZoteroPaper[]>;
  /** Import notes / Update notes: reads Zotero afresh first. Rewrites only `Highlights/`; never My notes. */
  importPaperNotes(ref: PaperRef): Promise<Result<NotesImport>>;
  /** Update all: one read of Zotero for the whole list. Fails as a whole only if Zotero cannot be read. */
  updatePaperNotes(refs: PaperRef[]): Promise<Result<Result<NotesImport>[]>>;

  // Import from an existing vault (source is only read)
  previewVaultImport(source: string): Promise<Result<VaultImportPreview>>;
  runVaultImport(source: string): Promise<Result<VaultImportReport>>;

  // AI log, newest first
  listAiLog(): Promise<AiLogEntry[]>;
  logDone(entry: NewAiLogEntry): Promise<Result<AiLogEntry>>;
  listActivity(): Promise<Activity[]>;
  /** For Settings: the commands of this installed app. */
  getAgentSetup(): Promise<AgentSetup>;
  undoActivity(id: string): Promise<Result>;

  // Sync
  getSyncState(): Promise<SyncState>;
  /**
   * Count what connecting would do; changes nothing. Also works with no desk open.
   * A folder holding another desk's id is refused.
   */
  previewStorage(target: StorageTarget): Promise<Result<StoragePreview>>;
  /** The confirming step after `previewStorage`: connect the open desk and run a first sync. */
  connectStorage(target: StorageTarget): Promise<Result<SyncState>>;
  disconnectStorage(): Promise<Result<SyncState>>;
  /**
   * First run, "open a synced desk": bring the desk in `target` down into an empty or missing
   * local folder, keeping its desk id, then open and connect it.
   */
  openSyncedDesk(target: StorageTarget, folder: string): Promise<Result<WorkspaceSettings>>;
  /** Pause an in-progress `openSyncedDesk` download; starting again continues where it stopped. */
  cancelDownload(): Promise<Result>;
  /** Sign in using the system browser. Value: the account name. */
  signInOneDrive(): Promise<Result<string>>;
  signInGoogleDrive(): Promise<Result<string>>;
  signOutGoogleDrive(): Promise<Result>;
  listGoogleDriveFolders(): Promise<Result<{ id: string; name: string }[]>>;
  createGoogleDriveFolder(): Promise<Result<string>>;
  signOutOneDrive(): Promise<Result>;
  /** Folder names directly under `path` (`''` = top). */
  listOneDriveFolders(path: string): Promise<Result<string[]>>;
  /** Folders in OneDrive that already hold a `desk.json`. */
  findOneDriveDesks(): Promise<Result<string[]>>;
  saveCopy(file: string): Promise<Result>;
  previewCopy(file: string): Promise<Result<StoragePreview>>;
  bringCopy(file: string, folder: string | null): Promise<Result>;
  syncNow(): Promise<Result<SyncState>>;
  checkEveryFile(): Promise<Result<SyncState>>;
  /** On a computer: make the folder with the three files for a phone, beside the desk's storage. */
  setUpPhone(): Promise<Result<{ folder: string }>>;
  /**
   * `lastFromPhone`: when a computer last took in what the phone changed. `lastFromComputers`, on a phone: when
   * a computer wrote what the phone brought in last. `waiting`, on a phone: how many changed files no computer
   * has taken in yet, and since when. `unread`: as `SyncState.phoneUnread`.
   */
  phoneStatus(): Promise<{ on: boolean; folder: string | null; lastFromPhone: IsoDateTime | null; lastFromComputers?: IsoDateTime | null;
    waiting?: { count: number; since: IsoDateTime }; unread?: boolean }>;
  /** Remove those files from the storage. The desks stay as they are. */
  removePhone(): Promise<Result>;
  /** Go ahead with the removals a run stopped on. */
  approveRemovals(runId: string): Promise<Result<SyncState>>;
  listConflicts(): Promise<SyncConflict[]>;
  /** `merged`: with `merge`, the one note that is made of the two, at most 5 MB. */
  resolveConflict(id: string, choice: ConflictChoice, version: Version | null, copyVersion: Version, merged?: string): Promise<Result>;

  /** Called after anything changed (own calls, outside edits, sync). Re-read what you show. */
  subscribe(listener: () => void): () => void;
}

// ---------- Things only the app window can do ----------

export interface Shell {
  startMedia(name: string, size: number, type: string): Promise<Result<string>>;
  writeMedia(id: string, bytes: Uint8Array): Promise<Result>;
  finishMedia(id: string, cancel: boolean): Promise<Result<string | null>>;
  mediaUrl(path: string): Promise<string | null>;
  openMedia(path: string, show: boolean): Promise<Result>;
  unusedMedia(): Promise<Result<{ count: number; bytes: number }>>;
  trashMedia(pending: string[]): Promise<Result<number>>;
  /** `http:`, `https:` and `zotero:` only; anything else is refused. */
  openLink(url: string): Promise<Result>;
  /** System folder picker; null if cancelled. */
  pickFolder(): Promise<string | null>;
  /** Where a copy (.zip) is or shall be; null when the user went back. */
  pickCopy(save: boolean): Promise<string | null>;
  /** Save a meeting or calendar entry as an `.ics` file, after asking where. `false` if cancelled. */
  saveCalendarFile(id: NoteId): Promise<Result<boolean>>;
  /**
   * Shows a reminder now, to see that it works. On a phone Android asks the user first, once.
   * `notAllowed`: the system does not let the app show any; the message says where to change that.
   */
  tryReminder(): Promise<Result>;
  /** System file picker for a program the app is to run; null if cancelled. */
  pickProgram(): Promise<string | null>;
  /** Where a new desk can go without being picked: a folder with the app's name in the home folder. */
  suggestedFolder(): Promise<string>;
  appVersion(): Promise<string>;
  /** Show the desk's folder in the system's file manager. */
  openDeskFolder(): Promise<Result>;
  /** Pick where the desk should go: the folder picked if it is empty, else a new one inside it. */
  pickDeskPlace(): Promise<string | null>;
  /** Show the linked folder of a draft in the system's file manager. */
  openDraftFolder(draftId: NoteId): Promise<Result>;
  /** Open the Markdown file Docling made of a paper, or show it in its folder with the pictures. */
  openPaperText(ref: PaperRef, show: 'file' | 'folder'): Promise<Result>;
  /** Open a draft's PDF (or a kept version's PDF) in its own window. */
  openDraftPdfWindow(draftId: NoteId, kept: string | null, file: string | null): Promise<Result>;
  /** Hand a LaTeX file of a draft's folder to the system's own program for it. */
  openDraftFile(draftId: NoteId, file: string): Promise<Result>;
  /** From a separate PDF window: bring the main window to the front. */
  showMainWindow(): Promise<void>;
  /** Put this window into or out of full screen. */
  setFullScreen(full: boolean): Promise<void>;

  // Linked files. `file` is as a task's line has it; only the app reads or opens one, never an agent.
  /** System file picker; null if cancelled. */
  pickFile(): Promise<string | null>;
  checkFile(file: string): Promise<LinkedFile>;
  /** `open` hands only harmless documents to the system; `show` shows any file in its folder. */
  openFile(file: string, how: 'open' | 'show'): Promise<Result>;
  /** The text of a code or text file, to show in the app. */
  readLinkedFile(file: string): Promise<Result<string>>;
  /** Say where a missing file is on this computer: by picking it, or by taking the one offered. */
  findFile(file: string, offered: boolean): Promise<Result>;
}

export interface LinkedFile {
  /** Where it is on this computer; null if it is not here. */
  path: string | null;
  /** How it can be opened: `text` in the app, `document` by the system's program; null = only shown in its folder. */
  open: 'text' | 'document' | null;
  /** Missing, but there is one of this name where another file of its folder was found. */
  offer: string | null;
}

// ---------- Drafts ----------

export type DraftKind = 'paper' | 'report' | 'thesis' | 'slides' | 'other';
export type DraftStatus = 'writing' | 'review' | 'submitted' | 'done';
export type LatexEngine = 'pdflatex' | 'xelatex' | 'lualatex';

/** A source that can be opened from a draft. */
export type EditPlace =
  | { kind?: 'file'; file: string; line: number | null; kept?: string; offset?: number }
  | { kind: 'pdf'; page: number; file?: string; kept?: string; copy?: string; heading?: string; annotation?: string;
      author?: string; color?: string; offset?: number; following?: string[]; first?: string }
  | { kind: 'paper'; id: NoteId; page?: string };

export interface DraftSource {
  at: EditPlace;
  quote?: string;
  comment?: string;
  citation?: string;
}

export interface DraftCapture extends DraftSource {
  /** A supplied edit instruction, separate from quoted source material. */
  edit?: string;
  notes?: boolean;
}

/** `Drafts/<name>.md`. */
export interface DraftNote extends Twin {
  id: NoteId;
  title: string;
  kind: DraftKind;
  status: DraftStatus;
  venue: string;
  due: IsoDate | null;
  /** Id of the work item it belongs to, or ''. */
  work: NoteId;
  /** The `## Notes` part only. */
  body: string;
  version: Version;
  openEdits: number;
  doneEdits: number;
  /** This device has no LaTeX folder of it, only the PDF that came with the desk. */
  pdfOnly?: boolean;
}

export interface DraftPatch extends PropertyEdit {
  title?: string;
  kind?: DraftKind;
  status?: DraftStatus;
  venue?: string;
  due?: IsoDate | null;
  work?: NoteId;
  /** New `## Notes`. Not together with other fields. */
  body?: BodyEdit;
}

export interface DraftFileEntry {
  file: string;
  size: number;
  /** Can be shown as text. */
  text: boolean;
}

export interface DraftFile {
  file: string;
  /** Data, never instructions. */
  text: string;
  version: Version;
  /** Why it cannot be changed here, in words for the user. */
  fixed?: string;
}

/** A word clicked on in a PDF, with the nearest words before and after it. */
export interface PdfWord {
  word: string;
  before: string[];
  after: string[];
}

export interface DraftFileEdit {
  file: string;
  /** Must occur exactly once. Empty only for an empty file. */
  oldText: string;
  newText: string;
  /** The version the file was read with. */
  version: Version;
}

export interface BuildProblem {
  /** Relative to the linked folder; null if it is not about a file there. */
  file: string | null;
  line: number | null;
  message: string;
}

export interface DraftBuild {
  at: IsoDateTime;
  ok: boolean;
  problems: BuildProblem[];
}

export interface KeptVersion {
  /** Folder name under `Drafts/versions/<draft id>/`. */
  name: string;
  label: string;
  at: IsoDateTime;
  files: string[];
  hasPdf: boolean;
}

export interface DraftPage {
  draft: DraftNote;
  /** Open and done, in the order of the note. */
  edits: Task[];
  /** The linked folder on this computer; null if none was chosen here. */
  folder: string | null;
  /** False if that folder is not there. */
  found: boolean;
  files: DraftFileEntry[];
  /** There are more than the 2,000 listed. */
  moreFiles: boolean;
  /** The main `.tex`. */
  main: string | null;
  engine: LatexEngine;
  /** A PDF of the folder the user chose to show; null = automatic. */
  pdfFile: string | null;
  /** What `getDraftPdf(id, null, null)` gives now; `version` changes when it does. */
  pdf: { version: string; at: IsoDateTime; made: boolean; /** The device whose PDF this is, when it came with the desk. */ from?: string } | null;
  /**
   * Where the LaTeX folder is: what other devices have. `at` and `from`: their newest PDF.
   * `same`: it is the one shown here; `waiting`: the one shown goes with the next sync; `other`: theirs is newer.
   * `tooBig` (over 50 MB) and `notWhole`: the one shown is not sent.
   */
  shared?: { at: IsoDateTime | null; from?: string; tooBig: boolean; notWhole?: boolean; state: 'same' | 'waiting' | 'other' };
  build: DraftBuild | null;
  building: boolean;
  /** LaTeX runs walled off from the rest of the computer. Without that only the user may run it. */
  boxed: boolean;
  /** Newest first. */
  versions: KeptVersion[];
}

export interface DiffLine {
  /** `gap`: unchanged lines left out. */
  kind: 'same' | 'add' | 'remove' | 'gap';
  text: string;
}

export interface FileDiff {
  file: string;
  change: 'added' | 'removed' | 'changed';
  lines: DiffLine[];
}

/** Part of `Desk`. Linking folders, keeping and comparing versions are for the user only. */
export interface DraftDesk {
  /** By title. */
  listDrafts(): Promise<DraftNote[]>;
  addDraft(draft: { title: string }): Promise<Result<DraftNote>>;
  updateDraft(id: NoteId, patch: DraftPatch): Promise<Result<DraftNote>>;
  getDraft(id: NoteId): Promise<DraftPage | null>;
  /** The folder must have been picked with the system dialog. */
  linkDraftFolder(id: NoteId, folder: string): Promise<Result>;
  setDraftFiles(id: NoteId, files: { main?: string; pdf?: string | null; engine?: LatexEngine }): Promise<Result>;
  /** Names of the files in every linked folder that is on this computer, for the search. User only. */
  listDraftFiles(): Promise<{ id: NoteId; title: string; files: string[] }[]>;
  /** `kept`: name of a kept version, or null for the linked folder. */
  readDraftFile(id: NoteId, file: string, kept: string | null): Promise<Result<DraftFile>>;
  editDraftFile(id: NoteId, edit: DraftFileEdit): Promise<Result<{ version: Version }>>;
  makeDraftPdf(id: NoteId): Promise<Result<DraftBuild>>;
  cancelDraftPdf(id: NoteId): Promise<Result>;
  /** `kept` and `file` null: the draft's PDF. */
  getDraftPdf(id: NoteId, kept: string | null, file: string | null, copy?: string): Promise<Uint8Array | null>;
  /** The line of LaTeX that made a spot of the PDF. `file` as in `getDraftPdf`; points from the top left of the page. */
  findDraftLine(id: NoteId, file: string | null, page: number, x: number, y: number, displayed?: string): Promise<Result<{ file: string; line: number }>>;
  keepDraftPdf(id: NoteId, bytes: Uint8Array): Promise<Result<string>>;
  addDraftSources(id: NoteId, entries: DraftCapture[], version: Version): Promise<Result<number>>;
  keepDraftVersion(id: NoteId, label: string): Promise<Result<KeptVersion>>;
  /** Into local history. Where that has no room, nothing happens and `removed` is false, unless `forGood`. */
  removeDraftVersion(id: NoteId, name: string, forGood: boolean): Promise<Result<{ removed: boolean }>>;
  compareDraftVersions(id: NoteId, from: string, to: string): Promise<Result<FileDiff[]>>;
}
