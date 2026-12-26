/** The LaTeX folder of a draft: listing and reading it, and where it is on this computer. */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { ignoredPath } from '../core/syncPlan';
import { atomicWrite, deskStateDir, isMissing, readBytes, safePath, validateRelative } from './files';
import type { DraftFileEntry, LatexEngine, NoteId, Version } from '../shared/types';

export const MAX_FILES = 2000;
export const MAX_TEXT = 1024 * 1024;
const LEFTOVER = /\.(aux|log|out|toc|lof|lot|fls|fdb_latexmk|synctex(\.gz)?|bbl|blg|bcf|nav|snm|vrb|xdv|idx|ind|ilg|glo|gls|glg|acn|acr|alg|ist|dvi|brf|maf|mtc\d*|ptc|thm|run\.xml)$/i;
/** What may be changed: nothing another program would run by itself (no `latexmkrc`, scripts or Lua). */
const EDITABLE = /\.(tex|ltx|bib|bst|sty|cls|bbx|cbx|tikz|pgf|txt|md|csv|tsv|dat)$/i;
const READABLE = /\.(py|r|m|jl|sh|lua|json|ya?ml|toml|ini|cfg|def|clo|fd)$/i;
export const KEPT = /\.(tex|bib|sty|cls|bst)$/i;

/** Handed to the system's own program: only LaTeX, which none of them runs. */
export const LATEX = /\.(tex|ltx|bib|sty|cls|bst)$/i;

export const generated = (rel: string) => LEFTOVER.test(rel);
export const editable = (rel: string) => EDITABLE.test(rel);
export const readable = (rel: string) => EDITABLE.test(rel) || READABLE.test(rel);
/** Never listed, read or changed. */
export const hiddenPath = (rel: string) => rel.split('/').some(part => part.startsWith('.') || part === 'node_modules') || ignoredPath(rel);

export async function isFolder(folder: string): Promise<boolean> {
  return fs.lstat(folder).then(stat => stat.isDirectory(), () => false);
}

/** Files by name, without links, hidden files and what LaTeX leaves behind. */
export async function listProject(root: string, { stat = true } = {}): Promise<{ files: DraftFileEntry[]; more: boolean }> {
  const files: DraftFileEntry[] = [];
  const folders = [''];
  let seen = 0;
  // Nearest folders first, so what is cut off is the deepest.
  for (let i = 0; i < folders.length; i++) {
    const dir = folders[i]!;
    const entries = await fs.readdir(path.join(root, dir), { withFileTypes: true }).catch(error => {
      if (dir) return [];
      throw error;
    });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      const rel = dir ? dir + '/' + entry.name : entry.name;
      if (hiddenPath(rel)) continue;
      if (++seen > MAX_FILES * 10) return { files, more: true };
      if (entry.isDirectory()) folders.push(rel);
      else if (entry.isFile() && !LEFTOVER.test(rel)) {
        if (files.length === MAX_FILES) return { files, more: true };
        const size = stat ? (await fs.lstat(path.join(root, rel)).catch(() => null))?.size : 0;
        if (size !== undefined) files.push({ file: rel, size, text: readable(rel) && size <= MAX_TEXT });
      }
    }
  }
  return { files, more: false };
}

export class Unreadable extends Error {}

const PDF_HEAD = Buffer.from('%PDF-');
/** Starts with `%PDF-` and ends with `%%EOF` in its last 2 KB. */
export const isWholePdf = (bytes: Buffer): boolean =>
  bytes.subarray(0, PDF_HEAD.length).equals(PDF_HEAD) && bytes.subarray(Math.max(0, bytes.length - 2048)).toString('latin1').includes('%%EOF');

/**
 * Read a PDF within `limit` that did not change size or time while being read.
 * False: the file held still and is not a whole PDF. Null: it could not be read as it was.
 */
export async function readStablePdf(
  root: string,
  rel: string,
  before: { size: number; mtimeMs: number },
  limit: number,
): Promise<{ bytes: Buffer; version: Version } | false | null> {
  if (before.size > limit) return null;
  const full = await safePath(root, rel);
  const data = await readBytes(root, rel);
  if (!data || data.bytes.length > limit || data.bytes.length !== before.size) return null;
  const after = await fs.lstat(full).catch(() => null);
  if (!after?.isFile() || after.size !== before.size || after.mtimeMs !== before.mtimeMs) return null;
  return isWholePdf(data.bytes) && data;
}

/** A text file of the folder, guarded like a desk file: no links, nothing outside. */
export async function readProjectText(root: string, rel: string): Promise<{ text: string; version: Version; bytes: Buffer; utf8: boolean }> {
  if (hiddenPath(rel) || !readable(rel)) throw new Unreadable('That file cannot be shown.');
  validateRelative(rel);
  const size = (await fs.lstat(path.join(root, rel)).catch(() => null))?.size ?? 0;
  if (size > MAX_TEXT) throw new Unreadable('That file is too large to show.');
  const data = await readBytes(root, rel);
  if (!data) throw new Unreadable('That file is no longer there.');
  if (data.bytes.includes(0)) throw new Unreadable('That is not a text file.');
  const text = data.bytes.toString('utf8');
  return { text, version: data.version, bytes: data.bytes, utf8: Buffer.from(text).equals(data.bytes) };
}

/** The `.tex` with `\documentclass`: `main.tex` first, then the one nearest the top. */
export async function findMain(root: string, files: DraftFileEntry[]): Promise<string | null> {
  const rank = (file: string) => [path.posix.basename(file).toLowerCase() === 'main.tex' ? 0 : 1, file.split('/').length] as const;
  const tex = files.filter(f => f.text && /\.(tex|ltx)$/i.test(f.file)).map(f => f.file)
    .sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1] || a.localeCompare(b));
  for (const file of tex) {
    const found = await readProjectText(root, file).catch(() => null);
    if (found && /^[^%\r\n]*\\documentclass/m.test(found.text)) return file;
  }
  return null;
}

// ---------- What this computer remembers. Never synced. ----------

export interface Link {
  folder: string;
  /** After relinking, keep the old project's PDF and build files separate. */
  buildKey?: string;
  main?: string;
  pdf?: string | null;
  engine?: LatexEngine;
}

export const draftsStateDir = (deskId: string) => path.join(deskStateDir(deskId), 'drafts');
/** The build folder of one draft. The id comes from a note, so it is never used as a name. */
export const buildDir = (deskId: string, draftId: NoteId) => path.join(draftsStateDir(deskId), createHash('sha256').update(draftId).digest('hex').slice(0, 32));

export async function readLinks(deskId: string): Promise<Record<NoteId, Link>> {
  try { return JSON.parse(await fs.readFile(path.join(draftsStateDir(deskId), 'links.json'), 'utf8')) as Record<NoteId, Link>; }
  catch (error) { if (isMissing(error)) return {}; throw error; }
}
/** Call inside the desk's lock. */
export async function writeLinks(deskId: string, links: Record<NoteId, Link>): Promise<void> {
  await atomicWrite(path.join(draftsStateDir(deskId), 'links.json'), Buffer.from(JSON.stringify(links, null, 2)));
}
