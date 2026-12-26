import { LATEX_PART } from './latex';
import { isMediaPath, MEDIA_CHUNK } from './media';
/**
 * The typed channel list. One entry per `Desk` and `Shell` method: the zod schema of its
 * argument list. Main validates with it; preload builds the bridge from its keys.
 * Return types come from the interfaces.
 */
import { z } from 'zod';
import { draftCapture, editPlace, pdfCopy, sourceWords } from './draftSource';
import type { Desk, Shell } from './types';

export type DeskMethod = Exclude<keyof Desk, 'subscribe'>;

/** A missing, extra or wrong entry is a type error. */
type ArgSchemas<T, K extends keyof T> = {
  [M in K]: T[M] extends (...args: infer A) => unknown ? z.ZodType<A, A> : never;
};

export const deskChannel = (method: DeskMethod) => `desk:${method}`;
export const shellChannel = (method: keyof Shell) => `shell:${method}`;
export const CHANGED_CHANNEL = 'desk:changed';
export const OPEN_REMINDER_CHANNEL = 'reminder:open';

// strictObject everywhere: an unknown field is refused, not silently dropped.
const str = z.string();
const id = z.string().min(1);
const date = z.iso.date();
export const reminderTarget = z.strictObject({ date: date.optional(), noteId: id.optional() });
export type ReminderTarget = z.infer<typeof reminderTarget>;
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const calendarFields = {
  time: clock.nullable().optional(),
  end: clock.nullable().optional(),
  place: str.optional(),
  repeat: z.string().min(1).max(500).nullable().optional(),
  madeFrom: id.nullable().optional(),
};
const nothing = z.tuple([]);

const bodyEdit = z.strictObject({ text: str, version: str, deskId: id.optional() });
const propertyEdit = { version: str.optional(), expected: str.optional(), deskId: id.optional() };
const lineRef = z.strictObject({ noteId: id, line: z.int().positive(), text: str });
const zoteroRef = z.strictObject({ groupId: z.int().positive().nullable(), key: z.string().length(8).regex(/^[A-Z0-9]{8}$/) });
const paperRef = z.union([z.strictObject({ id }), z.strictObject({ zotero: zoteroRef })]);
const workStatus = z.enum(['now', 'next', 'later', 'done']);
const paperStatus = z.enum(['planned', 'reading', 'read']);
const color = z.enum(['yellow', 'orange', 'gray', 'red', 'green', 'blue', 'purple', 'magenta']);
const names = z.array(str);
const taskLinks = z.array(z.union([z.strictObject({ file: id, line: z.int().positive().nullable() }), z.strictObject({ note: id })])).max(50);
const storageTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('folder'), path: id }),
  z.strictObject({ kind: z.literal('onedrive'), path: str }),
  z.strictObject({ kind: z.literal('googledrive'), path: id }),
  z.strictObject({ kind: z.literal('box') }),
]);

