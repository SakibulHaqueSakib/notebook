import { mediaReadOnly } from '../shared/media';
import { isAllowedLink } from '../shared/links';
import type { Desk, Shell } from '../shared/types';

/** In the app: the preload bridge. In `npm run dev:web`: fake data (`?empty` for first run). */
export async function connect(): Promise<{ desk: Desk; shell: Shell }> {
  if (window.desk && window.shell) return { desk: window.desk, shell: window.shell };
  // Dropped from production builds.
  if (!import.meta.env.DEV) throw new Error('The app bridge is missing.');
  const { createFakeDesk } = await import('../main/fakeDesk');
  const params = new URLSearchParams(location.search);
  if (params.has('phone') && !window.phoneReminders) {
    const heldParam = params.get('held');
    const held = heldParam === 'restricted' || heldParam === 'optimised' ? heldParam : null;
    window.phoneReminders = { held: () => held, openSettings: () => undefined };
  }
  return {
    desk: createFakeDesk({
      empty: params.has('empty'),
      noCloud: params.has('noCloud'),
      removals: params.has('removals'),
      slowDownload: params.has('slowDownload'),
    }),
    shell: {
      ...mediaReadOnly,
      mediaUrl: async () => null,
      openLink: async (url) =>
        isAllowedLink(url)
          ? { ok: true, value: null }
          : { ok: false, problem: { code: 'notAllowed', message: 'That link cannot be opened.' } },
      pickFolder: async () => '/demo/Picked folder',
      pickCopy: async () => '/demo/Notebook.zip',
      tryReminder: async () => ({ ok: true, value: null }),
      saveCalendarFile: async () => ({ ok: true, value: true }),
      pickProgram: async () => '/demo/docling',
      pickFile: async () => '/demo/code/plot.py',
      checkFile: async (file) => ({ path: file, open: 'text', offer: null }),
      openFile: async () => ({ ok: true, value: null }),
      readLinkedFile: async () => ({ ok: true, value: 'import rain\n\nrain.plot()\n' }),
      findFile: async () => ({ ok: true, value: null }),
      suggestedFolder: async () => '/demo/Notebook',
      appVersion: async () => 'dev',
      openDeskFolder: async () => ({ ok: true, value: null }),
      pickDeskPlace: async () => '/demo/Picked folder/Notebook',
      openDraftFolder: async () => ({ ok: true, value: null }),
      openPaperText: async () => ({ ok: true, value: null }),
      openDraftPdfWindow: async () => ({ ok: false, problem: { code: 'notAllowed', message: 'Separate windows work in the desktop app.' } }),
      openDraftFile: async () => ({ ok: true, value: null }),
      showMainWindow: async () => undefined,
      setFullScreen: async () => undefined,
    },
  };
}
