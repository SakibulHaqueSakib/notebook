import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, expect, test, type Browser, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { launch } from './launch';

const VIEW = { width: 360, height: 730 };
const shotsDir = process.env['SHOTS'] ?? '';

let vite: ViteDevServer;
let baseUrl = '';
let browser: Browser | null = null;
let electronApp: { app: ElectronApplication; close: () => Promise<void> } | null = null;

async function openPhonePage(query: string, theme: 'light' | 'dark' = 'light'): Promise<{ page: Page; close: () => Promise<void> }> {
  const url = `${baseUrl}/?phone${query ? '&' + query : ''}`;
  if (browser) {
    const context = await browser.newContext({ viewport: VIEW, colorScheme: theme });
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
      // Each page with a storage of its own, as in the browser.
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, partition: 'page-' + Date.now() },
    });
    void win.loadURL(url);
  }, { url, ...VIEW });
  const page = await winReady;
  await page.setViewportSize(VIEW);
  await page.emulateMedia({ colorScheme: theme });
  return { page, close: () => page.close() };
}

async function assertFitsPhone(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function assertThumbButton(page: Page, name: string | RegExp) {
  const box = await page.getByRole('button', { name }).first().boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(48);
  expect(box!.width).toBeGreaterThanOrEqual(240);
}

test.beforeAll(async () => {
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });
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
    // On a slow computer the app's own window comes late, and would be taken for the first page.
    await electronApp.app.firstWindow();
  }
});

test.afterAll(async () => {
  await browser?.close();
  await electronApp?.close();
  await vite?.close();
});

test('phone first run: OneDrive desk discovery, preview size, cancel & resume download, and no-client-id fallback', async () => {
  // Without a client ID: the file picker works and there is no account sign-in.
  const noCloud = await openPhonePage('empty&noCloud', 'light');
  try {
    const { page } = noCloud;
    await expect(page.getByRole('heading', { name: 'Choose how to start' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open your synced desk' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Bring in a copy' })).toBeVisible();
    await page.getByRole('button', { name: 'Open your synced desk' }).click();
    await expect(page.getByRole('button', { name: 'Choose the files' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in to OneDrive' })).toHaveCount(0);
    await assertFitsPhone(page);
  } finally {
    await noCloud.close();
  }

  // With OneDrive client id: sign in -> found desks offered first -> note count & size -> download with progress, cancel & resume.
  const synced = await openPhonePage('empty&slowDownload', 'light');
  try {
    const { page } = synced;
    await expect(page.getByRole('button', { name: 'Open your synced desk' })).toBeVisible();
    await assertFitsPhone(page);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'phone-setup-light.png') });

    await page.getByRole('button', { name: 'Open your synced desk' }).click();
    await expect(page.getByRole('heading', { name: 'Open your synced desk' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign in to OneDrive' }).click();

    await expect(page.getByText('Desks found in OneDrive:')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Notebook' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Documents/Lab desk' })).toBeVisible();
    await assertFitsPhone(page);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'phone-onedrive-desks-light.png') });

    await page.getByRole('button', { name: 'Notebook' }).first().click();
    await expect(page.getByText('18 notes (42 files, 2.3 MB) to bring to this phone.')).toBeVisible();
    await assertFitsPhone(page);
    if (shotsDir) {
      await page.screenshot({ path: join(shotsDir, 'phone-onedrive-preview-light.png') });
      await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark'; });
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(shotsDir, 'phone-onedrive-preview-dark.png') });
      await page.evaluate(() => { delete document.documentElement.dataset['theme']; });
      await page.waitForTimeout(200);
    }

    // Start download, verify progress bar, cancel mid-way, then resume to completion.
    await page.getByRole('button', { name: 'Download' }).click();
    await expect(page.getByRole('progressbar', { name: 'Download progress' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel download' }).click();
    await expect(page.getByText('Download paused. Choose Download to continue where it stopped.')).toBeVisible();

    await page.getByRole('button', { name: 'Download' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible({ timeout: 10_000 });
  } finally {
    await synced.close();
  }
});

test('phone Settings Sync, removals to approve, and Conflicts are thumb-usable at 360px in light, dark, and all looks', async () => {
  const session = await openPhonePage('removals', 'light');
  try {
    const { page } = session;
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await page.locator('.rail').getByRole('button', { name: 'More' }).click();
    await page.locator('.rail').getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

    // Sync controls and removals approval box.
    await expect(page.getByRole('button', { name: 'Sync now' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check every file' })).toBeVisible();
    await expect(page.getByText('Syncs when you open or leave the app, and shortly after changes.')).toBeVisible();
    await expect(page.getByText('Sync stopped before removing 6 files. Old versions are kept in local history.')).toBeVisible();
    await assertThumbButton(page, 'Remove 6 files');
    await assertFitsPhone(page);

    for (const look of ['clear', 'calm', 'plain'] as const) {
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate(({ l, t }) => {
          document.documentElement.dataset['look'] = l;
          document.documentElement.dataset['theme'] = t;
        }, { l: look, t: theme });
        await assertFitsPhone(page);
      }
    }
    await page.evaluate(() => {
      document.documentElement.dataset['look'] = 'clear';
      document.documentElement.dataset['theme'] = 'light';
    });
    if (shotsDir) {
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(shotsDir, 'phone-settings-sync-light.png') });
      await page.getByRole('button', { name: 'Remove 6 files' }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shotsDir, 'phone-removals-light.png') });
      await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark'; });
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(shotsDir, 'phone-removals-dark.png') });
      await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light'; });
      await page.waitForTimeout(200);
    }

    // Approve removals, toggle manual mode, connect OneDrive, and verify Sign out row.
    await page.getByRole('button', { name: 'Remove 6 files' }).click();
    await expect(page.getByText('Sync stopped before removing 6 files. Old versions are kept in local history.')).toBeHidden();
    await page.getByRole('button', { name: 'Only when I press Sync' }).click();
    await expect(page.getByText('Changes wait until you press Sync.')).toBeVisible();

    await page.getByRole('button', { name: 'Disconnect' }).click();
    await page.getByRole('button', { name: 'Sign in to OneDrive' }).click();
    await expect(page.getByText('Desks found in OneDrive:')).toBeVisible();
    await page.getByRole('button', { name: 'Notebook' }).first().click();
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByText('OneDrive account')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

    // Conflicts screen: stacked panes, full-width thumb buttons, zero horizontal overflow in light and dark.
    await page.getByRole('button', { name: 'Review', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Sync conflicts' })).toBeVisible();
    await assertThumbButton(page, 'Keep both');
    await assertThumbButton(page, 'Keep the synced one');
    await assertFitsPhone(page);

    if (shotsDir) {
      await page.getByRole('button', { name: 'Keep both' }).scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(shotsDir, 'phone-conflicts-actions-light.png') });
      await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark'; });
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(shotsDir, 'phone-conflicts-actions-dark.png') });
    }

    await page.getByRole('button', { name: 'Keep both' }).click();
    await expect(page.getByText('No conflicts.')).toBeVisible();
  } finally {
    await session.close();
  }
});

