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
  // Wide enough for two events side by side: a smaller window puts one behind +1.
  await page.setViewportSize({ width: 1280, height: 820 });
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
      // At 360 px, creating a task from the calendar window and opening a task popover fit without sideways scrolling.
      await phone.getByRole('button', { name: 'New', exact: true }).click();
      const phoneDlg = phone.getByRole('dialog', { name: 'Add to calendar' });
      await expect(phoneDlg).toBeVisible();
      await phoneDlg.getByRole('button', { name: 'Task', exact: true }).click();
      await expect(phoneDlg.getByLabel('Add to')).toBeVisible();
      const dlgOverflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(dlgOverflow, `phone 360px ${theme} task dialog overflow`).toBeLessThanOrEqual(1);
      await phoneDlg.getByLabel('Title').fill('Phone calendar task');
      await phoneDlg.getByRole('button', { name: 'Save' }).click();
      await expect(phoneDlg).toBeHidden();
      await phone.getByRole('button', { name: 'List', exact: true }).click();
      const phoneTaskRow = phone.locator('.cal-list-row', { hasText: 'Phone calendar task' }).first();
      await expect(phoneTaskRow).toBeVisible();
      await phoneTaskRow.click();
      const phonePop = phone.locator('.cal-popover');
      await expect(phonePop.getByLabel('Done')).toBeVisible();
      const popOverflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(popOverflow, `phone 360px ${theme} task popover overflow`).toBeLessThanOrEqual(1);
      await phone.keyboard.press('Escape');

      // Point 7 & 15 on phone: Month grid has rows, single tabIndex=0, and Next moves the agenda day.
      await phone.getByRole('button', { name: 'Month', exact: true }).click();
      await expect(phone.locator('.cal-phone-grid [role="row"]').first()).toBeVisible();
      await expect(phone.locator('.cal-phone-grid [tabindex="0"]')).toHaveCount(1);
      await phone.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(phone.locator('.cal-phone-agenda .cal-day-heading')).not.toContainText('Today');
      await expect(phone.locator('.cal-phone-agenda .cal-day-heading')).toContainText(/\b1\s+[A-Z][a-z]{2}/);

      // Point 17 on phone: Settings calendar colour buttons are 48 x 48 px touch targets.
      await phone.getByRole('button', { name: 'More', exact: true }).click();
      await phone.getByRole('button', { name: /^Settings/ }).click();
      await expect(phone.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      const calSection = phone.getByRole('region', { name: 'Calendars' });
      await calSection.scrollIntoViewIfNeeded();
      const colorBtns = calSection.locator('.cal-color-btn');
      await expect(colorBtns.first()).toBeVisible();
      const btnBoxes = await colorBtns.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { w: r.width, h: r.height };
        }),
      );
      for (const b of btnBoxes) {
        expect(b.w, 'phone colour button width').toBeGreaterThanOrEqual(48);
        expect(b.h, 'phone colour button height').toBeGreaterThanOrEqual(48);
      }
      const settingsOverflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(settingsOverflow, `phone 360px ${theme} settings overflow`).toBeLessThanOrEqual(1);
      if (shotsDir) {
        await phone.screenshot({ path: join(shotsDir, `settings-calendars-${theme}-360.png`) });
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

test('real desk: edits, conflicts, delete version check, occurrence delete, repeat rules, Google export, and focus', async () => {
  test.setTimeout(90_000);
  const prevFake = process.env['NOTEBOOK_FAKE'];
  const realHome = mkdtempSync(join(tmpdir(), 'notebook-cal-fixes-'));
  const monthPrefix = isoOffset(0).slice(0, 7);
  const day1 = `${monthPrefix}-04`;
  const day2 = `${monthPrefix}-11`;
  const day3 = `${monthPrefix}-18`;

  await close();
  let realClose: (() => Promise<void>) | null = null;
  try {
    process.env['NOTEBOOK_FAKE'] = '0';
    const launched = await launch(realHome);
    realClose = launched.close;
    const win = await launched.app.firstWindow();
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

    await launched.app.evaluate(({ shell }) => {
      Object.assign(globalThis, { calOpenedUrls: [] as string[] });
      shell.openExternal = async (url) => {
        (globalThis as unknown as { calOpenedUrls: string[] }).calOpenedUrls.push(url);
      };
    });
    const readOpenedUrls = async () =>
      launched.app.evaluate(() => {
        const g = globalThis as unknown as { calOpenedUrls: string[] };
        const copy = [...g.calOpenedUrls];
        g.calOpenedUrls.length = 0;
        return copy;
      });

    // 1 & 8 & 10: Plain weekly Entry with COUNT=4. Change series from date 2 keeps date 1 and COUNT=4.
    const plainEntry = await win.evaluate(async (d) => {
      const r = await (window as unknown as { desk: Desk }).desk.addMeeting({
        title: 'Bench calibration',
        date: d,
        time: '15:00',
        repeat: 'FREQ=WEEKLY;COUNT=4',
        event: true,
      });
      return r.ok ? r.value : null;
    }, day1);
    expect(plainEntry).toBeTruthy();

    await win.keyboard.press('ControlOrMeta+0');
    await expect(win.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();

    // Click date 2 of the plain entry: NO Write notes; has Change this date & Leave out.
    const plainDay2Chip = win.locator(`[data-cal-day="${day2}"] .cal-chip`, { hasText: 'Bench calibration' });
    await expect(plainDay2Chip).toBeVisible();
    await plainDay2Chip.click();
    const pop = win.locator('.cal-popover');
    await expect(pop.getByRole('button', { name: 'Write notes' })).toHaveCount(0);
    await expect(pop.getByRole('button', { name: 'Change this date' })).toBeVisible();
    await expect(pop.getByRole('button', { name: 'Leave out', exact: true })).toBeVisible();

    // 12: Add to Google from date 2 exports the series from its FIRST date (day1).
    await pop.getByRole('button', { name: 'Add to Google' }).click();
    await expect.poll(readOpenedUrls).toEqual([expect.stringContaining(`dates=${day1.replace(/-/g, '')}T150000`)]);

    // 1 & 10: Change series from date 2 -> edit only Place; first date stays day1 and COUNT=4 stays.
    await pop.getByRole('button', { name: 'Change series' }).click();
    const editDlg = win.getByRole('dialog', { name: 'Edit calendar entry' });
    await expect(editDlg.getByLabel('Repeat ends')).toHaveValue('count');
    await expect(editDlg.getByLabel('Repeat ends')).toContainText('After 4 times');
    await editDlg.getByLabel('Place').fill('Lab Annex');
    await editDlg.getByRole('button', { name: 'Save' }).click();
    await expect(editDlg).toBeHidden();

    const updatedPlain = await win.evaluate((id) => (window as unknown as { desk: Desk }).desk.getMeeting(id), plainEntry!.id);
    expect(updatedPlain).toMatchObject({ date: day1, place: 'Lab Annex', time: '15:00', repeat: 'FREQ=WEEKLY;COUNT=4' });
    expect(updatedPlain?.end).toBeUndefined();

    // 8: Change this date on date 2 makes its occurrence note and opens the edit window for it.
    await plainDay2Chip.click();
    await pop.getByRole('button', { name: 'Change this date' }).click();
    await expect(editDlg).toBeVisible();
    await editDlg.getByLabel('Place').fill('Temp room');
    await editDlg.getByRole('button', { name: 'Save' }).click();
    await expect(editDlg).toBeHidden();

    // 12: Now that the series has a written date of its own, Add to Google is replaced by Save as calendar file hint.
    await win.locator(`[data-cal-day="${day3}"] .cal-chip`, { hasText: 'Bench calibration' }).click();
    await expect(pop.getByRole('button', { name: 'Add to Google' })).toHaveCount(0);
    await expect(pop.getByRole('button', { name: 'Save as calendar file…' })).toBeVisible();
    await expect(pop).toContainText('left-out or changed dates');
    await win.keyboard.press('Escape');

    // 2, 4, 5: Meeting with 15:00, no end, and comma inside name. Place-only edit leaves end & with untouched.
    const tricky = await win.evaluate(async (d) => {
      const r = await (window as unknown as { desk: Desk }).desk.addMeeting({
        title: 'Orbit',
        date: d,
        time: '15:00',
        place: 'Origin',
        with: ['Reed, Kai', 'Mira'],
      });
      return r.ok ? r.value : null;
    }, day1);
    expect(tricky).toBeTruthy();

    const orbitChip = win.locator(`[data-cal-day="${day1}"] .cal-chip`, { hasText: 'Orbit' });
    await orbitChip.click();
    await pop.getByRole('button', { name: 'Change' }).click();
    await expect(editDlg).toBeVisible();

    // 5: Clearing From with Whole day off says "Choose a start time."
    await editDlg.getByLabel('From').fill('');
    await editDlg.getByRole('button', { name: 'Save' }).click();
    await expect(editDlg.getByRole('alert')).toContainText('Choose a start time.');

    // Restore 15:00, edit Place and Title, then rename concurrently on desk to trigger conflict recovery (4).
    await editDlg.getByLabel('From').fill('15:00');
    await editDlg.getByLabel('Place').fill('New hall');
    await editDlg.getByLabel('Title').fill('Orbit mine');
    await win.evaluate(async (id) => {
      const d = (window as unknown as { desk: Desk }).desk;
      const cur = await d.getMeeting(id);
      if (cur) await d.updateMeeting(id, { title: 'Orbit other', version: cur.version });
    }, tricky!.id);
    await editDlg.getByRole('button', { name: 'Save' }).click();
    await expect(editDlg.getByRole('alert')).toContainText('This was changed on another device. Your changes are still here. Save again to keep them.');
    await expect(editDlg.getByLabel('Title')).toHaveValue('Orbit mine');
    await expect(editDlg.getByLabel('Place')).toHaveValue('New hall');
    // Save again succeeds and keeps untouched `with` intact (no comma split) and no fabricated end!
    await editDlg.getByRole('button', { name: 'Save' }).click();
    await expect(editDlg).toBeHidden();
    const afterConflict = await win.evaluate((id) => (window as unknown as { desk: Desk }).desk.getMeeting(id), tricky!.id);
    expect(afterConflict).toMatchObject({ title: 'Orbit mine', place: 'New hall', time: '15:00', with: ['Reed, Kai', 'Mira'] });
    expect(afterConflict?.end).toBeUndefined();

    // 4: Closing with unsaved changes keeps them and offers Open again; 10: On a date without date or before start refuses save.
    await win.getByRole('button', { name: 'New', exact: true }).click();
    const newDlg = win.getByRole('dialog', { name: 'Add to calendar' });
    await newDlg.getByLabel('Title').fill('Draft entry');
    await newDlg.locator('input[type=date]').first().fill(day2);
    await newDlg.getByLabel('Repeat', { exact: true }).selectOption('FREQ=DAILY');
    await newDlg.getByLabel('Repeat ends').selectOption('until');
    await newDlg.getByRole('button', { name: 'Save' }).click();
    await expect(newDlg.getByRole('alert')).toContainText('Choose an end date.');
    await newDlg.locator('input[type=date]').nth(1).fill(day1);
    await newDlg.getByRole('button', { name: 'Save' }).click();
    await expect(newDlg.getByRole('alert')).toContainText('The end is before the first date.');
    // Press Escape with unsaved edits -> Not saved toast with Open again restores them!
    await win.keyboard.press('Escape');
    await expect(newDlg).toBeHidden();
    const openAgain = win.getByRole('button', { name: 'Open again' });
    await expect(openAgain).toBeVisible();
    await openAgain.click();
    await expect(newDlg.getByLabel('Title')).toHaveValue('Draft entry');
    await win.keyboard.press('Escape');

    // 3 & 16: Delete checks shown version; Keep it and Escape bring popover back; Change + Escape returns focus to chip.
    const orbitMineChip = win.locator(`[data-cal-day="${day1}"] .cal-chip`, { hasText: 'Orbit mine' });
    await orbitMineChip.focus();
    await win.keyboard.press('Enter');
    await expect(pop).toBeVisible();
    await pop.getByRole('button', { name: 'Change' }).click();
    await expect(editDlg).toBeVisible();
    await win.keyboard.press('Escape');
    await expect(editDlg).toBeHidden();
    await expect(orbitMineChip).toBeFocused();

    await orbitMineChip.click();
    await pop.getByRole('button', { name: 'Delete' }).click();
    const delDlg = win.getByRole('dialog', { name: 'Delete entry' });
    await expect(delDlg).toBeVisible();
    // Keep it brings popover back!
    await delDlg.getByRole('button', { name: 'Keep it' }).click();
    await expect(pop).toBeVisible();
    // Open Delete again, mutate title on desk concurrently -> Delete refuses and shows updated title in popover!
    await pop.getByRole('button', { name: 'Delete' }).click();
    await expect(delDlg).toBeVisible();
    await win.evaluate(async (id) => {
      const d = (window as unknown as { desk: Desk }).desk;
      const cur = await d.getMeeting(id);
      if (cur) await d.updateMeeting(id, { title: 'Orbit renamed', version: cur.version });
    }, tricky!.id);
    await delDlg.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(pop).toBeVisible();
    await expect(pop).toContainText('Orbit renamed');
    await expect(pop).toContainText('changed in the meantime');
    await win.keyboard.press('Escape');

    // 9: Delete on a written occurrence of a series removes the note AND leaves out its date so it does not return.
    const series = await win.evaluate(async (d) => {
      const r = await (window as unknown as { desk: Desk }).desk.addMeeting({
        title: 'Weekly standup',
        date: d,
        time: '10:00',
        repeat: 'FREQ=WEEKLY',
      });
      return r.ok ? r.value : null;
    }, day1);
    const occ = await win.evaluate(async ([id, d]) => {
      const r = await (window as unknown as { desk: Desk }).desk.writeOccurrence(id!, d!);
      return r.ok ? r.value : null;
    }, [series!.id, day2]);
    expect(occ).toBeTruthy();

    const occChip = win.locator(`[data-cal-day="${day2}"] .cal-chip`, { hasText: 'Weekly standup' });
    await expect(occChip).toBeVisible();
    await occChip.click();
    await pop.getByRole('button', { name: 'Delete' }).click();
    await expect(delDlg).toContainText('Only this date goes. The series stays.');
    await delDlg.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(occChip).toHaveCount(0);
    // Focus falls back to the day cell (not BODY), and date 1 of the series stays.
    await expect(win.locator(`[data-cal-day="${day2}"]`)).toBeFocused();
    await expect(win.locator(`[data-cal-day="${day1}"] .cal-chip`, { hasText: 'Weekly standup' })).toBeVisible();

    // 6: Changing parts of Meetings Start time with pauses does NOT save until Enter or blur.
    await win.keyboard.press('ControlOrMeta+6');
    await expect(win.getByRole('heading', { level: 1, name: 'Meetings' })).toBeVisible();
    await win.getByRole('button', { name: /^Orbit renamed/ }).click();
    const startInput = win.getByLabel('Start time');
    await startInput.click({ position: { x: 14, y: 12 } });
    await win.keyboard.press('ArrowUp');
    await win.waitForTimeout(150);
    // Mid-edit: still 15:00 on disk (not saved on first part).
    expect((await win.evaluate((id) => (window as unknown as { desk: Desk }).desk.getMeeting(id), tricky!.id))?.time).toBe('15:00');
    await win.keyboard.press('ArrowRight');
    await win.keyboard.press('ArrowUp');
    await win.waitForTimeout(150);
    expect((await win.evaluate((id) => (window as unknown as { desk: Desk }).desk.getMeeting(id), tricky!.id))?.time).toBe('15:00');
    // Enter commits 16:01.
    await win.keyboard.press('Enter');
    await expect.poll(async () =>
      (await win.evaluate((id) => (window as unknown as { desk: Desk }).desk.getMeeting(id), tricky!.id))?.time,
    ).toBe('16:01');
    // Blur commits another change too.
    await win.keyboard.press('ArrowUp');
    await win.getByLabel('Place').click();
    await expect.poll(async () =>
      (await win.evaluate((id) => (window as unknown as { desk: Desk }).desk.getMeeting(id), tricky!.id))?.time,
    ).toBe('16:02');

    // 10: On Meetings, changing rhythm on a COUNT=3 series keeps COUNT=3.
    const countMeeting = await win.evaluate(async (d) => {
      const r = await (window as unknown as { desk: Desk }).desk.addMeeting({
        title: 'Sprint review',
        date: d,
        repeat: 'FREQ=DAILY;COUNT=3',
      });
      return r.ok ? r.value : null;
    }, day1);
    await win.getByRole('button', { name: /^Sprint review/ }).click();
    await expect(win.getByLabel('Repeat ends')).toHaveValue('count');
    await win.getByLabel('Repeat', { exact: true }).selectOption('FREQ=WEEKLY');
    await expect.poll(async () =>
      (await win.evaluate((id) => (window as unknown as { desk: Desk }).desk.getMeeting(id), countMeeting!.id))?.repeat,
    ).toBe('FREQ=WEEKLY;COUNT=3');

    // 4: While saving, the fields in EntryDialog cannot be typed in.
    await win.keyboard.press('ControlOrMeta+0');
    await expect(win.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();
    await win.evaluate(() => {
      const d = (window as unknown as { desk: Desk }).desk;
      const orig = d.addMeeting.bind(d);
      (window as unknown as { __releaseSave?: () => void }).__releaseSave = undefined;
      d.addMeeting = (arg) =>
        new Promise((resolve) => {
          (window as unknown as { __releaseSave?: () => void }).__releaseSave = () => {
            d.addMeeting = orig;
            void orig(arg).then(resolve);
          };
        });
    });
    await win.getByRole('button', { name: 'New', exact: true }).click();
    await newDlg.getByRole('button', { name: 'Entry', exact: true }).click();
    await newDlg.getByLabel('Title').fill('Slow save');
    await newDlg.getByRole('button', { name: 'Save' }).click();
    await expect(newDlg.getByLabel('Title')).toBeDisabled();
    await win.evaluate(() => (window as unknown as { __releaseSave?: () => void }).__releaseSave?.());
    await expect(newDlg).toBeHidden();
  } finally {
    if (realClose) await realClose();
    rmSync(realHome, { recursive: true, force: true });
    if (prevFake === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = prevFake;
    close = async () => {};
  }
});

test('tasks and meetings from calendar: month, week hour, keyboard, task popover, linked event, and meeting To do', async () => {
  const monthPrefix = isoOffset(0).slice(0, 7);
  const d1 = isoOffset(0);
  const d2 = `${monthPrefix}-02`;
  const d3 = `${monthPrefix}-03`;

  await page.keyboard.press('ControlOrMeta+0');
  await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();

  // 1. Month day click: Segmented has Meeting, Task, Entry in order; title & date stay across kind switches; choice is remembered.
  await page.locator(`[data-cal-day="${d2}"]`).click({ position: { x: 10, y: 10 } });
  const dlg = page.getByRole('dialog', { name: 'Add to calendar' });
  await expect(dlg).toBeVisible();
  const kinds = dlg.getByRole('group', { name: 'Entry kind' }).getByRole('button');
  await expect(kinds).toHaveText(['Meeting', 'Task', 'Entry']);
  await dlg.getByLabel('Title').fill('Check thermocouple');
  await dlg.getByRole('button', { name: 'Task', exact: true }).click();
  await expect(dlg.getByLabel('Title')).toHaveValue('Check thermocouple');
  await expect(dlg.locator('input[type=date]').first()).toHaveValue(d2);
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toBeHidden();
  const monthTaskChip = page.locator(`[data-cal-day="${d2}"] .cal-chip`, { hasText: 'Check thermocouple' });
  await expect(monthTaskChip).toBeVisible();

  // 2. Keyboard only: ArrowRight to next day, Enter opens with Task remembered, type title, Enter saves.
  await page.locator(`[data-cal-day="${d2}"]`).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator(`[data-cal-day="${d3}"]`)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Task', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.type('Order silica gel');
  await page.keyboard.press('Enter');
  await expect(dlg).toBeHidden();
  await expect(page.locator(`[data-cal-day="${d3}"] .cal-chip`, { hasText: 'Order silica gel' })).toBeVisible();

  // 3. Task popover: tick done, change due date, and Plan a time.
  await monthTaskChip.click();
  const pop = page.locator('.cal-popover');
  await expect(pop).toBeVisible();
  const doneBox = pop.getByLabel('Done');
  await expect(doneBox).not.toBeChecked();
  await doneBox.check();
  await expect(doneBox).toBeChecked();
  await expect(monthTaskChip).toHaveClass(/is-done/);
  // Move due date from d2 to d3 using the due date input in the popover.
  const popDue = pop.getByLabel('Due date', { exact: true });
  await popDue.fill(d3);
  await popDue.press('Enter');
  await expect(page.locator(`[data-cal-day="${d3}"] .cal-chip`, { hasText: 'Check thermocouple' })).toBeVisible();
  // Plan a time opens the window as Entry with the task's title and updated day.
  await pop.getByRole('button', { name: 'Plan a time' }).click();
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Entry', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(dlg.getByLabel('Title')).toHaveValue('Check thermocouple');
  await expect(dlg.locator('input[type=date]').first()).toHaveValue(d3);
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();

  // 4. Week view hour click: Task shows "Tasks have a date, not a time." and saves to calendar.
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  await page.locator('.cal-hour-slot').nth(9).click();
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Task', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(dlg).toContainText('Tasks have a date, not a time.');
  await dlg.getByLabel('Title').fill('Week slot task');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toBeHidden();
  await expect(page.locator('.cal-chip', { hasText: 'Week slot task' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'List', exact: true }).click();

  // 5. Linked event popover: Make task adds a task with its title on its day.
  const linkedRow = page.locator('.cal-list-row.is-linked').first();
  await expect(linkedRow).toBeVisible();
  const linkedTitle = (await linkedRow.locator('.cal-list-title').textContent())?.trim() ?? '';
  await linkedRow.click();
  await expect(pop.getByRole('button', { name: 'Make meeting notes' })).toBeVisible();
  await pop.getByRole('button', { name: 'Make task' }).click();
  await expect(pop).toBeHidden();
  await expect(page.locator('.cal-list-row[data-kind="tasks"]', { hasText: linkedTitle }).first()).toBeVisible();

  // 6. Meeting popover: Add task pre-selects that meeting and adds it to that meeting's To do.
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  const meetingChip = page.locator(`[data-cal-day="${d1}"] .cal-chip`, { hasText: 'Supervision with Dr. Rowan' }).first();
  await expect(meetingChip).toBeVisible();
  await meetingChip.click();
  await pop.getByRole('button', { name: 'Add task' }).click();
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Task', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(dlg.getByLabel('Add to')).toContainText('Supervision with Dr. Rowan');
  await dlg.getByLabel('Title').fill('Send revised figures');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toBeHidden();

  // Confirm the task appears in that meeting's To do (Tasks in this note).
  await page.keyboard.press('ControlOrMeta+6');
  await expect(page.getByRole('heading', { level: 1, name: 'Meetings' })).toBeVisible();
  await page.locator('.note-list-item', { hasText: 'Supervision with Dr. Rowan' }).first().click();
  await expect(page.locator('.task-section')).toContainText('Send revised figures');

  // 7. Repeating meeting date without its own note: Add task creates the date's note ONLY on Save (not on Cancel).
  const firstDay = `${monthPrefix}-05`;
  const secondDay = `${monthPrefix}-12`;
  const seriesId = await desk(async (d, date) => {
    const r = await d.addMeeting({ title: 'Rig check', date, time: '11:00', repeat: 'FREQ=WEEKLY' });
    return r.ok ? r.value.id : '';
  }, firstDay);
  await page.keyboard.press('ControlOrMeta+0');
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  const occChip = page.locator(`[data-cal-day="${secondDay}"] .cal-chip`, { hasText: 'Rig check' });
  await expect(occChip).toBeVisible();
  await occChip.click();
  await pop.getByRole('button', { name: 'Add task' }).click();
  await expect(dlg).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  // Cancelling did NOT create an occurrence note!
  expect(await desk(async (d, id) => (await d.listMeetings()).filter((m) => m.series === id).length, seriesId)).toBe(0);

  // Saving creates that date's note first and puts the task in it.
  await occChip.click();
  await pop.getByRole('button', { name: 'Add task' }).click();
  await dlg.getByLabel('Title').fill('Inspect valve');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toBeHidden();
  const occNotes = await desk(async (d, id) => (await d.listMeetings()).filter((m) => m.series === id), seriesId);
  expect(occNotes).toHaveLength(1);
  const occTasks = await desk(async (d, id) => d.listTasks({ noteId: id, includeDone: true }), occNotes[0]!.id);
  expect(occTasks.some((t) => t.text === 'Inspect valve')).toBe(true);
});
test('plain entry found by search is called Entry and opens in Calendar with its popover', async () => {
  const targetDate = isoOffset(3);
  await desk(
    (d, date) => d.addMeeting({ title: 'Calibration slot 904', date, time: '15:00', end: '16:00', event: true }),
    targetDate,
  );

  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByRole('combobox', { name: /Search notes/ });
  await input.fill('Calibration slot 904');

  const hit = page.locator('#cmdk-list [role="option"]').first();
  await expect(hit).toContainText('Calibration slot 904');
  await expect(hit.locator('.cmdk-item-meta')).toHaveText('Entry');
  await page.keyboard.press('Enter');

  await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();
  const pop = page.locator('.cal-popover');
  await expect(pop).toBeVisible();
  await expect(pop).toContainText('Calibration slot 904');
  await expect(page.getByText('That note is no longer there.')).toBeHidden();
});

test('chosen day follows Next, empty periods keep their grid, and Month keeps keyboard focus and accessible names', async () => {
  // Remove fake linked calendars so an empty period shows the quiet offer above the grid.
  await desk(async (d) => {
    for (const c of await d.listCalendars()) await d.removeCalendar(c.id);
  });

  // Add 8 entries on today so the overflow button name includes day and month.
  const todayStr = isoOffset(0);
  const todayDayMonth = new Date(`${todayStr}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  await desk(async (d, date) => {
    for (let i = 1; i <= 8; i++) {
      await d.addMeeting({ title: `Overflow item ${i}`, date, event: true });
    }
  }, todayStr);

  await page.keyboard.press('ControlOrMeta+0');
  await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();

  // Month grid has row roles and exactly one tabbable day.
  const grid = page.locator('.cal-month-grid[role="grid"]');
  expect(await grid.locator('[role="row"]').count()).toBeGreaterThanOrEqual(5);
  await expect(grid.locator('[tabindex="0"]')).toHaveCount(1);

  // Overflow button accessible name includes count and date ("N more on 26 December").
  const moreBtn = page.locator(`[data-cal-day="${todayStr}"] .cal-more-btn`);
  await expect(moreBtn).toBeVisible();
  const moreLabel = await moreBtn.getAttribute('aria-label');
  expect(moreLabel).toMatch(new RegExp(`^\\d+ more on ${todayDayMonth}$`));

  // Go two months back to an empty month (before all fakeDesk items): grid stays visible with quiet offer,
  // New uses 1st of that month, and exactly 1 day is tabbable.
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(grid).toBeVisible();
  await expect(page.locator('.cal-empty-bar')).toBeVisible();
  await expect(page.locator('.cal-empty-bar').getByRole('button', { name: 'Add a Google or Outlook calendar' })).toBeVisible();
  await expect(grid.locator('[tabindex="0"]')).toHaveCount(1);

  const firstOfShownMonth = await grid.locator('[tabindex="0"]').getAttribute('data-cal-day');
  expect(firstOfShownMonth).toMatch(/-01$/);
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add to calendar' });
  await expect(dialog.locator('input[type=date]').first()).toHaveValue(firstOfShownMonth!);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Arrow across month boundary while listCalendar is delayed: focus stays in the grid on the 1st of next month.
  const [y, m] = firstOfShownMonth!.split('-').map(Number) as [number, number];
  const lastDayNum = new Date(y, m, 0).getDate();
  const lastOfMonth = `${firstOfShownMonth!.slice(0, 7)}-${String(lastDayNum).padStart(2, '0')}`;
  const nextMonthFirst = new Date(y, m, 1, 12);
  const expectedNext = `${nextMonthFirst.getFullYear()}-${String(nextMonthFirst.getMonth() + 1).padStart(2, '0')}-01`;

  await page.evaluate(() => {
    const d = window.desk!;
    const orig = d.listCalendar.bind(d);
    d.listCalendar = (from, to) => new Promise((r) => setTimeout(() => void orig(from, to).then(r), 200));
  });
  await page.locator(`[data-cal-day="${lastOfMonth}"]`).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator(`[data-cal-day="${expectedNext}"]`)).toBeFocused();
  await page.waitForTimeout(260);
  await expect(page.locator(`[data-cal-day="${expectedNext}"]`)).toBeFocused();

  // Empty week also keeps its hour grid and preselects the first day of that week.
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  await expect(page.locator('.cal-week-wrap')).toBeVisible();
  await expect(page.locator('.cal-hour-slot').first()).toBeVisible();
  await expect(page.locator('.cal-empty-bar')).toBeVisible();
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  const firstWeekDay = await page.locator('.cal-week-col').first().getAttribute('data-cal-week-day');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await expect(dialog.locator('input[type=date]').first()).toHaveValue(firstWeekDay!);
  await page.keyboard.press('Escape');
});

test('busy week at 1000 px keeps buttons readable and puts extra events behind +N', async () => {
  await page.setViewportSize({ width: 1000, height: 820 });
  const todayStr = isoOffset(0);
  await desk(async (d, date) => {
    for (let i = 1; i <= 10; i++) {
      await d.addMeeting({ title: `Busy slot ${i}`, date, time: '11:00', end: '12:00', event: true });
    }
  }, todayStr);

  await page.keyboard.press('ControlOrMeta+0');
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  const todayCol = page.locator(`[data-cal-week-day="${todayStr}"]`);
  const more = todayCol.locator('.cal-week-more', { hasText: '+9' });
  await expect(more).toBeVisible();

  const widths = await todayCol.locator('.cal-week-event').evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().width),
  );
  expect(widths.length).toBeGreaterThan(0);
  for (const w of widths) {
    expect(w, 'readable week event width at 1000 px').toBeGreaterThanOrEqual(55);
  }
  if (shotsDir) {
    mkdirSync(shotsDir, { recursive: true });
    await page.screenshot({ path: join(shotsDir, 'cal-week-busy-light-1000.png') });
    await desk((d) => d.updateSettings({ theme: 'dark' }));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({ path: join(shotsDir, 'cal-week-busy-dark-1000.png') });
    await desk((d) => d.updateSettings({ theme: 'light' }));
  }

  await more.click();
  const dayDialog = page.getByRole('dialog');
  await expect(dayDialog).toBeVisible();
  await expect(dayDialog.getByText('Busy slot 10')).toBeVisible();
});

test('Today and Calendar move on at midnight and the Week now-line moves each minute', async () => {
  await desk(async (d) => {
    await d.addMeeting({ title: 'Aug 10 Standup', date: '2026-08-10', time: '09:00', end: '10:00', event: true });
    await d.addMeeting({ title: 'Aug 11 Review', date: '2026-08-11', time: '10:00', end: '11:00', event: true });
  });

  await page.clock.install({ time: new Date(2026, 7, 10, 23, 59, 50) });
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await expect(page.locator('.screen-subtitle')).toContainText('10 August 2026');
  const calSheet = page.getByRole('region', { name: 'On your calendar' });
  await expect(calSheet).toContainText('Aug 10 Standup');
  await expect(calSheet).toContainText('Tomorrow: Aug 11 Review');

  // Advance across midnight with an idle desk.
  await page.clock.fastForward('03:00');
  await expect(page.locator('.screen-subtitle')).toContainText('11 August 2026');
  await expect(calSheet).toContainText('Aug 11 Review');
  await expect(calSheet).not.toContainText('Aug 10 Standup');
  await expect(calSheet).not.toContainText('Tomorrow: Aug 11 Review');

  // Week view now-line moves every minute while Week is on screen.
  await page.keyboard.press('ControlOrMeta+0');
  await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  const nowLine = page.locator('.cal-now-line');
  await expect(nowLine).toBeVisible();
  const topBefore = await nowLine.evaluate((el) => parseFloat(getComputedStyle(el).top));
  await page.clock.fastForward('10:00');
  await expect.poll(() => nowLine.evaluate((el) => parseFloat(getComputedStyle(el).top))).toBeCloseTo(topBefore + 8, 0);

  // Month view advances today's highlight when waking up / window is shown again on the next day.
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  await expect(page.locator('[data-cal-day="2026-08-11"]')).toHaveClass(/is-today/);
  await page.clock.setSystemTime(new Date(2026, 7, 12, 8, 0, 0));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('[data-cal-day="2026-08-12"]')).toHaveClass(/is-today/);
});

test('real desk: overnight timed events show hours on both days in Week and List; 24h+ stays in All day', async () => {
  const prevFake = process.env['NOTEBOOK_FAKE'];
  const realHome = mkdtempSync(join(tmpdir(), 'notebook-cal-overnight-'));
  await close();
  let realClose: (() => Promise<void>) | null = null;
  try {
    process.env['NOTEBOOK_FAKE'] = '0';
    const launched = await launch(realHome);
    realClose = launched.close;
    const win = await launched.app.firstWindow();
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

    // Open Week view to read the actual last day of this week (handles both Sun and Mon week starts).
    await win.keyboard.press('ControlOrMeta+0');
    await win.getByRole('button', { name: 'Week', exact: true }).click();
    await expect(win.locator('.cal-week-col').last()).toBeVisible();
    const weekEnd = (await win.locator('.cal-week-col').last().getAttribute('data-cal-week-day'))!;
    const nextDayDate = new Date(`${weekEnd}T12:00:00`);
    nextDayDate.setDate(nextDayDate.getDate() + 1);
    const two = (n: number) => String(n).padStart(2, '0');
    const nextWeekStart = `${nextDayDate.getFullYear()}-${two(nextDayDate.getMonth() + 1)}-${two(nextDayDate.getDate())}`;

    await win.evaluate(
      async ({ d1 }) => {
        const d = (window as unknown as { desk: Desk }).desk;
        await d.addMeeting({ title: 'Night pump run', date: d1, time: '22:00', end: '01:00', event: true });
        await d.addMeeting({ title: 'Full day soak', date: d1, time: '10:00', end: '10:00', event: true });
      },
      { d1: weekEnd },
    );

    // Day 1 (end of this week): Night pump run is timed, Full day soak is in All day.
    await expect(win.locator(`[data-cal-week-day="${weekEnd}"] .cal-week-event`, { hasText: 'Night pump run' })).toBeVisible();
    await expect(win.locator('.cal-week-allday', { hasText: 'Night pump run' })).toHaveCount(0);
    await expect(win.locator('.cal-week-allday', { hasText: 'Full day soak' })).toBeVisible();
    await expect(win.locator(`[data-cal-week-day="${weekEnd}"] .cal-week-event`, { hasText: 'Full day soak' })).toHaveCount(0);

    // Day 2 (start of next week): Night pump run appears as a timed block starting at 00:00.
    await win.getByRole('button', { name: 'Next', exact: true }).click();
    const day2Block = win.locator(`[data-cal-week-day="${nextWeekStart}"] .cal-week-event`, { hasText: 'Night pump run' });
    await expect(day2Block).toBeVisible();
    expect(await day2Block.evaluate((el) => parseFloat(getComputedStyle(el).top))).toBeCloseTo(0, 0);
    await expect(win.locator('.cal-week-allday', { hasText: 'Night pump run' })).toHaveCount(0);
    await expect(win.locator('.cal-week-allday', { hasText: 'Full day soak' })).toBeVisible();

    // List view: Night pump run appears once under each day with that day's hours.
    await win.locator('.cal-toolbar').getByRole('button', { name: 'Today', exact: true }).click();
    await win.getByRole('button', { name: 'List', exact: true }).click();
    const day1Label = new Date(`${weekEnd}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const day2Label = new Date(`${nextWeekStart}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const day1Rows = win.getByRole('region', { name: day1Label }).locator('.cal-list-row', { hasText: 'Night pump run' });
    const day2Rows = win.getByRole('region', { name: day2Label }).locator('.cal-list-row', { hasText: 'Night pump run' });
    await expect(day1Rows).toHaveCount(1);
    await expect(day2Rows).toHaveCount(1);
    const t1 = await day1Rows.locator('.cal-list-time').textContent();
    const t2 = await day2Rows.locator('.cal-list-time').textContent();
    expect(t1).not.toBe(t2);
    expect(t1).toMatch(/22:00|10:00\s*PM/i);
    expect(t2).toMatch(/01:00|1:00\s*AM/i);
  } finally {
    if (realClose) await realClose();
    rmSync(realHome, { recursive: true, force: true });
    if (prevFake === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = prevFake;
    close = async () => {};
  }
});
