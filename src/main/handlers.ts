import { mediaShell } from './media';
import { readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { APP_NAME } from '../shared/app';
import { CHANGED_CHANNEL, deskArgs, deskChannel, shellArgs, shellChannel, type DeskMethod } from '../shared/ipc';
import { isAllowedLink } from '../shared/links';
import { LATEX } from '../node/draftFiles';
import { safePath } from '../node/files';
import { checkLinked, readLinked, rememberFound } from '../node/linkedFiles';
import type { Desk, Result, Shell, StorageTarget, VaultImportPreview, WorkspaceSettings } from '../shared/types';

type AnyMethod = (...args: unknown[]) => Promise<unknown>;

const inFolder = (target: StorageTarget) => target.kind === 'folder' ? target.path : null;
/** The calls that name a folder of this computer, and where in their arguments. */
const folderArgs: { [M in DeskMethod]?: (...args: Parameters<Desk[M]>) => (string | null | undefined)[] } = {
  createDesk: (folder) => [folder],
  bringCopy: (_file, folder) => [folder],
  openDesk: (folder) => [folder],
  checkPlace: (folder) => [folder],
  moveDesk: (folder) => [folder],
  previewDesk: (target) => [inFolder(target)],
  compareDesk: (target) => [inFolder(target)],
  openSyncedDesk: (target, folder) => [inFolder(target), folder],
  previewStorage: (target) => [inFolder(target)],
  connectStorage: (target) => [inFolder(target)],
  previewVaultImport: (source) => [source],
  runVaultImport: (source) => [source],
  linkDraftFolder: (_id, folder) => [folder],
  updateSettings: (patch) => [patch.zoteroFolder, patch.linkedPdfFolder],
};

/** Empty, or not there yet. */
const isFree = (folder: string) => readdir(folder).then(
  names => names.every(name => name === '.DS_Store'),
  (error: NodeJS.ErrnoException) => error.code === 'ENOENT');

export interface PdfWindowTarget {
  draftId: string;
  kept: string | null;
  file: string | null;
  title: string;
}

/** Serve a Desk (and the app-only calls) to the window. Every argument is validated here. */
export function serve(
  desk: Desk,
  windows?: {
    openPdfWindow?: (target: PdfWindowTarget) => void;
    showMain?: () => void;
    tryReminder?: () => Promise<Result>;
    onSettings?: (settings: WorkspaceSettings) => void;
  },
): void {
  // The page may name only folders the user chose, or ones the settings already hold.
  const chosen = new Set<string>();
  const copies = new Map<string, boolean>();
  // The app runs this one, so the page may only name what came from the file dialog.
  const programs = new Set<string>();
  const approve = (folder: string) => { chosen.add(resolve(folder)); return folder; };
  async function approved(folder: string): Promise<boolean> {
    if (chosen.has(resolve(folder))) return true;
    const s = await desk.getSettings();
    return [s.folder, s.zoteroFolder, s.linkedPdfFolder, s.storage && inFolder(s.storage)].some((f) => !!f && resolve(f) === resolve(folder));
  }
  /** The page may act only on a file that a task or work item links to. */
  const linked = async (file: string) =>
    (await desk.listTasks({ includeDone: true })).some(t => t.links?.some(l => 'file' in l && l.file === file))
    || (await desk.listWork()).some(w => w.links.some(l => 'file' in l && l.file === file));
  const problem = (code: 'notAllowed' | 'notFound' | 'storage', message: string) => ({ ok: false as const, problem: { code, message } });
  const notLinked = () => problem('notAllowed', 'Nothing links to that file.');
  const askFile = async () => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!window) return null;
    return (await dialog.showOpenDialog(window, { properties: ['openFile', 'showHiddenFiles'] })).filePaths[0] ?? null;
  };
  const appShell: Shell = {
    ...mediaShell(desk),
    // As links are written, also before one is saved: `/` between folders.
    pickFile: async () => { const file = await askFile(); return process.platform === 'win32' ? file?.replaceAll('\\', '/') ?? null : file; },
    checkFile: checkLinked,
    async openFile(file, how) {
      if (!await linked(file)) return notLinked();
      const local = await checkLinked(file);
      if (!local.path) return problem('notFound', 'This file is not on this computer.');
      if (how === 'show') {
        shell.showItemInFolder(local.path);
        return { ok: true, value: null };
      }
      if (local.open !== 'document') return problem('notAllowed', 'This kind of file is not opened from here. Show it in its folder.');
      const failed = await shell.openPath(local.path);
      return failed ? problem('storage', failed) : { ok: true, value: null };
    },
    async readLinkedFile(file) {
      if (!await linked(file)) return notLinked();
      try { return { ok: true, value: await readLinked(file) }; }
      catch (error) { return problem('storage', error instanceof Error ? error.message : 'Could not read the file.'); }
    },
    async findFile(file, offered) {
      if (!await linked(file)) return notLinked();
      const local = offered ? (await checkLinked(file)).offer : await askFile();
      if (local) await rememberFound(file, local);
      return { ok: true, value: null };
    },
    openLink: async (url) => {
      if (!isAllowedLink(url)) {
        return { ok: false, problem: { code: 'notAllowed', message: 'That link cannot be opened.' } };
      }
      await shell.openExternal(url);
      return { ok: true, value: null };
    },
    pickFolder: async () => {
      const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      if (!window) return null;
      const picked = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
      const folder = picked.filePaths[0];
      return folder ? approve(folder) : null;
    },
    pickCopy: async (save) => {
      const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      if (!window) return null;
      const filters = [{ name: 'Desk copy', extensions: ['zip'] }];
      const file = save ? (await dialog.showSaveDialog(window, { defaultPath: 'Notebook.zip', filters })).filePath :
        (await dialog.showOpenDialog(window, { properties: ['openFile'], filters })).filePaths[0];
      if (file) copies.set(file, save);
      return file ?? null;
    },
    tryReminder: async () =>
      windows?.tryReminder
        ? windows.tryReminder()
        : { ok: false, problem: { code: 'notAllowed', message: 'System notifications are not available on this desktop.' } },
    saveCalendarFile: async (noteId) => {
      const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      if (!window) return { ok: true, value: false };
      const built = await desk.calendarFile(noteId);
      if (!built.ok) return built;
      const note = await desk.readNote(noteId);
      const base = (note?.title ?? 'event').replace(/[<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'event';
      const picked = await dialog.showSaveDialog(window, {
        defaultPath: `${base}.ics`,
        filters: [{ name: 'Calendar file', extensions: ['ics'] }],
      });
      if (picked.canceled || !picked.filePath) return { ok: true, value: false };
      try {
        await writeFile(picked.filePath, built.value, 'utf8');
        return { ok: true, value: true };
      } catch (error) {
        return problem('storage', error instanceof Error ? error.message : 'Could not save the file.');
      }
    },
    pickProgram: async () => {
      const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      if (!window) return null;
      const file = (await dialog.showOpenDialog(window, { properties: ['openFile', 'showHiddenFiles'] })).filePaths[0];
      if (file) programs.add(file);
      return file ?? null;
    },
    // The first that holds nothing: a new desk never goes onto another.
    suggestedFolder: async () => {
      for (let n = 1; ; n++) {
        const folder = join(app.getPath('home'), n === 1 ? APP_NAME : `${APP_NAME} ${n}`);
        if (await isFree(folder)) return approve(folder);
      }
    },
    appVersion: async () => app.getVersion(),
    openDeskFolder: async () => {
      const { folder } = await desk.getSettings();
      const problem = folder ? await shell.openPath(folder) : 'Open a desk first.';
      return problem ? { ok: false, problem: { code: 'storage', message: problem } } : { ok: true, value: null };
    },
    pickDeskPlace: async () => {
      const folder = await appShell.pickFolder();
      return folder && (await isFree(folder) ? folder : approve(join(folder, APP_NAME)));
    },
    // The page names only the draft; the folder is the one remembered for it.
    openDraftFolder: async (id) => {
      const draft = await desk.getDraft(id);
      const problem = draft?.folder && draft.found ? await shell.openPath(draft.folder) : 'The folder is not on this computer.';
      return problem ? { ok: false, problem: { code: 'storage', message: problem } } : { ok: true, value: null };
    },
    // The page names only the paper; the file is the one Docling made.
    openPaperText: async (ref, show) => {
      const file = await desk.getPaperTextFile(ref);
      if (!file) return problem('notFound', 'The text of this paper is not on this computer.');
      if (show === 'folder') { shell.showItemInFolder(file); return { ok: true, value: null }; }
      const failed = await shell.openPath(file);
      return failed ? problem('storage', failed) : { ok: true, value: null };
    },
    // The page names only the draft and optional kept version or PDF file; main opens the window.
    openDraftPdfWindow: async (draftId, kept, file) => {
      const page = await desk.getDraft(draftId);
      if (!page) return { ok: false, problem: { code: 'notFound', message: 'That draft is no longer there.' } };
      let title = page.draft.title;
      if (kept !== null) {
        const version = page.versions.find((v) => v.name === kept);
        if (!version || !version.hasPdf) return { ok: false, problem: { code: 'notFound', message: 'This version has no PDF.' } };
        title = `${page.draft.title} — ${version.label}`;
      } else if (file !== null) {
        if (!page.found || !page.files.some((f) => f.file === file && /\.pdf$/i.test(f.file))) {
          return { ok: false, problem: { code: 'notFound', message: 'That PDF is not there.' } };
        }
      } else if (!page.pdf) {
        return { ok: false, problem: { code: 'notFound', message: 'No PDF yet.' } };
      }
      windows?.openPdfWindow?.({ draftId, kept, file, title });
      return { ok: true, value: null };
    },
    // As with linked files: only one that is there, no link to another, and of a kind that nothing runs.
    openDraftFile: async (id, file) => {
      const draft = await desk.getDraft(id);
      if (!draft?.folder || !draft.files.some(f => f.file === file)) return problem('notFound', 'That file is not there any more.');
      if (!LATEX.test(file)) return problem('notAllowed', 'Only LaTeX files are opened from here. Use Open folder.');
      const full = await safePath(draft.folder, file).catch(() => null);
      const failed = full ? await shell.openPath(full) : 'That file could not be opened.';
      return failed ? problem('storage', failed) : { ok: true, value: null };
    },
    showMainWindow: async () => windows?.showMain?.(),
    setFullScreen: async () => undefined,
  };

  const handle = (channel: string, schema: { parse(value: unknown): unknown[] }, method: AnyMethod) => {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      // Only the top page of our own window may call. Navigation is blocked, so that page is ours.
      if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
        throw new Error('Refused: unknown sender.');
      }
      return method(...schema.parse(args));
    });
  };

  for (const name of Object.keys(deskArgs) as (keyof typeof deskArgs)[]) {
    const method = (desk[name] as AnyMethod).bind(desk);
    const named = folderArgs[name] as ((...args: unknown[]) => (string | null | undefined)[]) | undefined;
    handle(deskChannel(name), deskArgs[name], async (...args) => {
      for (const folder of named?.(...args) ?? []) {
        if (folder && !await approved(folder)) return { ok: false, problem: { code: 'notAllowed', message: 'Choose the folder with the button.' } };
      }
      if (['saveCopy', 'previewCopy', 'bringCopy'].includes(name) && copies.get(args[0] as string) !== (name === 'saveCopy'))
        return { ok: false, problem: { code: 'notAllowed', message: 'Choose the copy with the button.' } };
      const program = name === 'updateSettings' ? (args[0] as { doclingPath?: string | null }).doclingPath : null;
      if (program && !programs.has(program) && program !== (await desk.getSettings()).doclingPath)
        return { ok: false, problem: { code: 'notAllowed', message: 'Choose the program with the button.' } };
      const result = await method(...args);
      // The preview gives the folder back with links resolved; that is the one brought in next.
      if (name === 'previewVaultImport') {
        const preview = result as Result<VaultImportPreview>;
        if (preview.ok) approve(preview.value.source);
      }
      if (name === 'updateSettings') {
        const saved = result as Result<WorkspaceSettings>;
        if (saved.ok) windows?.onSettings?.(saved.value);
      }
      return result;
    });
  }
  for (const name of Object.keys(shellArgs) as (keyof Shell)[]) {
    const method = (appShell[name] as AnyMethod).bind(appShell);
    ipcMain.handle(shellChannel(name), (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || event.senderFrame !== event.sender.mainFrame) throw new Error('Refused: unknown sender.');
      const parsed = shellArgs[name].parse(args);
      if (name === 'setFullScreen') {
        const full = parsed[0] as boolean;
        if (typeof win.setFullScreen === 'function' && win.isFullScreen?.() !== full) win.setFullScreen(full);
        return undefined;
      }
      return method(...parsed);
    });
  }

  const staleWindows = new WeakSet<BrowserWindow>();
  const watchedWindows = new WeakSet<BrowserWindow>();
  desk.subscribe(() => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue;
      if (window.isVisible?.() === false) {
        staleWindows.add(window);
        if (!watchedWindows.has(window)) {
          watchedWindows.add(window);
          const seen = () => {
            if (staleWindows.delete(window) && !window.isDestroyed()) window.webContents.send(CHANGED_CHANNEL);
          };
          window.on('show', seen);
          // A Mac calls a window in the Dock not visible, and says only this when it is back.
          window.on('restore', seen);
        }
        continue;
      }
      window.webContents.send(CHANGED_CHANNEL);
    }
  });
}