export const deskArgs: ArgSchemas<Desk, DeskMethod> = {
  getSettings: nothing,
  updateSettings: z.tuple([
    z.strictObject({
      setupDone: z.boolean().optional(),
      syncMode: z.enum(['automatic', 'manual']).optional(),
      deviceName: id.optional(),
      theme: z.enum(['system', 'light', 'dark']).optional(),
      agentAccess: z.enum(['off', 'read', 'write', 'full']).optional(),
      legend: z.record(color, str).optional(),
      zoteroFolder: id.nullable().optional(),
      linkedPdfFolder: id.nullable().optional(),
      doclingPath: id.nullable().optional(),
      reminders: z.strictObject({ on: z.boolean().nullable(), before: z.int().min(0).max(1440), linked: z.boolean(), morning: clock.nullable() }).optional(),
      background: z.boolean().optional(),
      startWithComputer: z.boolean().optional(),
    }),
  ]),
  createDesk: z.tuple([id]),
  openDesk: z.tuple([id]),
  checkPlace: z.tuple([id, z.boolean()]),
  moveDesk: z.tuple([id]),
  previewDesk: z.tuple([storageTarget]),
  compareDesk: z.tuple([storageTarget]),
  listBrokenFiles: nothing,

  overview: nothing,
  search: z.tuple([str]),
  readNote: z.tuple([id]),
  editNote: z.tuple([id, z.strictObject({ version: str, title: id.optional(), oldText: str.optional(), newText: str.optional() })]),
  removeNote: z.tuple([id, str]),
  listHistory: z.tuple([id.nullable()]),
  searchHistory: z.tuple([z.array(str)]),
  readOldVersion: z.tuple([id]),
  restoreVersion: z.tuple([id]),

  listTasks: z.tuple([
    z.strictObject({
      sources: z
        .array(z.enum(['loose', 'thought', 'meeting', 'work', 'paper', 'ai', 'draft']))
        .optional(),
      noteId: id.optional(),
      includeDone: z.boolean().optional(),
    }),
  ]),
  addTask: z.tuple([
    z
      .strictObject({
        text: id,
        due: date.optional(),
        noteId: id.optional(),
        paper: paperRef.optional(),
        links: taskLinks.optional(),
        at: editPlace.optional(),
        ...sourceWords,
      })
      .refine((task) => !(task.noteId && task.paper), 'Give a note or a paper, not both.'),
  ]),
  setTaskDone: z.tuple([lineRef, z.boolean()]),
  setTaskDue: z.tuple([lineRef, date.nullable()]),
  setTaskLinks: z.tuple([lineRef, taskLinks]),
  makeTask: z.tuple([lineRef]),
  removeTask: z.tuple([lineRef]),
  undoState: nothing,
  undo: z.tuple([id.nullable()]),
  redo: nothing,

  listWork: nothing,
  addWork: z.tuple([
    z.strictObject({
      title: id,
      status: workStatus.optional(),
      about: str.optional(),
      area: str.optional(),
      body: str.optional(),
    }),
  ]),
  updateWork: z.tuple([
    id,
    z.strictObject({
      ...propertyEdit,
      title: id.optional(),
      status: workStatus.optional(),
      about: str.optional(),
      area: str.optional(),
      started: date.nullable().optional(),
      finished: date.nullable().optional(),
      body: bodyEdit.optional(),
    }),
  ]),

  setWorkLink: z.tuple([id, z.union([z.strictObject({ task: lineRef }), z.strictObject({ note: id }), z.strictObject({ paper: paperRef }), z.strictObject({ file: id, line: z.int().positive().nullable() })]), z.boolean()]),
  getWorkGraph: nothing,

  listMeetings: nothing,
  getMeeting: z.tuple([id]),
  addMeeting: z.tuple([
    z.strictObject({
      title: id,
      date: date.optional(),
      with: names.optional(),
      body: str.optional(),
      event: z.boolean().optional(),
      ...calendarFields,
    }),
  ]),
  updateMeeting: z.tuple([
    id,
    z.strictObject({
      ...propertyEdit,
      title: id.optional(),
      date: date.optional(),
      with: names.optional(),
      body: bodyEdit.optional(),
      ...calendarFields,
    }),
  ]),
  listCalendar: z.tuple([date, date]),
  listReminders: nothing,
  writeOccurrence: z.tuple([id, date]),
  skipOccurrence: z.tuple([id, date, z.boolean()]),
  calendarFile: z.tuple([id]),
  listCalendars: nothing,
  addCalendar: z.tuple([z.strictObject({ url: z.string().min(1).max(4000), name: str.optional() })]),
  updateCalendar: z.tuple([z.uuid(), z.strictObject({ name: id.optional(), color: z.int().min(0).max(7).optional() })]),
  removeCalendar: z.tuple([z.uuid()]),
  refreshCalendars: nothing,
  listThoughts: nothing,
  listSummaries: nothing,
  addThought: z.tuple([z.strictObject({ body: str, title: id.optional() })]),
  updateThought: z.tuple([
    id,
    z.strictObject({ ...propertyEdit, title: id.optional(), body: bodyEdit.optional() }),
  ]),

  getPaperTextFile: z.tuple([paperRef]),
  getPaperText: z.tuple([paperRef, str.nullable(), z.int().nonnegative()]),
  installDocling: nothing,
  cancelDocling: nothing,
  removeDocling: nothing,
  doclingStatus: nothing,
  latexStatus: nothing,
  installLatex: nothing,
  installLatexPart: z.tuple([z.string().regex(LATEX_PART)]),
  cancelLatex: nothing,
  removeLatex: nothing,
  listAiRequests: z.tuple([]),
  getPaperNotes: z.tuple([paperRef]),
  savePaperSummary: z.tuple([paperRef, z.enum(['notes', 'fullText']), z.string().regex(/^[a-f0-9]{64}$/), id]),
  listPapers: z.tuple([z.strictObject({ status: paperStatus.optional() })]),
  getPaper: z.tuple([paperRef]),
  getPaperGraph: nothing,
  updatePaper: z.tuple([
    paperRef,
    z.strictObject({
      aiNotes: z.literal('wanted').nullable().optional(),
      aiFullText: z.literal('wanted').nullable().optional(),
      status: paperStatus.nullable().optional(),
      tags: names.optional(),
      why: str.optional(),
      expected: str.optional(),
    }),
  ]),
  saveMyNotes: z.tuple([paperRef, bodyEdit]),
  addPaperNote: z.tuple([paperRef, id]),
  addToExplore: z.tuple([paperRef, id]),
  removeToExplore: z.tuple([lineRef]),
  setSimilar: z.tuple([paperRef, paperRef, z.boolean()]),
  // A bare file name, never a path.
  getHighlightPicture: z.tuple([z.string().regex(/^(?!\.\.?$)[^/\\]+$/)]),

  getZoteroStatus: nothing,
  getZoteroReading: nothing,
  findZotero: nothing,
  checkZotero: nothing,
  listZoteroCollections: nothing,
  listZoteroPapers: z.tuple([zoteroRef.nullable()]),
  importPaperNotes: z.tuple([paperRef]),
  updatePaperNotes: z.tuple([z.array(paperRef)]),

  previewVaultImport: z.tuple([id]),
  runVaultImport: z.tuple([id]),

  listAiLog: nothing,
  logDone: z.tuple([
    z.strictObject({ done: id, check: str.optional(), project: str.optional() }),
  ]),
  listActivity: nothing,
  getAgentSetup: nothing,
  undoActivity: z.tuple([id]),

  getSyncState: nothing,
  previewStorage: z.tuple([storageTarget]),
  connectStorage: z.tuple([storageTarget]),
  disconnectStorage: nothing,
  openSyncedDesk: z.tuple([storageTarget, id]),
  cancelDownload: nothing,
  signInOneDrive: nothing,
  signInGoogleDrive: nothing,
  signOutGoogleDrive: nothing,
  listGoogleDriveFolders: nothing,
  createGoogleDriveFolder: nothing,
  signOutOneDrive: nothing,
  listOneDriveFolders: z.tuple([str]),
  findOneDriveDesks: nothing,
  saveCopy: z.tuple([id]),
  previewCopy: z.tuple([id]),
  bringCopy: z.tuple([id, id.nullable()]),
  syncNow: nothing,
  checkEveryFile: nothing,
  setUpPhone: nothing,
  phoneStatus: nothing,
  removePhone: nothing,
  approveRemovals: z.tuple([id]),
  listConflicts: nothing,
  resolveConflict: z.tuple([id, z.enum(['original', 'copy', 'both', 'merge']), str.nullable(), str, str.max(5 * 1024 * 1024).optional()]),

  listDrafts: nothing,
  addDraft: z.tuple([z.strictObject({ title: id })]),
  updateDraft: z.tuple([
    id,
    z.strictObject({
      ...propertyEdit,
      title: id.optional(),
      kind: z.enum(['paper', 'report', 'thesis', 'slides', 'other']).optional(),
      status: z.enum(['writing', 'review', 'submitted', 'done']).optional(),
      venue: str.optional(),
      due: date.nullable().optional(),
      work: str.optional(),
      body: bodyEdit.optional(),
    }),
  ]),
  getDraft: z.tuple([id]),
  linkDraftFolder: z.tuple([id, id]),
  setDraftFiles: z.tuple([
    id,
    z.strictObject({ main: id.optional(), pdf: id.nullable().optional(), engine: z.enum(['pdflatex', 'xelatex', 'lualatex']).optional() }),
  ]),
  listDraftFiles: nothing,
  readDraftFile: z.tuple([id, id, id.nullable()]),
  editDraftFile: z.tuple([id, z.strictObject({ file: id, oldText: str, newText: str, version: str })]),
  makeDraftPdf: z.tuple([id]),
  cancelDraftPdf: z.tuple([id]),
  getDraftPdf: z.tuple([id, id.nullable(), id.nullable(), pdfCopy.optional()]),
  findDraftLine: z.tuple([id, id.nullable(), z.int().positive().max(1e6), z.number().min(0).max(1e5), z.number().min(0).max(1e5), pdfCopy.optional()]),
  keepDraftPdf: z.tuple([id, z.instanceof(Uint8Array)]),
  addDraftSources: z.tuple([id, z.array(draftCapture).max(2000), str]),
  keepDraftVersion: z.tuple([id, str]),
  removeDraftVersion: z.tuple([id, id, z.boolean()]),
  compareDraftVersions: z.tuple([id, id, id]),
};

