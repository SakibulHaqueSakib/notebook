import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

async function launchReal() {
  const previous = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  try { return await launch(); }
  finally {
    if (previous === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = previous;
  }
}

test('manual sync and ZIP copy preview, then bring in', async () => {
  const root = mkdtempSync(join(tmpdir(), 'notebook-storage-test-'));
  const { app, close } = await launchReal();
  try {
    const page = await app.firstWindow();
    const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> => page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const local = join(root, 'local'), remote = join(root, 'remote'), copy = join(root, 'copy.zip');
    mkdirSync(remote);
    await pick(app, page, local);
    await desk(async (d, path) => { await d.createDesk(path); await d.updateSettings({ setupDone: true }); }, local);
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+,');
    await expect(button('Only when I press Sync')).toBeVisible();
    await button('Only when I press Sync').click();
    await pick(app, page, remote);
    expect((await desk((d, path) => d.connectStorage({ kind: 'folder', path }), remote)).ok).toBe(true);
    await desk(d => d.addTask({ text: 'Invented task' }));
    await expect(page.getByText('1 change waiting')).toBeVisible();
    await button('Sync').click();
    await expect(page.getByText('0 changes waiting')).toBeVisible();
    expect(readFileSync(join(remote, 'Tasks.md'), 'utf8')).toContain('Invented task');
    await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, copy);
    await button('Save a copy').click();
    await expect(page.getByText('Copy saved.')).toBeVisible();
    await desk(d => d.addTask({ text: 'New words' }));
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, copy);
    await button('Bring in a copy').click();
    // An old copy: the newer words here stay.
    await expect(page.getByText('Nothing new in this copy.')).toBeVisible();
    await button('Close').click();
    // Over the file of before, and with something this desk does not have.
    await button('Save a copy').click();
    const files = () => unzipSync(readFileSync(copy));
    await expect.poll(() => Buffer.from(files()['Tasks.md']!).toString()).toContain('New words');
    writeFileSync(copy, zipSync({ ...files(), 'Thoughts/Other.md': Buffer.from('---\nid: other\ndate: 2026-01-01\n---\nInvented\n') }));
    await button('Bring in a copy').click();
    await expect(page.getByText('1 file to bring in.')).toBeVisible();
    await button('Bring in').click();
    await expect(page.getByText('Copy brought in.')).toBeVisible();
    expect((await desk(d => d.listThoughts())).length).toBe(1);
    expect((await desk(d => d.listConflicts())).length).toBe(0);
    for (const width of [1280, 900]) for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 900 });
      await desk(d => d.updateSettings({ theme: 'light' }));
      if (theme === 'dark') await desk(d => d.updateSettings({ theme: 'dark' }));
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      if (process.env['SHOTS']) await page.waitForTimeout(400);
      if (process.env['SHOTS']) await page.screenshot({ path: join(process.env['SHOTS'], `storage-${width}-${theme}.png`) });
    }
  } finally { await close(); rmSync(root, { recursive: true, force: true }); }
});

test('a slow first upload shows progress while you keep working', async () => {
  const root = mkdtempSync(join(tmpdir(), 'notebook-storage-progress-'));
  const { app, close } = await launchReal();
  try {
    const page = await app.firstWindow();
    const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> => page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
    const local = join(root, 'local'), remote = join(root, 'remote');
    mkdirSync(remote);
    await pick(app, page, local);
    await desk(async (d, path) => { await d.createDesk(path); await d.updateSettings({ setupDone: true }); }, local);
    for (let i = 0; i < 8; i++) await desk((d, text) => d.addThought({ title: text, body: text }), 'Invented ' + i);
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await app.evaluate((_electron, path) => {
      const fs = process.getBuiltinModule('node:fs/promises');
      const original = fs.link;
      fs.link = async (source, destination) => {
        if (String(destination).startsWith(path + '/')) await new Promise(resolve => setTimeout(resolve, 2000));
        await original(source, destination);
      };
      process.getBuiltinModule('node:module').syncBuiltinESMExports();
    }, remote);
    await page.keyboard.press('ControlOrMeta+,');
    await pick(app, page, remote);
    // Open the actual storage picker and confirm. Its promise stays in the background after navigation.
    await page.getByRole('button', { name: 'Choose a synced folder' }).click();
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByText('You can keep working while this runs.', { exact: false })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Main menu' }).getByText(/Sending \d+ of 9/)).toBeVisible();
    await app.evaluate((_electron, local) => {
      const fs = process.getBuiltinModule('node:fs/promises');
      const original = fs.open;
      fs.open = async (file, ...args) => {
        if (String(file).startsWith(local + '/Thoughts/')) await new Promise(resolve => setTimeout(resolve, 300));
        return original(file, ...args);
      };
      process.getBuiltinModule('node:module').syncBuiltinESMExports();
    }, local);
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Thoughts', exact: true }).click();
    await expect(page.getByRole('main').getByText('Loading…')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Thoughts' }).getByText('Invented 1', { exact: true })).toBeVisible();
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Today', exact: true }).click();
    const result = await desk(d => d.addTask({ text: 'Typed during first upload' }));
    expect(result.ok).toBe(true);
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Tasks/ }).click();
    await expect(page.getByText('Typed during first upload')).toBeVisible();
    await expect.poll(async () => (await desk(d => d.getSettings())).storage?.path).toBe(remote);
  } finally { await close(); rmSync(root, { recursive: true, force: true }); }
});
