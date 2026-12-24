/** A note renamed on one computer and changed on another, on the real desk. `SHOTS=<folder>` saves pictures. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let root: string;
let fake: string | undefined;

const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
const nav = (name: RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
const button = (name: string) => page.getByRole('button', { name, exact: true });
const local = (rel: string) => join(root, 'desk', rel);
const thought = (words: string) => `---\nid: t1\ndate: 2030-01-01\n---\n${words}\n`;
const paper = (extra: string) => `---\nid: p1\ntitle: Invented paper\n${extra}---\n## My notes\n`;

async function shot(name: string) {
  if (!process.env['SHOTS']) return;
  for (const width of [1280, 900]) {
    await page.setViewportSize({ width, height: 860 });
    for (const theme of ['light', 'dark'] as const) {
      await desk((d, t) => d.updateSettings({ theme: t as 'light' }), theme);
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(process.env['SHOTS'], `${name}-${width}-${theme}.png`) });
    }
  }
}

test.beforeEach(async () => {
  fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  ({ app, close } = await launch());
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 860 });
  root = mkdtempSync(join(tmpdir(), 'notebook-renames-'));
  mkdirSync(join(root, 'store'));
  await pick(app, page, join(root, 'desk'));
  await desk(async (d, path) => {
    await d.createDesk(path);
    await d.updateSettings({ setupDone: true, syncMode: 'manual' });
  }, join(root, 'desk'));
  writeFileSync(local('Thoughts/Cable tests.md'), thought('- [ ] Order cable\n\nWritten on the train.'));
  writeFileSync(local('Papers/smith2030.md'), paper('status: reading\n'));
  writeFileSync(local('Papers/z second name.md'), paper('status: read\n'));
  await pick(app, page, join(root, 'store'));
  await desk((d, path) => d.connectStorage({ kind: 'folder', path }), join(root, 'store'));
  // What another computer sent: the thought under another name, with other words.
  writeFileSync(join(root, 'store', 'Thoughts/Cable results.md'), thought('- [ ] Order cable\n\nWritten in the office.'));
});
test.afterEach(async () => {
  await close();
  rmSync(root, { recursive: true, force: true });
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
});

test('both files of a note are listed with a mark, and the user chooses by keyboard', async () => {
  await desk((d) => d.syncNow());
  await desk((d) => d.addTask({ text: 'Invented task' }));
  await expect(button('2 conflicts · 1 waiting')).toBeVisible();
  await expect(page.getByText('could not be read')).toHaveCount(0);

  await nav(/^Thoughts/);
  const list = page.getByRole('navigation', { name: 'Thoughts' });
  await expect(list.locator('[data-row]')).toHaveCount(2);
  await expect(list.getByText('In two files: Cable results')).toBeVisible();
  await list.getByRole('button', { name: /^Cable tests/ }).click();
  await expect(page.getByRole('textbox', { name: 'Note text' })).toContainText('Written on the train.');
  await expect(page.getByText('1 open', { exact: true })).toBeVisible();
  await shot('twins-thoughts');
  await nav(/^Papers/);
  await expect(page.getByText('In two files: z second name')).toBeVisible();
  await shot('twins-papers');
  // The same task in both files is one task.
  await nav(/^Tasks/);
  await expect(page.getByText('Order cable')).toHaveCount(1);

  await button('Review conflict').click();
  await expect(page.getByRole('heading', { name: 'One note, two names: Cable results and Cable tests' })).toBeVisible();
  const second = page.getByRole('region', { name: 'Cable tests' });
  await expect(second).toContainText('Saved on this computer');
  await expect(second.locator('.diff-line--changed')).toHaveText('Written on the train.');
  await expect(second).not.toContainText('---');
  await page.evaluate(readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8'));
  const faults = await page.evaluate(async () => {
    const { axe } = window as unknown as { axe: typeof import('axe-core') };
    return (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] })).violations.map((v) => v.id);
  });
  expect(faults).toEqual([]);
  await shot('twins-conflict');

  await button('Keep that one: Cable tests').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: /Cable/ })).toHaveCount(0);
  expect(existsSync(local('Thoughts/Cable results.md'))).toBe(false);
  expect(readFileSync(local('Thoughts/Cable tests.md'), 'utf8')).toBe(thought('- [ ] Order cable\n\nWritten on the train.'));
  expect((await desk((d) => d.listHistory('t1'))).map((v) => v.gone)).toContain(false);

  await button('Keep both').click();
  await expect(page.getByText('No conflicts.')).toBeVisible();
  expect((await desk((d) => d.listPapers({}))).map((p) => p.title).sort()).toEqual(['Invented paper', 'Invented paper (copy)']);
});
