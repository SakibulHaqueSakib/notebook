/** Phone & cross-device tidy checks (129): symbols, bottom bar + sheet, top toast + close, banners, and 360 px / 1.3x fit. */
import { resolve } from 'node:path';
import { chromium, expect, test, type Browser, type ElectronApplication, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { launch } from './launch';

const PHONE = { width: 360, height: 730 };

let vite: ViteDevServer;
let baseUrl = '';
let browser: Browser | null = null;
let electronApp: { app: ElectronApplication; close: () => Promise<void> } | null = null;

async function openWeb(query: string, viewport: { width: number; height: number }, theme: 'light' | 'dark' = 'light'): Promise<{ page: Page; close: () => Promise<void> }> {
  const url = `${baseUrl}/${query ? '?' + query : ''}`;
  if (browser) {
    const context = await browser.newContext({ viewport, colorScheme: theme });
    const page = await context.newPage();
    await page.goto(url);
    return { page, close: () => context.close() };
  }
  const winReady = electronApp!.app.waitForEvent('window');
  await electronApp!.app.evaluate(({ BrowserWindow }, { url, width, height }) => {
    const win = new BrowserWindow({
      width,
      height,
      useContentSize: true,
      show: true,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, partition: 'tidy-' + Date.now() },
    });
    void win.loadURL(url);
  }, { url, ...viewport });
  const page = await winReady;
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: theme });
  return { page, close: () => page.close() };
}

async function waitReady(page: Page) {
  await page.locator('.empty-line', { hasText: 'Loading…' }).waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined);
}

async function navPhone(page: Page, name: string) {
  const rail = page.locator('.rail');
  const direct = rail.locator('.rail-bar').getByRole('button', { name: new RegExp(`^${name}`) }).first();
  if (await direct.isVisible().catch(() => false)) {
    await direct.click();
    await waitReady(page);
    return;
  }
  const more = rail.getByRole('button', { name: 'More', exact: true });
  if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
  await rail.locator('.rail-sheet').getByRole('button', { name: new RegExp(`^${name}`) }).first().click();
  await waitReady(page);
}

