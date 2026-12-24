import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

async function launchReal(home: string) {
  const previous = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  try { return await launch(home); }
  finally {
    if (previous === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = previous;
  }
}
const answer = (app: ElectronApplication, folder: string) => app.evaluate(({ dialog }, picked) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
}, folder);
const desk = <T>(page: Page, run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function shots(page: Page, name: string) {
  const dir = process.env['SHOTS'];
  if (!dir) return;
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { document.documentElement.dataset['theme'] = t; }, theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(dir, `${name}-${theme}.png`) });
  }
}
async function start(home: string, folder: string) {
  const running = await launchReal(home);
  const page = await running.app.firstWindow();
  await pick(running.app, page, folder);
  await desk(page, async (d, path) => { await d.createDesk(path); await d.updateSettings({ setupDone: true, syncMode: 'manual' }); }, folder);
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  return { ...running, page };
}
const settings = async (page: Page) => {
  await page.keyboard.press('ControlOrMeta+,');
  await expect(page.getByRole('heading', { level: 2, name: 'Your desk' })).toBeVisible();
};

test('move the desk, open another, and go back', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notebook-desk-'));
  const first = join(home, 'first');
  const { app, page, close } = await start(home, first);
  try {
    await desk(page, d => d.addTask({ text: 'Invented task' }));
    await settings(page);
    await expect(page.getByText(first, { exact: true })).toBeVisible();
    await shots(page, 'your-desk');

    // Inside the desk itself is refused.
    await answer(app, first);
    await button(page, 'Move desk…').click();
    await expect(page.getByRole('alert').filter({ hasText: 'outside the desk' })).toBeVisible();

    // A folder with things in it gets a new folder inside; a repository is said first. All by keyboard.
    const code = join(home, 'code');
    mkdirSync(join(code, '.git'), { recursive: true });
    writeFileSync(join(code, '.git', 'HEAD'), 'ref: refs/heads/main');
    await answer(app, code);
    await button(page, 'Move desk…').press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Move your desk' });
    await expect(dialog.getByText(join(code, 'Notebook'))).toBeVisible();
    await expect(dialog.getByText('git repository')).toBeVisible();
    await shots(page, 'move');
    await dialog.getByRole('button', { name: 'Move here anyway' }).press('Enter');
    await expect(page.getByText(join(code, 'Notebook'), { exact: true })).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(existsSync(first)).toBe(false);
    expect((await desk(page, d => d.listTasks({}))).length).toBe(1);

    // A new desk: the moved one stays as it is.
    await button(page, 'Open another desk…').click();
    await expect(page.getByText('is not touched')).toBeVisible();
    await page.getByRole('radio', { name: 'Start a new desk' }).check();
    await shots(page, 'another');
    await button(page, 'Use this folder').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    expect(await desk(page, d => d.listTasks({}))).toEqual([]);
    expect(await desk(page, d => d.getSettings())).toMatchObject({ folder: join(home, 'Notebook'), syncMode: 'manual' });
    expect(existsSync(join(code, 'Notebook', 'desk.json'))).toBe(true);

    await settings(page);
    await button(page, 'Open another desk…').click();
    await answer(app, join(code, 'Notebook'));
    await button(page, 'Choose the desk folder').click();
    await button(page, 'Use it anyway').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    expect((await desk(page, d => d.listTasks({}))).length).toBe(1);
  } finally { await close(); rmSync(home, { recursive: true, force: true }); }
});

test('storage that holds another desk can be opened here; a desk that is gone can be found', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notebook-desk-'));
  const theirs = join(home, 'theirs'), mine = join(home, 'mine'), storage = join(home, 'storage');
  let { app, page, close } = await start(home, theirs);
  try {
    mkdirSync(storage);
    await pick(app, page, storage);
    expect((await desk(page, (d, path) => d.connectStorage({ kind: 'folder', path }), storage)).ok).toBe(true);
    await pick(app, page, mine);
    await desk(page, async (d, path) => { await d.createDesk(path); await d.addThought({ title: 'Only here', body: 'Invented' }); }, mine);

    await settings(page);
    await answer(app, storage);
    await button(page, 'Choose a synced folder').click();
    await expect(page.getByText('This folder belongs to another desk. Two desks cannot share it.')).toBeVisible();
    await button(page, 'Open that desk here').press('Enter');
    await expect(page.getByText('Only here (Thoughts)')).toBeVisible();
    await page.getByText('Where should the other one go?').scrollIntoViewIfNeeded();
    await shots(page, 'other-desk');
    // The suggested place is free: it is never a folder that holds something.
    await button(page, 'Use this folder').click();
    await expect.poll(() => desk(page, d => d.getSettings())).toMatchObject({ folder: join(home, 'Notebook'), storage: { path: storage } });
    expect(existsSync(join(mine, 'Thoughts', 'Only here.md'))).toBe(true);

    // Moved by hand while the app was closed.
    await close();
    renameSync(join(home, 'Notebook'), join(home, 'renamed'));
    ({ app, close } = await launchReal(home));
    page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'Your desk is not there' })).toBeVisible();
    await shots(page, 'gone');
    await button(page, 'Try again').click();
    await expect(page.getByRole('alert')).toHaveText('It is still not there.');
    await answer(app, join(home, 'renamed'));
    await button(page, 'Find it…').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    expect(await desk(page, d => d.getSettings())).toMatchObject({ folder: join(home, 'renamed'), storage: { path: storage } });
  } finally { await close(); rmSync(home, { recursive: true, force: true }); }
});
