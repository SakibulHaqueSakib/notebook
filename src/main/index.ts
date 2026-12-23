import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';
import { APP_NAME } from '../shared/app';
import { createFakeDesk } from './fakeDesk';
import { createDesk } from '../node/desk';
import { serve } from './handlers';
import { lockDown, webPreferences } from './security';

// Honoured only from a source checkout: an installed app never loads a URL from the environment.
const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];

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
  window.once('ready-to-show', () => window.show());
  void (devUrl ? window.loadURL(devUrl) : window.loadFile(join(__dirname, '../renderer/index.html')));
}

lockDown(devUrl);

void app.whenReady().then(() => {
  serve(process.env.THESIS_DESK_FAKE === '1' ? createFakeDesk() : createDesk({ who: 'user' }));
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