const media = z.string().max(255).refine(isMediaPath);

export const shellArgs: ArgSchemas<Shell, keyof Shell> = {
  startMedia: z.tuple([z.string().min(1).max(255), z.int().min(0).max(200 * MEDIA_CHUNK), z.string().max(255)]),
  writeMedia: z.tuple([id, z.instanceof(Uint8Array).refine(bytes => bytes.length > 0 && bytes.length <= MEDIA_CHUNK)]),
  finishMedia: z.tuple([id, z.boolean()]),
  mediaUrl: z.tuple([media]),
  openMedia: z.tuple([media, z.boolean()]),
  unusedMedia: nothing,
  trashMedia: z.tuple([z.array(str)]),
  openLink: z.tuple([str]),
  pickFolder: nothing,
  pickCopy: z.tuple([z.boolean()]),
  saveCalendarFile: z.tuple([id]),
  tryReminder: nothing,
  pickProgram: nothing,
  suggestedFolder: nothing,
  appVersion: nothing,
  openDeskFolder: nothing,
  pickDeskPlace: nothing,
  openDraftFolder: z.tuple([id]),
  openPaperText: z.tuple([paperRef, z.enum(['file', 'folder'])]),
  openDraftPdfWindow: z.tuple([id, id.nullable(), id.nullable()]),
  openDraftFile: z.tuple([id, id]),
  showMainWindow: nothing,
  setFullScreen: z.tuple([z.boolean()]),
  pickFile: nothing,
  checkFile: z.tuple([id]),
  openFile: z.tuple([id, z.enum(['open', 'show'])]),
  readLinkedFile: z.tuple([id]),
  findFile: z.tuple([id, z.boolean()]),
};
