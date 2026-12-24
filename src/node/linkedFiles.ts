/**
 * The files tasks link to, on this computer. Only the app window uses this (never an agent): links
 * come from synced and AI-written notes, so only harmless documents go to the system's programs.
 */
import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { atomicWrite, inside, isMissing, stateDir, withLock } from './files';
import type { LinkedFile } from '../shared/types';

/** Shown inside the app, read only; also scripts, which are never run. */
const TEXT = new Set(('txt md markdown tex bib sty cls bst log csv tsv json yaml yml toml ini cfg conf xml html css ' +
  'py r m jl ipynb c h cpp hpp cc cs java kt js mjs cjs ts jsx tsx sh bash zsh ps1 bat cmd sql rs go rb pl lua php swift scala f f90 do sas stan v sv vhd ino cmake dockerfile makefile').split(' '));
/** Handed to the system's program. No macro-carrying or unknown types. */
const DOCUMENTS = new Set('pdf docx xlsx pptx odt ods odp epub png jpg jpeg gif webp bmp tif tiff mp3 wav mp4'.split(' '));
const TEXT_LIMIT = 2 * 1024 * 1024;

/** Where missing files were found: by file, and by the folder they were in; and where desks went. Kept on this computer only. */
interface Found { files: Record<string, string>; folders: Record<string, string>; desks: Record<string, string> }
const store = () => path.join(stateDir(), 'links.json');
async function found(): Promise<Found> {
  try { return { files: {}, folders: {}, desks: {}, ...JSON.parse(await readFile(store(), 'utf8')) as Partial<Found> }; }
  catch (error) { if (isMissing(error)) return { files: {}, folders: {}, desks: {} }; throw error; }
}

const there = async (file: string) => path.isAbsolute(file) && await stat(file).then(() => true, () => false);
const expand = (file: string) => file.startsWith('~/') ? path.join(homedir(), file.slice(2)) : path.normalize(file); // Backslashes on Windows, or its Explorer shows nothing.
const folderOf = (file: string) => file.slice(0, file.lastIndexOf('/'));

/** Judged by where the path really leads, so a link named `.pdf` to a script is not opened. */
async function kind(file: string): Promise<LinkedFile['open']> {
  const real = await realpath(file);
  if (!(await stat(real)).isFile()) return null;
  const name = path.basename(real).toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
  return TEXT.has(ext) ? 'text' : name.includes('.') && DOCUMENTS.has(ext) ? 'document' : null;
}

export async function checkLinked(file: string): Promise<LinkedFile> {
  const moved = await found();
  const first = expand(file);
  const along = Object.entries(moved.desks).filter(([from]) => inside(first, from)).map(([from, to]) => follow(first, from, to));
  for (const local of [first, moved.files[file], ...along]) {
    if (local && await there(local)) return { path: local, open: await kind(local).catch(() => null), offer: null };
  }
  const folder = moved.folders[folderOf(file)];
  const offer = folder ? path.join(folder, file.slice(file.lastIndexOf('/') + 1)) : null;
  return { path: null, open: null, offer: offer && await there(offer) ? offer : null };
}

const follow = (file: string, from: string, to: string) => inside(file, from) ? path.join(to, path.relative(from, file)) : file;
/** The desk moved: links to files in it still name the old folder, here and on other computers. */
export async function followFiles(from: string, to: string): Promise<void> {
  await withLock('__links__', async () => {
    const moved = await found();
    for (const places of [moved.files, moved.folders, moved.desks]) {
      for (const [name, place] of Object.entries(places)) places[name] = follow(place, from, to);
    }
    moved.desks[from] = to;
    delete moved.desks[to];
    await atomicWrite(store(), Buffer.from(JSON.stringify(moved, null, 2)));
  });
}
export async function rememberFound(file: string, local: string): Promise<void> {
  await withLock('__links__', async () => {
    const moved = await found();
    moved.files[file] = local;
    moved.folders[folderOf(file)] = path.dirname(local);
    await atomicWrite(store(), Buffer.from(JSON.stringify(moved, null, 2)));
  });
}

/** The text of a file that is shown in the app. Throws with words for the user. */
export async function readLinked(file: string): Promise<string> {
  const { path: local, open } = await checkLinked(file);
  if (!local) throw new Error('This file is not on this computer.');
  if (open !== 'text') throw new Error('This file cannot be shown here.');
  if ((await stat(local)).size > TEXT_LIMIT) throw new Error('This file is too large to show here.');
  const bytes = await readFile(local);
  if (bytes.includes(0)) throw new Error('This file is not text.');
  return bytes.toString('utf8');
}
