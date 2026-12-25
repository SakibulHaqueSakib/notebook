/** Drafts: the part of the desk service for the user's own papers and reports. */
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { deskIdForVersion } from '../shared/app';
import { pdfCopy } from '../shared/draftSource';
import { diffLines, hunks } from '../core/diff';
import { splitLines } from '../core/texFile';
import { captureSources, draftNotes, setDraftNotes } from '../core/drafts';
import { ownId, setBody, type ParsedNote, type Properties } from '../core/notes';
import { tasksIn } from '../core/tasks';
import { buildDir, draftsStateDir, editable, findMain, generated, hiddenPath, isFolder, KEPT, listProject, MAX_FILES, MAX_TEXT, readLinks, readProjectText, Unreadable, writeLinks, type Link } from './draftFiles';
import { atomicWrite, hashBytes, historyRoom, inside, readBytes, removeFile, replaceFile, safePath, stateDir, validateRelative, withLock, type FileContext } from './files';
import { askSynctex, CannotBuild, makePdf, realpath, sandbox } from './latex';
import { checkNames, listFolder } from './remotes/folder';
import { readSettings } from './settings';
import { watchWorkspace, type WorkspaceIndex } from './workspace';
import type { BodyEdit, DraftBuild, DraftDesk, DraftNote, DraftPage, FileDiff, KeptVersion, NoteId, ProblemCode, PropertyEdit, Result } from '../shared/types';

const KEPT_LIMIT = 50 * 1024 * 1024;
const PDF_LIMIT = 100 * 1024 * 1024;

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (code: ProblemCode, message: string): Result<never> => ({ ok: false, problem: { code, message } });
const gone = () => fail('notFound', 'That draft is no longer there.');
const noFolder = () => fail('notFound', 'The folder of this draft is not on this computer.');
const ONLY_TEXT = 'Only LaTeX and plain text files can be changed.';
const NOT_UTF8 = 'This file is not UTF-8 text, so it cannot be changed safely.';
const versionsPath = (twin: NoteId) => {
  const id = ownId(twin);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('The id of this draft cannot be used as a folder name.');
  return 'Drafts/versions/' + id;
};

/** What the desk service gives this part of itself. */
export interface DraftDeps {
  who: 'user' | 'agent';
  context: () => Promise<FileContext | null>;
  index: () => Promise<WorkspaceIndex>;
  mutate: <T>(fn: (ctx: FileContext, idx: WorkspaceIndex) => Promise<Result<T>>, deskId?: string) => Promise<Result<T>>;
  write: (ctx: FileContext, path: string, raw: string, old: ParsedNote | null) => Promise<Result<ParsedNote>>;
  add: (ctx: FileContext, folder: string, title: string, props: Properties, body: string) => Promise<Result<ParsedNote>>;
  update: <T>(id: string, kind: 'draft', props: Properties, convert: (n: ParsedNote) => T, body?: BodyEdit, title?: string, edit?: PropertyEdit) => Promise<Result<T>>;
  matches: (ctx: FileContext, n: ParsedNote, version: string) => boolean;
  visible: (ctx: FileContext, n: ParsedNote) => ParsedNote;
  /** Note an agent's change of a file in a linked folder, so it can be undone. */
  linkedActivity: (ctx: FileContext, draft: ParsedNote, root: string, file: string, before: string, after: string) => Promise<void>;
  notify: () => void;
}

export function draftNote(n: ParsedNote): DraftNote {
  const text = (key: string) => typeof n.properties[key] === 'string' ? n.properties[key] : '';
  const tasks = tasksIn(n);
  return {
    id: n.id, twin: n.twin, title: n.title, kind: (text('kind') || 'other') as DraftNote['kind'], status: (text('status') || 'writing') as DraftNote['status'],
    venue: text('venue'), due: text('due') || null, work: text('work'), body: draftNotes(n.body), version: n.version,
    openEdits: tasks.filter(t => !t.done).length, doneEdits: tasks.filter(t => t.done).length,
  };
}

