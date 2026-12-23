import { expect, test } from '@playwright/test';
import { version } from '../../package.json';
import type { Desk, Shell } from '../../src/shared/types';
import { launch } from './launch';

type Bridge = { desk: Desk; shell: Shell };

test('the app opens and the window is locked down', async () => {
  // Sample data: a real desk would start at first run.
  process.env['THESIS_DESK_FAKE'] = '1';
  const { app, close } = await launch();
  try {
    // Nothing may reach the system, even if a check were broken.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      Object.assign(globalThis, { opened });
      shell.openExternal = async (url) => void opened.push(url);
    });

    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await expect(page.getByRole('listitem').first()).toBeVisible();

    const prefs = await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]!.webContents as unknown as {
        getLastWebPreferences(): Record<string, unknown>;
      };
      return contents.getLastWebPreferences();
    });
    expect(prefs).toMatchObject({ contextIsolation: true, sandbox: true, nodeIntegration: false });

    expect(
      await page.evaluate(() => ['require', 'process', 'module', 'Buffer'].filter((n) => n in window)),
    ).toEqual([]);

    // Inline script is refused by the content security policy.
    expect(
      await page.evaluate(() => {
        const script = document.createElement('script');
        script.textContent = 'window.injected = true';
        document.body.append(script);
        return 'injected' in window;
      }),
    ).toBe(false);

    // Ask from the main process: Playwright keeps waiting on a navigation that was cancelled.
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]!.webContents;
      const attempts: boolean[] = [];
      Object.assign(globalThis, { attempts });
      contents.on('will-navigate', (event) => attempts.push(event.defaultPrevented));
    });
    const url = page.url();
    await page.evaluate(() => void setTimeout(() => (location.href = 'https://example.invalid/')));
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { attempts: boolean[] }).attempts))
      .toEqual([true]);
    expect(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getURL()),
    ).toBe(url);

    expect(await page.evaluate(() => window.open('https://example.invalid/') === null)).toBe(true);
    expect(app.windows()).toHaveLength(1);

    for (const link of ['file:///nonexistent', 'http://example.invalid/', 'javascript:void 0']) {
      const result = await page.evaluate((l) => (window as unknown as Bridge).shell.openLink(l), link);
      expect(result, link).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
    }
    expect(await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual([]);

    expect(await page.evaluate(() => (window as unknown as Bridge).shell.appVersion())).toBe(version);

    // Main validates every argument.
    await expect(
      page.evaluate(() => (window as unknown as Bridge).desk.addTask({ text: '' })),
    ).rejects.toThrow();
  } finally {
    await close();
  }
});

test('a right click on a link in a note opens nothing', async () => {
  process.env['THESIS_DESK_FAKE'] = '1';
  const { app, close } = await launch();
  try {
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      Object.assign(globalThis, { opened });
      shell.openExternal = async (url) => void opened.push(url);
    });
    const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await page.evaluate(() => (window as unknown as Bridge).desk.addMeeting({ title: 'Linked', date: '2030-01-01', body: '[the paper](https://example.invalid/paper)\n' }));
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Meetings/ }).click();
    await page.getByRole('button', { name: /^Linked/ }).click();
    await page.getByRole('button', { name: 'Read', exact: true }).click();
    const link = page.locator('.note-text a');
    await link.click({ button: 'right' });
    await link.click();
    await expect.poll(opened).toEqual(['https://example.invalid/paper']);
    await link.click({ button: 'middle' });
    await expect.poll(opened).toHaveLength(2);
  } finally {
    await close();
  }
});
