import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { appendSection, createNote, lines, parseNote, section, setBody, setProperty } from '../core/notes';
import type { ParsedNote, Properties } from '../core/notes';
import { changeLine, changeTask, tasksIn } from '../core/tasks';
import { mergePapers, parseZoteroKey, zoteroKey, zoteroLink } from '../core/papers';
import { searchNotes } from '../core/search';
import { LOOSE_TASKS_ID } from '../shared/app';
import type { Activity, AiLogEntry, BodyEdit, Desk, ImportedNote, LineRef, Meeting, Note, PaperCard, PaperPage, PaperRef, ProblemCode, ReferenceToExplore, Result, Task, Thought, WorkItem, WorkspaceSettings } from '../shared/types';
import { atomicWrite, deskStateDir, isMissing, readBytes, readHistory, removeFile, replaceFile, withLock } from './files';
import type { FileContext } from './files';
import { indexWorkspace, newWorkspace, openWorkspace, watchWorkspace } from './workspace';
import type { WorkspaceIndex } from './workspace';
import { readSettings, saveSettings } from './settings';
import { SyncService } from './sync';
import type { OneDriveAuth } from './onedriveAuth';
import { FolderRemote } from './remotes/folder';
import * as zotero from './zotero';
import * as vaultImport from './vaultImport';
import type { ZoteroSnapshot } from './zotero';
import type { StorageTarget, ZoteroStatus } from '../shared/types';

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (code: ProblemCode, message: string): Result<never> => ({ ok: false, problem: { code, message } });
const missing = () => fail('notFound', 'That note is no longer there.');
const changed = () => fail('changed', 'The note changed. Reload and try again.');
const unavailable = () => fail('unexpected', 'This feature is not ready yet.');
const day = (offset = 0) => {
  const d = new Date(); d.setDate(d.getDate() + offset);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};
