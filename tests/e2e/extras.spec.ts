/** Extras on a computer without LaTeX: the first run, Settings and a draft. The real app; the internet is played by the test. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, pick } from './launch';
import type {} from '../../src/ui/window';

let app: ElectronApplication, page: Page, close: () => Promise<void>, folder: string;
const kept = { path: process.env['PATH'], fake: process.env['NOTEBOOK_FAKE'] };
const button = (name: string) => page.getByRole('button', { name, exact: true });
const nav = (name: string | RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
const latex = () => page.evaluate(() => window.desk!.latexStatus());

/** 5 MB arrive and then nothing more, or there is no internet at all. */
const internet = (there: boolean) => app.evaluate((_, there) => {
  globalThis.fetch = (async (_url: string, { signal }: RequestInit) => {
    if (!there) throw new TypeError('fetch failed', { cause: new Error('ENOTFOUND') });
    return new Response(new ReadableStream({
      start(body) {
        body.enqueue(new Uint8Array(5_000_000));
        signal!.addEventListener('abort', () => body.error(signal!.reason));
      },
    }));
  }) as typeof fetch;
}, there);

const found: string[] = [];
/** Both themes: nothing against the rules for reading, and a picture to look at. */
async function look(name: string) {
  await page.evaluate(readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8'));
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => window.desk!.updateSettings({ theme: t }), theme);
    await page.waitForTimeout(250);
    const problems = await page.evaluate(async () => {
      const { axe } = window as unknown as { axe: typeof import('axe-core') };
      return (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
    });
    found.push(...problems.map((p) => `${theme} ${name} ${p}`));
    await page.screenshot({ path: test.info().outputPath(`${name}-${theme}.png`) });
  }
}

/** Optional full matrix of looks, themes and widths when EXTRAS_SHOTS=<dir> is set. */
async function matrix(name: string, focus?: () => Promise<void>) {
  const out = process.env['EXTRAS_SHOTS'];
  if (!out) return;
  mkdirSync(out, { recursive: true });
  for (const width of [1000, 1600]) {
    await page.setViewportSize({ width, height: 860 });
    for (const style of ['clear', 'calm', 'plain'] as const) {
      await page.evaluate((s) => {
        localStorage.setItem('look', s);
        document.documentElement.dataset.look = s;
      }, style);
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => window.desk!.updateSettings({ theme: t }), theme);
        await page.waitForTimeout(150);
        if (focus) await focus();
        await page.screenshot({ path: join(out, `${name}-${style}-${theme}-${width}.png`) });
      }
    }
  }
  await page.evaluate(() => {
    localStorage.setItem('look', 'clear');
    document.documentElement.dataset.look = 'clear';
  });
  await page.setViewportSize({ width: 1280, height: 820 });
}

test.beforeEach(async () => {
  found.length = 0;
  folder = mkdtempSync(join(tmpdir(), 'notebook-extras-'));
  delete process.env['NOTEBOOK_FAKE'];
  if (process.platform === 'win32') process.env['PATH'] = kept.path!.split(delimiter).filter((dir) => !/tex/i.test(dir)).join(delimiter);
  else {
    const tools = join(folder, 'tools');
    mkdirSync(tools);
    for (const dir of ['/usr/bin', '/bin']) {
      for (const name of readdirSync(dir)) if (!/tex|tlmgr|kpse/i.test(name) && !existsSync(join(tools, name))) try { symlinkSync(join(dir, name), join(tools, name)); } catch { /* A link to nowhere. */ }
    }
    process.env['PATH'] = tools;
  }
  try { ({ app, close } = await launch()); } finally { process.env['PATH'] = kept.path; }
  page = await app.firstWindow();
  const { ready } = await latex();
  test.skip(ready, 'This computer has a LaTeX where every app finds it.');
});
test.afterEach(async () => {
  await close();
  if (kept.fake !== undefined) process.env['NOTEBOOK_FAKE'] = kept.fake;
  rmSync(folder, { recursive: true, force: true });
});