async function assertFits(page: Page, width: number, label: string) {
  await waitReady(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label}: sideways scroll`).toBeLessThanOrEqual(1);
  const clipped = await page.evaluate((maxW) => {
    const bad: string[] = [];
    for (const btn of document.querySelectorAll<HTMLElement>('.screen-topbar button')) {
      if (!btn.checkVisibility()) continue;
      const r = btn.getBoundingClientRect();
      if (r.width > 0 && (r.left < -1 || r.right > maxW + 1)) {
        bad.push(`${btn.getAttribute('aria-label') || btn.innerText.trim()} (${Math.round(r.left)}..${Math.round(r.right)})`);
      }
    }
    return bad;
  }, width);
  expect(clipped, `${label}: clipped topbar button`).toEqual([]);
}

function overlaps(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): boolean {
  return a.x < b.x + b.width - 1 && a.x + a.width > b.x + 1 && a.y < b.y + b.height - 1 && a.y + a.height > b.y + 1;
}

test.beforeAll(async () => {
  vite = await createServer({
    configFile: resolve(__dirname, '../../vite.web.config.mts'),
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'error',
  });
  await vite.listen();
  const addr = vite.httpServer?.address();
  if (!addr || typeof addr === 'string') throw new Error('Vite did not bind a port.');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    browser = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] });
  } catch {
    electronApp = await launch();
    await electronApp.app.firstWindow();
  }
});

test.afterAll(async () => {
  await browser?.close();
  await electronApp?.close();
  await vite?.close();
});

test('phone 360 px (normal and 1.3x text): every screen fits, Edit meanings stays in frame, symbols keep accessible names', async () => {
  test.setTimeout(90_000);
  for (const zoom of [1, 1.3]) {
    const tag = zoom === 1 ? '360' : '360-1.3x';
    const session = await openWeb('phone', PHONE, zoom === 1 ? 'light' : 'dark');
    const { page } = session;
    try {
      await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
      if (zoom !== 1) await page.addStyleTag({ content: 'html { font-size: 130% !important; }' });

      // Today: icon-only Quick add with accessible name and 48px touch size.
      await assertFits(page, 360, `${tag} Today`);
      const quickAdd = page.getByRole('button', { name: 'Quick add', exact: true });
      await expect(quickAdd).toBeVisible();
      expect((await quickAdd.innerText()).trim()).toBe('');
      const qaBox = (await quickAdd.boundingBox())!;
      expect(qaBox.width).toBeGreaterThanOrEqual(48);
      expect(qaBox.height).toBeGreaterThanOrEqual(48);

      // Tasks
      await navPhone(page, 'Tasks');
      await assertFits(page, 360, `${tag} Tasks`);
      await expect(page.getByRole('button', { name: 'Add task', exact: true })).toBeVisible();

      // Papers list, graph, paper page + Edit meanings inside frame
      await navPhone(page, 'Papers');
      await assertFits(page, 360, `${tag} Papers list`);
      const listTab = page.getByRole('button', { name: 'List', exact: true });
      const graphTab = page.getByRole('button', { name: 'Graph', exact: true });
      expect((await listTab.innerText()).trim()).toBe('');
      expect((await graphTab.innerText()).trim()).toBe('');
      await graphTab.click();
      await assertFits(page, 360, `${tag} Papers graph`);
      await listTab.click();
      await waitReady(page);
      await page.locator('.paper-row-title button').first().click();
      await assertFits(page, 360, `${tag} Paper page`);
      await expect(page.getByRole('button', { name: 'Papers', exact: true }).first()).toBeVisible();
      await expect(page.getByRole('button', { name: 'Show in graph', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'More', exact: true }).first()).toBeVisible();
      const editMeanings = page.getByRole('button', { name: 'Edit meanings', exact: true });
      await editMeanings.scrollIntoViewIfNeeded();
      await expect(editMeanings).toBeVisible();
      const emBox = (await editMeanings.boundingBox())!;
      expect(emBox.x, `${tag} Edit meanings left`).toBeGreaterThanOrEqual(0);
      expect(emBox.x + emBox.width, `${tag} Edit meanings right`).toBeLessThanOrEqual(360);

      // Work board, graph, item page
      await navPhone(page, 'Work');
      await assertFits(page, 360, `${tag} Work board`);
      expect((await page.getByRole('button', { name: 'Board', exact: true }).innerText()).trim()).toBe('');
      expect((await page.getByRole('button', { name: 'Graph', exact: true }).innerText()).trim()).toBe('');
      await page.getByRole('button', { name: 'Graph', exact: true }).click();
      await assertFits(page, 360, `${tag} Work graph`);
      await page.getByRole('button', { name: 'Board', exact: true }).click();
      await page.locator('.work-slip-title button').first().click();
      await assertFits(page, 360, `${tag} Work item`);
      await expect(page.getByRole('button', { name: 'Back to board', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Graph', exact: true })).toBeVisible();

      // Drafts list & page
      await navPhone(page, 'Drafts');
      await assertFits(page, 360, `${tag} Drafts list`);
      await page.locator('.draft-row').first().click();
      await assertFits(page, 360, `${tag} Draft page`);
      await expect(page.getByRole('button', { name: 'All drafts', exact: true })).toBeVisible();

      // Meetings list & page
      await navPhone(page, 'Meetings');
      await assertFits(page, 360, `${tag} Meetings list`);
      await page.locator('.note-list-item').first().click();
      await assertFits(page, 360, `${tag} Meeting page`);
      const noteMore = page.locator('.note-menu').getByRole('button', { name: 'More', exact: true });
      await expect(noteMore).toBeVisible();
      expect((await noteMore.innerText()).trim()).toBe('⋯');

      // Calendar (List, Month, Week keep words; New/Add are plus-only)
      await navPhone(page, 'Calendar');
      for (const view of ['List', 'Month', 'Week'] as const) {
        const viewBtn = page.getByRole('button', { name: view, exact: true });
        expect((await viewBtn.innerText()).trim()).toBe(view);
        await viewBtn.click();
        await assertFits(page, 360, `${tag} Calendar ${view}`);
      }
      expect((await page.getByRole('button', { name: 'New', exact: true }).innerText()).trim()).toBe('');

      // Thoughts, AI log, Summaries, Settings, Conflicts, Merge, Older versions
      await navPhone(page, 'Thoughts');
      await assertFits(page, 360, `${tag} Thoughts list`);
      await page.locator('.note-list-item').first().click();
      await assertFits(page, 360, `${tag} Thought page`);
      await navPhone(page, 'AI log');
      await assertFits(page, 360, `${tag} AI log`);
      await navPhone(page, 'Summaries');
      await assertFits(page, 360, `${tag} Summaries`);
      await navPhone(page, 'Settings');
      await assertFits(page, 360, `${tag} Settings`);
      await page.getByRole('button', { name: 'Review', exact: true }).first().click();
      await assertFits(page, 360, `${tag} Conflicts`);
      await page.getByRole('button', { name: 'Merge…' }).first().click();
      await assertFits(page, 360, `${tag} Merge`);
      const mergeBack = page.locator('.merge-head').getByRole('button', { name: 'Back', exact: true });
      await expect(mergeBack).toBeVisible();
      await navPhone(page, 'Settings');
      const hist = page.getByRole('button', { name: 'Older versions', exact: true });
      await hist.scrollIntoViewIfNeeded();
      await hist.click();
      await assertFits(page, 360, `${tag} Older versions`);
    } finally {
      await session.close();
    }
  }
});

test('phone bottom bar stays with More sheet, preserves scroll and typed words, and toast/banners close cleanly without covering Sync', async () => {
  const session = await openWeb('phone&removals', PHONE, 'light');
  const { page } = session;
  try {
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();

    // Banners have Close buttons; closing hides them while conflicts stay reachable in Settings and the sheet.
    const banners = page.locator('.status-banner');
    await expect(banners).toHaveCount(2);
    await banners.first().getByRole('button', { name: 'Close' }).click();
    await expect(banners).toHaveCount(1);
    await banners.first().getByRole('button', { name: 'Close' }).click();
    await expect(banners).toHaveCount(0);

    // Switch to manual sync so the Sync button shows in the sheet.
    await navPhone(page, 'Settings');
    await page.getByRole('button', { name: 'Only when I press Sync' }).click();
    await expect(page.getByText('Changes wait until you press Sync.')).toBeVisible();

    // Go to Today, type words and scroll down, then open and close More sheet: page stays as before.
    await navPhone(page, 'Today');
    const quickInput = page.getByPlaceholder('Add a task');
    await quickInput.fill('Keep these words');
    const scroller = page.locator('.screen-scroll').first();
    await scroller.evaluate((el) => { el.scrollTop = 180; });
    const scrollBefore = await scroller.evaluate((el) => el.scrollTop);
    expect(scrollBefore).toBeGreaterThan(50);

    const bar = page.locator('.rail-bar');
    const sheet = page.locator('.rail-sheet');
    const more = bar.getByRole('button', { name: 'More', exact: true });
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(bar).toBeVisible();
    await expect(sheet).toBeVisible();

    // Sheet sits above the bar and holds only extra items (not Today/Tasks/Papers/Work).
    const barBox = (await bar.boundingBox())!;
    const sheetBox = (await sheet.boundingBox())!;
    expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(barBox.y + 1);
    await expect(sheet.getByRole('button', { name: /^Today/ })).toBeHidden();
    await expect(sheet.getByRole('button', { name: /^Settings/ })).toBeVisible();
    await expect(sheet.getByText(/Sync needs you|conflict|waiting/)).toBeVisible();

    // Pressing More again closes sheet and preserves scroll + typed words.
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(sheet).toBeHidden();
    await expect(quickInput).toHaveValue('Keep these words');
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(scrollBefore);

    // Pressing shade closes it; pressing one of the four bar buttons navigates and closes it.
    await more.click();
    await expect(sheet).toBeVisible();
    await page.locator('.rail-scrim').click({ position: { x: 20, y: 20 } });
    await expect(sheet).toBeHidden();
    await more.click();
    await expect(sheet).toBeVisible();
    await bar.getByRole('button', { name: /^Tasks/ }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();

    // Delete a task -> compact toast at top below topbar, clear of topbar buttons, bar, sheet, and Sync button.
    const firstTask = await page.locator('.task-row .task-text').first().innerText();
    await page.locator('.task-row .row-menu').first().click();
    await page.getByRole('menuitem', { name: 'Delete task' }).click();
    const toast = page.locator('.toast');
    await expect(toast).toContainText('Task deleted.');
    const toastBox = (await toast.boundingBox())!;
    const topbarBox = (await page.locator('.screen-topbar').boundingBox())!;
    expect(toastBox.y, 'toast below topbar').toBeGreaterThanOrEqual(topbarBox.y + topbarBox.height);
    expect(toastBox.height, 'toast compact visually').toBeLessThan(48);
    expect((await toast.getByRole('button', { name: 'Close' }).boundingBox())!.height).toBeGreaterThanOrEqual(48);
    expect((await toast.getByRole('button', { name: 'Undo' }).boundingBox())!.height).toBeGreaterThanOrEqual(48);

    // Open More sheet while toast is shown: toast does not cover bar, sheet, or Sync.
    await more.click();
    await expect(sheet).toBeVisible();
    const toastWithSheet = (await toast.boundingBox())!;
    const openSheetBox = (await sheet.boundingBox())!;
    const syncBtnBox = (await sheet.getByRole('button', { name: 'Sync', exact: true }).boundingBox())!;
    expect(overlaps(toastWithSheet, barBox), 'toast must not cover bottom bar').toBe(false);
    expect(overlaps(toastWithSheet, openSheetBox), 'toast must not cover sheet').toBe(false);
    expect(overlaps(toastWithSheet, syncBtnBox), 'toast must not cover Sync').toBe(false);

    // Close toast with x, close sheet, and verify Undo by Ctrl+Z still restores the deleted task.
    await toast.getByRole('button', { name: 'Close' }).click();
    await expect(toast).toBeEmpty();
    await more.click();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.task-row .task-text', { hasText: firstTask.split('\n')[0]! }).first()).toBeVisible();
  } finally {
    await session.close();
  }
});

test('desktop 1000 px and 1600 px: symbols stand alone with tooltips, back before title, and toast/banner close works', async () => {
  for (const width of [1000, 1600]) {
    const session = await openWeb('removals', { width, height: 800 }, 'light');
    const { page } = session;
    try {
      await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
      await assertFits(page, width, `desktop ${width} Today`);

      // Quick add is plus-only with desktop size and shortcut tooltip.
      const quickAdd = page.getByRole('button', { name: 'Quick add', exact: true });
      expect((await quickAdd.innerText()).trim()).toBe('');
      await expect(quickAdd).toHaveAttribute('title', /Quick add \((Ctrl\+|⌘)N\)/);
      expect((await quickAdd.boundingBox())!.height).toBeLessThan(40);

      // Banner closes on desktop too.
      const banners = page.locator('.status-banner');
      const count = await banners.count();
      expect(count).toBeGreaterThan(0);
      await banners.first().getByRole('button', { name: 'Close' }).click();
      await expect(banners).toHaveCount(count - 1);

      // Papers List/Graph tabs and PaperPage back arrow before title + Show in graph + More (...).
      await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Papers/ }).click();
      await assertFits(page, width, `desktop ${width} Papers`);
      expect((await page.getByRole('button', { name: 'List', exact: true }).innerText()).trim()).toBe('');
      expect((await page.getByRole('button', { name: 'Graph', exact: true }).innerText()).trim()).toBe('');
      await expect(page.getByRole('button', { name: 'Graph', exact: true })).toHaveAttribute('title', 'Graph');
      await page.locator('.paper-row-title button').first().click();
      await assertFits(page, width, `desktop ${width} Paper page`);
      const backBtn = page.locator('.paper-topbar').getByRole('button', { name: 'Papers', exact: true });
      const titleGroup = page.locator('.paper-topbar .screen-title-group');
      expect((await backBtn.boundingBox())!.x).toBeLessThan((await titleGroup.boundingBox())!.x);
      await expect(page.getByRole('button', { name: 'Show in graph', exact: true })).toHaveAttribute('title', 'Show in graph');
      expect((await page.getByRole('button', { name: 'Show in graph', exact: true }).innerText()).trim()).toBe('');
      const moreBtn = page.locator('.note-menu').getByRole('button', { name: 'More', exact: true });
      expect((await moreBtn.innerText()).trim()).toBe('⋯');
      await expect(moreBtn).toHaveAttribute('title', 'More');

      // Work Board/Graph tabs + New work plus-only + Back before title on work item.
      await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Work/ }).click();
      await assertFits(page, width, `desktop ${width} Work`);
      expect((await page.getByRole('button', { name: 'Board', exact: true }).innerText()).trim()).toBe('');
      expect((await page.locator('.screen-topbar').getByRole('button', { name: 'New work', exact: true }).innerText()).trim()).toBe('');
      await page.locator('.work-slip-title button').first().click();
      const workBack = page.locator('.screen-topbar').getByRole('button', { name: 'Back to board', exact: true });
      expect((await workBack.boundingBox())!.x).toBeLessThan((await page.locator('.screen-topbar .screen-title-group').boundingBox())!.x);
    } finally {
      await session.close();
    }
  }
});
