/**
 * The packaged app, as a user has it: `NOTEBOOK_TEST_BINARY=<the program inside the package>`.
 * HOME is a throwaway folder and the app's own default folders are used under it.
 * On a Mac, keys go through System Events, so the real menu answers them.
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk, Shell } from '../../src/shared/types';
import { makeZoteroDatabase } from '../fixtures/zotero';

const binary = process.env['NOTEBOOK_TEST_BINARY'] ?? '';
const mac = process.platform === 'darwin';
const win = process.platform === 'win32';
const cliBinary = win && binary && existsSync(join(dirname(binary), 'resources', 'bin', 'notebook.exe'))
  ? join(dirname(binary), 'resources', 'bin', 'notebook.exe')
  : binary;
const exec = promisify(execFile);

test.skip(!binary, 'Needs a packaged app: set NOTEBOOK_TEST_BINARY.');

let home: string;
let app: ElectronApplication | undefined;
let page: Page;

const env = () => {
  const own: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(XDG_|DBUS_|WAYLAND_|ELECTRON_|NOTEBOOK_)/.test(key)) own[key] = value;
  }
  own['HOME'] = home;
  if (win) {
    own['USERPROFILE'] = home;
    own['APPDATA'] = join(home, 'appdata');
    own['LOCALAPPDATA'] = join(home, 'localappdata');
  } else if (!mac) {
    // Linux only: keep every folder, and the runtime socket, inside the throwaway HOME.
    for (const key of ['CONFIG', 'DATA', 'CACHE', 'STATE']) own[`XDG_${key}_HOME`] = join(home, key.toLowerCase());
    own['ELECTRON_DISABLE_SANDBOX'] = '1';
  }
  return own;
};
async function start(): Promise<void> {
  app = await _electron.launch({
    executablePath: binary,
    args: [`--user-data-dir=${join(home, 'userData')}`, ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : [])],
    env: env(),
    chromiumSandbox: mac || win,
  });
  // A Mac and Windows find the home folder without HOME.
  await app.evaluate(({ app }, path) => app.setPath('home', path), home);
  page = await app.firstWindow();
}
async function stop(): Promise<void> {
  await app?.close();
  app = undefined;
}

const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
const deskFolder = async () => (await desk((d) => d.getSettings())).folder!;
const tasks = async () => (await desk((d) => d.listTasks({}))).map((t) => t.text);
const button = (name: string) => page.getByRole('button', { name, exact: true });
const nav = (name: RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
const cli = async (...args: string[]) => (await exec(cliBinary, args, { env: env(), timeout: 30_000 })).stdout;
const shot = async (name: string) => {
  const to = process.env['SHOTS'];
  if (!to) return;
  await page.screenshot({ path: join(to, `${name}.png`) });
  // The whole screen, so the menu bar and the dock are in it.
  if (mac) execFileSync('screencapture', ['-x', join(to, `${name}-screen.png`)]);
};

const osa = (script: string) => execFileSync('osascript', ['-e', script], { encoding: 'utf8', timeout: 20_000 }).trim();
/** Cmd + key as typed on the keyboard. */
function command(key: string): void {
  osa(`tell application "System Events" to set frontmost of (first process whose unix id is ${app!.process().pid}) to true`);
  osa(`tell application "System Events" to keystroke "${key}" using command down`);
}

/** A later test still runs after an earlier one failed: that starts a new worker with an empty HOME. */
async function ready(): Promise<void> {
  if (!app) await start();
  if ((await desk((d) => d.getSettings())).setupDone) return;
  const folder = await page.evaluate(() => (window as unknown as { shell: Shell }).shell.suggestedFolder());
  const made = await desk(async (d, path) => {
    const created = await d.createDesk(path);
    await d.updateSettings({ setupDone: true, agentAccess: 'write' });
    await d.addTask({ text: 'Order new filter paper' });
    return created.ok;
  }, folder);
  expect(made).toBe(true);
  await expect(page.getByRole('navigation', { name: 'Screens' })).toBeVisible();
}

