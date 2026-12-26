/** A sync conflict made into one note: in the window, and on a phone 360 px wide (?phone). And what sync says of the phone. */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createServer } from 'vite';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

const shots = process.env['SHOTS'];
// One invented work note: three tasks on the computer, five others on the phone.
const computer = `---
id: merge-work
status: next
---
## To do
- [ ] order the filters
- [ ] book the small room
- [ ] mail Sam about the pump
`;
const phone = `---
id: merge-work
status: now
started: 2030-02-01
---
## To do
- [ ] weigh the samples
- [ ] label the jars
- [ ] read the manual
- [ ] ask Kim for the key
- [ ] charge the logger
`;

async function picture(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // The colours change over a moment.
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

test('merge in the window, with one line left out', async () => {
  const root = mkdtempSync(join(tmpdir(), 'notebook-merge-'));
  const previous = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  const { app, close } = await launch();
  try {
    const page = await app.firstWindow();
    const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> => page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
    const folder = join(root, 'desk');
    await pick(app, page, folder);
    await desk(async (d, path) => { await d.createDesk(path); await d.updateSettings({ setupDone: true }); }, folder);
    const work = join(folder, 'Work/Pump test.md');
    mkdirSync(join(folder, 'Work'), { recursive: true });
    writeFileSync(work, computer);
    writeFileSync(join(folder, 'Work/Pump test (conflict Phone 2030-02-02 0914 abcdef).md'), phone);
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await page.setViewportSize({ width: 1000, height: 820 });
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('button', { name: 'Review', exact: true }).click();
    const merge = page.getByRole('button', { name: 'Merge…' });
    await expect(merge).toBeVisible();
    await picture(page, 'conflict-light-1000');

    // By keyboard: there, back again to the same button, and there again.
    await merge.press('Enter');
    await expect(page.getByRole('heading', { name: 'Merge: Pump test (Work)' })).toBeFocused();
    await page.getByRole('button', { name: 'Back', exact: true }).press('Enter');
    await expect(merge).toBeFocused();
    await merge.press('Enter');
    await expect(page.getByRole('group', { name: 'Status' }).getByRole('radio', { name: 'Synced Next' })).toBeChecked();
    await expect(page.getByRole('group', { name: 'Started' }).getByRole('radio', { name: /^Phone 1 Feb/ })).toBeChecked();
    await page.getByRole('checkbox', { name: 'Phone Task · read the manual' }).press('Space');
    for (const theme of ['light', 'dark'] as const) {
      await desk((d, t) => d.updateSettings({ theme: t as 'light' | 'dark' }), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await picture(page, `merge-${theme}-1000`);
    }
    await page.getByRole('button', { name: 'Save merged note' }).click();
    await expect(page.getByText('No conflicts.')).toBeVisible();
    expect(readFileSync(work, 'utf8')).toBe(computer.replace('status: next\n', 'status: next\nstarted: "2030-02-01"\n')
      + phone.slice(phone.indexOf('- [ ] weigh')).replace('- [ ] read the manual\n', ''));
    expect(readdirSync(join(folder, 'Work'))).toEqual(['Pump test.md']);
  } finally {
    if (previous === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = previous;
    await close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('merge on a phone 360 px wide, without sideways scrolling', async () => {
  const vite = await createServer({
    configFile: resolve(__dirname, '../../vite.web.config.mts'),
    server: { host: '127.0.0.1', port: 0, strictPort: false },
    logLevel: 'silent',
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/?phone`;
  const { app, close } = await launch();
  try {
    await app.firstWindow();
    for (const theme of ['light', 'dark'] as const) {
      const opened = app.waitForEvent('window');
      await app.evaluate(({ BrowserWindow }, { url, partition }) => {
        const window = new BrowserWindow({ width: 360, height: 730, useContentSize: true, webPreferences: { contextIsolation: true, sandbox: true, partition } });
        void window.loadURL(url);
      }, { url, partition: 'merge-' + theme });
      const page = await opened;
      await page.setViewportSize({ width: 360, height: 730 });
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('button', { name: /^Settings/ }).click();
      await page.getByRole('button', { name: 'Review', exact: true }).click();
      const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      await page.getByRole('button', { name: 'Merge…' }).click();
      await page.getByRole('checkbox', { name: 'Laptop Written on the laptop, on the train.' }).click();
      const line = await page.locator('label.merge-only').first().boundingBox();
      expect(line!.height).toBeGreaterThanOrEqual(48);
      await fits();
      await picture(page, `merge-${theme}-360`);
      await page.getByRole('button', { name: 'Back', exact: true }).scrollIntoViewIfNeeded();
      await picture(page, `merge-${theme}-360-end`);
      await page.getByRole('button', { name: 'Save merged note' }).click();
      await expect(page.getByText('No conflicts.')).toBeVisible();
      await page.close();
    }
  } finally {
    await close();
    await vite.close();
  }
});

test('the line about a phone file that cannot be read', async () => {
  const root = mkdtempSync(join(tmpdir(), 'notebook-unread-'));
  const previous = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  const { app, close } = await launch(root);
  try {
    const page = await app.firstWindow();
    const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> => page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
    const local = join(root, 'desk'), storage = join(root, 'cloud', 'Lab');
    mkdirSync(storage, { recursive: true });
    await pick(app, page, local);
    await desk(async (d, path) => { await d.createDesk(path); await d.updateSettings({ setupDone: true, syncMode: 'manual' }); }, local);
    await pick(app, page, storage);
    await desk(async (d, path) => { await d.connectStorage({ kind: 'folder', path }); await d.setUpPhone(); }, storage);
    writeFileSync(join(root, 'cloud', 'Lab phone', 'Notebook 3 from phone.zip'), 'cut off');
    await desk(d => d.syncNow());
    // As if that was eleven minutes ago.
    const { id } = JSON.parse(readFileSync(join(local, 'desk.json'), 'utf8')) as { id: string };
    const file = join(root, 'deskState', 'desks', id, 'box', 'computer.json');
    const state = JSON.parse(readFileSync(file, 'utf8')) as { odd: { phone: { since: number } } };
    state.odd.phone.since -= 11 * 60_000;
    writeFileSync(file, JSON.stringify(state));
    await desk(d => d.syncNow());
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+,');
    const lines = page.getByText('The phone’s file cannot be read.');
    // In the sidebar, and with the phone's settings.
    await expect(lines).toHaveCount(2);
    // 900 px is as narrow as the computer's window goes.
    for (const width of [1000, 900]) {
      await page.setViewportSize({ width, height: 820 });
      await lines.first().scrollIntoViewIfNeeded();
      await expect(lines.first()).toBeInViewport();
      await picture(page, `unread-${width}`);
    }
  } finally {
    if (previous === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = previous;
    await close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the phone says how many changes wait for a computer', async () => {
  const vite = await createServer({
    configFile: resolve(__dirname, '../../vite.web.config.mts'),
    server: { host: '127.0.0.1', port: 0, strictPort: false },
    logLevel: 'silent',
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/?phone`;
  const { app, close } = await launch();
  try {
    await app.firstWindow();
    const opened = app.waitForEvent('window');
    await app.evaluate(({ BrowserWindow }, url) => {
      const window = new BrowserWindow({ width: 360, height: 730, useContentSize: true, webPreferences: { contextIsolation: true, sandbox: true, partition: 'waiting' } });
      void window.loadURL(url);
    }, url);
    const page = await opened;
    await page.setViewportSize({ width: 360, height: 730 });
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    // The three files, as Android's file window would give them.
    await page.evaluate(() => {
      const sizes = { notes: 1048576, pictures: 1048576, phone: 512 };
      Object.assign(window, { phoneSync: { selected: async () => ({ sizes }), waiting: () => false, choose: async () => ({ sizes }), progress: () => () => undefined, cancel: () => undefined } });
    });
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: /^Settings/ }).click();
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const line = page.getByText(/^3 changes wait for a computer since /);
    for (const width of [360, 1000]) {
      await page.setViewportSize({ width, height: 730 });
      await line.scrollIntoViewIfNeeded();
      await expect(line).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      await picture(page, `waiting-${width}`);
    }
  } finally {
    await close();
    await vite.close();
  }
});
