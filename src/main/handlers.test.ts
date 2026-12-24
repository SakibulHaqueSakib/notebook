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
  protocol: { handle: vi.fn() },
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
    ['desk:checkPlace', '/invented/other', false], ['desk:moveDesk', '/invented/other'],
    ['desk:previewDesk', { kind: 'folder', path: '/invented/other' }], ['desk:compareDesk', { kind: 'folder', path: '/invented/other' }],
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

it('opens a draft PDF window only for an existing draft and PDF, and toggles full screen on the sender window', async () => {
  const desk = createFakeDesk();
  const baseGetDraft = desk.getDraft.bind(desk);
  const openPdfWindow = vi.fn();
  const setFullScreen = vi.fn();
  const electron = await import('electron');
  Object.assign(electron.BrowserWindow, {
    fromWebContents: () => ({ setFullScreen, isFullScreen: () => false }),
  });

  desk.getDraft = async (id) => {
    const page = await baseGetDraft(id);
    if (!page) return null;
    return {
      ...page,
      pdf: { version: 'v1', at: '2026-12-24T00:00:00Z', made: true },
      files: [...page.files, { file: 'extra.pdf', size: 120, text: false }],
      versions: [{ name: 'kept-1', label: 'Sent to Sam', at: '2026-12-24T00:00:00Z', files: ['main.tex'], hasPdf: true }],
    };
  };
  serve(desk, { openPdfWindow });
  const event = { sender, senderFrame: sender.mainFrame };
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);

  expect(await call('shell:openDraftPdfWindow', 'missing', null, null)).toMatchObject({ ok: false, problem: { code: 'notFound' } });
  expect(await call('shell:openDraftPdfWindow', 'draft-0', 'no-such-version', null)).toMatchObject({ ok: false, problem: { code: 'notFound' } });
  expect(await call('shell:openDraftPdfWindow', 'draft-0', null, 'main.tex')).toMatchObject({ ok: false, problem: { code: 'notFound' } });
  expect(openPdfWindow).not.toHaveBeenCalled();

  expect(await call('shell:openDraftPdfWindow', 'draft-0', null, null)).toMatchObject({ ok: true });
  expect(openPdfWindow).toHaveBeenLastCalledWith({
    draftId: 'draft-0',
    kept: null,
    file: null,
    title: 'Probe drift over a season',
  });

  expect(await call('shell:openDraftPdfWindow', 'draft-0', 'kept-1', null)).toMatchObject({ ok: true });
  expect(openPdfWindow).toHaveBeenLastCalledWith({
    draftId: 'draft-0',
    kept: 'kept-1',
    file: null,
    title: 'Probe drift over a season — Sent to Sam',
  });

  expect(await call('shell:openDraftPdfWindow', 'draft-0', null, 'extra.pdf')).toMatchObject({ ok: true });
  expect(openPdfWindow).toHaveBeenLastCalledWith({
    draftId: 'draft-0',
    kept: null,
    file: 'extra.pdf',
    title: 'Probe drift over a season',
  });

  await call('shell:setFullScreen', true);
  expect(setFullScreen).toHaveBeenCalledWith(true);
});

it('allows opening or reading a file linked to a work item, and refuses unlinked files', async () => {
  const desk = createFakeDesk();
  const [work] = await desk.listWork();
  expect((await desk.setWorkLink(work!.id, { file: '/invented/plot.py', line: 4 }, true)).ok).toBe(true);
  serve(desk);
  const event = { sender, senderFrame: sender.mainFrame };
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  // Refused when nothing links to it.
  expect(await call('shell:readLinkedFile', '/invented/other.py')).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  // Allowed past the link gate when linked to a work item (reaches storage/notFound because the invented file does not exist).
  const read = await call('shell:readLinkedFile', '/invented/plot.py') as { ok: false; problem: { code: string } };
  expect(read.problem.code).not.toBe('notAllowed');
  const open = await call('shell:openFile', '/invented/plot.py', 'show') as { ok: false; problem: { code: string } };
  expect(open.problem.code).toBe('notFound');
});