test.beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'notebook-packaged-')));
  mkdirSync(join(home, 'Zotero'));
  makeZoteroDatabase(join(home, 'Zotero')).close();
});
test.afterAll(async () => {
  await stop();
  rmSync(home, { recursive: true, force: true });
});
test.afterEach(async () => {
  if (test.info().status !== test.info().expectedStatus && app) await shot(`failed-${test.info().title.replace(/\W+/g, '-')}`).catch(() => undefined);
});

test('first run makes a desk, finds Zotero, and a task is still there after quitting', async () => {
  await start();
  await shot('first-run');
  await button('Continue').click();
  const suggested = await page.evaluate(() => (window as unknown as { shell: Shell }).shell.suggestedFolder());
  expect(suggested).toBe(join(home, 'Notebook'));
  await button('Use this folder').click();
  await button('Skip').click();
  // ~/Zotero is found without choosing anything.
  await button('Find Zotero').click();
  await expect.poll(async () => (await desk((d) => d.getSettings())).zoteroFolder).toBe(join(home, 'Zotero'));
  await button('Continue').click();
  await page.getByRole('radio', { name: /^Can read and change/ }).check();
  await button('Continue').click();
  // On Windows LaTeX is ticked if there is none; nothing is fetched in a test.
  await expect(page.getByRole('group', { name: 'Extras to install' })).toBeVisible();
  if (await button('Skip').count()) await button('Skip').click();
  else await button('Continue').click();
  await button('Open my desk').click();
  expect(await deskFolder()).toBe(suggested);
  if (mac) expect(existsSync(join(home, 'Library', 'Application Support', 'Notebook', 'settings.json'))).toBe(true);
  await expect(page.getByRole('navigation', { name: 'Screens' })).toBeVisible();

  await page.keyboard.press('ControlOrMeta+n');
  await page.getByRole('dialog').getByRole('textbox', { name: 'Task', exact: true }).fill('Order new filter paper');
  await page.keyboard.press('Enter');
  await expect.poll(tasks).toEqual(['Order new filter paper']);

  // Quit: Cmd+Q on a Mac, where the menu's own Quit cannot be clicked from code.
  const closed = app!.waitForEvent('close');
  if (mac) command('q');
  else {
    await app!.evaluate(({ Menu }) => void setTimeout(() => {
      const items = Menu.getApplicationMenu()!.items.flatMap((i) => i.submenu?.items ?? []);
      (items.find((i) => i.role?.toLowerCase() === 'quit') as unknown as { click(): void }).click();
    }, 100));
  }
  await closed;
  app = undefined;

  await start();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Order new filter paper');
  expect(await tasks()).toEqual(['Order new filter paper']);
  await shot('reopened');
});

test('the command line and two processes at once', async () => {
  await ready();
  expect(await cli('--help')).toContain('Usage: notebook COMMAND');
  await Promise.all([1, 2, 3, 4, 5, 6].map(async (n) => {
    expect(await cli('add_task', JSON.stringify({ text: `From the command line ${n}` }), '--json')).toContain('"ok":true');
  }));
  await expect.poll(async () => (await tasks()).length).toBe(7);
  // The open window shows them without being told.
  await expect(page.getByRole('main')).toContainText('From the command line');

  const server = spawn(cliBinary, ['mcp'], { env: env(), stdio: ['pipe', 'ignore', 'inherit'] });
  try {
    await new Promise((done) => setTimeout(done, 4000));
    if (!win) {
      const all = execFileSync('ps', ['-axo', 'pid,ppid,lstart,command'], { encoding: 'utf8' });
      console.log(all.split('\n').filter((line) => line.includes(binary) || line.includes('app.asar')).join('\n'));
    }
    if (mac) {
      // The MCP server must not sit in the Dock, as a "Foreground" program does.
      const kind = execFileSync('lsappinfo', ['info', '-only', 'ApplicationType', String(server.pid)], { encoding: 'utf8' }).trim();
      console.log('mcp parent in LaunchServices:', kind || '(not listed)');
      expect(kind).not.toContain('Foreground');
    }
  } finally {
    server.stdin?.end();
    if (win && server.pid) execFile('taskkill', ['/pid', String(server.pid), '/t', '/f'], { windowsHide: true }, () => undefined);
    else server.kill();
  }
});

