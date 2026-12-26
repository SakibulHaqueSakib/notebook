/** Wide desktop windows (1180..3440 px): pages fill the window cleanly, stay readable, and never change phone 360 px. */
import { resolve } from 'node:path';
import { chromium, expect, test, type Browser, type ElectronApplication, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { launch } from './launch';

const WIDTHS = [1180, 1366, 1600, 1920, 2560, 3440] as const;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

const overlaps = (a: Box, b: Box) =>
  a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;

async function nav(page: Page, name: string) {
  await page.locator('.rail').getByRole('button', { name: new RegExp(`^${name}`) }).first().click();
  await page.locator('.empty-line', { hasText: 'Loading…' }).waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined);
}

async function seedSummaries(app: ElectronApplication) {
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const items = [
      {
        id: 'sum-1',
        title: 'Sensing soil moisture with cheap probes (1)',
        paperId: 'paper-0',
        of: 'notes',
        at: '2026-12-24T10:30:00Z',
        text: '## Key findings\n\nCalibration drift in low-cost soil moisture probes shifts readings across a field season.\n\n- Compare wet and dry site baselines.\n- Re-check sensor placement after rain.',
      },
      {
        id: 'sum-2',
        title: 'Modelling soil moisture with drones (2)',
        paperId: 'paper-1',
        of: 'fullText',
        at: '2026-12-23T14:15:00Z',
        text: '## Overview\n\nThermal flights at midday track surface moisture gradients well over bare soil.',
      },
    ];
    ipcMain.removeHandler('desk:listSummaries');
    ipcMain.handle('desk:listSummaries', () => items);
    BrowserWindow.getAllWindows()[0]?.webContents.send('desk:changed');
  });
}

/** Measure the active page's main content box inside its container, checking fill/centering, overflow, and overlaps. */
async function measurePage(
  page: Page,
  containerSel: string,
  contentSel: string,
  siblingSel?: string,
) {
  return page.evaluate(
    ({ containerSel, contentSel, siblingSel }) => {
      const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
      const container = document.querySelector<HTMLElement>(containerSel)!;
      const content = document.querySelector<HTMLElement>(contentSel)!;
      const cRect = container.getBoundingClientRect();
      const boxRect = content.getBoundingClientRect();
      const cs = getComputedStyle(container);
      const padLeft = parseFloat(cs.paddingLeft) || 0;
      const padRight = parseFloat(cs.paddingRight) || 0;
      const scrollbar = Math.max(0, container.offsetWidth - container.clientWidth);
      const innerLeft = cRect.left + padLeft;
      const innerRight = cRect.right - scrollbar - padRight;
      const innerWidth = innerRight - innerLeft;
      const leftGap = boxRect.left - innerLeft;
      const rightGap = innerRight - boxRect.right;
      const unused = Math.max(0, container.clientWidth - boxRect.width);
      const siblings: { left: number; right: number; top: number; bottom: number; width: number; height: number }[] = [];
      if (siblingSel) {
        for (const el of document.querySelectorAll<HTMLElement>(siblingSel)) {
          if (!el.checkVisibility()) continue;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            siblings.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
          }
        }
      }
      const scrollOverflows = [...document.querySelectorAll<HTMLElement>('main, main *')]
        .filter((el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.className);
      return {
        windowWidth: window.innerWidth,
        docOverflow,
        scrollOverflows,
        containerWidth: cRect.width,
        innerWidth,
        contentWidth: boxRect.width,
        leftGap,
        rightGap,
        unused,
        siblings,
      };
    },
    { containerSel, contentSel, siblingSel },
  );
}

