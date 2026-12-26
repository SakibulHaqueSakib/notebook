/**
 * Stands in for zotero.ts, fulltext.ts, latex.ts, extras.ts, vaultImport.ts, place.ts,
 * calendarLink.ts and of agent/setup.ts: Zotero's database,
 * docling, LaTeX, agents, the import of a vault, moving the desk and fetching calendar links stay on the computer, so none of their code is in the app
 * (vite.android.config.mts sends the imports here). The screens hide what would call them.
 */
import type * as Setup from '../agent/setup';
import type * as CalendarLink from '../node/calendarLink';
import type * as Extras from '../node/extras';
import type * as Fulltext from '../node/fulltext';
import type * as Latex from '../node/latex';
import type * as Place from '../node/place';
import type * as VaultImport from '../node/vaultImport';
import type * as Zotero from '../node/zotero';

const MESSAGE = 'This works on a computer only.';
const no = (): never => { throw new Error(MESSAGE); };

export const checkZotero: typeof Zotero.checkZotero = async () => ({ ok: false, problem: { code: 'notAllowed', message: MESSAGE } });
export const getZoteroReading: typeof Zotero.getZoteroReading = async () => ({ ok: false, problem: { code: 'notAllowed', message: MESSAGE } });
export const findZotero: typeof Zotero.findZotero = async () => null;
export const listZoteroCollections: typeof Zotero.listZoteroCollections = () => [];
export const listZoteroPapers: typeof Zotero.listZoteroPapers = () => [];
export const paperTags: typeof Zotero.paperTags = no;
export const paperDetails: typeof Zotero.paperDetails = no;
export const paperPdfs: typeof Zotero.paperPdfs = async () => [];
export const preparePaperNotes: typeof Zotero.preparePaperNotes = no;

export const fullTextStatus: typeof Fulltext.fullTextStatus = async () => ({ installed: false, version: null, own: false, installing: false, working: false, progress: '' });
export const installDocling: typeof Fulltext.installDocling = no;
export const cancelFullText: typeof Fulltext.cancelFullText = no;
export const pdfSource: typeof Fulltext.pdfSource = no;
export const removeDocling: typeof Fulltext.removeDocling = no;
export const paperText: typeof Fulltext.paperText = no;

export const latexStatus: typeof Extras.latexStatus = async () => ({ ready: false, folder: null, own: false, installed: false, missing: [], canInstall: false, download: 0, disk: 0, installing: false, progress: '', problem: null });
export const installLatex: typeof Extras.installLatex = no;
export const installLatexPart: typeof Extras.installLatexPart = no;
export const cancelLatex: typeof Extras.cancelLatex = no;
export const removeLatex: typeof Extras.removeLatex = no;

export const sandbox: typeof Latex.sandbox = async () => null;
export const realpath: typeof Latex.realpath = no;
export const makePdf: typeof Latex.makePdf = no;
export const askSynctex: typeof Latex.askSynctex = no;
export class CannotBuild extends Error {}

export const previewVaultImport: typeof VaultImport.previewVaultImport = no;
export const runVaultImport: typeof VaultImport.runVaultImport = no;

export const placeWarnings: typeof Place.placeWarnings = async () => [];
export const refuseMove: typeof Place.refuseMove = async () => MESSAGE;
export const moveDesk: typeof Place.moveDesk = no;
export const followLinks: typeof Place.followLinks = async () => undefined;
export const finishMove: typeof Place.finishMove = async () => undefined;

/** The calendars read on a computer come with the desk; only their links are not here. */
export const parseLink: typeof CalendarLink.parseLink = () => ({ problem: 'Add calendars on your computer. They come here with the desk.' });
export const readLink: typeof CalendarLink.readLink = no;
export const pageHint: typeof CalendarLink.pageHint = () => '';
export const secretParts: typeof CalendarLink.secretParts = () => [];
export class LinkError extends Error {
  readonly trouble = 'bad';
  readonly status = undefined;
}

/** Settings reads it, but does not show it on a phone. */
export const mcpSetup: typeof Setup.mcpSetup = () => ({ command: '', args: [], claudeCode: '', antigravity: '', claudeDesktop: '', codex: '' });
