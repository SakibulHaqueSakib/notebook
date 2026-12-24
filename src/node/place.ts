/** Where the desk folder is: what to say about a place, and moving the desk there. Computers only. */
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { readLinks, writeLinks } from './draftFiles';
import { followFiles } from './linkedFiles';
import { atomicWrite, hashBytes, inside, isMissing, rename, stateDir, withLock, writeStagingFile, type FileContext } from './files';
import { readSettings, saveSettings } from './settings';
import { openWorkspace } from './workspace';
import type { StorageTarget } from '../shared/types';

const overlaps = (a: string, b: string) => inside(a, b) || inside(b, a);
const exists = (file: string) => fs.lstat(file).then(() => true, () => false);
/** With links resolved as far as the path exists. */
async function real(folder: string): Promise<string> {
  const full = path.resolve(folder);
  try { return await fs.realpath(full); }
  catch {
    const up = path.dirname(full);
    return up === full ? full : path.join(await real(up), path.basename(full));
  }
}

// ponytail: known names only; a cloud folder under another name (an rclone mount) is not seen.
const CLOUD = /^(onedrive|dropbox|google ?drive|my drive)($|[ \-_(])|^(cloudstorage|mobile documents|gvfs|\.gvfs)$/i;
/** Allowed, but the user should know first. */
export async function placeWarnings(folder: string): Promise<string[]> {
  const full = await real(folder);
  const warnings: string[] = [];
  // From the folder above: a desk that is a repository of its own holds no code.
  for (let dir = path.dirname(full); ; dir = path.dirname(dir)) {
    // A repository has a HEAD; `.git` as a file is a worktree or submodule.
    const git = path.join(dir, '.git');
    if (await exists(path.join(git, 'HEAD')) || await fs.lstat(git).then(stat => stat.isFile(), () => false)) {
      warnings.push('This folder is inside a git repository. Your notes could be committed together with code.');
      break;
    }
    if (dir === path.dirname(dir)) break;
  }
  if ([full, path.resolve(folder)].some(p => p.split(path.sep).some(part => CLOUD.test(part)))) {
    warnings.push('A cloud program seems to sync this folder. Two programs would then change the same files.');
  }
  return warnings;
}

type Kind = 'folder' | 'link' | 'file';
/** Everything below `root`, folders before what they hold. */
async function walk(root: string): Promise<[string, Kind][]> {
  const found: [string, Kind][] = [];
  const folders = [''];
  for (let i = 0; i < folders.length; i++) {
    for (const entry of await fs.readdir(path.join(root, folders[i]!), { withFileTypes: true })) {
      const rel = path.join(folders[i]!, entry.name);
      if (entry.name === '.DS_Store') continue;
      if (entry.isDirectory()) folders.push(rel);
      else if (!entry.isFile() && !entry.isSymbolicLink()) throw new Error('This cannot be moved: ' + rel);
      found.push([rel, entry.isDirectory() ? 'folder' : entry.isFile() ? 'file' : 'link']);
    }
  }
  return found;
}
async function sign(file: string, kind: Kind): Promise<string> {
  return kind === 'folder' ? kind : kind === 'link' ? 'link:' + await fs.readlink(file) : hashBytes(await fs.readFile(file));
}
/** Is everything in `a` also in `b`, byte for byte? */
async function within(a: string, b: string): Promise<boolean> {
  const there = new Map(await walk(b));
  for (const [rel, kind] of await walk(a)) {
    if (there.get(rel) !== kind || await sign(path.join(a, rel), kind) !== await sign(path.join(b, rel), kind)) return false;
  }
  return true;
}
async function copyTree(from: string, to: string, step: () => Promise<void>): Promise<void> {
  await fs.mkdir(to);
  for (const [rel, kind] of await walk(from)) {
    const source = path.join(from, rel), target = path.join(to, rel);
    if (kind === 'folder') await fs.mkdir(target);
    else if (kind === 'link') await fs.symlink(await fs.readlink(source), target);
    else {
      const stat = await fs.stat(source);
      // Flushed to the disk before the old one may go.
      await writeStagingFile(target, await fs.readFile(source));
      await fs.utimes(target, stat.atime, stat.mtime);
      await fs.chmod(target, stat.mode & 0o777).catch(() => undefined);
      await step();
    }
  }
}

export interface MoveOptions {
  storage?: StorageTarget | null;
  /** Put a folder in the system's bin. */
  trash?: (folder: string) => Promise<void>;
  /** For tests: as if the new place were on another disk. */
  copy?: boolean;
  /** For tests: the free bytes at a folder. */
  free?: (folder: string) => Promise<number>;
  /** Test interruption hook, called after each step on the disk. */
  afterStep?: (step: string) => void | Promise<void>;
}

/** Why the desk at `root` cannot go to `target`, in words; or null. */
export async function refuseMove(root: string, target: string, options: MoveOptions = {}): Promise<string | null> {
  const from = await real(root), to = await real(target);
  if (overlaps(to, from)) return 'Choose a folder outside the desk you have now.';
  if (options.storage?.kind === 'folder' && overlaps(to, await real(options.storage.path))) return 'Choose a folder outside the storage folder.';
  if (overlaps(to, await real(stateDir()))) return 'Choose a folder outside Notebook’s own files.';
  // A draft's folder inside the desk goes along; any other would then hold the notes as files of the paper.
  const { deskId } = await openWorkspace(from);
  for (const { folder } of Object.values(await readLinks(deskId))) {
    const linked = await real(folder);
    if (!inside(linked, from) && overlaps(to, linked)) return 'Choose a folder outside the LaTeX folder of your draft: ' + linked;
  }
  const stat = await fs.lstat(to).catch(error => { if (isMissing(error)) return null; throw error; });
  if (stat && !(stat.isDirectory() && (await fs.readdir(to)).every(name => name === '.DS_Store'))) return 'Choose an empty or new folder.';
  let near = path.dirname(to);
  while (!await exists(near)) near = path.dirname(near);
  // Room matters only when the files are copied.
  if (options.copy || (await fs.stat(near)).dev !== (await fs.stat(from)).dev) {
    let need = 0;
    for (const [rel, kind] of await walk(from)) if (kind === 'file') need += (await fs.stat(path.join(from, rel))).size;
    const free = options.free ? await options.free(near) : await fs.statfs(near).then(s => s.bavail * s.bsize);
    if (need > free) return 'There is not enough room there.';
  }
  return null;
}

/** Folders of drafts that were inside the desk are inside it still, and so are files that tasks link to. */
export async function followLinks(deskId: string, from: string, to: string): Promise<void> {
  const links = await readLinks(deskId);
  const moved = Object.values(links).filter(link => inside(link.folder, from));
  for (const link of moved) link.folder = path.join(to, path.relative(from, link.folder));
  if (moved.length) await writeLinks(deskId, links);
  await followFiles(from, to);
}

// ---------- Moving. The journal says what was under way, so that a stop at any point can be settled. ----------

interface Journal { deskId: string; from: string; to: string }
const MOVE_LOCK = '__move__';
const journalFile = () => path.join(stateDir(), 'move.json');
/** The old folder while it is compared for the last time: nothing saves into a folder that is not there. */
const asideOf = (j: Journal) => path.join(path.dirname(j.from), '.notebook-tmp-old-' + j.deskId);
const stagingOf = (j: Journal) => path.join(path.dirname(j.to), '.notebook-tmp-move-' + j.deskId);
async function readJournal(): Promise<Journal | null> {
  try { return JSON.parse(await fs.readFile(journalFile(), 'utf8')) as Journal; }
  catch (error) { if (isMissing(error)) return null; throw error; }
}
const holds = (folder: string, deskId: string) => openWorkspace(folder).then(ctx => ctx.deskId === deskId, () => false);

/** The settings name the new folder: the old one can go. Kept when it holds something the new one does not, or cannot go to the bin. */
async function finish(j: Journal, options: MoveOptions): Promise<string | null> {
  await followLinks(j.deskId, j.from, j.to);
  const aside = asideOf(j);
  if (await exists(j.from) && !await exists(aside)) await rename(j.from, aside).catch(() => undefined);
  await options.afterStep?.('aside');
  if (await exists(aside)) {
    const same = await within(aside, j.to).catch(() => false);
    if (same && !options.trash) await fs.rm(aside, { recursive: true, force: true }).catch(() => undefined);
    else {
      // Under its own name again, also in the bin.
      const back = await rename(aside, j.from).then(() => true, () => false);
      if (same) await options.trash!(back ? j.from : aside).catch(() => undefined);
    }
  }
  const kept = await exists(j.from) ? j.from : await exists(aside) ? aside : null;
  await options.afterStep?.('remove');
  await fs.rm(journalFile(), { force: true });
  return kept;
}

export async function moveDesk(ctx: FileContext, target: string, options: MoveOptions = {}): Promise<{ folder: string; kept: string | null }> {
  const step = async (name: string) => { await options.afterStep?.(name); };
  // Waits for a sync that is running, and for a save.
  return withLock(MOVE_LOCK, () => withLock(ctx.deskId + '-sync', () => withLock(ctx.deskId, async () => {
    if ((await readSettings()).folder !== ctx.root) throw new Error('The desk changed. Try again.');
    const problem = await refuseMove(ctx.root, target, options);
    if (problem) throw new Error(problem);
    const j: Journal = { deskId: ctx.deskId, from: await real(ctx.root), to: await real(target) };
    await fs.mkdir(path.dirname(j.to), { recursive: true });
    await atomicWrite(journalFile(), Buffer.from(JSON.stringify(j)));
    await step('journal');
    const staging = stagingOf(j);
    try {
      // An empty folder there goes first: Windows will not rename onto one.
      await fs.rm(path.join(j.to, '.DS_Store'), { force: true });
      await fs.rmdir(j.to).catch(error => { if (!isMissing(error)) throw new Error('Make a new folder there for the desk.'); });
      await step('clear');
      let renamed = false;
      if (!options.copy) {
        try { await rename(j.from, j.to); renamed = true; }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'EXDEV') throw new Error('The folder could not be moved. Close other programs that use it and try again. (' + code + ')');
        }
      }
      if (renamed) await step('rename');
      else {
        await fs.rm(staging, { recursive: true, force: true });
        await copyTree(j.from, staging, () => step('file'));
        if (!await within(j.from, staging) || !await within(staging, j.from)) throw new Error('The copy did not match. Nothing was moved.');
        await step('copy');
        await rename(staging, j.to);
        await step('publish');
      }
      await saveSettings({ folder: j.to });
      await step('switch');
    } catch (error) {
      // Settle it now, as after a crash.
      await settle(options).catch(() => undefined);
      throw error;
    }
    return { folder: j.to, kept: await finish(j, options) };
  })));
}