/** Write a file of a linked folder, keeping its rights (a new file would get the default ones). */
export async function replaceLinked(ctx: FileContext, file: string, bytes: Buffer, expected: string) {
  const full = await safePath(ctx.root, file);
  const mode = (await fs.lstat(full).catch(() => null))?.mode;
  const result = await replaceFile({ ...ctx, unlisted: true }, file, bytes, expected);
  if (result.ok && mode !== undefined) await fs.chmod(full, mode & 0o777).catch(() => undefined);
  return result;
}

export function draftService(deps: DraftDeps) {
  const { who, context, mutate, notify } = deps;
  const building = new Map<string, AbortController>();
  const note = (idx: WorkspaceIndex, id: NoteId) => idx.notes.find(n => n.id === id && n.kind === 'draft');
  const userOnly = () => fail('notAllowed', 'Only the user can do this, in the app.');

  // Two projects can start with identical main.tex files. Bind the edit to the one that was opened.
  const fileVersion = (ctx: FileContext, id: NoteId, folder: string, file: string, hash: string) =>
    'desk:' + ctx.deskId + ':' + hashBytes(Buffer.from(JSON.stringify([id, folder, file, hash])));

  async function linkOf(ctx: FileContext, id: NoteId): Promise<Link | undefined> {
    return (await readLinks(ctx.deskId))[ownId(id)];
  }
  /** The linked folder if it is there; null if none or missing. */
  async function folderOf(ctx: FileContext, id: NoteId): Promise<string | null> {
    const folder = (await linkOf(ctx, id))?.folder;
    return folder && await isFolder(folder) ? folder : null;
  }
  async function open(id: NoteId) {
    const ctx = await context();
    if (!ctx) return null;
    const n = note(await deps.index(), id);
    return n ? { ctx, n, link: await linkOf(ctx, id) } : null;
  }
  async function mainOf(folder: string, link: Link, files: DraftPage['files']): Promise<string | null> {
    return link.main && files.some(f => f.file === link.main) ? link.main : findMain(folder, files);
  }
  const stamp = async (file: string) => {
    const stat = await fs.lstat(file).catch(() => null);
    return stat?.isFile() ? { at: stat.mtime.toISOString(), time: stat.mtimeMs, version: stat.mtimeMs + ':' + stat.size } : null;
  };
  /** The draft's PDF: the one the user chose, else the newer of the made one and the one beside the main file. */
  async function currentPdf(ctx: FileContext, id: NoteId, folder: string | null, link: Link | undefined, main: string | null) {
    const chosen = link?.pdf ?? (main ? main.replace(/\.(tex|ltx)$/i, '.pdf') : null);
    const theirs = folder && chosen && !hiddenPath(chosen) && /\.pdf$/i.test(chosen)
      ? await safePath(folder, chosen).then(async full => ({ file: chosen, full, ...await stamp(full) }), () => null) : null;
    const madeFile = path.join(buildDir(ctx.deskId, link?.buildKey ?? ownId(id)), 'draft.pdf');
    const made = await stamp(madeFile);
    if (theirs?.version && (link?.pdf || !made || theirs.time! > made.time)) return { root: folder!, rel: theirs.file, at: theirs.at!, version: theirs.version, made: false };
    return made ? { root: path.dirname(madeFile), rel: 'draft.pdf', at: made.at, version: made.version, made: true } : null;
  }
  /** The SyncTeX data of a PDF, if it is not from an earlier run. The newer one, should there be two. */
  async function synctexOf({ root, rel }: { root: string; rel: string }) {
    const full = await safePath(root, rel);
    const pdf = await fs.lstat(full);
    const base = rel.replace(/\.pdf$/i, '');
    const found = await Promise.all(['.synctex.gz', '.synctex'].map(async end => {
      const stat = await safePath(root, base + end).then(name => fs.lstat(name)).catch(() => null);
      return stat?.isFile() && stat.size <= PDF_LIMIT ? { root, rel: base + end, time: stat.mtimeMs } : null;
    }));
    // ponytail: XeTeX writes the PDF some time after its data, so up to 2 minutes older is taken for the same run.
    return found.filter(f => f !== null).filter(f => f.time >= pdf.mtimeMs - 120_000).sort((a, b) => b.time - a.time)[0] ?? null;
  }
  async function lastBuild(ctx: FileContext, id: NoteId, link: Link | undefined): Promise<DraftBuild | null> {
    try { return JSON.parse(await fs.readFile(path.join(buildDir(ctx.deskId, link?.buildKey ?? ownId(id)), 'result.json'), 'utf8')) as DraftBuild; }
    catch { return null; }
  }
  async function manifest(ctx: FileContext, id: NoteId, name: string): Promise<KeptVersion | null> {
    if (name.includes('/')) return null;
    try {
      const data = await readBytes(ctx.root, versionsPath(id) + '/' + name + '/version.json');
      const value = data && JSON.parse(data.bytes.toString('utf8')) as KeptVersion;
      return value && Array.isArray(value.files) ? { ...value, name } : null;
    } catch { return null; }
  }
  async function versionNames(ctx: FileContext, id: NoteId): Promise<string[]> {
    return fs.readdir(await safePath(ctx.root, versionsPath(id))).catch(() => []);
  }
  async function versions(ctx: FileContext, id: NoteId): Promise<KeptVersion[]> {
    const all = await Promise.all((await versionNames(ctx, id).catch(() => [])).map(name => manifest(ctx, id, name)));
    return all.filter(v => v !== null).sort((a, b) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name));
  }
  const keptBytes = async (ctx: FileContext, id: NoteId, name: string, file: string) =>
    (await readBytes(ctx.root, versionsPath(id) + '/' + name + '/' + file))?.bytes ?? null;

  const desk: DraftDesk = {
    async listDrafts() {
      return (await deps.index()).notes.filter(n => n.kind === 'draft').map(draftNote).sort((a, b) => a.title.localeCompare(b.title));
    },
    async addDraft({ title }) {
      return mutate(async ctx => {
        const r = await deps.add(ctx, 'Drafts', title, { kind: 'paper', status: 'writing', venue: '', due: null, work: '' }, '## Notes\n\n## Edits\n');
        return r.ok ? ok(draftNote(deps.visible(ctx, r.value))) : r;
      });
    },
    async updateDraft(id, { title, body, version, expected, deskId, ...props }) {
      if (props.work) props.work = ownId(props.work);
      if (!body) return deps.update(id, 'draft', props, draftNote, undefined, title, { version, expected, deskId });
      return mutate(async (ctx, idx) => {
        const n = note(idx, id);
        if (!n) return gone();
        if (!deps.matches(ctx, n, body.version)) return fail('changed', 'The note changed. Reload and try again.');
        const r = await deps.write(ctx, n.path, setBody(n, setDraftNotes(n.body, body.text)), n);
        return r.ok ? ok(draftNote(deps.visible(ctx, r.value))) : r;
      }, body.deskId);
    },
    async getDraft(id) {
      const found = await open(id);
      if (!found) return null;
      const { ctx, n, link } = found;
      const folder = link && await folderOf(ctx, id);
      const listed = folder ? await listProject(folder).catch(() => null) : null;
      const main = folder && listed ? await mainOf(folder, link, listed.files) : null;
      const pdf = await currentPdf(ctx, id, folder ?? null, link, main);
      return {
        draft: draftNote(n), edits: tasksIn(n), folder: link?.folder ?? null, found: !!listed, files: listed?.files ?? [], moreFiles: !!listed?.more,
        main, engine: link?.engine ?? 'pdflatex', pdfFile: link?.pdf ?? null, pdf: pdf && { version: pdf.version, at: pdf.at, made: pdf.made },
        build: await lastBuild(ctx, id, link), building: building.has(ownId(id)), boxed: !!await sandbox(), versions: await versions(ctx, id),
      };
    },
    async linkDraftFolder(id, chosen) {
      if (who === 'agent' && !path.isAbsolute(chosen)) return fail('invalid', 'Give the full path to the draft folder.');
      return mutate(async (ctx, idx) => {
        if (!note(idx, id)) return gone();
        const real = (file: string) => realpath(file).catch(() => who === 'agent' ? null : path.resolve(file));
        const folder = await real(chosen);
        if (!folder || !await isFolder(folder)) return fail('notFound', 'That folder is not there.');
        const home = await real(homedir());
        if (!home || (who === 'agent' && (!inside(folder, home) || hiddenPath(path.relative(home, folder).split(path.sep).join('/'))))) {
          return fail('invalid', 'Choose a visible folder inside your home folder.');
        }
        if (folder === path.parse(folder).root || inside(home, folder)) return fail('invalid', 'Choose the folder of this one paper, not your whole home folder.');
        const storage = (await readSettings()).storage;
        for (const own of [ctx.root, stateDir(), ...(storage?.kind === 'folder' ? [storage.path] : [])]) {
          const other = await realpath(own).catch(() => path.resolve(own));
          if (inside(folder, other) || inside(other, folder)) return fail('invalid', 'Choose a folder outside your desk, its storage and the app’s own files.');
        }
        const links = await readLinks(ctx.deskId);
        const own = ownId(id);
        const previous = links[own];
        if (previous?.folder !== folder) {
          const buildKey = previous && hashBytes(Buffer.from(JSON.stringify([own, folder])));
          links[own] = { folder, engine: previous?.engine, buildKey };
        }
        await writeLinks(ctx.deskId, links);
        return ok(null);
      });
    },
    async setDraftFiles(id, { main, pdf, engine }) {
      return mutate(async ctx => {
        const links = await readLinks(ctx.deskId), link = links[ownId(id)];
        const folder = await folderOf(ctx, id);
        if (!link || !folder) return noFolder();
        const files = main || pdf ? (await listProject(folder)).files : [];
        const listed = (file: string, type: RegExp) => type.test(file) && files.some(f => f.file === file);
        if (main && !listed(main, /\.(tex|ltx)$/i) || pdf && !listed(pdf, /\.pdf$/i)) return fail('notFound', 'That file is not in the folder.');
        links[ownId(id)] = { ...link, ...(main && { main }), ...(pdf !== undefined && { pdf }), ...(engine && { engine }) };
        await writeLinks(ctx.deskId, links);
        return ok(null);
      });
    },
    async listDraftFiles() {
      const ctx = await context();
      if (!ctx) return [];
      const seen = new Set<string>();
      const drafts = (await deps.index()).notes.filter(n => n.kind === 'draft' && !seen.has(ownId(n.id)) && !!seen.add(ownId(n.id)));
      return (await Promise.all(drafts.map(async ({ id, title }) => {
        const folder = await folderOf(ctx, id);
        const listed = folder ? await listProject(folder, { stat: false }).catch(() => null) : null;
        return { id, title, files: listed?.files.map(f => f.file) ?? [] };
      }))).filter(draft => draft.files.length);
    },
    async readDraftFile(id, file, kept) {
      const found = await open(id);
      if (!found) return gone();
      const { ctx } = found;
      try {
        if (kept !== null) {
          const version = await manifest(ctx, id, kept);
          const bytes = version?.files.includes(file) ? await keptBytes(ctx, id, kept, file) : null;
          return bytes ? ok({ file, text: bytes.toString('utf8'), version: '' }) : fail('notFound', 'That file is not in this version.');
        }
        const folder = await folderOf(ctx, id);
        if (!folder) return noFolder();
        const { text, version, utf8 } = await readProjectText(folder, file);
        const fixed = !editable(file) ? ONLY_TEXT : !utf8 ? NOT_UTF8 : undefined;
        return ok({ file, text, version: fileVersion(ctx, id, folder, file, version), ...(fixed && { fixed }) });
      } catch (error) { return fail(error instanceof Unreadable ? 'invalid' : 'storage', error instanceof Error ? error.message : 'Could not read the file.'); }
    },
    async editDraftFile(id, { file, oldText, newText, version }) {
      return mutate(async (ctx, idx) => {
        const n = note(idx, id);
        if (!n) return gone();
        const folder = await folderOf(ctx, id);
        if (!folder) return noFolder();
        if (!editable(file)) return fail('notAllowed', ONLY_TEXT);
        const current = await readProjectText(folder, file);
        if (fileVersion(ctx, id, folder, file, current.version) !== version) return fail('changed', 'The file changed. Read it again.');
        if (!current.utf8) return fail('invalid', NOT_UTF8);
        // Text sent with plain line ends also matches a file with Windows ones.
        const windows = !current.text.includes(oldText) && current.text.includes('\r\n');
        const [before, after] = [oldText, newText].map(t => windows ? t.replace(/\r?\n/g, '\r\n') : t) as [string, string];
        const at = before ? current.text.indexOf(before) : current.text ? -1 : 0;
        if (at < 0) return fail('changed', 'That text is not in the file.');
        if (before && current.text.indexOf(before, at + 1) >= 0) return fail('invalid', 'That text occurs more than once. Include more of the lines around it.');
        const bytes = Buffer.from(current.text.slice(0, at) + after + current.text.slice(at + before.length));
        if (bytes.length > MAX_TEXT) return fail('invalid', 'This file would be too large to open again. Keep it within 1 MB.');
        const root: FileContext = { root: folder, deskId: ctx.deskId };
        const saved = await replaceLinked(root, file, bytes, current.version);
        if (!saved.ok) return saved;
        await deps.linkedActivity(ctx, n, folder, file, current.version, saved.value);
        return ok({ version: fileVersion(ctx, id, folder, file, saved.value) });
      });
    },
    async makeDraftPdf(id) {
      // Without the walls a file could read this computer; an agent may have written that file.
      if (who === 'agent' && !await sandbox()) return fail('notAllowed', 'This computer cannot wall LaTeX off, so only the user can make the PDF, in the app.');
      const found = await open(id);
      if (!found) return gone();
      const { ctx, link } = found;
      if (building.has(ownId(id))) return fail('busy', 'This PDF is already being made.');
      const controller = new AbortController();
      building.set(ownId(id), controller);
      try {
        const folder = link && await folderOf(ctx, id);
        if (!folder) return noFolder();
        const { files } = await listProject(folder);
        const main = await mainOf(folder, link, files);
        if (!main) return fail('notFound', 'No main .tex file: none has a \\documentclass line.');
        const prefix = path.posix.dirname(main) === '.' ? '' : path.posix.dirname(main) + '/';
        const subfolders = [...new Set(files.filter(f => f.file.startsWith(prefix)).map(f => path.posix.dirname(f.file.slice(prefix.length))).filter(d => d !== '.'))];
        const dir = buildDir(ctx.deskId, link?.buildKey ?? ownId(id));
        notify();
        // The app and an agent may build at once, so each has its own working folder.
        const build = await makePdf({ folder, desk: ctx.root, main, engine: link.engine ?? 'pdflatex', subfolders, dir: path.join(dir, who), pdf: path.join(dir, 'draft.pdf'), signal: controller.signal });
        await atomicWrite(path.join(dir, 'result.json'), Buffer.from(JSON.stringify(build)));
        return ok(build);
      } catch (error) {
        return fail(error instanceof CannotBuild ? 'invalid' : 'storage', error instanceof Error ? error.message : 'Could not make the PDF.');
      } finally {
        building.delete(ownId(id));
        notify();
      }
    },
    async cancelDraftPdf(id) {
      building.get(ownId(id))?.abort();
      return ok(null);
    },
    async addDraftSources(id, entries, version) {
      return mutate(async (ctx, idx) => {
        const n = note(idx, id);
        if (!n) return gone();
        if (!deps.matches(ctx, n, version)) return fail('changed', 'The draft changed. Try again.');
        const captured = captureSources(n.body, entries);
        if (!captured.added) return ok(0);
        const saved = await deps.write(ctx, n.path, setBody(n, captured.body), n);
        return saved.ok ? ok(captured.added) : saved;
      }, deskIdForVersion(version) ?? undefined);
    },
    async keepDraftPdf(id, bytes) {
      if (who === 'agent') return userOnly();
      const found = await open(id);
      if (!found) return gone();
      if (bytes.byteLength > PDF_LIMIT) return fail('invalid', 'The PDF is larger than 100 MB.');
      const data = Buffer.from(bytes);
      if (!data.subarray(0, 1024).includes('%PDF-')) return fail('invalid', 'Choose a PDF file.');
      const key = hashBytes(data);
      const root = path.join(draftsStateDir(found.ctx.deskId), 'pdf-copies');
      const rel = key + '.pdf';
      try {
        await fs.mkdir(root, { recursive: true });
        if (!await readBytes(root, rel)) await atomicWrite(await safePath(root, rel), data);
        return ok(key);
      } catch { return fail('storage', 'Could not keep a copy of this PDF.'); }
    },
    async getDraftPdf(id, kept, file, copy) {
      const found = await open(id);
      if (!found) return null;
      const { ctx, link } = found;
      try {
        if (copy !== undefined) return pdfCopy.safeParse(copy).success ? (await readBytes(path.join(draftsStateDir(ctx.deskId), 'pdf-copies'), copy + '.pdf'))?.bytes ?? null : null;
        if (kept !== null) return (await manifest(ctx, id, kept))?.hasPdf ? keptBytes(ctx, id, kept, 'draft.pdf') : null;
        const folder = link ? await folderOf(ctx, id) : null;
        let from: { root: string; rel: string } | null = null;
        if (file !== null) from = folder && /\.pdf$/i.test(file) && !hiddenPath(file) ? { root: folder, rel: file } : null;
        else {
          const main = folder && link ? await mainOf(folder, link, (await listProject(folder)).files) : null;
          from = await currentPdf(ctx, id, folder, link, main);
        }
        if (!from || (await fs.lstat(await safePath(from.root, from.rel))).size > PDF_LIMIT) return null;
        return (await readBytes(from.root, from.rel))?.bytes ?? null;
      } catch { return null; }
    },
    async findDraftLine(id, file, page, x, y, displayed) {
      if (who === 'agent') return userOnly();
      const found = await open(id);
      if (!found) return gone();
      const { ctx, link } = found;
      try {
        const folder = link ? await folderOf(ctx, id) : null;
        if (!folder) return noFolder();
        const { files } = await listProject(folder);
        const main = await mainOf(folder, link!, files);
        const pdf = file === null ? await currentPdf(ctx, id, folder, link, main)
          : /\.pdf$/i.test(file) && !hiddenPath(file) ? { root: folder, rel: file, made: false } : null;
        const beside = pdf && await synctexOf(pdf);
        const data = beside && (await readBytes(beside.root, beside.rel))?.bytes;
        if (!pdf || !beside || !data) return fail('notFound', file === null && !link?.pdf ? 'This PDF does not know its LaTeX yet. Make the PDF once more, then try again.'
          : 'There is no up-to-date SyncTeX file next to this PDF, so its LaTeX cannot be found.');
        // Read the data first. A build removes the old data before replacing the PDF.
        if (displayed && (await readBytes(pdf.root, pdf.rel))?.version !== displayed) {
          return fail('changed', 'The PDF changed. Try again on the new page.');
        }
        const answers = await askSynctex({ data, packed: beside.rel.endsWith('.gz'), desk: ctx.root, dir: buildDir(ctx.deskId, link?.buildKey ?? ownId(id)), page, x, y });

        const root = await realpath(folder);
        // A PDF from elsewhere may name its files from where it, or its main file, is.
        const bases = [folder, ...[pdf.made ? null : pdf.rel, main].filter(f => f !== null).map(f => path.dirname(path.join(folder, f)))].reverse();
        const same = (a: string, b: string) => process.platform === 'linux' ? a === b : a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
        for (const answer of answers) {
          for (const base of bases) {
            const real = await realpath(path.resolve(base, answer.file)).catch(() => null);
            const rel = real && path.relative(root, real).split(path.sep).join('/');
            const listed = rel && files.find(f => f.text && same(f.file, rel));
            if (!listed) continue;
            const lines = splitLines((await readProjectText(folder, listed.file)).text).length;
            return ok({ file: listed.file, line: Math.min(answer.line, lines) });
          }
        }
        const made = answers.map(answer => answer.file.split(/[\\/]/).at(-1)!).find(generated);
        if (made) return fail('notFound', /\.bbl$/i.test(made) ? 'LaTeX makes this part from your bibliography. Change it in the .bib file.' : `LaTeX makes this part by itself (${made}), so there is no line to show.`);
        return fail('notFound', answers.length ? 'This part does not come from a file in the folder of this draft.' : 'No LaTeX was found for this place. Try a word near it.');
      } catch (error) { return fail(error instanceof CannotBuild ? 'invalid' : 'storage', error instanceof Error ? error.message : 'Could not find the LaTeX.'); }
    },
    async keepDraftVersion(id, label) {
      const page = await desk.getDraft(id);
      if (!page) return gone();
      const found = await open(id);
      if (!found || !page.found) return noFolder();
      const { ctx } = found;
      if (page.moreFiles) return fail('invalid', `The folder has more than ${MAX_FILES} files, so a version would not be complete.`);
      const files = page.files.filter(f => KEPT.test(f.file));
      if (!files.length) return fail('notFound', 'There are no LaTeX files to keep.');
      for (const { file } of files) {
        try { validateRelative(file); }
        catch { return fail('invalid', `Rename “${file}” first: other computers cannot have a file with that name.`); }
      }
      try { checkNames(files.map(f => f.file)); }
      catch (error) { return fail('invalid', (error as Error).message + '. Rename one first.'); }
      const tooBig = (bytes: number) => fail('invalid', `This version would be ${Math.ceil(bytes / 1024 / 1024)} MB. A kept version can be at most 50 MB.`);
      const size = files.reduce((sum, f) => sum + f.size, 0);
      if (size > KEPT_LIMIT) return tooBig(size);
      const pdf = await desk.getDraftPdf(id, null, null);
      if (size + (pdf?.length ?? 0) > KEPT_LIMIT) return tooBig(size + (pdf?.length ?? 0));
      return mutate(async (ctx2) => {
        if (ctx2.deskId !== ctx.deskId) return fail('changed', 'Another desk is open now.');
        const folder = await folderOf(ctx2, id);
        if (!folder) return noFolder();
        const contents: [string, Buffer][] = [];
        for (const { file } of files) {
          const data = await readBytes(folder, file);
          if (data) contents.push([file, data.bytes]);
        }
        if (pdf) contents.push(['draft.pdf', Buffer.from(pdf)]);
        const total = contents.reduce((sum, [, bytes]) => sum + bytes.length, 0);
        if (total > KEPT_LIMIT) return tooBig(total);

        const at = new Date();
        const two = (value: number) => String(value).padStart(2, '0');
        const clean = label.replace(/[<>:"/\\|?*()\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).replace(/[. ]+$/, '') || 'Version';
        const base = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())} ${clean}`.normalize('NFC');
        const taken = new Set((await versionNames(ctx2, id)).map(name => name.normalize('NFC').toLowerCase()));
        let name = base;
        for (let i = 2; taken.has(name.toLowerCase()); i++) name = base + ' ' + i;
        const version: KeptVersion = { name, label: label.trim() || 'Version', at: at.toISOString(), files: contents.map(([file]) => file).filter(file => KEPT.test(file)), hasPdf: !!pdf };
        // The list is written last: a half-made version is not shown.
        contents.push(['version.json', Buffer.from(JSON.stringify(version, null, 2))]);
        for (const [file, bytes] of contents) {
          const result = await replaceFile(ctx2, versionsPath(id) + '/' + name + '/' + file, bytes, null);
          if (!result.ok) return result;
        }
        return ok(version);
      }, ctx.deskId);
    },
    async removeDraftVersion(id, name, forGood) {
      if (who === 'agent') return userOnly();
      return mutate<{ removed: boolean }>(async ctx => {
        if (!await manifest(ctx, id, name)) return fail('notFound', 'That version is no longer there.');
        const folder = versionsPath(id) + '/' + name + '/';
        const files = (await listFolder(ctx.root)).filter(rel => rel.startsWith(folder));
        const sizes = await Promise.all(files.map(async rel => (await fs.lstat(await safePath(ctx.root, rel))).size));
        const fits = sizes.reduce((sum, size) => sum + size, 0) <= await historyRoom(ctx);
        if (!fits && !forGood) return ok({ removed: false });
        // The list goes last: until then the version is shown, and can be removed again.
        const list = folder + 'version.json';
        for (const rel of [...files.filter(f => f !== list), list]) {
          if (!fits) { await fs.rm(await safePath(ctx.root, rel)); continue; }
          const data = await readBytes(ctx.root, rel);
          const result = data && await removeFile(ctx, rel, data.version);
          if (result && !result.ok) return result;
        }
        return ok({ removed: true });
      });
    },
    async compareDraftVersions(id, from, to) {
      if (who === 'agent') return userOnly();
      const found = await open(id);
      if (!found) return gone();
      const { ctx } = found;
      const [a, b] = await Promise.all([manifest(ctx, id, from), manifest(ctx, id, to)]);
      if (!a || !b) return fail('notFound', 'That version is no longer there.');
      const diffs: FileDiff[] = [];
      try {
        for (const file of [...new Set([...a.files, ...b.files])].sort()) {
          const [before, after] = await Promise.all([a.files.includes(file) ? keptBytes(ctx, id, from, file) : null, b.files.includes(file) ? keptBytes(ctx, id, to, file) : null]);
          if (before && after && before.equals(after)) continue;
          const split = (bytes: Buffer | null) => bytes?.length ? bytes.toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/) : [];
          const lines = diffLines(split(before), split(after)) ?? [{ kind: 'gap' as const, text: '' }];
          diffs.push({ file, change: !before ? 'added' : !after ? 'removed' : 'changed', lines: hunks(lines).slice(0, 2000) });
        }
      } catch (error) { return fail('storage', (error as Error).message); }
      return ok(diffs);
    },
  };

  /** Watch the linked folders and what a build (also an agent's) leaves in the state folder. */
  function watch(listener: () => void): () => void {
    let stopped = false;
    let stops: (() => void)[] = [];
    let state: (() => void) | undefined;
    let latest = 0;
    const folders = async () => {
      const mine = ++latest;
      const ctx = await context();
      if (!ctx) return;
      const links = Object.values(await readLinks(ctx.deskId));
      const present = await Promise.all(links.map(async link => await isFolder(link.folder) ? link.folder : null));
      if (stopped || mine !== latest) return;
      stops.forEach(stop => stop());
      stops = [...new Set(present)].flatMap(root => {
        if (!root) return [];
        try { return [watchWorkspace({ root }, listener, name => !hiddenPath(name.split(path.sep).join('/')))]; }
        catch { return []; }
      });
    };
    void (async () => {
      const ctx = await context();
      if (!ctx || stopped) return;
      const dir = draftsStateDir(ctx.deskId);
      await withLock(ctx.deskId, () => fs.mkdir(dir, { recursive: true }));
      if (stopped) return;
      state = watchWorkspace({ root: dir }, () => { void folders(); listener(); }, name => /(links\.json|result\.json|draft\.pdf)$/.test(name));
      await folders();
    })().catch(() => undefined);
    return () => { stopped = true; state?.(); stops.forEach(stop => stop()); };
  }

  return { desk, folderOf, watch };
}
