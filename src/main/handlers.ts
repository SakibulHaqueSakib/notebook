import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { CHANGED_CHANNEL, deskArgs, deskChannel, shellArgs, shellChannel } from '../shared/ipc';
import { isAllowedLink } from '../shared/links';
import type { Desk, Shell } from '../shared/types';

type AnyMethod = (...args: unknown[]) => Promise<unknown>;

/** Serve a Desk (and the app-only calls) to the window. Every argument is validated here. */
export function serve(desk: Desk): void {
  const appShell: Shell = {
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
      return picked.filePaths[0] ?? null;
    },
    appVersion: async () => app.getVersion(),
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
    handle(deskChannel(name), deskArgs[name], (desk[name] as AnyMethod).bind(desk));
  }
  for (const name of Object.keys(shellArgs) as (keyof Shell)[]) {
    handle(shellChannel(name), shellArgs[name], (appShell[name] as AnyMethod).bind(appShell));
  }

  desk.subscribe(() => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(CHANGED_CHANNEL);
  });
}