/** Call inside the move lock. */
async function settle(options: MoveOptions): Promise<void> {
  const j = await readJournal();
  if (!j) return;
  await fs.rm(stagingOf(j), { recursive: true, force: true });
  let { folder } = await readSettings();
  if (folder !== j.to) {
    const old = await holds(j.from, j.deskId), moved = await holds(j.to, j.deskId);
    if (!old && moved && folder && await real(folder) === j.from) {
      await saveSettings({ folder: j.to });
      folder = j.to;
    } else {
      // The old one is the desk still; a finished copy that was never switched to goes.
      if (old && moved && await within(j.to, j.from).catch(() => false)) await fs.rm(j.to, { recursive: true, force: true });
      // Neither can be reached: ask again later.
      if (old || moved) await fs.rm(journalFile(), { force: true });
      return;
    }
  }
  // The new place cannot be reached: leave everything for later.
  if (await holds(j.to, j.deskId)) await finish(j, options);
}

/**
 * A move that was cut short is settled before anything reads or writes the desk. What cannot be
 * settled now stays in the journal for later: the app must still open.
 */
export async function finishMove(options: MoveOptions = {}): Promise<void> {
  try {
    if (await readJournal()) await withLock(MOVE_LOCK, () => settle(options));
  } catch (error) { console.error(error); }
}
