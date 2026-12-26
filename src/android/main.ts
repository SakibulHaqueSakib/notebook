/**
 * The phone's start: the same desk service as on the computer, in the page itself, over the phone's
 * files. It gives the screens `window.desk` and `window.shell`, as the preload bridge does there.
 */
import './globals';
import { phoneFetch, REDIRECT, secrets, signInAnswer, signInBrowser } from './online';
import { createDesk } from '../node/desk';
import { mediaFile } from '../node/media';
import { isPicture, mediaLimit, mediaMime, mediaReadOnly } from '../shared/media';
import { readSettings } from '../node/settings';
import { NewerDeskError, openWorkspace } from '../node/workspace';
import { APP_NAME } from '../shared/app';
import { isAllowedLink } from '../shared/links';
import type { Desk, Problem, Result, Shell } from '../shared/types';
import { readdir, readFile, rm } from './fs';
import { phone } from './native';
import { phoneSync } from './phoneSync';
import { phoneReminders } from './reminders';
import { documentDone, documentProgress, documentsChosen } from './documents';
import { PhoneOneDriveAuth } from './onedrive';
import { fileStorage } from './storage';
import { argb } from './theme';
import '../ui/phone.css';

document.documentElement.classList.add('phone');
Object.defineProperty(window, 'localStorage', { value: fileStorage() });

const problem = (code: Problem['code'], message: string): Result<never> => ({ ok: false, problem: { code, message } });

/**
 * Copies of the desk (Copies.java). The picker's answer goes to who waits for it; a copy that came
 * without being asked for was shared by another app.
 */
let waiting: ((answer: string) => void) | null = null;
function came(): void {
  const answer = phone().came();
  if (waiting) return waiting(answer);
  if (!answer) return;
  window.sharedCopy = answer.startsWith('=') ? { file: answer.slice(1) } : { problem: answer.slice(1) };
  dispatchEvent(new Event('sharedcopy'));
}
(window as { phoneDone?: (what: 'in' | 'out' | 'sent', answer: string) => void }).phoneDone = (what, answer) => {
  if (what === 'in') came();
  else waiting?.(answer);
};
came();

const clientId = ((import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID ?? '').trim();
const oneDrive = clientId
  ? new PhoneOneDriveAuth(clientId, {
      storage: secrets,
      openBrowser: signInBrowser,
      signInAnswer,
      redirectUri: REDIRECT,
      fetch: phoneFetch,
    })
  : undefined;
let lifecycle: { resume(): Promise<void>; leave(): Promise<void>; online(): Promise<void> } | undefined;

// Android can stop the app while a file of phone sync is read (box.ts).
for (const entry of phone().list('/state').slice(1).split('/')) if (/^fbox-.*\.zip$/.test(entry)) phone().remove('/state/' + entry.slice(1));
const documents = phoneSync(window.localStorage);
Object.assign(window, { documentDone, documentProgress, documentsChosen, phoneSync: documents.picker });
documentsChosen();
void documents.tidy();
const service = createDesk({
  phoneBox: documents.box,
  who: 'user',
  oneDrive,
  onLifecycle: (triggers) => { lifecycle = triggers; },
});

// Automatic sync on the phone: when the app comes back, when leaving it, and when network returns.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) setTimeout(() => void lifecycle?.leave(), 0);
  else void lifecycle?.resume();
});
window.addEventListener('pagehide', () => { void lifecycle?.leave(); });
window.addEventListener('online', () => { void lifecycle?.online(); });
const reminders = phoneReminders(service);
const desk: Desk = {
  ...service,
  updateSettings: reminders.updateSettings,
  async disconnectStorage() {
    const wasBox = (await service.getSettings()).storage?.kind === 'box';
    const result = await service.disconnectStorage();
    if (result.ok && wasBox) {
      await documents.forget();
      dispatchEvent(new Event('documentschosen'));
    }
    return result;
  },
  /** Made in the app's own folder, then handed to the place the user chose. */
  async saveCopy(file) {
    const made = await service.saveCopy(file);
    const answer = await new Promise<string>((done) => {
      waiting = done;
      phone().send(made.ok);
    });
    waiting = null;
    return made.ok && answer.startsWith('!') ? problem('storage', answer.slice(1)) : made;
  },
  async bringCopy(file, folder) {
    const brought = await service.bringCopy(file, folder);
    if (brought.ok) await rm(file, { force: true });
    return brought;
  },
};

