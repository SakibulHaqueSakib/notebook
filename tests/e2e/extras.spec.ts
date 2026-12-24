/** Extras on a computer without LaTeX: the first run, Settings and a draft. The real app; the internet is played by the test. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, pick } from './launch';
import type {} from '../../src/ui/window';

let app: ElectronApplication, page: Page, close: () => Promise<void>, folder: string;
const kept = { path: process.env['PATH'], fake: process.env['NOTEBOOK_FAKE'] };
const button = (name: string) => page.getByRole('button', { name, exact: true });
const nav = (name: string) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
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
    await page.waitForTimeout(300);
    const problems = await page.evaluate(async () => {
      const { axe } = window as unknown as { axe: typeof import('axe-core') };
      return (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
    });
    found.push(...problems.map((p) => `${theme} ${name} ${p}`));
    await page.screenshot({ path: test.info().outputPath(`${name}-${theme}.png`) });
  }
}

test.beforeEach(async () => {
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

test('ticked in the first run, installed while the user works, seen and cancelled in Settings', async () => {
  await internet(true);
  await button('Continue').click();
  await button('Use this folder').click();
  await button('Skip').click();
  await button('Skip').click();
  await button('Continue').click();
  await expect(page.getByRole('heading', { name: 'Extras' })).toBeVisible();
  const [tick, docling] = [page.getByRole('checkbox', { name: /^LaTeX/ }), page.getByRole('checkbox', { name: /^Docling/ })];
  await expect(tick).toBeChecked({ checked: process.platform === 'win32' });
  await expect(docling).not.toBeChecked();
  await tick.uncheck();
  await expect(button('Continue')).toBeVisible();
  await tick.focus();
  await page.keyboard.press('Space');
  await expect(tick).toBeChecked();
  await expect(button('Skip')).toBeVisible();
  await look('first-run');
  await button('Install and continue').click();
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
  await look('settings');
  expect(await latex()).toMatchObject({ ready: false, installed: false, installing: false });
  expect(found).toEqual([]);
});

test('a draft offers to install it, and says plainly when that does not work', async () => {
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
  await nav('Drafts');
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
