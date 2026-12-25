/**
 * Settings, the AI log, conflicts (fake desk) and first run (the real desk, in a throwaway HOME).
 * The folder dialog is answered by the test.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk, Shell } from '../../src/shared/types';
import { launch } from './launch';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let fake: string | undefined;
let folder: string;

const desk = <T>(run: (desk: Desk) => Promise<T>): Promise<T> => page.evaluate(`(${run.toString()})(window.desk)`);
const settings = () => desk((d) => d.getSettings());
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const button = (name: string) => page.getByRole('button', { name, exact: true });
const nav = (name: RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
const openSettings = async () => {
  await page.keyboard.press('ControlOrMeta+,');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
};

/** On Windows LaTeX is ticked if there is none; nothing is fetched in a test. */
async function noExtras() {
  await expect(page.getByRole('group', { name: 'Extras to install' })).toBeVisible();
  if (await button('Skip').count()) await button('Skip').click();
  else await button('Continue').click();
}

async function start(fakeDesk: boolean) {
  fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = fakeDesk ? '1' : '0';
  folder = mkdtempSync(join(tmpdir(), 'notebook-settings-'));
  ({ app, close } = await launch());
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, join(folder, 'picked'));
  page = await app.firstWindow();
  // Shortcuts work once the frame is there.
  if (fakeDesk) await expect(page.getByRole('navigation', { name: 'Screens' })).toBeVisible();
}

const axeSource = () => readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8');
async function axe(where: string, found: string[]) {
  await page.evaluate(axeSource());
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => (window as unknown as { desk: Desk }).desk.updateSettings({ theme: t }), theme);
    await page.waitForTimeout(300);
    const problems = await page.evaluate(async () => {
      const { axe } = window as unknown as { axe: typeof import('axe-core') };
      const result = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
      return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
    });
    found.push(...problems.map((p) => `${theme} ${where} ${p}`));
  }
}

test.afterEach(async () => {
  await close();
  rmSync(folder, { recursive: true, force: true });
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
});

test('agents, setup text, legend, theme', async () => {
  await start(true);
  await openSettings();
  const access = page.getByRole('group', { name: 'Agent access' });
  await expect(access.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
  // No setup to copy while agents are off.
  await expect(page.getByRole('group', { name: 'Set up' })).toHaveCount(0);
  await access.getByRole('button', { name: 'Can read', exact: true }).click();
  await expect.poll(async () => (await settings()).agentAccess).toBe('read');

  // Test apps side by side share one clipboard: another may write in between. Then once more.
  await expect(async () => {
    await app.evaluate(({ clipboard }) => clipboard.writeText(''));
    const setup = await desk((d) => d.getAgentSetup());
    for (const [name, text] of [['Claude Code', setup.claudeCode], ['Claude Desktop', setup.claudeDesktop], ['Codex', setup.codex], ['Antigravity', setup.antigravity], ['Other apps', setup.claudeDesktop]] as const) {
      await page.getByRole('group', { name: 'Set up' }).getByRole('button', { name, exact: true }).click();
      await button(`Copy ${name} setup`).click();
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 1000 }).toBe(text);
    }
  }).toPass();

  const yellow = page.getByRole('textbox', { name: 'Meaning of yellow' });
  await yellow.fill('worth quoting');
  await yellow.press('Enter');
  await expect.poll(async () => (await settings()).legend.yellow).toBe('worth quoting');

  await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('full access saves, updates the AI log notice, and works by keyboard', async () => {
  await start(true);
  await openSettings();
  const access = page.getByRole('group', { name: 'Agent access' });
  const full = access.getByRole('button', { name: 'Full access', exact: true });
  await full.focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await settings()).agentAccess).toBe('full');
  await expect(full).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Agents can also remove notes and tasks, edit every note, and add drafts with their folders. What they remove is kept in Older versions, and you can undo it in the AI log. What they read may go to their AI provider.')).toBeVisible();

  const setTheme = (theme: 'light' | 'dark') =>
    page.evaluate((t) => (window as unknown as { desk: Desk }).desk.updateSettings({ theme: t }), theme);

  if (process.env['SHOTS']) {
    for (const [label, width] of [['normal', 1280], ['narrow', 900]] as const) {
      await page.setViewportSize({ width, height: 820 });
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(theme);
        await page.waitForTimeout(200);
        await page.locator('section[aria-label="AI agents"]').scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(process.env['SHOTS'], `settings-agents-${label}-${theme}.png`) });
      }
    }
    await setTheme('light');
    await page.setViewportSize({ width: 1280, height: 820 });
  }

  await nav(/^AI log/);
  await expect(button('Agents: Full access')).toBeVisible();
  await expect(page.locator('.ai-notice')).toHaveText('Full access is on: agents can also remove notes. You can undo a change while the note is still as the agent left it.');

  if (process.env['SHOTS']) {
    for (const [label, width] of [['normal', 1280], ['narrow', 900]] as const) {
      await page.setViewportSize({ width, height: 820 });
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(theme);
        await page.waitForTimeout(200);
        await page.screenshot({ path: join(process.env['SHOTS'], `ailog-full-${label}-${theme}.png`) });
      }
    }
    await setTheme('light');
    await page.setViewportSize({ width: 1280, height: 820 });
  }

  await openSettings();
  await page.getByRole('group', { name: 'Agent access' }).getByRole('button', { name: 'Can read and change', exact: true }).click();
  await expect.poll(async () => (await settings()).agentAccess).toBe('write');
  await nav(/^AI log/);
  await expect(button('Agents: Can read and change')).toBeVisible();
  await expect(page.locator('.ai-notice')).toHaveText('Agents cannot delete. You can undo a change while the note is still as the agent left it.');
});