test('first run: Skip, Back, install while working, cancel in Settings', async () => {
  await internet(true);
  await button('Continue').click();
  await button('Use this folder').click();
  await button('Skip').click();
  await button('Skip').click();
  await button('Continue').click();
  await expect(page.getByRole('heading', { name: 'Extras' })).toBeVisible();
  // Going back a step returns to Agents and forward again to Extras.
  await button('Back').click();
  await expect(page.getByRole('heading', { name: 'Let AI agents use your desk?' })).toBeVisible();
  await button('Continue').click();
  await expect(page.getByRole('heading', { name: 'Extras' })).toBeVisible();

  const [tick, docling] = [page.getByRole('checkbox', { name: /^LaTeX/ }), page.getByRole('checkbox', { name: /^Docling/ })];
  await expect(tick).toBeChecked({ checked: process.platform === 'win32' });
  await expect(docling).not.toBeChecked();
  await expect(page.getByText(/takes about a minute/)).toBeVisible();
  await expect(page.getByText(/takes several minutes/)).toBeVisible();

  // Skip with a box ticked installs nothing, and Back returns to Extras cleanly.
  if (!await tick.isChecked()) await tick.check();
  await expect(button('Skip')).toBeVisible();
  await matrix('first-run');
  await look('first-run');
  await button('Skip').click();
  await expect(page.getByRole('heading', { name: 'Your desk is ready' })).toBeVisible();
  expect(await latex()).toMatchObject({ installing: false, installed: false });
  await button('Back').click();
  await expect(page.getByRole('heading', { name: 'Extras' })).toBeVisible();

  await tick.uncheck();
  await expect(button('Continue')).toBeVisible();
  await tick.focus();
  await page.keyboard.press('Space');
  await expect(tick).toBeChecked();
  await button('Install and continue').click();
  await expect(page.getByRole('heading', { name: 'Your desk is ready' })).toBeVisible();
  // Going back while installing shows progress without a checkbox (cannot start a second install).
  await button('Back').click();
  await expect(page.getByRole('checkbox', { name: /^LaTeX/ })).toHaveCount(0);
  await button('Continue').click();
  await button('Open my desk').click();
  await expect(page.getByRole('navigation', { name: 'Screens' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  const extras = page.getByRole('region', { name: 'Extras' });
  await expect(extras.getByText(/Downloading: 5 of \d+ MB/)).toBeVisible();
  await extras.scrollIntoViewIfNeeded();
  await look('settings-installing');
  await extras.getByRole('button', { name: 'Cancel installing LaTeX' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Cancelled. Nothing was installed.' })).toBeVisible();
  await expect(extras.getByRole('button', { name: 'Install LaTeX' })).toBeVisible();
  await expect(extras.getByRole('button', { name: 'Remove LaTeX' })).toHaveCount(0);
  await matrix('settings-extras', () => extras.scrollIntoViewIfNeeded());
  await look('settings');
  expect(await latex()).toMatchObject({ ready: false, installed: false, installing: false });
  expect(found).toEqual([]);
});

test('first run when everything is already installed offers only Continue', async () => {
  test.skip(process.platform === 'win32', 'POSIX fake programs.');
  await close();
  const home = mkdtempSync(join(tmpdir(), 'notebook-extras-ready-'));
  const allTools = join(folder, 'all-tools');
  mkdirSync(allTools);
  for (const name of ['latexmk', 'pdflatex', 'synctex']) {
    const file = join(allTools, name);
    writeFileSync(file, '#!/bin/sh\nexit 0\n');
    chmodSync(file, 0o755);
  }
  const state = join(home, 'deskState');
  mkdirSync(join(state, 'docling'), { recursive: true });
  writeFileSync(join(state, 'docling', 'notebook-installed'), '2.159.2');
  process.env['PATH'] = allTools + delimiter + kept.path;
  try { ({ app, close } = await launch(home)); } finally { process.env['PATH'] = kept.path; }
  try {
    page = await app.firstWindow();
    await button('Continue').click();
    await button('Use this folder').click();
    await button('Skip').click();
    await button('Skip').click();
    await button('Continue').click();
    await expect(page.getByRole('heading', { name: 'Extras' })).toBeVisible();
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await expect(page.getByText(`Already installed, in ${allTools}.`)).toBeVisible();
    await expect(page.getByText('Already installed, version 2.159.2.')).toBeVisible();
    await expect(button('Skip')).toHaveCount(0);
    await expect(button('Continue')).toBeVisible();
    await button('Continue').click();
    await expect(page.getByRole('heading', { name: 'Your desk is ready' })).toBeVisible();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('draft and Settings stay in sync across two windows, and an existing user finds Extras', async () => {
  const paper = join(folder, 'Paper');
  mkdirSync(paper);
  writeFileSync(join(paper, 'main.tex'), '\\documentclass{article}\\begin{document}Hello\\end{document}\n');
  await pick(app, page, join(folder, 'desk'));
  await page.evaluate(async (path) => {
    await window.desk!.createDesk(path);
    await window.desk!.updateSettings({ setupDone: true });
  }, join(folder, 'desk'));
  await pick(app, page, paper);
  await page.evaluate(async (path) => {
    const draft = await window.desk!.addDraft({ title: 'Probe paper' });
    if (draft.ok) await window.desk!.linkDraftFolder(draft.value.id, path);
  }, paper);
  // Existing 0.3.0 user on a paper without Docling finds Settings → Extras in one click.
  writeFileSync(join(folder, 'desk', 'Papers', 'Probe study.md'), '---\nid: probe-paper\ntitle: Probe study\nstatus: reading\n---\n\n## My notes\n');
  await nav(/^Papers/);
  await button('Probe study').click();
  await page.getByRole('checkbox', { name: 'Read and summarise the full paper' }).click();
  await expect(page.getByText('Docling is not installed. Press Install Docling in Settings, under Extras.')).toBeVisible();
  await button('Open Settings').click();
  await expect(page.getByRole('region', { name: 'Extras' })).toBeVisible();

  // Open a second window on the Draft page while window 1 stays on Settings → Extras.
  const opened = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }, preload) => {
    const first = BrowserWindow.getAllWindows()[0]!;
    const second = new BrowserWindow({ width: 1100, height: 800, webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false } });
    void second.loadURL(first.webContents.getURL());
  }, join(__dirname, '../../out/preload/index.js'));
  const second = await opened;
  await second.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Drafts/ }).click();
  await second.getByRole('button', { name: /^Probe paper/ }).click();
  await expect(second.getByText('No LaTeX on this computer')).toBeVisible();
  await expect(second.getByText(/takes about a minute/)).toBeVisible();

  // Press Install LaTeX in Settings (window 1): the draft in window 2 updates live without focus.
  await internet(true);
  const extras = page.getByRole('region', { name: 'Extras' });
  await extras.getByRole('button', { name: 'Install LaTeX' }).click();
  await expect(second.getByText('Installing LaTeX')).toBeVisible();
  await expect(second.getByRole('button', { name: 'Cancel installing LaTeX' })).toBeVisible();
  await extras.getByRole('button', { name: 'Cancel installing LaTeX' }).click();
  await expect(second.getByText('No LaTeX on this computer')).toBeVisible();
  await second.close();

  // Draft itself also reports errors plainly and cancels cleanly.
  await nav(/^Drafts/);
  await page.getByRole('button', { name: /^Probe paper/ }).click();
  await expect(page.getByText('No LaTeX on this computer')).toBeVisible();
  await look('draft');
  await button('Make PDF').click();
  await expect(page.getByRole('status').filter({ hasText: 'LaTeX is not installed. Press Install LaTeX' })).toBeVisible();
  await internet(false);
  await button('Install LaTeX').click();
  await expect(page.getByRole('status').filter({ hasText: 'Check the internet connection and try again.' })).toBeVisible();
  await internet(true);
  await button('Install LaTeX').click();
  await expect(page.getByText(/Downloading: 5 of \d+ MB/)).toBeVisible();
  await button('Cancel installing LaTeX').click();
  await expect(button('Install LaTeX')).toBeVisible();
  expect(found).toEqual([]);
});
