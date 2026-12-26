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
