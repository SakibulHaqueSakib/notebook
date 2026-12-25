import { watch } from 'node:fs';
import { readdir, readFile, mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { kindOf, parseNote, twinId } from '../core/notes';
import type { ParsedNote } from '../core/notes';
import type { BrokenFile } from '../shared/types';
import { APP_NAME, DESK_VERSION } from '../shared/app';
import { deskStateDir, readBytes, replaceFile, safePath, withLock, isMissing, emptyFolder } from './files';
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
/** What the last sync left for the next one (`base.json`, written by sync.ts). */
async function leftBySync(deskId: string): Promise<string[]> {
  try { return (JSON.parse(await readFile(join(deskStateDir(deskId), 'base.json'), 'utf8')) as { left?: string[] }).left ?? []; }
  catch { return []; }
}
export interface WorkspaceIndex { notes: ParsedNote[]; broken: BrokenFile[] }
// Only Android sees every write, including those made by Java (forget in android/fs.ts).
export const phoneRevision = (watch as typeof watch & { revision?: () => number }).revision;
const parsed = new WeakMap<Buffer, ParsedNote | null>();
let reading: { root: string; revision: number; index: Promise<WorkspaceIndex> } | undefined;

export async function indexWorkspace(ctx: FileContext): Promise<WorkspaceIndex> {
  if (!phoneRevision) return scan(ctx);
  const revision = phoneRevision();
  if (reading?.root !== ctx.root || reading.revision !== revision) {
    const index = scan(ctx).finally(() => {
      if (reading?.index === index) reading = undefined;
    });
    reading = { root: ctx.root, revision, index };
  }
  // Each caller owns its notes, including arrays and other nested properties.
  return structuredClone(await reading.index);
}

async function scan(ctx: FileContext): Promise<WorkspaceIndex> {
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
        let note = parsed.get(data.bytes);
        if (note === undefined || (note && note.path !== path)) {
          const raw = data.bytes.toString('utf8');
          note = Buffer.from(raw).equals(data.bytes) ? parseNote(path, raw, data.version) : null;
          if (phoneRevision) parsed.set(data.bytes, note);
        }
        // Twin ids and settling belong to this scan alone.
        if (note) notes.push(phoneRevision ? { ...note } : note);
        else broken.push({ path, message: 'Cannot read properties.' });
      } catch { broken.push({ path, message: 'Cannot read file.' }); }
    }));
  }
  // Files with one id: the first by path has it, on every computer alike.
  const first = new Map<string, ParsedNote>();
  for (const note of notes.sort((a, b) => a.path < b.path ? -1 : 1)) {
    const other = first.get(note.id);
    if (!other) { first.set(note.id, note); continue; }
    for (const n of [other, note]) n.twin = n.path.split('/').at(-1)!;
    // The old name of a renamed note, still here because the sync could not finish.
    if (note.raw === other.raw) {
      const left = await leftBySync(ctx.deskId);
      note.settling = left.includes(note.path) || left.includes(other.path);
    }
    other.settling = other.settling !== false && !!note.settling;
    note.id = twinId(note.id, note.path);
  }
  return { notes: notes.sort((a,b) => a.path.localeCompare(b.path)), broken };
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