const str = (n: ParsedNote, key: string): string => { const value = n.properties[key]; return typeof value === 'string' ? value : ''; };
const arr = (n: ParsedNote, key: string) => (n.properties[key] ?? []) as string[];
const nullable = (n: ParsedNote, key: string) => str(n, key) || null;
const noteView = ({ id, kind, title, path, body, version }: ParsedNote): Note => ({ id, kind, title, path, body, version });
const work = (n: ParsedNote): WorkItem => {
  const tasks = tasksIn(n);
  return { id: n.id, title: n.title, status: str(n, 'status') as WorkItem['status'], about: str(n, 'about'), area: str(n, 'area'), started: nullable(n, 'started'), finished: nullable(n, 'finished'), body: n.body, version: n.version, openTasks: tasks.filter(t => !t.done).length, doneTasks: tasks.filter(t => t.done).length };
};
const thought = (n: ParsedNote): Thought => ({ id: n.id, title: n.title, date: str(n, 'date'), body: n.body, version: n.version });
const meeting = (n: ParsedNote): Meeting => ({ ...thought(n), with: arr(n, 'with') });
const ai = (n: ParsedNote): AiLogEntry => ({ id: n.id, when: str(n, 'when'), done: str(n, 'done'), check: str(n, 'check'), project: str(n, 'project') });
const name = (title: string) => title.replace(/[<>:"/\\|?*]/g, ' ').replace(/\s/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 150) || 'Untitled';
const byNewest = <T>(items: T[], date: (item: T) => string) => items.sort((a,b) => date(b).localeCompare(date(a)));
interface ActivityRecord extends Activity { before: string | null; after: string | null; renamedFrom?: string }

export function createDesk({ who, oneDrive }: { who: 'user' | 'agent'; oneDrive?: OneDriveAuth }): Desk {
  const listeners = new Set<() => void>();
  let watchedRoot: string | null = null;
  let stopWatch: (() => void) | undefined;
  let snapshot: ZoteroSnapshot | null = null;
  let zoteroProblem: ZoteroStatus['problem'] = null;
  let sync: SyncService | undefined;
  let syncKey = '';
  async function syncService(): Promise<SyncService> {
    const ctx = await context();
    const settings = await readSettings();
    await oneDrive?.accountName();
    const key = JSON.stringify([ctx, settings.storage, settings.deviceName]);
    if (!sync || key !== syncKey) {
      sync?.stop();
      syncKey = key;
      sync = new SyncService(ctx, { deviceName: settings.deviceName, target: settings.storage, onChange: notify, oneDrive: oneDrive ? target => oneDrive.remote(target.path) : undefined });
      if (who === 'user' && settings.storage) sync.start();
    }
    return sync;
  }
  const notify = () => { for (const listener of listeners) listener(); };
  async function context(): Promise<FileContext | null> {
    const settings = await readSettings();
    if (!settings.folder) return null;
    return openWorkspace(settings.folder);
  }
  async function watchCurrent() {
    const ctx = await context();
    if (ctx?.root === watchedRoot && stopWatch) return;
    stopWatch?.();
    watchedRoot = listeners.size ? ctx?.root ?? null : null;
    stopWatch = ctx && listeners.size ? watchWorkspace(ctx, () => { notify(); sync?.localChanged(); }) : undefined;
  }
  async function index(): Promise<WorkspaceIndex> {
    const ctx = await context();
    return ctx ? indexWorkspace(ctx) : { notes: [], broken: [] };
  }
  async function mutate<T>(fn: (ctx: FileContext, idx: WorkspaceIndex) => Promise<Result<T>>): Promise<Result<T>> {
    try {
      const ctx = await context();
      if (!ctx) return fail('noDesk', 'Open a desk first.');
      return await withLock(ctx.deskId, async () => {
        const result = await fn(ctx, await indexWorkspace(ctx));
        if (result.ok) { notify(); sync?.localChanged(); }
        return result;
      });
    } catch (error) { return fail('storage', error instanceof Error ? error.message : 'Could not save.'); }
  }
  const activityFile = (ctx: FileContext) => join(deskStateDir(ctx.deskId), 'activity.jsonl');
  async function activity(ctx: FileContext, path: string, id: string | null, before: string | null, after: string | null, renamedFrom?: string) {
    if (who !== 'agent') return;
    const record: ActivityRecord = { id: randomUUID(), at: new Date().toISOString(), summary: 'Changed ' + path, path, noteId: id, before, after, undone: false, canUndo: true, renamedFrom };
    await mkdir(deskStateDir(ctx.deskId), { recursive: true });
    await appendFile(activityFile(ctx), JSON.stringify(record) + '\n');
  }
  async function records(ctx: FileContext): Promise<ActivityRecord[]> {
    try { return (await readFile(activityFile(ctx), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line) as ActivityRecord); }
    catch (error) { if (isMissing(error)) return []; throw error; }
  }
  async function write(ctx: FileContext, path: string, raw: string, old: ParsedNote | null): Promise<Result<ParsedNote>> {
    if (!parseNote(path, raw, '')) return fail('invalid', 'Invalid note properties.');
    const result = await replaceFile(ctx, path, Buffer.from(raw), old?.version ?? null);
    if (!result.ok) return result;
    const note = parseNote(path, raw, result.value)!;
    await activity(ctx, path, note.id, old?.version ?? null, result.value);
    return ok(note);
  }
  async function add(ctx: FileContext, folder: string, title: string, props: Properties, body: string): Promise<Result<ParsedNote>> {
    const id = randomUUID();
    let path = folder + '/' + name(title) + '.md';
    if (await readBytes(ctx.root, path)) path = folder + '/' + name(title) + ' ' + id.slice(0, 8) + '.md';
    return write(ctx, path, createNote({ id, ...props }, body), null);
  }
  async function patch(ctx: FileContext, n: ParsedNote, p: Properties, body?: BodyEdit, title?: string): Promise<Result<ParsedNote>> {
    if (body && body.version !== n.version) return changed();
    let current = n;
    for (const [key, value] of Object.entries(p)) {
      const raw = setProperty(current, key, value);
      const parsed = parseNote(n.path, raw, n.version);
      if (!parsed) return fail('invalid', 'Invalid note properties.');
      current = parsed;
    }
    const raw = body ? setBody(current, body.text) : current.raw;
    const path = title === undefined ? n.path : n.path.slice(0, n.path.lastIndexOf('/') + 1) + name(title) + '.md';
    if (path === n.path) return write(ctx, path, raw, n);
    if (await readBytes(ctx.root, path)) return fail('exists', 'A note already has that name.');
    const version = await replaceFile(ctx, path, Buffer.from(raw), null);
    if (!version.ok) return version;
    const removed = await removeFile(ctx, n.path, n.version);
    if (!removed.ok) { await removeFile(ctx,path,version.value); return removed; }
    await activity(ctx,path,n.id,n.version,version.value,n.path);
    return ok(parseNote(path,raw,version.value)!);
  }
  const find = (idx: WorkspaceIndex, id: string, kind?: Note['kind']) => idx.notes.find(n => n.id === id && (!kind || n.kind === kind));
  async function update<T>(id: string, kind: Note['kind'], props: Properties, convert: (n: ParsedNote) => T, body?: BodyEdit, title?: string): Promise<Result<T>> {
    return mutate(async (ctx, idx) => {
      const n = find(idx, id, kind);
      if (!n) return missing();
      const result = await patch(ctx, n, props, body, title);
      return result.ok ? ok(convert(result.value)) : result;
    });
  }
  async function imported(ctx: FileContext, n: ParsedNote): Promise<ImportedNote | null> {
    try { const data = await readBytes(ctx.root, 'Highlights/' + n.path.split('/').at(-1)!.replace(/\.md$/, '.json')); return data ? JSON.parse(data.bytes.toString()) as ImportedNote : null; }
    catch { return null; }
  }
  async function card(ctx: FileContext, n: ParsedNote): Promise<PaperCard> {
    const keys = arr(n, 'zoteroKeys').map(parseZoteroKey);
    const importedNote = await imported(ctx,n);
    const group = snapshot?.merged.find(group => group.some(p => keys.some(k => zoteroKey(k) === zoteroKey(p.ref))));
    const allKeys = [...new Map([...keys,...(group?.map(p=>p.ref) ?? [])].map(k=>[zoteroKey(k),k])).values()];
    return { id: n.id, title: n.title, authors: arr(n, 'authors'), year: n.properties['year'] as number | null ?? null, venue: str(n, 'venue'), doi: str(n, 'doi'), zoteroKeys: allKeys, citekeys: arr(n, 'citekeys'), status: nullable(n, 'status') as PaperCard['status'], tags: arr(n, 'tags'), why: str(n, 'why'), added: nullable(n, 'added'), hasNotes: !!importedNote, newNotes: !!group?.some(p => p.annotationCount > 0 && (!importedNote || Date.parse(p.modifiedAt) > Date.parse(importedNote.importedAt))), zoteroLink: keys[0] ? zoteroLink(keys[0]) : null };
  }
  function copies(ref: PaperRef) {
    return 'zotero' in ref ? snapshot?.merged.find(group => group.some(p => zoteroKey(p.ref) === zoteroKey(ref.zotero))) : undefined;
  }
  const paperNote = (idx: WorkspaceIndex, ref: PaperRef) => idx.notes.find(n => n.kind === 'paper' && ('id' in ref ? n.id === ref.id : arr(n, 'zoteroKeys').some(k => k === zoteroKey(ref.zotero) || copies(ref)?.some(p => zoteroKey(p.ref) === k))));
  async function ensurePaper(ctx: FileContext, idx: WorkspaceIndex, ref: PaperRef): Promise<Result<ParsedNote>> {
    const n = paperNote(idx, ref);
    if (n) return ok(n);
    const group = copies(ref);
    const first = group?.[0];
    if (!first || !group) return missing();
    return add(ctx, 'Papers', first.citekey ?? first.ref.key, { title: first.title, authors: first.authors, year: first.year, venue: first.venue, doi: first.doi, zoteroKeys: group.map(p => zoteroKey(p.ref)), citekeys: group.flatMap(p => p.citekey ? [p.citekey] : []), status: null, tags: [], similar: [], why: '', added: day() }, '## My notes\n\n## To do\n\n## To explore\n');
  }
  const explore = (n: ParsedNote): ReferenceToExplore[] => {
    const target = section(n.body, 'To explore');
    return target ? lines(n.body).filter(l => !l.fenced && l.start >= target.start && l.start < target.end && l.text.trim()).map(l => ({ ref: { noteId: n.id, line: l.line, text: l.text }, text: l.text.replace(/^\s*-\s+/, ''), paperId: n.id, paperTitle: n.title })) : [];
  };
  async function page(ctx: FileContext, idx: WorkspaceIndex, n: ParsedNote): Promise<PaperPage> {
    const target = section(n.body, 'My notes');
    const similar = idx.notes.filter(p => p.kind === 'paper' && p.id !== n.id && (arr(n, 'similar').includes(p.id) || arr(p, 'similar').includes(n.id)));
    return { paper: await card(ctx, n), myNotes: target ? n.body.slice(target.start, target.end) : '', myNotesVersion: n.version, imported: await imported(ctx, n), tasks: tasksIn(n), similar: await Promise.all(similar.map(p => card(ctx,p))), toExplore: explore(n) };
  }
  async function editPaper(ref: PaperRef, edit: (n: ParsedNote) => string | null): Promise<Result<PaperPage>> {
    return mutate(async (ctx, idx) => {
      const ensured = await ensurePaper(ctx, idx, ref);
      if (!ensured.ok) return ensured;
      const n = ensured.value;
      const raw = edit(n);
      if (raw === null) return changed();
      const result = await write(ctx, n.path, raw, n);
      return result.ok ? ok(await page(ctx, idx, result.value)) : result;
    });
  }
  async function taskEdit(ref: LineRef, replacement: string): Promise<Result<Task>> {
    return mutate(async (ctx, idx) => {
      const n = find(idx, ref.noteId);
      if (!n) return missing();
      const raw = changeLine(n, ref, replacement);
      if (raw === null) return changed();
      const parsed = parseNote(n.path, raw, n.version)!;
      if (!tasksIn(parsed).some(t => t.ref.line === ref.line)) return fail('invalid', 'Choose a task.');
      const result = await write(ctx, n.path, raw, n);
      return result.ok ? ok(tasksIn(result.value).find(t => t.ref.line === ref.line)!) : result;
    });
  }
  const desk: Desk = {
    async getSettings() { return { ...await readSettings(), oneDriveAvailable: !!oneDrive, oneDriveAccount: await oneDrive?.accountName() ?? null }; },
    async updateSettings(p) {
      if (who === 'agent') return fail('notAllowed', 'Agents cannot change settings.');
      try { const settings = { ...await readSettings(), ...p }; await saveSettings(settings); notify(); return ok(settings); } catch { return fail('storage', 'Could not save settings.'); }
    },
    async createDesk(folder) {
      if (who === 'agent') return fail('notAllowed', 'Agents cannot open desks.');
      try { const ctx = await newWorkspace(folder); return await open(ctx.root); } catch (error) { return fail('storage', String(error)); }
    },
    openDesk: open,
    async listBrokenFiles() { return (await index()).broken; },
    async readNote(id) { const n = find(await index(), id); return n ? noteView(n) : null; },
    async search(query) { return searchNotes((await index()).notes, query); },
    async removeNote(id, version) {
      if (who === 'agent') return fail('notAllowed', 'Agents cannot remove notes.');
      return mutate(async (ctx, idx) => { const n = find(idx, id); if (!n) return missing(); if (n.version !== version) return changed(); return removeFile(ctx, n.path, version); });
    },
    async listTasks(filter) { return (await index()).notes.flatMap(tasksIn).filter(t => (filter.includeDone || !t.done) && (!filter.sources || filter.sources.includes(t.source.kind))); },
    async addTask(task) {
      if (/[\r\n]/.test(task.text) || !task.text.trim()) return fail('invalid', 'Enter one line.');
      return mutate(async (ctx, idx) => {
        let n = find(idx, task.noteId ?? LOOSE_TASKS_ID);
        if (task.paper) { const r = await ensurePaper(ctx, idx, task.paper); if (!r.ok) return r; n = r.value; }
        if (!n && !task.paper && !task.noteId && !idx.broken.some(b => b.path === 'Tasks.md')) {
          const created = await write(ctx, 'Tasks.md', '', null);
          if (!created.ok) return created;
          n = created.value;
        }
        if (!n) return missing();
        const text = '- [ ] ' + task.text + (task.due ? ' due:' + task.due : '');
        const raw = setBody(n, appendSection(n.body, n.kind === 'tasks' ? null : 'To do', text));
        const result = await write(ctx, n.path, raw, n);
        return result.ok ? ok(tasksIn(result.value).filter(t => t.ref.text === text).at(-1)!) : result;
      });
    },
    async setTaskDone(ref, done) { return taskEdit(ref, changeTask(ref, 'done', done ? day() : null)); },
    async setTaskDue(ref, due) { return taskEdit(ref, changeTask(ref, 'due', due)); },
    async makeTask(ref) { return taskEdit(ref, '- [ ] ' + ref.text); },
    async listWork() { return (await index()).notes.filter(n => n.kind === 'work').map(work); },
    async addWork(w) { return mutate(async ctx => { const r = await add(ctx, 'Work', w.title, { status: w.status ?? 'next', about: w.about ?? '', area: w.area ?? '', started: null, finished: null }, w.body ?? '## To do\n'); return r.ok ? ok(work(r.value)) : r; }); },
    async updateWork(id, { title, body, ...p }) { return update(id, 'work', p, work, body, title); },
    async listMeetings() { return byNewest((await index()).notes.filter(n => n.kind === 'meeting').map(meeting), m => m.date); },
    async addMeeting(m) { return mutate(async ctx => { const r = await add(ctx, 'Meetings', m.title, { date: m.date ?? day(), with: m.with ?? [] }, m.body ?? '## Notes\n\n## Decided\n\n## To do\n'); return r.ok ? ok(meeting(r.value)) : r; }); },
    async updateMeeting(id, { title, body, ...p }) { return update(id, 'meeting', p, meeting, body, title); },
    async listThoughts() { return byNewest((await index()).notes.filter(n => n.kind === 'thought').map(thought), t => t.date); },
    async addThought(t) { return mutate(async ctx => { const r = await add(ctx, 'Thoughts', t.title ?? t.body.split(/\r?\n/)[0] ?? 'Untitled', { date: day() }, t.body); return r.ok ? ok(thought(r.value)) : r; }); },
    async updateThought(id, p) { return update(id, 'thought', {}, thought, p.body, p.title); },
    async listPapers(filter) {
      const ctx = await context(); if (!ctx) return [];
      const cards = await Promise.all((await indexWorkspace(ctx)).notes.filter(n => n.kind === 'paper').map(n => card(ctx, n)));
      return mergePapers(cards).filter(p => (p.hasNotes || p.status) && (!filter.status || p.status === filter.status));
    },
    async getPaper(ref) {
      const ctx = await context(); if (!ctx) return null;
      const idx = await indexWorkspace(ctx), n = paperNote(idx, ref);
      if (n) return page(ctx,idx,n);
      const group=copies(ref), p=group?.[0];
      if(!p || !group) return null;
      return { paper:{id:null,title:p.title,authors:p.authors,year:p.year,venue:p.venue,doi:p.doi,zoteroKeys:group.map(c=>c.ref),citekeys:group.flatMap(c=>c.citekey?[c.citekey]:[]),status:null,tags:[],why:'',added:null,hasNotes:false,newNotes:group.some(c=>c.annotationCount>0),zoteroLink:p.link},myNotes:'',myNotesVersion:'',imported:null,tasks:[],similar:[],toExplore:[] };
    },
    async updatePaper(ref, p) { return mutate(async (ctx, idx) => { const ensured = await ensurePaper(ctx, idx, ref); if (!ensured.ok) return ensured; const r = await patch(ctx, ensured.value, { ...p }); return r.ok ? ok(await card(ctx, r.value)) : r; }); },
    async saveMyNotes(ref, edit) { return editPaper(ref, n => {
      if (n.version !== edit.version && !(edit.version === '' && section(n.body,'My notes') && !n.body.slice(section(n.body,'My notes')!.start,section(n.body,'My notes')!.end).trim())) return null;
      const target = section(n.body, 'My notes');
      return setBody(n, target ? n.body.slice(0, target.start) + edit.text + (target.end < n.body.length && !edit.text.endsWith('\n') ? '\n' : '') + n.body.slice(target.end) : appendSection(n.body, 'My notes', edit.text));
    }); },
    async addPaperNote(ref, text) { return editPaper(ref, n => setBody(n, appendSection(n.body, 'My notes', text))); },
    async addToExplore(ref, text) { return editPaper(ref, n => setBody(n, appendSection(n.body, 'To explore', '- ' + text))); },
    async removeToExplore(ref) { return mutate(async (ctx, idx) => {
      const n = find(idx, ref.noteId, 'paper'); if (!n) return missing();
      if (!explore(n).some(x => x.ref.line === ref.line && x.ref.text === ref.text)) return changed();
      const raw = changeLine(n, ref, ''); if (raw === null) return changed();
      const r = await write(ctx, n.path, raw, n); return r.ok ? ok(null) : r;
    }); },
    async setSimilar(a,b,similar) { return mutate(async (ctx, idx) => {
      const l = await ensurePaper(ctx,idx,a); if (!l.ok) return l; const rr = await ensurePaper(ctx,await indexWorkspace(ctx),b); if (!rr.ok) return rr; const left = l.value, right = rr.value; if (left.id === right.id) return missing();
      const r = await patch(ctx,left,{ similar: similar ? [...new Set([...arr(left,'similar'),right.id])] : arr(left,'similar').filter(id => id !== right.id) });
      if (!r.ok) return r;
      if (!similar && arr(right,'similar').includes(left.id)) { const r2 = await patch(ctx,right,{ similar: arr(right,'similar').filter(id => id !== left.id) }); if (!r2.ok) return r2; }
      return ok(null);
    }); },
    async getHighlightPicture(file) { const ctx = await context(); if (!ctx || !/^[^/\\]+\.(png|jpe?g|webp)$/i.test(file)) return null; try { const data = await readBytes(ctx.root,'Highlights/pictures/'+file); return data ? 'data:image/'+(file.match(/\.jpe?g$/i) ? 'jpeg' : file.split('.').at(-1))+';base64,'+data.bytes.toString('base64') : null; } catch { return null; } },
    async getZoteroStatus() {
      const folder = (await readSettings()).zoteroFolder;
      const ctx = await context();
      const cards = ctx ? await Promise.all((await indexWorkspace(ctx)).notes.filter(n => n.kind === 'paper').map(n => card(ctx,n))) : [];
      return { folder, checkedAt: snapshot?.checkedAt ?? null, papersWithNewNotes: cards.filter(c => c.newNotes).length, problem: zoteroProblem };
    },
    async findZotero() {
      if (who === 'agent') return fail('notAllowed','Agents cannot change settings.');
      const folder = await zotero.findZotero();
      if (!folder) return fail('zoteroMissing','Zotero folder not found.');
      await saveSettings({ ...await readSettings(), zoteroFolder: folder });
      return desk.checkZotero();
    },
    async checkZotero() {
      const folder = (await readSettings()).zoteroFolder;
      if (!folder) return fail('zoteroMissing','Choose a Zotero folder.');
      const result = await zotero.checkZotero(folder);
      if (!result.ok) { zoteroProblem = result.problem; return result; }
      snapshot = result.value; zoteroProblem = null; notify();
      return ok(await desk.getZoteroStatus());
    },
    async listZoteroCollections() { return snapshot ? zotero.listZoteroCollections(snapshot) : []; },
    async listZoteroPapers(collection) {
      if (!snapshot) return [];
      const idx = await index(), ctx = await context();
      return Promise.all(zotero.listZoteroPapers(snapshot,collection).map(async p => {
        const n = paperNote(idx,{zotero:p.ref});
        const c = n && ctx ? await card(ctx,n) : null;
        return { ...p,paperId:c?.id ?? null,status:c?.status ?? null,hasNotes:c?.hasNotes ?? false,newNotes:c?.newNotes ?? false };
      }));
    },
    async importPaperNotes(ref) {
      if (!snapshot) return fail('zoteroMissing','Check Zotero first.');
      const source = snapshot;
      return mutate(async (ctx,idx) => {
        const ensured = await ensurePaper(ctx,idx,ref); if (!ensured.ok) return ensured;
        const n = ensured.value;
        const previous = await imported(ctx,n);
        const prepared = await zotero.preparePaperNotes(source,(await card(ctx,n)).zoteroKeys,n.id,previous);
        for (const picture of prepared.pictures) {
          const path = 'Highlights/pictures/'+picture.name;
          const old = await readBytes(ctx.root,path);
          const result = await replaceFile(ctx,path,picture.bytes,old?.version ?? null);
          if (!result.ok) return result;
          await activity(ctx,path,n.id,old?.version ?? null,result.value);
        }
        const path = 'Highlights/'+n.path.split('/').at(-1)!.replace(/\.md$/,'.json');
        const old = await readBytes(ctx.root,path);
        const result = await replaceFile(ctx,path,Buffer.from(JSON.stringify(prepared.imported,null,2)),old?.version ?? null);
        if (!result.ok) return result;
        await activity(ctx,path,n.id,old?.version ?? null,result.value);
        return ok({ paper:await card(ctx,n),added:prepared.added,changed:prepared.changed,removed:prepared.removed,pictures:prepared.pictures.length });
      });
    },
    async previewVaultImport(source) {
      if (who === 'agent') return fail('notAllowed', 'Only the user can import a vault.');
      try { const ctx = await context(); return ctx ? ok(await vaultImport.previewVaultImport(ctx, source)) : fail('noDesk', 'Open a desk first.'); }
      catch (error) { return fail('storage', String(error)); }
    },
    async runVaultImport(source) {
      if (who === 'agent') return fail('notAllowed', 'Only the user can import a vault.');
      return mutate(async ctx => ok(await vaultImport.runVaultImport(ctx, source)));
    },
    async listAiLog() { return byNewest((await index()).notes.filter(n => n.kind === 'aiLog').map(ai), a => a.when); },
    async logDone(e) { return mutate(async ctx => { const r = await add(ctx,'AI log',e.done,{ when: new Date().toISOString(), done: e.done, check: e.check ?? '', project: e.project ?? '' }, e.check ? '- [ ] '+e.check+'\n' : ''); return r.ok ? ok(ai(r.value)) : r; }); },
    async listActivity() {
      const ctx = await context(); if (!ctx) return [];
      return Promise.all((await records(ctx)).reverse().map(async r => ({ id:r.id, at:r.at, summary:r.summary,path:r.path,noteId:r.noteId,undone:r.undone,canUndo: !r.undone && ((await readBytes(ctx.root,r.path))?.version ?? null) === r.after && (!r.renamedFrom || !await readBytes(ctx.root,r.renamedFrom)) })));
    },
    async undoActivity(id) {
      if (who === 'agent') return fail('notAllowed','Only the user can undo changes.');
      return mutate(async ctx => {
        const entries = await records(ctx); const r = entries.find(e => e.id === id); if (!r || r.undone) return missing();
        if (((await readBytes(ctx.root,r.path))?.version ?? null) !== r.after || !r.after) return changed();
        if (r.renamedFrom) {
          if(await readBytes(ctx.root,r.renamedFrom)) return changed();
          const bytes=r.before && await readHistory(ctx,r.before); if(!bytes) return missing();
          const restored=await replaceFile(ctx,r.renamedFrom,bytes,null); if(!restored.ok) return restored;
          const removed=await removeFile(ctx,r.path,r.after); if(!removed.ok) { await removeFile(ctx,r.renamedFrom,restored.value); return removed; }
          r.undone=true; await atomicWrite(activityFile(ctx),Buffer.from(entries.map(e=>JSON.stringify(e)).join('\n')+'\n')); return ok(null);
        }
        const result = r.before ? await (async () => { const bytes = await readHistory(ctx,r.before!); return bytes ? replaceFile(ctx,r.path,bytes,r.after) : missing(); })() : await removeFile(ctx,r.path,r.after);
        if (!result.ok) return result;
        r.undone = true; await atomicWrite(activityFile(ctx),Buffer.from(entries.map(e=>JSON.stringify(e)).join('\n')+'\n')); return ok(null);
      });
    },
    async getSyncState() { return (await syncService()).getSyncState(); },
    async previewStorage(target) { return (await syncService()).previewStorage(target); },
    async connectStorage(target) {
      if(who==='agent') return fail('notAllowed','Agents cannot connect storage.');
      const service=await syncService(), result=await service.connectStorage(target);
      if(result.ok) { await saveSettings({...await readSettings(),storage:target}); await syncService(); }
      return result;
    },
    async disconnectStorage() {
      if(who==='agent') return fail('notAllowed','Agents cannot disconnect storage.');
      const r=await (await syncService()).disconnectStorage();
      if(r.ok) await saveSettings({...await readSettings(),storage:null});
      return r;
    },
    async openSyncedDesk(target,folder) { return download(target,folder); },
    async signInOneDrive() {
      if (!oneDrive || who === 'agent') return unavailable();
      try { const account = await oneDrive.signIn(); notify(); return ok(account); }
      catch (error) { return fail('storage', String(error)); }
    },
    async signOutOneDrive() {
      if (!oneDrive || who === 'agent') return unavailable();
      try {
        if ((await readSettings()).storage?.kind === 'onedrive') {
          const result = await desk.disconnectStorage();
          if (!result.ok) return result;
        }
        await oneDrive.signOut(); notify(); return ok(null);
      } catch (error) { return fail('storage', String(error)); }
    },
    async listOneDriveFolders(path) {
      if (!oneDrive || who === 'agent') return unavailable();
      try { return ok(await oneDrive.folders(path)); }
      catch (error) { return fail('storage', String(error)); }
    },
    async syncNow() { return (await syncService()).syncNow(); },
    async approveRemovals(id) { return who==='agent' ? fail('notAllowed','Only the user can approve removals.') : (await syncService()).approveRemovals(id); },
    async listConflicts() { return (await syncService()).listConflicts(); },
    async resolveConflict(id,choice) { return who==='agent' ? fail('notAllowed','Only the user can resolve conflicts.') : (await syncService()).resolveConflict(id,choice); },
    async overview() {
      const [tasks, works, papers, aiDid, meetings, thoughts, idx] = await Promise.all([desk.listTasks({}),desk.listWork(),desk.listPapers({}),desk.listAiLog(),desk.listMeetings(),desk.listThoughts(),index()]);
      return { doNow:tasks.filter(t=>t.due && t.due<=day(7)).sort((a,b)=>a.due!.localeCompare(b.due!)),workingOn:works.filter(w=>w.status==='now'),comingUp:works.filter(w=>w.status==='next').concat(works.filter(w=>w.status==='later')),reading:papers.filter(p=>p.status==='reading'),planned:papers.filter(p=>p.status==='planned'),toExplore:idx.notes.filter(n=>n.kind==='paper').flatMap(explore),aiDid:aiDid.slice(0,5),meetings:meetings.slice(0,5),thoughts:thoughts.slice(0,5) };
    },
    subscribe(listener) { listeners.add(listener); void watchCurrent().then(() => syncService()).catch(() => undefined); return () => { listeners.delete(listener); if (!listeners.size) { stopWatch?.(); stopWatch=undefined; watchedRoot=null; } }; },
  };
  async function download(target: StorageTarget, folder: string): Promise<Result<WorkspaceSettings>> {
    if (who==='agent') return fail('notAllowed','Agents cannot open desks.');
    if (target.kind==='onedrive' && !oneDrive) return unavailable();
    try {
      const root=resolve(folder), remoteRoot=resolve(target.path);
      if(target.kind==='folder' && (root===remoteRoot || root.startsWith(remoteRoot+sep) || remoteRoot.startsWith(root+sep))) return fail('invalid','Choose separate folders.');
      const remote=target.kind==='onedrive' ? oneDrive!.remote(target.path) : new FolderRemote(remoteRoot), marker=await remote.read('desk.json');
      if(!marker) return fail('invalid','Storage has no desk.');
      const value=JSON.parse(marker.bytes.toString()) as {id:string;version:number};
      if(value.version!==1 || !/^[a-zA-Z0-9_-]+$/.test(value.id)) return fail('invalid','Invalid desk.');
      await mkdir(root,{recursive:true});
      if((await readdir(root)).length) return fail('exists','Choose an empty folder.');
      const ctx={root,deskId:value.id};
      const result=await withLock(ctx.deskId,async()=>{
        for(const path of (await remote.list()).filter(p=>p!=='desk.json').concat('desk.json')) {
          const data=await remote.read(path);
          if(!data) return changed();
          const r=await replaceFile(ctx,path,data.bytes,null); if(!r.ok) return r;
        }
        return ok(null);
      });
      if(!result.ok) return result;
      const opened=await open(root); if(!opened.ok) return opened;
      const connected=await desk.connectStorage(target); return connected.ok ? ok(await readSettings()) : connected;
    } catch(error) { return fail('storage',String(error)); }
  }
  async function open(folder: string): Promise<Result<WorkspaceSettings>> {
    if (who === 'agent') return fail('notAllowed','Agents cannot open desks.');
    try { const ctx = await openWorkspace(folder); const settings = {...await readSettings(),folder:ctx.root,storage:null}; await saveSettings(settings); await watchCurrent(); await syncService(); notify(); return ok(settings); } catch(error) { return fail('storage',String(error)); }
  }
  return desk;
}