test('outside changes show up, and composed and decomposed names both stay', async () => {
  await ready();
  const folder = await deskFolder();
  const decomposed = 'Café notes'.normalize('NFD');
  const composed = decomposed.normalize('NFC');
  await nav(/^Thoughts/);
  // Written by another program while the screen is open.
  writeFileSync(join(folder, 'Thoughts', `${decomposed}.md`), '---\nid: decomposed-1\ndate: 2030-01-01\n---\nDecomposed words.\n');
  await expect(page.getByRole('button', { name: /notes/ }).first()).toBeVisible();
  expect((await desk((d, title) => d.addThought({ title, body: 'Composed words.' }), composed)).ok).toBe(true);
  const thoughts = await desk((d) => d.listThoughts());
  expect(thoughts.map((t) => t.body.trim()).sort()).toEqual(['Composed words.', 'Decomposed words.']);
  console.log('file names:', JSON.stringify(readdirSync(join(folder, 'Thoughts')).map((n) => [n, n === n.normalize('NFC') ? 'NFC' : 'NFD'])));
  const renamed = await desk(async (d) => {
    const added = await d.addThought({ title: 'rig', body: 'Lower case.' });
    if (!added.ok) return added;
    return d.updateThought(added.value.id, { title: 'Rig' });
  });
  console.log('rename in capitals only:', JSON.stringify(renamed.ok ? 'ok' : renamed.problem));
});

test('the menu answers copy, paste, undo and quit from the keyboard', async () => {
  test.skip(!mac, 'The Mac menu.');
  await ready();
  const roles = await app!.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()!.items.map((i) => `${i.label}: ${(i.submenu?.items ?? []).map((s) => s.role || s.label).filter(Boolean).join(' ')}`));
  console.log(roles.join('\n'));

  await nav(/^Today/);
  const box = page.getByRole('textbox', { name: 'Add a task' });
  await box.click();
  await box.pressSequentially('alpha');
  await app!.evaluate(({ clipboard }) => clipboard.writeText(''));
  command('a');
  command('c');
  await expect.poll(() => app!.evaluate(({ clipboard }) => clipboard.readText())).toBe('alpha');
  await app!.evaluate(({ clipboard }) => clipboard.writeText('beta'));
  command('v');
  await expect(box).toHaveValue('beta');
  command('z');
  await expect(box).toHaveValue('alpha');
  await shot('menu');

  // The note editor keeps its own undo.
  await desk((d) => d.addMeeting({ title: 'Undo here', body: 'Start.' }));
  await nav(/^Meetings/);
  await page.getByRole('button', { name: /^Undo here/ }).click();
  const editor = page.getByRole('textbox', { name: 'Note text' });
  await editor.click();
  await page.keyboard.press('Meta+ArrowDown');
  await app!.evaluate(({ clipboard }) => clipboard.writeText(' Pasted.'));
  command('v');
  await expect(editor).toContainText('Start. Pasted.');
  command('z');
  await expect(editor).not.toContainText('Pasted.');

  // Cmd+K and Cmd+N are the app's; typed words are not lost by quitting at once.
  command('k');
  await expect(page.getByRole('combobox', { name: /Search notes/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await editor.click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type(' Typed last.');
  const closed = app!.waitForEvent('close');
  command('q');
  await closed;
  app = undefined;
  await start();
  await expect.poll(async () => (await desk((d) => d.listMeetings()))[0]?.body).toContain('Typed last.');
});

test('a closed window comes back from the Dock', async () => {
  test.skip(!mac, 'The Mac Dock.');
  await ready();
  const bundle = binary.slice(0, binary.indexOf('.app/') + 4);
  command('w');
  await expect.poll(() => app!.windows().length).toBe(0);
  expect(app!.process().exitCode).toBeNull();
  // What a click on the Dock icon sends.
  const reopened = app!.waitForEvent('window', { timeout: 20_000 });
  execFileSync('open', [bundle]);
  page = await reopened;
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  expect(await tasks()).toContain('Order new filter paper');
  // The new window still hears about outside changes.
  const folder = await deskFolder();
  writeFileSync(join(folder, 'Tasks.md'), readFileSync(join(folder, 'Tasks.md'), 'utf8') + '- [ ] Added by hand due:2020-01-01\n');
  await expect(page.getByRole('main')).toContainText('Added by hand');
  await shot('from-dock');
});
