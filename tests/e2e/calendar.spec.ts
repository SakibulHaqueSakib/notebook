/**
 * Calendar screen, repeating meetings, adding from other screens, keyboard navigation,
 * and responsive desktop (1000 px, 1600 px) and phone (?phone at 360 px) layouts.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

process.env['NOTEBOOK_FAKE'] ??= '1';
const shotsDir = process.env['SHOTS'] ?? '';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let folder: string;

const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);

function isoOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

test.beforeEach(async () => {
  ({ app, close } = await launch());
  page = await app.firstWindow();
  folder = mkdtempSync(join(tmpdir(), 'notebook-cal-'));
  await pick(app, page, join(folder, 'desk'));
  await desk(async (d, path) => {
    await d.createDesk(path);
    await d.updateSettings({ setupDone: true });
  }, join(folder, 'desk'));
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
});

test.afterEach(async () => {
  await close();
  rmSync(folder, { recursive: true, force: true });
});

test('repeating meeting: create, write third date notes, leave one out, stop repeating', async () => {
  const start = isoOffset(1);
  // Open Calendar with Ctrl+0 and create a repeating meeting.
  await page.keyboard.press('ControlOrMeta+0');
  await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();

  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add to calendar' });
  await dialog.getByRole('button', { name: 'Meeting' }).click();
  await dialog.getByLabel('Title').fill('Soil rig sync');
  await dialog.locator('input[type=date]').first().fill(start);
  await dialog.getByLabel('Whole day').uncheck();
  await dialog.getByLabel('From').fill('09:30');
  await dialog.getByLabel('To').fill('10:15');
  await dialog.getByLabel('Place').fill('Lab 2B');
  await dialog.getByLabel('With (commas between names)').fill('Sam, Priya');
  await dialog.getByLabel('Repeat', { exact: true }).selectOption('FREQ=WEEKLY');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  // Go to Meetings, open the series, inspect upcoming dates.
  await page.keyboard.press('ControlOrMeta+6');
  await expect(page.getByRole('heading', { level: 1, name: 'Meetings' })).toBeVisible();
  await page.getByRole('button', { name: /^Soil rig sync/ }).click();

  const upcoming = page.getByRole('region', { name: 'Upcoming dates' });
  await expect(upcoming).toBeVisible();

  // First line shows the next date (+7): leave it out.
  await upcoming.locator('.series-next-row').getByRole('button', { name: 'Leave out' }).click();
  // The third date (+14) is now the next date: write notes for it.
  await upcoming.locator('.series-next-row').getByRole('button', { name: 'Write notes' }).click();
  await expect(page.getByText(/Part of/)).toBeVisible();
  await expect(page.locator('.series-banner').getByRole('button', { name: 'Soil rig sync' })).toBeVisible();

  // Return to the series note via the "Part of" link, open More dates, verify Left out and stop repeating.
  await page.locator('.series-banner').getByRole('button', { name: 'Soil rig sync' }).click();
  await expect(upcoming).toBeVisible();
  await upcoming.getByText('More dates').click();
  await expect(upcoming).toContainText('Left out:');
  await upcoming.getByRole('button', { name: 'Stop repeating' }).click();
  await expect(upcoming.getByText('No more dates scheduled.')).toBeVisible();

  // Written notes for the third date still exist on the desk.
  const allMeetings = await desk((d) => d.listMeetings());
  const written = allMeetings.filter((m) => m.title === 'Soil rig sync');
  expect(written).toHaveLength(2);
});

test('add a task to the calendar from its menu and see it on the calendar', async () => {
  await desk((d, due) => d.addTask({ text: 'Calibrate sensor array', due }), isoOffset(2));
  await page.keyboard.press('ControlOrMeta+2');
  await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();

  const taskRow = page.getByRole('listitem').filter({ hasText: 'Calibrate sensor array' });
  await taskRow.getByRole('button', { name: /Actions for Calibrate sensor array/ }).click();
  await page.getByRole('menuitem', { name: 'Add to calendar…' }).click();

  const dialog = page.getByRole('dialog', { name: 'Add to calendar' });
  await expect(dialog.getByLabel('Title')).toHaveValue('Calibrate sensor array');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  // Verify the plain entry appears on the Calendar in List view.
  await page.keyboard.press('ControlOrMeta+0');
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page.locator('.cal-list-row', { hasText: 'Calibrate sensor array' }).first()).toBeVisible();
});

test('month, week, list views and keyboard-only navigation', async () => {
  await page.keyboard.press('ControlOrMeta+0');
  await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();

  // Month view (default on desktop): meetings come before tasks in today's cell.
  const todayCell = page.locator(`[data-cal-day="${isoOffset(0)}"]`);
  await expect(todayCell).toBeVisible();
  await expect(todayCell.locator('.cal-chip').first()).toContainText('Supervision with Dr. Rowan');
  await todayCell.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator(`[data-cal-day="${isoOffset(1)}"]`)).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Add to calendar' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Switch to Week view: check whole-day strip, overlapping events, and now line.
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  await expect(page.locator('.cal-week-wrap')).toBeVisible();
  await expect(page.locator('.cal-now-line')).toBeVisible();
  await expect(page.locator('.cal-week-event', { hasText: 'Lab check-in' })).toBeVisible();
  await expect(page.locator('.cal-week-event', { hasText: 'Probe maintenance' })).toBeVisible();

  // Switch to List view: check entries appear and popover opens + closes with Escape.
  await page.getByRole('button', { name: 'List', exact: true }).click();
  const row = page.locator('.cal-list-row', { hasText: 'Lab check-in' }).first();
  await expect(row).toBeVisible();
  await row.click();
  const pop = page.locator('.cal-popover');
  await expect(pop).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
});

test('desktop 1000 px / 1600 px and phone (?phone at 360 px) fit without sideways scrolling', async () => {
  test.setTimeout(120_000);
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });

  // Desktop widths: 1000 px (and 1600 px when taking pictures)
  const desktopWidths = shotsDir ? [1000, 1600] : [1000];
  const themes: ('light' | 'dark')[] = shotsDir ? ['light', 'dark'] : ['light'];

  for (const theme of themes) {
    await desk((d, t) => d.updateSettings({ theme: t as 'light' | 'dark' }), theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of desktopWidths) {
      await page.setViewportSize({ width, height: 820 });
      await page.keyboard.press('ControlOrMeta+0');
      await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();
      for (const view of ['Month', 'Week', 'List'] as const) {
        await page.getByRole('button', { name: view, exact: true }).click();
        await page.waitForTimeout(100);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `desktop ${width}px ${theme} ${view} overflow`).toBeLessThanOrEqual(1);
        if (shotsDir) {
          await page.screenshot({ path: join(shotsDir, `cal-${view.toLowerCase()}-${theme}-${width}.png`) });
        }
      }
      if (shotsDir && width === 1000) {
        // Also capture Today (with On your calendar), Meetings (with repeating series), and Settings -> Calendars.
        await page.keyboard.press('ControlOrMeta+1');
        await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
        await page.waitForTimeout(100);
        await page.screenshot({ path: join(shotsDir, `today-${theme}-${width}.png`) });

        await page.keyboard.press('ControlOrMeta+6');
        await expect(page.getByRole('heading', { level: 1, name: 'Meetings' })).toBeVisible();
        await page.getByRole('button', { name: /^Supervision with Dr\. Rowan/ }).click();
        await page.waitForTimeout(100);
        await page.screenshot({ path: join(shotsDir, `meetings-series-${theme}-${width}.png`) });

        await page.keyboard.press('ControlOrMeta+,');
        await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
        await page.getByRole('region', { name: 'Calendars' }).scrollIntoViewIfNeeded();
        await page.waitForTimeout(100);
        await page.screenshot({ path: join(shotsDir, `settings-calendars-${theme}-${width}.png`) });
      }
    }
  }

  // Phone mode: real ?phone at 360 x 730 via Vite dev server
  let vite: ViteDevServer | null = null;
  try {
    vite = await createServer({
      configFile: resolve(__dirname, '../../vite.web.config.mts'),
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      logLevel: 'silent',
    });
    await vite.listen();
    const addr = vite.httpServer?.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const phoneUrl = `http://127.0.0.1:${port}/?phone`;

    for (const theme of themes) {
      const winReady = app.waitForEvent('window');
      await app.evaluate(({ BrowserWindow }, { url }) => {
        const win = new BrowserWindow({
          width: 360,
          height: 730,
          useContentSize: true,
          show: true,
          webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, partition: 'cal-phone-' + Date.now() },
        });
        void win.loadURL(url);
      }, { url: phoneUrl });
      const phone = await winReady;
      await phone.setViewportSize({ width: 360, height: 730 });
      await phone.emulateMedia({ colorScheme: theme });
      await expect(phone.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
      await expect(phone.locator('html')).toHaveClass(/phone/);

      await phone.getByRole('button', { name: 'More', exact: true }).click();
      await phone.getByRole('button', { name: /^Calendar/ }).click();
      await expect(phone.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();

      // List is first on phone.
      await expect(phone.getByRole('button', { name: 'List', exact: true })).toHaveAttribute('aria-pressed', 'true');

      for (const view of ['List', 'Month', 'Week'] as const) {
        await phone.getByRole('button', { name: view, exact: true }).click();
        await phone.waitForTimeout(120);
        const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `phone 360px ${theme} ${view} overflow`).toBeLessThanOrEqual(1);
        if (shotsDir) {
          await phone.screenshot({ path: join(shotsDir, `cal-${view.toLowerCase()}-${theme}-360.png`) });
        }
      }
      await phone.close();
    }
  } finally {
    await vite?.close();
  }
});

test('real desk: repeating meeting and written occurrence survive an app restart', async () => {
  const prevFake = process.env['NOTEBOOK_FAKE'];
  const realHome = mkdtempSync(join(tmpdir(), 'notebook-cal-real-'));
  const monthPrefix = isoOffset(0).slice(0, 7);
  const firstDate = `${monthPrefix}-03`;
  const secondDate = `${monthPrefix}-10`;

  // Close the fake-desk window opened by beforeEach; we launch our own real-desk instance.
  await close();
  let realClose: (() => Promise<void>) | null = null;
  try {
    process.env['NOTEBOOK_FAKE'] = '0';
    let launched = await launch(realHome);
    realClose = launched.close;
    let win = await launched.app.firstWindow();
    await win.setViewportSize({ width: 1200, height: 820 });
    await pick(launched.app, win, join(realHome, 'desk'));
    await win.evaluate(
      async (path) => {
        const d = (window as unknown as { desk: Desk }).desk;
        await d.createDesk(path);
        await d.updateSettings({ setupDone: true });
      },
      join(realHome, 'desk'),
    );
    await expect(win.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();

    // Create a weekly repeating meeting starting on the 3rd of this month.
    await win.keyboard.press('ControlOrMeta+0');
    await expect(win.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();
    await win.getByRole('button', { name: 'New', exact: true }).click();
    const dialog = win.getByRole('dialog', { name: 'Add to calendar' });
    await dialog.getByRole('button', { name: 'Meeting' }).click();
    await dialog.getByLabel('Title').fill('Field check-in');
    await dialog.locator('input[type=date]').first().fill(firstDate);
    await dialog.getByLabel('Whole day').uncheck();
    await dialog.getByLabel('From').fill('10:00');
    await dialog.getByLabel('To').fill('11:00');
    await dialog.getByLabel('Place').fill('Field shed');
    await dialog.getByLabel('Repeat', { exact: true }).selectOption('FREQ=WEEKLY');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();

    // Both dates appear in the Month view.
    const cell1 = win.locator(`[data-cal-day="${firstDate}"]`);
    const cell2 = win.locator(`[data-cal-day="${secondDate}"]`);
    await expect(cell1.locator('.cal-chip', { hasText: 'Field check-in' })).toBeVisible();
    await expect(cell2.locator('.cal-chip', { hasText: 'Field check-in' })).toBeVisible();

    // Click the second date and write notes for it.
    await cell2.locator('.cal-chip', { hasText: 'Field check-in' }).click();
    await win.locator('.cal-popover').getByRole('button', { name: 'Write notes' }).click();
    await expect(win.getByRole('heading', { level: 1, name: 'Meetings' })).toBeVisible();
    await expect(win.getByText(/Part of/)).toBeVisible();
    const editor = win.getByRole('textbox', { name: 'Note text' });
    await editor.click();
    await win.keyboard.press('ControlOrMeta+End');
    await win.keyboard.type('Checked all six gauges.');
    await expect.poll(async () =>
      win.evaluate(async () => {
        const list = await (window as unknown as { desk: Desk }).desk.listMeetings();
        return list.find((m) => m.series)?.body ?? '';
      }),
    ).toContain('Checked all six gauges.');

    // Return to Calendar: both dates still show in the month.
    await win.keyboard.press('ControlOrMeta+0');
    await expect(cell1.locator('.cal-chip', { hasText: 'Field check-in' })).toBeVisible();
    await expect(cell2.locator('.cal-chip', { hasText: 'Field check-in' })).toBeVisible();

    // Restart the app with the same HOME/desk and verify both dates and the note survive.
    await launched.app.close();
    realClose = null;
    launched = await launch(realHome);
    realClose = launched.close;
    win = await launched.app.firstWindow();
    await win.setViewportSize({ width: 1200, height: 820 });
    await expect(win.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await win.keyboard.press('ControlOrMeta+0');
    await expect(win.locator(`[data-cal-day="${firstDate}"] .cal-chip`, { hasText: 'Field check-in' })).toBeVisible();
    const persistedSecond = win.locator(`[data-cal-day="${secondDate}"] .cal-chip`, { hasText: 'Field check-in' });
    await expect(persistedSecond).toBeVisible();

    // Open the written note from the calendar popover and confirm its words stayed on disk.
    await persistedSecond.click();
    await win.locator('.cal-popover').getByRole('button', { name: 'Open note' }).click();
    await expect(win.getByRole('textbox', { name: 'Note text' })).toContainText('Checked all six gauges.');
  } finally {
    if (realClose) await realClose();
    rmSync(realHome, { recursive: true, force: true });
    if (prevFake === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = prevFake;
    // Prevent afterEach from failing when closing the already-closed initial app.
    close = async () => {};
  }
});
