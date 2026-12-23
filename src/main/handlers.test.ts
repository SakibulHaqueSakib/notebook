import { expect, it, vi } from 'vitest';
import { serve } from './handlers';
import { createFakeDesk } from './fakeDesk';

const { handlers, openExternal, sender } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  openExternal: vi.fn(async () => undefined),
  sender: { mainFrame: {} },
}));
vi.mock('electron', () => ({
  app: {}, dialog: {}, shell: { openExternal },
  BrowserWindow: { fromWebContents: () => ({}) },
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
