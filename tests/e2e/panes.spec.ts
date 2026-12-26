/** Resizable panes, foldable sidebar, PDF full screen, and standalone PDF windows. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, pick } from './launch';
import type {} from '../../src/ui/window';

const MAIN = [
  '\\documentclass{article}',
  '\\begin{document}',
  'Page one text.',
  '\\newpage Page two text.',
  '\\newpage Page three original.',
  '\\newpage Page four text.',
  '\\end{document}',
  '',
].join('\n');

test('drag a border, restart, it is remembered; keyboard and fold work on separators', async () => {
  const fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '1';
  const home = mkdtempSync(join(tmpdir(), 'notebook-panes-home-'));
  try {
    let run = await launch(home);
    try {
      const page = await run.app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 820 });
      await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();

      const railSep = page.getByRole('separator', { name: 'Resize sidebar' });
      const sepBox = (await railSep.boundingBox())!;
      // Hit area is at least 8 px wide while the visual hairline stays thin.
      expect(sepBox.width).toBeGreaterThanOrEqual(8);

      const railWidth = async () => (await page.locator('.rail').boundingBox())!.width;
      const railBefore = await railWidth();
      // Test apps side by side share one X pointer: a stray event of it ends a drag. Then once more.
      await expect(async () => {
        await railSep.dblclick(); // the standard width again
        const box = (await railSep.boundingBox())!;
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx + 80, cy, { steps: 8 });
        await page.mouse.up();
        expect(await railWidth()).toBeGreaterThan(railBefore + 50);
      }).toPass();

      // Meetings list border is also draggable and remembered per screen.
      await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Meetings/ }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Meetings' })).toBeVisible();
      const listSep = page.getByRole('separator', { name: 'Resize meetings list' });
      const listBefore = (await page.locator('.note-list-pane').boundingBox())!.width;
      await expect(async () => {
        await listSep.dblclick(); // the standard width again
        const lBox = (await listSep.boundingBox())!;
        await page.mouse.move(lBox.x + lBox.width / 2, lBox.y + lBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(lBox.x + lBox.width / 2 + 70, lBox.y + lBox.height / 2, { steps: 8 });
        await page.mouse.up();
        const listAfter = (await page.locator('.note-list-pane').boundingBox())!.width;
        expect(listAfter).toBeGreaterThan(listBefore + 45);
      }).toPass();
    } finally {
      await run.close();
    }

    // Restart with the same user data directory: both dragged widths come back.
    run = await launch(home);
    try {
      const page = await run.app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 820 });
      await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();

      const railRemembered = (await page.locator('.rail').boundingBox())!.width;
      expect(railRemembered).toBeGreaterThan(260);

      await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Meetings/ }).click();
      const listRemembered = (await page.locator('.note-list-pane').boundingBox())!.width;
      expect(listRemembered).toBeGreaterThan(320);

      // Keyboard on a separator: ArrowRight, ArrowLeft, Home, End, and double-click to reset.
      const listSep = page.getByRole('separator', { name: 'Resize meetings list' });
      await listSep.focus();
      const beforeNow = Number(await listSep.getAttribute('aria-valuenow'));
      await page.keyboard.press('ArrowRight');
      expect(Number(await listSep.getAttribute('aria-valuenow'))).toBeGreaterThan(beforeNow);
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('Home');
      expect(Number(await listSep.getAttribute('aria-valuenow'))).toBe(180);
      await page.keyboard.press('End');
      expect(Number(await listSep.getAttribute('aria-valuenow'))).toBe(460);
      await listSep.dblclick();
      await expect.poll(async () => Math.round((await page.locator('.note-list-pane').boundingBox())!.width)).toBe(276);

      // Fold the sidebar with Ctrl+B and restore; accessible nav names stay intact.
      await page.keyboard.press('ControlOrMeta+b');
      await expect.poll(async () => Math.round((await page.locator('.rail').boundingBox())!.width)).toBe(52);
      await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Today/ })).toBeVisible();
      await page.getByRole('button', { name: 'Expand sidebar' }).click();
      await expect.poll(async () => (await page.locator('.rail').boundingBox())!.width).toBeGreaterThan(250);
    } finally {
      await run.close();
    }
  } finally {
    if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = fake;
    rmSync(home, { recursive: true, force: true });
  }
});

test('draft PDF gets most space, goes full screen and back, and opens a locked-down second window that follows rebuilds', async () => {
  test.skip(spawnSync('latexmk', ['-v']).status !== 0, 'latexmk is not installed');
  test.setTimeout(120_000);
  const fake = process.env['NOTEBOOK_FAKE'];
  delete process.env['NOTEBOOK_FAKE'];
  const { app, close } = await launch();
  if (fake !== undefined) process.env['NOTEBOOK_FAKE'] = fake;
  const folder = mkdtempSync(join(tmpdir(), 'notebook-panes-pdf-'));
  try {
    const paper = join(folder, 'Paper');
    mkdirSync(paper, { recursive: true });
    writeFileSync(join(paper, 'main.tex'), MAIN);

    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 820 });
    await pick(app, page, join(folder, 'desk'));
    await page.evaluate(async (path) => {
      await window.desk!.createDesk(path);
      await window.desk!.updateSettings({ setupDone: true });
    }, join(folder, 'desk'));

    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Drafts' }).click();
    await page.getByRole('region', { name: 'Drafts' }).getByRole('button', { name: 'New draft' }).click();
    const title = page.getByRole('textbox', { name: 'Title' });
    await title.fill('Second window test');
    await title.press('Enter');

    await app.evaluate(({ dialog }, picked) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
    }, paper);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('button', { name: 'Make PDF' }).click();
    await expect(page.locator('.pdf-page-box canvas').first()).toBeVisible({ timeout: 45_000 });
    await expect(page.getByText('of 4')).toBeVisible();

    // Default layout gives the PDF most of the workspace width and height.
    const pdfBox = (await page.locator('.pdf-pages').boundingBox())!;
    const workBox = (await page.locator('.workspace-area').boundingBox())!;
    expect(pdfBox.width).toBeGreaterThan(workBox.width * 0.55);
    expect(pdfBox.height).toBeGreaterThan(820 * 0.6);

    // Jump to page 3 via PageDown / input and set a specific zoom; Full screen keeps both.
    const pageInput = page.getByRole('textbox', { name: 'Page number' });
    await pageInput.fill('3');
    await pageInput.press('Enter');
    await expect(pageInput).toHaveValue('3');
    await page.getByRole('button', { name: 'Zoom in' }).click();
    const zoomBefore = (await page.locator('.pdf-zoom-value').textContent())!.trim();

    // Pressing F while focused inside an editor must type 'f', not open full screen.
    const notes = page.getByRole('textbox', { name: 'Notes' });
    await notes.click();
    await page.keyboard.type('f');
    await expect(page.locator('.pdf-view--full')).toHaveCount(0);

    // Click Full screen (or F outside inputs): PDF fills the entire window, keeping page and zoom.
    await page.getByRole('button', { name: 'Full screen' }).click();
    await expect(page.locator('.pdf-view--full')).toBeVisible();
    const fullBox = (await page.locator('.pdf-view--full').boundingBox())!;
    expect(fullBox.width).toBeGreaterThanOrEqual(1270);
    expect(fullBox.height).toBeGreaterThanOrEqual(810);
    await expect(pageInput).toHaveValue('3');
    await expect(page.locator('.pdf-zoom-value')).toHaveText(zoomBefore);

    // PageUp / PageDown work inside full screen; Esc returns to normal keeping page and zoom.
    await page.keyboard.press('PageDown');
    await expect(pageInput).toHaveValue('4');
    await page.keyboard.press('PageUp');
    await expect(pageInput).toHaveValue('3');
    await page.keyboard.press('Escape');
    await expect(page.locator('.pdf-view--full')).toHaveCount(0);
    await expect(pageInput).toHaveValue('3');
    await expect(page.locator('.pdf-zoom-value')).toHaveText(zoomBefore);

    // Fit page button toggles cleanly.
    await page.getByRole('button', { name: 'Fit page' }).click();
    await expect(page.getByRole('button', { name: 'Fit page' })).toHaveAttribute('aria-pressed', 'true');

    // Open PDF in a new window: title matches draft title, shows PDF, starts at saved page.
    const [pdfWin] = await Promise.all([
      app.waitForEvent('window'),
      page.getByRole('button', { name: 'New window' }).click(),
    ]);
    await expect(pdfWin.locator('.pdf-page-box canvas').first()).toBeVisible({ timeout: 20_000 });
    await expect(pdfWin.getByText('of 4')).toBeVisible();
    await expect.poll(() => pdfWin.title()).toBe('Second window test');

    // Pressing New window again reuses the existing window instead of opening a third.
    await page.getByRole('button', { name: 'New window' }).click();
    await page.waitForTimeout(300);
    expect(app.windows()).toHaveLength(2);

    // Rebuild the PDF from the main window: the second window updates automatically at page 3.
    const winPageInput = pdfWin.getByRole('textbox', { name: 'Page number' });
    await winPageInput.fill('3');
    await winPageInput.press('Enter');
    await expect(winPageInput).toHaveValue('3');
    writeFileSync(join(paper, 'main.tex'), MAIN.replace('Page three original.', 'Page three rebuilt.'));
    await page.getByRole('button', { name: 'Make PDF' }).click();
    await expect(pdfWin.locator('[data-page="3"] .textLayer')).toContainText('rebuilt', { timeout: 45_000 });
    await expect(winPageInput).toHaveValue('3');

    // The second window also works for a kept version's PDF.
    await page.getByRole('button', { name: 'Keep a version' }).click();
    await page.getByRole('textbox', { name: 'Name of this version' }).fill('V1');
    await page.getByRole('button', { name: 'Keep', exact: true }).click();
    await page.getByRole('button', { name: 'Versions (1)' }).click();
    await page.getByRole('button', { name: 'PDF of V1' }).click();
    const [keptWin] = await Promise.all([
      app.waitForEvent('window'),
      page.getByRole('button', { name: 'New window' }).click(),
    ]);
    await expect(keptWin.locator('.pdf-page-box canvas').first()).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => keptWin.title()).toContain('Second window test');
    expect(app.windows()).toHaveLength(3);
    await keptWin.close();
    await expect.poll(() => app.windows().length).toBe(2);
    // Electron itself may still be closing it, and it has the same title.
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && !w.webContents?.isDestroyed()).length)).toBe(2);

    // Security on the second window: sandboxed, no Node globals, strict CSP, no navigation, no window.open.
    const prefs = await app.evaluate(({ BrowserWindow }) => {
      const second = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle().includes('Second window test'))!;
      const contents = second.webContents as unknown as { getLastWebPreferences(): Record<string, unknown> };
      return contents.getLastWebPreferences();
    });
    expect(prefs).toMatchObject({ contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false });
    expect(await pdfWin.evaluate(() => ['require', 'process', 'module', 'Buffer'].filter((n) => n in window))).toEqual([]);
    expect(
      await pdfWin.evaluate(() => {
        const script = document.createElement('script');
        script.textContent = 'window.injected = true';
        document.body.append(script);
        return 'injected' in window;
      }),
    ).toBe(false);

    await app.evaluate(({ BrowserWindow }) => {
      const second = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle().includes('Second window test'))!;
      const attempts: boolean[] = [];
      Object.assign(globalThis, { pdfNavAttempts: attempts });
      second.webContents.on('will-navigate', (event) => attempts.push(event.defaultPrevented));
    });
    const pdfUrl = pdfWin.url();
    await pdfWin.evaluate(() => void setTimeout(() => (location.href = 'https://example.invalid/')));
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { pdfNavAttempts: boolean[] }).pdfNavAttempts))
      .toEqual([true]);
    expect(pdfWin.url()).toBe(pdfUrl);
    expect(await pdfWin.evaluate(() => window.open('https://example.invalid/') === null)).toBe(true);
    expect(app.windows()).toHaveLength(2);

    // Accessibility on Drafts with splitters + folded sidebar in light and dark.
    await page.evaluate(readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8'));
    await page.keyboard.press('ControlOrMeta+b');
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => window.desk!.updateSettings({ theme: t }), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const violations = await page.evaluate(async () => {
        const { axe } = window as unknown as { axe: typeof import('axe-core') };
        await new Promise((done) => setTimeout(done, 250));
        const result = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
        return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
      });
      expect(violations, `folded draft ${theme}`).toEqual([]);
    }

    // Closing the main window also closes open PDF windows.
    const closed = new Promise<void>((resolve) => pdfWin.once('close', () => resolve()));
    await page.close();
    await closed;
  } finally {
    await close();
    rmSync(folder, { recursive: true, force: true });
  }
});
