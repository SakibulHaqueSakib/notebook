/**
 * The phone's start: the same desk service as on the computer, in the page itself, over the phone's
 * files. It gives the screens `window.desk` and `window.shell`, as the preload bridge does there.
 */
import './globals';
import { createDesk } from '../node/desk';
import { readSettings } from '../node/settings';
import { NewerDeskError, openWorkspace } from '../node/workspace';
import { APP_NAME } from '../shared/app';
import { isAllowedLink } from '../shared/links';
import type { Desk, Problem, Result, Shell } from '../shared/types';
import { readdir } from './fs';
import { phone } from './native';
import { fileStorage } from './storage';
import '../ui/phone.css';

document.documentElement.classList.add('phone');
Object.defineProperty(window, 'localStorage', { value: fileStorage() });

const problem = (code: Problem['code'], message: string): Result<never> => ({ ok: false, problem: { code, message } });

const shell: Shell = {
  async openLink(url) {
    if (!isAllowedLink(url)) return problem('notAllowed', 'That link cannot be opened.');
    return phone().open(url) ? { ok: true, value: null } : problem('notFound', 'No app on this phone opens that link.');
  },
  // A phone's desk is always in the app's own folder.
  pickFolder: async () => null,
  pickCopy: async () => null,
  pickProgram: async () => null,
  openDraftFolder: async () => ({ ok: false, problem: { code: 'notAllowed', message: 'Draft folders are on the computer.' } }),
  openDraftPdfWindow: async () => ({ ok: false, problem: { code: 'notAllowed', message: 'Separate windows are on the computer.' } }),
  setFullScreen: async () => undefined,
  /** A free place, or a desk that a first run cut short had already made. */
  async suggestedFolder() {
    for (let n = 1; ; n++) {
      const folder = n === 1 ? '/desk' : `/desk ${n}`;
      const names = await readdir(folder).catch((): string[] => []);
      if (!names.length || names.includes('desk.json')) return folder;
    }
  },
  appVersion: async () => phone().version(),
};
Object.assign(window as { desk?: Desk; shell?: Shell }, { desk: createDesk({ who: 'user' }), shell });

/** As on the computer: a desk of a later version is left alone, and the app says so. */
void readSettings()
  .then(({ folder }) => (folder ? openWorkspace(folder) : null))
  .catch((error: unknown) => {
    if (error instanceof NewerDeskError) document.body.textContent = `${APP_NAME} cannot open. ${error.message}`;
  });

/** The strips beside the page (status bar, navigation bar) take the colours of what is next to them. */
function look(): void {
  const colour = (name: string) => {
    const hex = getComputedStyle(document.documentElement).getPropertyValue(name).trim().slice(1);
    return parseInt(`ff${hex}`, 16) | 0;
  };
  phone().look(colour('--bg-surface'), colour('--bg-rail'), getComputedStyle(document.documentElement).colorScheme === 'dark');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', look);
new MutationObserver(look).observe(document.documentElement, { attributeFilter: ['data-theme'] });
addEventListener('load', look);