function assertFit(
  m: Awaited<ReturnType<typeof measurePage>>,
  width: number,
  label: string,
) {
  expect(m.docOverflow, `${label} @${width}: document sideways scroll`).toBeLessThanOrEqual(1);
  expect(m.scrollOverflows, `${label} @${width}: inner sideways scroll`).toEqual([]);
  // Even left/right margins inside the container's inner area.
  expect(Math.abs(m.leftGap - m.rightGap), `${label} @${width}: even left/right margins`).toBeLessThanOrEqual(4);
  if (width <= 2560) {
    // No more than ~12% of the window unused beside its content.
    expect(m.unused / width, `${label} @${width}: unused width fraction`).toBeLessThanOrEqual(0.12);
  } else {
    // From ~2600 px on, capped at a readable width (~2400 px) and centred.
    expect(m.contentWidth, `${label} @${width}: readable cap on ultrawide`).toBeLessThanOrEqual(2420);
    expect(m.contentWidth, `${label} @${width}: uses capped width`).toBeGreaterThanOrEqual(2000);
  }
  for (let i = 0; i < m.siblings.length; i++) {
    for (let j = i + 1; j < m.siblings.length; j++) {
      expect(overlaps(m.siblings[i]!, m.siblings[j]!), `${label} @${width}: sibling overlap ${i}/${j}`).toBe(false);
    }
  }
}

test('every desktop page fills 1180..2560 px, centres at 3440 px, never overlaps or scrolls sideways', async () => {
  test.setTimeout(180_000);
  const prevFake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '1';
  const { app, close } = await launch();
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await seedSummaries(app);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(80);

      // Today: 2 cols below 1700, 3 cols from 1700.
      await nav(page, 'Today');
      await expect(page.locator('.today-grid')).toBeVisible();
      const todayCols = await page.locator('.today-grid > .today-col').count();
      expect(todayCols, `Today cols @${width}`).toBe(width >= 1700 ? 3 : 2);
      assertFit(await measurePage(page, '.screen-scroll', '.today-grid', '.today-grid > .today-col'), width, 'Today');

      // Tasks: groups side by side when there is room.
      await nav(page, 'Tasks');
      await expect(page.locator('.tasks-grid')).toBeVisible();
      assertFit(await measurePage(page, '.screen-scroll', '.tasks-grid', '.tasks-grid > .sheet'), width, 'Tasks');

      // Papers library & Paper page.
      await nav(page, 'Papers');
      await expect(page.locator('.papers-list-scroll > .rows')).toBeVisible();
      assertFit(await measurePage(page, '.papers-list-scroll', '.papers-list-scroll > .rows'), width, 'Papers');
      await page.locator('.paper-row-title button').first().click();
      await expect(page.locator('.paper-body-grid')).toBeVisible();
      assertFit(
        await measurePage(page, '.paper-scroll', '.paper-body-grid', width >= 1200 ? '.paper-body-grid > section, .paper-body-grid > .paper-side-col' : undefined),
        width,
        'Paper page',
      );

      // Work board & open Work item.
      await nav(page, 'Work');
      await expect(page.locator('.board-grid')).toBeVisible();
      assertFit(await measurePage(page, '.board-wrap', '.board-grid', '.board-grid > .board-col'), width, 'Work board');
      await page.locator('.work-slip-title button').first().click();
      await expect(page.locator('.note-layout')).toBeVisible();
      assertFit(await measurePage(page, '.editor-pane', '.note-layout', '.note-body, .note-props, .note-extra'), width, 'Work item');

      // Drafts list & open Draft page.
      await nav(page, 'Drafts');
      await expect(page.locator('.drafts-grid')).toBeVisible();
      assertFit(await measurePage(page, '.screen-scroll', '.drafts-grid', '.drafts-grid > .sheet'), width, 'Drafts');
      await page.locator('.draft-row').first().click();
      await expect(page.locator('.draft-cols')).toBeVisible();
      assertFit(await measurePage(page, '.draft-page', '.draft-cols', '.draft-left, .draft-right'), width, 'Draft page');

      // Meetings (open meeting with repeat + time fields).
      await nav(page, 'Meetings');
      await expect(page.locator('.note-layout')).toBeVisible();
      assertFit(await measurePage(page, '.editor-pane', '.note-layout', '.note-body, .note-props, .note-extra'), width, 'Meetings');

      // Meeting time inputs are wide enough to show "10:00 AM" without clipping.
      for (const label of ['Start time', 'End time']) {
        const box = await page.getByLabel(label).evaluate((el: HTMLInputElement) => ({
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
        }));
        expect(box.clientWidth, `${label} width @${width}`).toBeGreaterThanOrEqual(115);
        expect(box.scrollWidth, `${label} not clipped @${width}`).toBeLessThanOrEqual(box.clientWidth + 2);
      }

      // Calendar Month & List.
      await nav(page, 'Calendar');
      await page.getByRole('button', { name: 'Month', exact: true }).click();
      await expect(page.locator('.cal-month-row').first()).toBeVisible();
      assertFit(await measurePage(page, '.cal-month-wrap', '.cal-month-row'), width, 'Calendar month');
      await page.getByRole('button', { name: 'List', exact: true }).click();
      await expect(page.locator('.cal-list-grid')).toBeVisible();
      assertFit(await measurePage(page, '.cal-list-scroll', '.cal-list-grid', '.cal-list-grid > .cal-list-day'), width, 'Calendar list');

      // Thoughts.
      await nav(page, 'Thoughts');
      await expect(page.locator('.note-layout')).toBeVisible();
      assertFit(await measurePage(page, '.editor-pane', '.note-layout', '.note-body, .note-extra'), width, 'Thoughts');

      // AI log.
      await nav(page, 'AI log');
      await expect(page.locator('.ai-list')).toBeVisible();
      assertFit(await measurePage(page, '.screen-scroll', '.ai-list', '.ai-list > .ai-log-row'), width, 'AI log');

      // Summaries.
      await nav(page, 'Summaries');
      await expect(page.locator('.note-layout')).toBeVisible();
      assertFit(await measurePage(page, '.editor-pane', '.note-layout', '.note-body, .note-extra'), width, 'Summaries');

      // Settings, Conflicts, Merge.
      await nav(page, 'Settings');
      await expect(page.locator('.settings-wrap')).toBeVisible();
      assertFit(await measurePage(page, '.screen-scroll', '.settings-wrap'), width, 'Settings');
      await page.getByRole('button', { name: 'Review', exact: true }).first().click();
      await expect(page.locator('.diff-grid')).toBeVisible();
      assertFit(await measurePage(page, '.screen-scroll', '.diff-grid', '.diff-grid > .diff-pane'), width, 'Conflicts');
      await page.getByRole('button', { name: 'Merge…' }).first().click();
      await expect(page.locator('.merge-note')).toBeVisible();
      assertFit(await measurePage(page, '.screen-scroll', '.merge-note', '.merge-body, .merge-props'), width, 'Merge');
    }
  } finally {
    await close();
    if (prevFake === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = prevFake;
  }
});