const place = (n: number) => (n === 1 ? '/desk' : `/desk ${n}`);
const shell: Shell = {
  ...mediaReadOnly,
  async mediaUrl(path) {
    if (!isPicture(path)) return null;
    const { folder } = await service.getSettings();
    const info = folder && await mediaFile(folder, path);
    if (!info || mediaLimit(path, info.size)) return null;
    const bytes = await readFile(info.file);
    return 'data:' + mediaMime(path) + ';base64,' + bytes.toString('base64');
  },
  async openLink(url) {
    if (!isAllowedLink(url)) return problem('notAllowed', 'That link cannot be opened.');
    return phone().open(url) ? { ok: true, value: null } : problem('notFound', 'No app on this phone opens that link.');
  },
  pickProgram: async () => null,
  // Files of tasks are on the computer.
  pickFile: async () => null,
  checkFile: async () => ({ path: null, open: null, offer: null }),
  openFile: async () => problem('notAllowed', 'Linked files are on the computer.'),
  readLinkedFile: async () => problem('notAllowed', 'Linked files are on the computer.'),
  findFile: async () => problem('notAllowed', 'Linked files are on the computer.'),
  /** Only asked for a new desk's folder, which is always in the app's own: the next free one. */
  async pickFolder() {
    for (let n = 1; ; n++) if (!(await readdir(place(n)).catch((): string[] => [])).length) return place(n);
  },
  async pickCopy(save) {
    // Android stopped the last one without an answer.
    waiting?.('');
    const answer = await new Promise<string>((done) => {
      waiting = done;
      phone().pick(save);
    });
    waiting = null;
    if (answer.startsWith('!')) throw new Error(answer.slice(1));
    return answer.slice(1) || null;
  },
  tryReminder: reminders.tryReminder,
  saveCalendarFile: async () => problem('notAllowed', 'Calendar files are saved on the computer.'),
  openPaperText: async () => ({ ok: false, problem: { code: 'notAllowed', message: 'The text of a paper is on the computer.' } }),
  openDraftFolder: async () => ({ ok: false, problem: { code: 'notAllowed', message: 'Draft folders are on the computer.' } }),
  openDraftPdfWindow: async () => ({ ok: false, problem: { code: 'notAllowed', message: 'Separate windows are on the computer.' } }),
  openDraftFile: async () => ({ ok: false, problem: { code: 'notAllowed', message: 'LaTeX files are on the computer.' } }),
  showMainWindow: async () => undefined,
  setFullScreen: async () => undefined,
  /** A free place, or a desk that a first run cut short had already made. */
  async suggestedFolder() {
    for (let n = 1; ; n++) {
      const names = await readdir(place(n)).catch((): string[] => []);
      if (!names.length || names.includes('desk.json')) return place(n);
    }
  },
  appVersion: async () => phone().version(),
  openDeskFolder: async () => ({ ok: false, problem: { code: 'notAllowed', message: 'The desk is inside the app.' } }),
  pickDeskPlace: async () => null,
};
Object.assign(window as { desk?: Desk; shell?: Shell }, { desk, shell, phoneReminders: reminders.system });

/** What a copy left behind when Android stopped the app in the middle of it. */
void readdir('/').then(async (names) => {
  for (const name of names) if (name.startsWith('.notebook-tmp-')) await rm('/' + name, { recursive: true, force: true });
});

/** As on the computer: a desk of a later version is left alone, and the app says so. */
void readSettings()
  .then(({ folder }) => (folder ? openWorkspace(folder) : null))
  .catch((error: unknown) => {
    if (error instanceof NewerDeskError) document.body.textContent = `${APP_NAME} cannot open. ${error.message}`;
  });

/** The strips beside the page (status bar, navigation bar) take the colours of what is next to them. */
function look(): void {
  const style = getComputedStyle(document.documentElement);
  phone().look(argb(style.getPropertyValue('--bg-surface')), argb(style.getPropertyValue('--bg-rail')), style.colorScheme === 'dark');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', look);
new MutationObserver(look).observe(document.documentElement, { attributeFilter: ['data-theme', 'data-look'] });
if (document.readyState === 'complete') look();
else addEventListener('load', look);
