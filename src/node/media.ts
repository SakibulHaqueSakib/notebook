import { lstat, readdir, rm } from 'node:fs/promises';
import { mediaUsed } from '../core/media';
import { isMediaName, isMediaPath } from '../shared/media';
import { isMissing, readBytes, readVersion, safeName, safePath, type FileContext } from './files';
import { listFolder } from './remotes/folder';

async function mediaNames(root: string) {
  const folder = await safePath(root, 'Media');
  return (await readdir(folder, { withFileTypes: true }).catch(error => {
    if (isMissing(error)) return [];
    throw error;
  })).filter(entry => entry.isFile() && isMediaName(entry.name)).map(entry => 'Media/' + entry.name);
}

/** Upload under this name in `Media/` until it is whole. */
export const UPLOAD = '.notebook-tmp-media-';
/** What a stopped upload left. After a day nothing writes to it any more. */
export async function clearUploads(root: string): Promise<void> {
  try {
    const folder = await safePath(root, 'Media');
    for (const name of await readdir(folder)) {
      if (!name.startsWith(UPLOAD)) continue;
      const file = await safePath(root, 'Media/' + name);
      if (Date.now() - (await lstat(file)).mtimeMs >= 86_400_000) await rm(file, { force: true });
    }
  } catch { /* No such folder, or it cannot be read: next time. */ }
}

export async function mediaFile(root: string, path: string) {
  if (!isMediaPath(path)) return null;
  try {
    const file = await safePath(root, path);
    const info = await lstat(file);
    return info.isFile() ? { file, size: info.size } : null;
  } catch { return null; }
}

/** Pick the same name again if the desk already has these bytes. */
export async function mediaDestination(ctx: FileContext, name: string, hash: string, at: Date) {
  const tag = '-' + hash.slice(0, 16);
  for (const path of await mediaNames(ctx.root)) {
    if (path.includes(tag) && await readVersion(ctx.root, path) === hash) return path;
  }
  const suffix = /\.[a-z0-9]{1,12}$/i.exec(name)?.[0] ?? '';
  const title = safeName(name.slice(0, name.length - suffix.length)).replace(/\p{Cc}/gu, ' ').replace(/^\.+/, '').slice(0, 60).trim() || 'File';
  const time = at.toISOString().replaceAll(':', '-').replace('.', '-');
  const stem = 'Media/' + title + ' ' + time + tag;
  for (let n = 1; ; n++) {
    const path = stem + (n === 1 ? '' : '-' + n) + suffix.toLowerCase();
    if (!await mediaFile(ctx.root, path)) return path;
  }
}

export async function unusedMedia(root: string, pending: string[] = []) {
  const unused = new Set(await mediaNames(root));
  if (!unused.size) return [];
  const keep = (words: string, path: string) => {
    for (const target of mediaUsed(words, path)) unused.delete(target);
  };
  for (const text of pending) keep(text, 'Notes/draft.md');
  // Include broken notes and conflict copies, which the desk index skips.
  for (const path of await listFolder(root, true)) {
    if (path.startsWith('Media/') || !/\.md$/i.test(path)) continue;
    const note = await readBytes(root, path);
    if (note) keep(note.bytes.toString('utf8'), path);
  }
  const files = [];
  for (const path of unused) {
    const info = await mediaFile(root, path);
    if (info) files.push({ path, ...info });
  }
  return files;
}