test('storage shows counts first; vault import shows a preview, then a report', async () => {
  await start(true);
  await openSettings();
  await button('Disconnect').click();
  await button('Choose a synced folder').click();
  await expect(page.getByText('3 files to send, 5 to get, 1 different')).toBeVisible();
  expect((await settings()).storage).toBeNull();
  await button('Connect').click();
  await expect.poll(async () => (await settings()).storage).toEqual({ kind: 'folder', path: join(folder, 'picked') });

  await button('Choose the vault folder').click();
  await expect(page.getByText('Will be brought in')).toBeVisible();
  await button('Bring these in').click();
  await expect(page.getByText('Left out (1)')).toBeVisible();
});

test('a conflict shows both versions and is solved', async () => {
  await start(true);
  // Load Drafts CSS first so any unscoped `.diff-line` rule would surface here.
  await nav(/^Drafts/);
  await button('Review conflict').click();
  await expect(page.getByRole('region', { name: 'Synced version' })).toContainText('office computer');
  await expect(page.getByRole('region', { name: 'Version from Laptop' })).toContainText('on the train');
  await expect(page.locator('.conflict .diff-line').first()).toHaveCSS('display', 'block');
  // Properties by name; the text at the top of the file is not for reading.
  const laptop = page.getByRole('region', { name: 'Version from Laptop' });
  await expect(laptop.locator('.diff-props .diff-line--changed')).toHaveText('WithSam, Kim');
  await expect(laptop).not.toContainText('---');
  await expect(laptop).not.toContainText('meeting-9');
  if (process.env['SHOTS']) {
    await page.setViewportSize({ width: 1000, height: 860 });
    await page.screenshot({ path: join(process.env['SHOTS'], 'conflict.png') });
  }
  const found: string[] = [];
  await axe('conflict', found);
  expect(found).toEqual([]);
  await button('Keep both').click();
  await expect(page.getByText('No conflicts.')).toBeVisible();
});

test('AI log: tick a check and undo a change', async () => {
  await start(true);
  await nav(/^AI log/);
  await page.getByRole('checkbox', { name: /^To check:/ }).first().click();
  await expect.poll(async () => (await desk((d) => d.listTasks({ sources: ['ai'], includeDone: true }))).filter((t) => t.done).length).toBeGreaterThan(1);
  await button('Undo: Added a task to Supervision with Dr. Rowan').click();
  await expect.poll(async () => (await desk((d) => d.listActivity()))[0]?.undone).toBe(true);
  await expect(page.getByRole('button', { name: /^Undo:/ })).toHaveCount(0);
  const found: string[] = [];
  await axe('ai log', found);
  await openSettings();
  await axe('settings', found);
  expect(found).toEqual([]);
});

