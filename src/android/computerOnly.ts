/**
 * Stands in for zotero.ts, fulltext.ts, latex.ts and vaultImport.ts: Zotero's database, docling, LaTeX
 * and the import of a vault stay on the computer, so none of their code is in the app
 * (vite.android.config.mts sends the imports here). The screens hide what would call them.
 */
import type * as Fulltext from '../node/fulltext';
import type * as Latex from '../node/latex';
import type * as VaultImport from '../node/vaultImport';
import type * as Zotero from '../node/zotero';

const MESSAGE = 'This works on a computer only.';
const no = (): never => { throw new Error(MESSAGE); };

export const checkZotero: typeof Zotero.checkZotero = async () => ({ ok: false, problem: { code: 'notAllowed', message: MESSAGE } });
export const findZotero: typeof Zotero.findZotero = async () => null;
export const listZoteroCollections: typeof Zotero.listZoteroCollections = () => [];
export const listZoteroPapers: typeof Zotero.listZoteroPapers = () => [];
export const paperPdfs: typeof Zotero.paperPdfs = async () => [];
export const preparePaperNotes: typeof Zotero.preparePaperNotes = no;

export const fullTextStatus: typeof Fulltext.fullTextStatus = async () => ({ installed: false, version: null, own: false, installing: false, working: false, progress: '' });
export const installDocling: typeof Fulltext.installDocling = no;
export const cancelFullText: typeof Fulltext.cancelFullText = no;
export const pdfSource: typeof Fulltext.pdfSource = no;
export const paperText: typeof Fulltext.paperText = no;

export const sandbox: typeof Latex.sandbox = async () => null;
export const makePdf: typeof Latex.makePdf = no;
export class CannotBuild extends Error {}

export const previewVaultImport: typeof VaultImport.previewVaultImport = no;
export const runVaultImport: typeof VaultImport.runVaultImport = no;
