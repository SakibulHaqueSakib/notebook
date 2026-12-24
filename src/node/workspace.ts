import { watch } from 'node:fs';
import { readdir, mkdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { kindOf, parseNote } from '../core/notes';
import type { ParsedNote } from '../core/notes';
import type { BrokenFile } from '../shared/types';
import { APP_NAME, DESK_VERSION } from '../shared/app';
import { readBytes, replaceFile, safePath, withLock, isMissing, emptyFolder } from './files';
import type { FileContext } from './files';

/** A desk written by a later version of the app: leave it alone and say why. */
export class NewerDeskError extends Error {
  // No name, so String(error) is just the sentence shown to the user.
  override name = '';
  constructor() { super(`This desk was made by a newer version of ${APP_NAME}. Update the app to open it.`); }
}
export function refuseNewer(version: unknown): void {
  if (typeof version === 'number' && version > DESK_VERSION) throw new NewerDeskError();
}

const folders = ['Thoughts', 'Meetings', 'Work', 'Papers', 'AI log', 'Summaries', 'Drafts'];
export async function openWorkspace(folder: string): Promise<FileContext> {
  const root = resolve(folder);
  const data = await readBytes(root, 'desk.json');
  const desk = data && JSON.parse(data.bytes.toString()) as { version: number; id: string } | null;
  refuseNewer(desk?.version);
  if (!desk || desk.version !== DESK_VERSION || !/^[a-zA-Z0-9_-]+$/.test(desk.id)) throw new Error('This is not a desk folder.');
  return { root, deskId: desk.id };
}
export async function newWorkspace(folder: string): Promise<FileContext> {
  const root = resolve(folder);
  await mkdir(root, { recursive: true });
  if (!await emptyFolder(root)) throw new Error('Choose an empty folder.');
  const ctx = { root, deskId: randomUUID() };
  await withLock(ctx.deskId, async () => {
    const result = await replaceFile(ctx, 'desk.json', Buffer.from(JSON.stringify({ version: 1, id: ctx.deskId })), null);
    if (!result.ok) throw new Error(result.problem.message);
    for (const folder of [...folders, 'Highlights', 'Highlights/pictures']) await mkdir(await safePath(root, folder), { recursive: true });
    const tasks = await replaceFile(ctx, 'Tasks.md', Buffer.from(''), null);
    if (!tasks.ok) throw new Error(tasks.problem.message);
  });
  return ctx;
}
export interface WorkspaceIndex { notes: ParsedNote[]; broken: BrokenFile[] }
export async function indexWorkspace(ctx: FileContext): Promise<WorkspaceIndex> {
  const paths = ['Tasks.md'];
  for (const folder of folders) {
    try {
      const entries = await readdir(await safePath(ctx.root, folder));
      for (const name of entries) if (kindOf(folder + '/' + name)) paths.push(folder + '/' + name);
    } catch (error) { if (!isMissing(error)) throw error; }
  }
  const notes: ParsedNote[] = [];
  const broken: BrokenFile[] = [];
  for (let i = 0; i < paths.length; i += 64) {
    await Promise.all(paths.slice(i, i + 64).map(async path => {
      try {
        const data = await readBytes(ctx.root, path);
        if (!data) return;
        const raw = data.bytes.toString('utf8');
        const note = Buffer.from(raw).equals(data.bytes) ? parseNote(path, raw, data.version) : null;
        if (note) notes.push(note);
        else broken.push({ path, message: 'Cannot read properties.' });
      } catch { broken.push({ path, message: 'Cannot read file.' }); }
    }));
  }
  const counts = new Map<string, number>();
  for (const note of notes) counts.set(note.id, (counts.get(note.id) ?? 0) + 1);
  const valid = notes.filter(n => {
    if (counts.get(n.id) === 1) return true;
    broken.push({ path: n.path, message: 'Another note has the same id.' });
    return false;
  });
  return { notes: valid.sort((a,b) => a.path.localeCompare(b.path)), broken };
}
export function watchWorkspace(ctx: Pick<FileContext, 'root'>, listener: () => void, wanted?: (name: string) => boolean): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watcher = watch(ctx.root, { recursive: true, persistent: false }, (_event, name) => {
    if (name && (basename(name).startsWith('.notebook-tmp-media-') || (wanted && !wanted(name)))) return;
    clearTimeout(timer);
    timer = setTimeout(listener, 100);
    timer.unref();
  });
  watcher.on('error', () => listener());
  return () => { clearTimeout(timer); watcher.close(); };
}
