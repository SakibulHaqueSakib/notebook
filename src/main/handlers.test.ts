import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { serve } from './handlers';
import { createFakeDesk } from './fakeDesk';

const { handlers, openExternal, sender } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  openExternal: vi.fn(async () => undefined),
  sender: { mainFrame: {} },
}));
vi.mock('electron', () => ({
  app: { getPath: () => '/invented/home' }, dialog: {}, shell: { openExternal },
  BrowserWindow: { fromWebContents: () => ({}), getFocusedWindow: () => ({}), getAllWindows: () => [] },
  ipcMain: { handle: (channel: string, call: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, call) },
}));

it('opens only exact checked Zotero forms through main', async () => {
  serve(createFakeDesk());
  const invoke = handlers.get('shell:openLink')!;
  const event = { sender, senderFrame: sender.mainFrame };
  expect(await invoke(event, 'zotero://unexpected/unchecked')).toMatchObject({ ok: false });
  expect(await invoke(event, 'zotero://open-pdf/library/items/FILE0001?page=2&annotation=ANNO0001&extra=1')).toMatchObject({ ok: false });
  expect(openExternal).not.toHaveBeenCalled();
  const link = 'zotero://open-pdf/groups/42/items/FILE0001?page=2&annotation=ANNO0001';
  expect(await invoke(event, link)).toMatchObject({ ok: true });
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(link);
});

it('takes only folders the user picked, or the ones already in the settings', async () => {
  const desk = createFakeDesk({ empty: true });
  const picker = vi.fn(async () => ({ filePaths: ['/invented/picked'] }));
  Object.assign((await import('electron')).dialog, { showOpenDialog: picker });
  serve(desk);
  const event = { sender, senderFrame: sender.mainFrame };
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  const refused = { ok: false, problem: { code: 'notAllowed' } };
  for (const [channel, ...args] of [
    ['desk:createDesk', '/invented/other'], ['desk:openDesk', '/invented/other'],
    ['desk:openSyncedDesk', { kind: 'folder', path: '/invented/other' }, '/invented/picked'],
    ['desk:previewStorage', { kind: 'folder', path: '/invented/other' }], ['desk:connectStorage', { kind: 'folder', path: '/invented/other' }],
    ['desk:previewVaultImport', '/invented/other'], ['desk:runVaultImport', '/invented/other'],
    ['desk:updateSettings', { zoteroFolder: '/invented/other' }],
  ] as const) expect(await call(channel, ...args), channel).toMatchObject(refused);
  expect(await call('desk:updateSettings', { theme: 'dark', zoteroFolder: null })).toMatchObject({ ok: true });

  await call('shell:pickFolder');
  expect(await call('desk:createDesk', '/invented/picked/')).toMatchObject({ ok: true });
  expect(await call('desk:openSyncedDesk', { kind: 'folder', path: '/invented/picked' }, '/invented/other')).toMatchObject(refused);
  // The suggested place for a new desk needs no picking.
  const suggested = await call('shell:suggestedFolder') as string;
  expect(suggested).toBe(join('/invented/home', 'Notebook'));
  expect(await call('desk:createDesk', suggested)).toMatchObject({ ok: true });
  // What the settings already hold stays usable.
  await desk.updateSettings({ zoteroFolder: '/invented/zotero' });
  expect(await call('desk:updateSettings', { zoteroFolder: '/invented/zotero' })).toMatchObject({ ok: true });
});

it('takes a program to run only from the file dialog', async () => {
  const desk = createFakeDesk();
  Object.assign((await import('electron')).dialog, { showOpenDialog: vi.fn(async () => ({ filePaths: ['/invented/bin/docling'] })) });
  serve(desk);
  const event = { sender, senderFrame: sender.mainFrame };
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  // Picking a folder does not make a program of it, nor does typing one.
  expect(await call('desk:updateSettings', { doclingPath: '/invented/other' })).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  await call('shell:pickProgram');
  expect(await call('desk:updateSettings', { doclingPath: '/invented/bin/docling' })).toMatchObject({ ok: true });
  expect(await call('desk:updateSettings', { doclingPath: null })).toMatchObject({ ok: true });
});