test('open notes split side by side on wide windows, stack below 1180 px, keep find bar and folded sidebar working', async () => {
  test.setTimeout(90_000);
  const prevFake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '1';
  const { app, close } = await launch();
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();

    // Open Work item at 1920: note on left, properties + tasks + belongs on right; prose line capped ~110ch.
    await page.setViewportSize({ width: 1920, height: 1000 });
    await nav(page, 'Work');
    await page.locator('.work-slip-title button').first().click();
    const bodyBox = (await page.locator('.note-body').boundingBox())!;
    const propsBox = (await page.locator('.note-props').boundingBox())!;
    const extraBox = (await page.locator('.note-extra').boundingBox())!;
    expect(propsBox.x).toBeGreaterThan(bodyBox.x + bodyBox.width - 2);
    expect(extraBox.x).toBeGreaterThan(bodyBox.x + bodyBox.width - 2);
    expect(extraBox.y).toBeGreaterThanOrEqual(propsBox.y + propsBox.height - 2);

    // Editor box fills left column while text line max-width is set to ~110ch.
    await expect(page.locator('.note-body .cm-editor')).toBeVisible();
    const lineCheck = await page.evaluate(() => {
      const editor = document.querySelector<HTMLElement>('.note-body .cm-editor')!;
      const body = document.querySelector<HTMLElement>('.note-body')!;
      const line = document.querySelector<HTMLElement>('.note-body .cm-line')!;
      return {
        editorWidth: editor.getBoundingClientRect().width,
        bodyWidth: body.getBoundingClientRect().width,
        lineMaxWidth: parseFloat(getComputedStyle(line).maxWidth),
      };
    });
    expect(lineCheck.editorWidth).toBeGreaterThan(lineCheck.bodyWidth - 4);
    expect(lineCheck.lineMaxWidth).toBeGreaterThan(600);
    expect(lineCheck.lineMaxWidth).toBeLessThan(1200);

    // Find bar (Ctrl+F) works inside the two-column note layout.
    await page.getByRole('textbox', { name: 'Note text' }).click();
    await page.keyboard.press('ControlOrMeta+f');
    const findInput = page.getByRole('textbox', { name: 'Find', exact: true });
    await expect(findInput).toBeVisible();
    await findInput.fill('notes');
    await expect(page.locator('.find-count')).toContainText('1 of');
    await page.keyboard.press('Escape');

    // Below 1180 px (1000 px): stacked one below the other, properties above editor, tasks below editor.
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.waitForTimeout(80);
    const bodyNarrow = (await page.locator('.note-body').boundingBox())!;
    const propsNarrow = (await page.locator('.note-props').boundingBox())!;
    const extraNarrow = (await page.locator('.note-extra').boundingBox())!;
    expect(bodyNarrow.y).toBeGreaterThanOrEqual(propsNarrow.y + propsNarrow.height - 2);
    expect(extraNarrow.y).toBeGreaterThanOrEqual(bodyNarrow.y + bodyNarrow.height - 2);

    // Folded sidebar and all three looks in light and dark stay clean at 1920 px.
    await page.setViewportSize({ width: 1920, height: 1000 });
    await page.keyboard.press('ControlOrMeta+b');
    await expect.poll(async () => Math.round((await page.locator('.rail').boundingBox())!.width)).toBe(52);
    for (const look of ['clear', 'calm', 'plain'] as const) {
      await page.evaluate((l) => {
        localStorage.setItem('notebook:look', l);
        document.documentElement.dataset['look'] = l;
      }, look);
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => window.desk!.updateSettings({ theme: t }), theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        assertFit(await measurePage(page, '.editor-pane', '.note-layout', '.note-body, .note-props, .note-extra'), 1920, `folded ${look} ${theme}`);
      }
    }
    await page.keyboard.press('ControlOrMeta+b');
  } finally {
    await close();
    if (prevFake === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = prevFake;
  }
});