test('first run with the real desk: new desk, skip, agents off', async () => {
  await start(false);
  await expect(heading('Choose how to start')).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(5);
  await expect(page.getByRole('radio', { name: /^Bring in a copy/ })).toBeVisible();
  const found: string[] = [];
  await axe('first run', found);
  await button('Continue').click();
  await expect(heading('Where should your desk go?')).toBeVisible();
  // The suggestion is the app's name in the home folder, and is not made before it is chosen.
  const suggested = await page.evaluate(() => (window as unknown as { shell: Shell }).shell.suggestedFolder());
  expect(suggested).toBe(join(await app.evaluate(({ app }) => app.getPath('home')), 'Notebook'));
  await expect(page.getByText(suggested)).toBeVisible();
  expect(existsSync(suggested)).toBe(false);
  await axe('where', found);
  await button('Use this folder').click();
  await expect(heading('Connect storage')).toBeVisible();
  expect(existsSync(join(suggested, 'desk.json'))).toBe(true);
  await button('Skip').click();
  await expect(heading('Find Zotero')).toBeVisible();
  await button('Skip').click();
  await expect(page.getByRole('radio', { name: /^Off/ })).toBeChecked();
  await expect(page.getByRole('radio')).toHaveCount(3);
  await expect(page.getByRole('radio', { name: /^Full access/ })).toHaveCount(0);
  await axe('agents step', found);
  await button('Continue').click();
  await expect(heading('Extras')).toBeVisible();
  await noExtras();
  await button('Open my desk').click();
  await expect(page.getByRole('navigation', { name: 'Screens' })).toBeVisible();
  expect(await settings()).toMatchObject({ setupDone: true, agentAccess: 'off', storage: null, folder: suggested });
  expect(found).toEqual([]);
});

test('first run: the vault is asked for first, then where the new desk goes', async () => {
  await start(false);
  const vault = join(folder, 'vault');
  mkdirSync(join(vault, 'PhD', 'Thoughts'), { recursive: true });
  writeFileSync(join(vault, 'PhD', 'Thoughts', '2030-01-02 Invented idea.md'), 'Try a second sensor.\n');
  const answer = (path: string) => app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, path);

  await page.getByRole('radio', { name: /^Bring in an Obsidian vault/ }).check();
  await button('Continue').click();
  await expect(heading('Where is your Obsidian vault?')).toBeVisible();
  await answer(vault);
  await button('Choose the vault folder').click();
  await expect(heading('Where should the new desk go?')).toBeVisible();
  await answer(join(folder, 'desk'));
  await button('Choose another folder').click();
  await expect(page.getByText('Thoughts: 1')).toBeVisible();
  await button('Bring these in').click();
  await expect(page.getByText('Brought in', { exact: true })).toBeVisible();
  expect((await desk((d) => d.listThoughts())).map((t) => t.title)).toEqual(['Invented idea']);
});

test('first run: a desk already on this computer', async () => {
  await start(false);
  const here = join(folder, 'here');
  mkdirSync(here);
  writeFileSync(join(here, 'desk.json'), JSON.stringify({ version: 1, id: 'invented' }));
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, here);
  await page.getByRole('radio', { name: /^Open a desk on this computer/ }).check();
  await button('Continue').click();
  await button('Choose the desk folder').click();
  await expect(heading('Connect storage')).toBeVisible();
  expect((await settings()).folder).toBe(here);
});

test('set up a phone beside connected storage and confirm stopping once', async () => {
  await start(true);
  await openSettings();
  const sync = page.getByRole('region', { name: 'Sync', exact: true });
  await sync.getByRole('button', { name: 'Set up a phone' }).click();
  await expect(sync.getByText('Notebook phone')).toBeVisible();
  await expect(sync.locator('.phone-steps > li')).toHaveCount(3);
  await expect(sync.getByText(/Last from the phone/)).toBeVisible();
  await button('Stop syncing with the phone').click();
  await expect(sync.getByText(/desk stays on the phone/)).toBeVisible();
  await sync.getByRole('button', { name: 'Cancel', exact: true }).click();
  await button('Stop syncing with the phone').click();
  await button('Stop syncing').click();
  await expect(button('Set up a phone')).toBeVisible();
  await button('Disconnect').click();
  await expect(button('Set up a phone')).toHaveCount(0);
  await expect(button('Choose a synced folder')).toBeVisible();
});
