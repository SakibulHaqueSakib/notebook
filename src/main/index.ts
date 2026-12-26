import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { APP_NAME } from '../shared/app';
import { createFakeDesk } from './fakeDesk';
import { createDesk } from '../node/desk';
import { GoogleDriveAuth } from '../node/googledriveAuth';
import { OneDriveAuth } from '../node/onedriveAuth';
import { readSettings } from '../node/settings';
import { NewerDeskError, openWorkspace } from '../node/workspace';
import { runAgent } from '../agent/cli';

const nodeMode = process.env.ELECTRON_RUN_AS_NODE === '1';
if (nodeMode) {
  void runAgent(process.argv.slice(2)).then(code => {
    if (code !== undefined) process.exitCode = code;
  }).catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const { app, BrowserWindow, dialog, safeStorage, shell } = createRequire(__filename)('electron') as typeof import('electron');
  const firstArg = app.isPackaged ? 1 : process.argv.findIndex((arg, index) => index > 0 && !arg.startsWith('-')) + 1;
  // The AppImage launcher puts --no-sandbox first when the system blocks the sandbox.
  const args = process.argv.slice(firstArg).filter(arg => arg !== '--no-sandbox');
  if (args.length && (['--help', '-h'].includes(args[0]!) || !args[0]?.startsWith('-'))) {
    // On a Mac the waiting program would sit in the Dock for as long as an MCP client runs.
    if (process.platform === 'darwin') (createRequire(__filename)('electron') as typeof import('electron')).app.dock?.hide();
    // Block Chromium startup while the bundled Node handles the command over stdio.
    const result = spawnSync(process.execPath, [__filename, ...args], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit',
    });
    if (result.error) console.error(result.error.message);
    process.exit(result.status ?? 1);
  } else {
    void Promise.all([import('./handlers'), import('./security'), import('./media')]).then(([{ serve }, { lockDown, webPreferences }, { registerMediaScheme }]) => {
      registerMediaScheme();
      // Honoured only from a source checkout: an installed app never loads a URL from the environment.
      const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
      let mainWindow: InstanceType<typeof BrowserWindow> | null = null;
      const pdfWindows = new Map<string, InstanceType<typeof BrowserWindow>>();
      let syncing = false;
      let askingToClose = false;
      let closeApproved = false;

      function confirmClose(event: { preventDefault(): void }, close: () => void): void {
        const window = mainWindow;
        if (!window || !syncing || closeApproved) return;
        event.preventDefault();
        if (askingToClose) return;
        askingToClose = true;
        void dialog.showMessageBox(window, {
          type: 'question',
          message: 'Sync is still sending changes.',
          buttons: ['Wait', 'Close anyway'],
          defaultId: 0,
          cancelId: 0,
        }).then(({ response }) => {
          if (response === 1 && !window.isDestroyed()) {
            closeApproved = true;
            close();
          }
        }).catch(error => console.error(error)).finally(() => { askingToClose = false; });
      }

      function createWindow(): void {
        const window = new BrowserWindow({
          title: APP_NAME,
          width: 1280,
          height: 820,
          minWidth: 900,
          minHeight: 600,
          show: false,
          webPreferences: webPreferences(join(__dirname, '../preload/index.js')),
        });
        mainWindow = window;
        closeApproved = false;
        window.on('close', event => confirmClose(event, () => window.close()));
        window.once('ready-to-show', () => window.show());
        window.on('closed', () => {
          if (mainWindow === window) mainWindow = null;
          for (const pdf of [...pdfWindows.values()]) {
            if (!pdf.isDestroyed()) pdf.close();
          }
        });
        void (devUrl ? window.loadURL(devUrl) : window.loadFile(join(__dirname, '../renderer/index.html')));
      }

      function openPdfWindow({ draftId, kept, file, title }: { draftId: string; kept: string | null; file: string | null; title: string }): void {
        const key = `${draftId}\0${kept ?? ''}\0${file ?? ''}`;
        const existing = pdfWindows.get(key);
        if (existing && !existing.isDestroyed()) {
          existing.setTitle(title);
          if (existing.isMinimized()) existing.restore();
          existing.show();
          existing.focus();
          return;
        }
        const win = new BrowserWindow({
          title,
          width: 900,
          height: 820,
          minWidth: 480,
          minHeight: 400,
          show: false,
          webPreferences: webPreferences(join(__dirname, '../preload/index.js')),
        });
        pdfWindows.set(key, win);
        win.once('ready-to-show', () => win.show());
        win.on('closed', () => {
          if (pdfWindows.get(key) === win) pdfWindows.delete(key);
        });
        const query: Record<string, string> = { view: 'pdf', draft: draftId };
        if (kept) query['kept'] = kept;
        if (file) query['file'] = file;
        if (devUrl) {
          const url = new URL(devUrl);
          for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
          void win.loadURL(url.toString());
        } else {
          void win.loadFile(join(__dirname, '../renderer/index.html'), { query });
        }
      }

      lockDown(devUrl);

      /** Why the window must not open, or null. */
      async function refusal(): Promise<string | null> {
        if (process.env.APPIMAGE && app.commandLine.hasSwitch('no-sandbox')) {
          return `This computer blocks the protection the AppImage needs. Install the .deb package of ${APP_NAME} instead. Your notes and settings stay as they are.`;
        }
        const { folder } = await readSettings();
        // Other problems with the folder are shown by the screens.
        return folder ? openWorkspace(folder).then(() => null, error => error instanceof NewerDeskError ? error.message : null) : null;
      }

      void app.whenReady().then(async () => {
        const problem = await refusal();
        if (problem) {
          console.error(problem);
          dialog.showErrorBox(`${APP_NAME} cannot open`, problem);
          app.exit(1);
          return;
        }
        const env = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env;
        const clientId = env.VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID || env.MAIN_VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID;
        const tokenStorage = {
          available: async () => await safeStorage.isAsyncEncryptionAvailable() &&
            (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())),
          encrypt: (text: string) => safeStorage.encryptStringAsync(text),
          decrypt: async (bytes: Buffer) => (await safeStorage.decryptStringAsync(bytes)).result,
        };
        const oneDrive = clientId ? new OneDriveAuth(clientId, tokenStorage, url => shell.openExternal(url)) : undefined;
        const googleId = env.MAIN_VITE_NOTEBOOK_GOOGLE_CLIENT_ID;
        const googleDrive = googleId ? new GoogleDriveAuth(googleId, env.MAIN_VITE_NOTEBOOK_GOOGLE_CLIENT_SECRET ?? '', tokenStorage, url => shell.openExternal(url)) : undefined;
        const desk = process.env.NOTEBOOK_FAKE === '1' ? createFakeDesk() : createDesk({
          who: 'user', oneDrive, googleDrive, onSyncChange: active => { syncing = active; },
          secrets: tokenStorage, calendarWorker: join(__dirname, 'icsWorker.js'),
          trash: folder => shell.trashItem(folder),
        });
        serve(desk, { openPdfWindow, showMain: () => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        } });
        createWindow();
        app.on('activate', () => {
          if (!mainWindow || mainWindow.isDestroyed()) createWindow();
        });
      });

      app.on('before-quit', event => confirmClose(event, () => app.quit()));
      app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit();
      });
    });
  }
}