test('phone at 360 px stays single column with zero sideways scroll', async () => {
  test.setTimeout(60_000);
  const vite: ViteDevServer = await createServer({
    configFile: resolve(__dirname, '../../vite.web.config.mts'),
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'error',
  });
  await vite.listen();
  const addr = vite.httpServer?.address();
  if (!addr || typeof addr === 'string') throw new Error('Vite did not bind a port.');
  const url = `http://127.0.0.1:${addr.port}/?phone`;

  let browser: Browser | null = null;
  let electronApp: { app: ElectronApplication; close: () => Promise<void> } | null = null;
  try {
    let page: Page;
    let closePage: () => Promise<void>;
    try {
      browser = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] });
      const ctx = await browser.newContext({ viewport: { width: 360, height: 730 } });
      page = await ctx.newPage();
      await page.goto(url);
      closePage = () => ctx.close();
    } catch {
      electronApp = await launch();
      await electronApp.app.firstWindow();
      const ready = electronApp.app.waitForEvent('window');
      await electronApp.app.evaluate(({ BrowserWindow }, target) => {
        const win = new BrowserWindow({
          width: 360,
          height: 730,
          useContentSize: true,
          show: true,
          webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, partition: 'wide-phone-' + Date.now() },
        });
        void win.loadURL(target);
      }, url);
      page = await ready;
      await page.setViewportSize({ width: 360, height: 730 });
      closePage = () => page.close();
    }
    try {
      await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
      // Today stays 2-col markup collapsed to 1 column (never 3-col).
      await expect(page.locator('.today-grid--3')).toHaveCount(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(1);

      // Open a Work item on phone: properties stay above the editor (single column).
      await page.locator('.rail-bar').getByRole('button', { name: /^Work/ }).click();
      await page.locator('.work-slip-title button').first().click();
      const props = (await page.locator('.note-props').boundingBox())!;
      const body = (await page.locator('.note-body').boundingBox())!;
      expect(body.y).toBeGreaterThanOrEqual(props.y + props.height - 2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    } finally {
      await closePage();
    }
  } finally {
    await browser?.close();
    await electronApp?.close();
    await vite.close();
  }
});