test('three files at 360 px: choose one later, cancel, resume and reach Sync', async () => {
  const device = await openPhonePage('empty&noCloud&slowDownload');
  const { page } = device;
  try {
    await page.evaluate(() => {
      let count = 0;
      let now = {};
      const sizes = { notes: 1048576, phone: 512 };
      Object.assign(window, { lose: () => { now = sizes; }, phoneSync: {
        selected: async () => ({ sizes: now }),
        waiting: () => false,
        choose: async () => {
          now = ++count === 1 ? sizes : { ...sizes, pictures: 80 * 1048576 };
          return { sizes: now };
        },
        progress: () => () => undefined,
        cancel: () => undefined,
      } });
    });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const shots = async (name: string, at?: Locator) => {
      for (const look of ['clear', 'calm', 'plain']) {
        for (const theme of ['light', 'dark']) {
          await page.evaluate(([l, t]) => {
            document.documentElement.dataset['look'] = l;
            document.documentElement.dataset['theme'] = t;
          }, [look, theme] as const);
          await assertFitsPhone(page);
          await at?.scrollIntoViewIfNeeded();
          if (shotsDir) await page.waitForTimeout(220);
          if (shotsDir) await page.screenshot({ path: join(shotsDir, `${name}-${look}-${theme}.png`) });
        }
      }
    };
    await button('Open your synced desk').click();
    await button('Choose the files').click();
    await expect(page.getByText(/Still needed: .*2/)).toBeVisible();
    await expect(button('Open desk')).toHaveCount(0);
    await button('Choose the missing file').click();
    await expect(page.getByText(/81.0 MB/)).toBeVisible();
    await shots('three');
    await assertThumbButton(page, 'Open desk');
    await button('Open desk').click();
    await expect(page.getByRole('progressbar')).toBeVisible();
    await button('Cancel').click();
    await expect(button('Open desk')).toBeVisible();
    await button('Open desk').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await page.locator('.rail').getByRole('button', { name: 'More' }).click();
    await page.locator('.rail').getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByText(/Last from your computers/)).toBeVisible();
    await button('Only when I press Sync').click();
    // A file that is lost is named here, and only then.
    await expect(button('Choose the missing file')).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { lose(): void }).lose());
    await button('Sync now').click();
    await page.locator('.rail').getByRole('button', { name: 'Today' }).click();
    await page.locator('.rail').getByRole('button', { name: 'More' }).click();
    await page.locator('.rail').getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByText('Notebook cannot open Notebook 2 pictures.zip any more. Choose it again.')).toBeVisible();
    await shots('lost', page.getByRole('list', { name: 'Files for sync' }));
    await button('Choose the missing file').click();
    await expect(button('Choose the missing file')).toHaveCount(0);
    await button('Disconnect').click();
    await expect(button('Choose the files')).toBeVisible();
    await expect(button('Sign in to OneDrive')).toHaveCount(0);
    await assertFitsPhone(page);
  } finally {
    await device.close();
  }
});
