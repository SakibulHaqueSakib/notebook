/** The main path on a phone: start, write, tick, be stopped by Android at the worst moment, and find everything again. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _android, expect, test, type AndroidDevice, type Page } from '@playwright/test';
import { APP_ID } from '../../src/shared/app';
import type { Desk, Shell } from '../../src/shared/types';
import { writeDesk } from './seed';

type AppWindow = typeof globalThis & { desk: Desk; shell: Shell; goBack: () => boolean };
const serial = process.env['ANDROID_SERIAL']!;
const adb = (command: string) =>
  execFileSync(`${process.env['ANDROID_HOME']}/platform-tools/adb`, ['-s', serial, 'shell', command], { encoding: 'utf8' });
const inApp = (command: string) => adb(`run-as ${APP_ID} sh -c '${command}'`);

let device: AndroidDevice | undefined;
let page: Page;
async function start(): Promise<void> {
  adb(`am start -W -n ${APP_ID}/.MainActivity`);
  await device?.close().catch(() => undefined);
  device = (await _android.devices()).find((d) => d.serial() === serial)!;
  page = await (await device.webView({ pkg: APP_ID })).page();
  page.setDefaultTimeout(10_000);
}
/** As Android does it: without a word to the app. */
function kill(): void {
  adb(`run-as ${APP_ID} kill -9 $(pidof ${APP_ID}); while pidof ${APP_ID}; do sleep 0.1; done`);
}
const bar = (name: string) => page.locator('.rail').getByRole('button', { name: new RegExp(`^${name}`) }).click();
const menu = async (name: string) => { await bar('More'); await bar(name); };
const back = () => adb('input keyevent KEYCODE_BACK');

test.beforeAll(() => { adb(`pm clear ${APP_ID}`); });
test.afterAll(async () => { await device?.close(); });

test('a desk on the phone keeps everything, also when the app is killed', async () => {
  await start();
  await page.getByRole('button', { name: 'Start a new desk' }).click();

  await test.step('add and tick a task', async () => {
    await page.getByRole('button', { name: 'Add first task' }).click();
    await page.locator('dialog').getByRole('textbox').first().fill('Order probes');
    await page.locator('dialog').getByRole('button', { name: 'Save' }).click();
    await page.getByPlaceholder('Add a task').fill('Call the station');
    await page.keyboard.press('Enter');
    await bar('Tasks');
    await page.getByRole('checkbox', { name: 'Order probes' }).click();
    await expect(page.getByText('1 open')).toBeVisible();
  });

  await test.step('write a thought, and be killed while typing', async () => {
    await menu('Thoughts');
    await page.getByRole('button', { name: 'New thought' }).click();
    await page.locator('dialog').getByRole('textbox').first().fill('Drift after rain');
    await page.locator('dialog').getByRole('button', { name: 'Save' }).click();
    await page.locator('.cm-content').click();
    await page.keyboard.type('The probes read high. Last word: kept');
    kill();
    await start();
    await menu('Thoughts');
    await page.getByRole('button', { name: /Drift after rain/ }).click();
    await expect(page.locator('.cm-content')).toContainText('The probes read high. Last word: kept');
    // Not only as a draft: the note itself gets them.
    await expect.poll(() => inApp('cat files/notebook/desk/*/*Drift*')).toContain('Last word: kept');
  });

  await test.step('killed in the middle of saves: nothing confirmed is lost, no file is half', async () => {
    const said = new Set<string>();
    for (const wait of [120, 260, 410, 700, 1100]) {
      page.on('console', (line) => { if (line.text().startsWith('saved ')) said.add(line.text().slice(6)); });
      void page.evaluate(async (run) => {
        const { desk } = window as unknown as AppWindow;
        const long = await desk.addThought({ body: '-', title: `Long ${run}` });
        if (!long.ok) return;
        let { version } = long.value;
        for (let n = 0; ; n++) {
          const added = await desk.addTask({ text: `Task ${run}-${n}` });
          if (added.ok) console.log(`saved Task ${run}-${n}`);
          const text = `${String.fromCharCode(97 + (n % 26))}`.repeat(40_000);
          const saved = await desk.updateThought(long.value.id, { body: { text, version } });
          if (saved.ok) ({ version } = saved.value);
        }
      }, wait).catch(() => undefined);
      await page.waitForTimeout(wait);
      kill();
      await start();
      await page.locator('.rail').waitFor();
      const found = await page.evaluate(async () => {
        const { desk } = window as unknown as AppWindow;
        return { tasks: (await desk.listTasks({})).map((t) => t.text), bodies: (await desk.listThoughts()).filter((t) => t.title.startsWith('Long')).map((t) => t.body.trim()) };
      });
      expect(found.tasks).toEqual(expect.arrayContaining([...said, 'Call the station']));
      for (const body of found.bodies) expect(body === '-' || (body.length === 40_000 && new Set(body).size === 1)).toBe(true);
    }
    expect(said.size).toBeGreaterThan(10);
  });

  await test.step('Android\'s Back goes back, and in the end leaves', async () => {
    await menu('Thoughts');
    await page.getByRole('button', { name: /Drift after rain/ }).click();
    await expect(page.locator('.cm-content')).toBeVisible();
    back();
    await expect(page.locator('.cm-content')).toBeHidden();
    await bar('More');
    back();
    await expect(page.getByRole('button', { name: 'Close menu' })).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Thoughts' })).toBeVisible();
    back();
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
    back();
    await expect.poll(() => adb('dumpsys activity activities | grep topResumedActivity')).not.toContain(APP_ID);
    await start();
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  });

  await test.step('the page reaches nothing outside, and only allowed links leave it', async () => {
    const outcome = await page.evaluate(async () => {
      const { shell } = window as unknown as AppWindow;
      const open = async (url: string) => (await shell.openLink(url)).ok;
      const native = (window as unknown as { phone: { open(url: string): boolean; read(path: string): string } }).phone;
      return {
        links: [await open('http://example.com'), await open('file:///sdcard/x'), await open('javascript:1'), native.open('http://example.com'), native.open('intent:#Intent;end')],
        outside: native.read('/../../shared_prefs/x').slice(0, 1),
        network: await fetch('https://example.com').then((r) => r.ok, () => false),
      };
    });
    expect(outcome).toEqual({ links: [false, false, false, false, false], outside: '!', network: false });
    await page.evaluate(() => { location.href = 'https://example.com/'; });
    await page.waitForTimeout(500);
    expect(page.url()).toBe('https://notebook.invalid/');
  });
});

test('a desk of 100 papers opens, with its highlights and pictures', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'phone-desk-'));
  const there = '/data/local/tmp/notebook-test';
  try {
    writeDesk(join(folder, 'desk'), 100);
    adb(`pm clear ${APP_ID}; rm -rf ${there}`);
    execFileSync(`${process.env['ANDROID_HOME']}/platform-tools/adb`, ['-s', serial, 'push', folder, there]);
    inApp(`mkdir -p files/notebook && cp -r ${there}/desk files/notebook/desk`);
    adb(`rm -rf ${there}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  await start();
  // A first run that was cut short: the desk that is there is opened, not a second one made.
  await page.getByRole('button', { name: 'Start a new desk' }).click();
  await bar('Papers');
  await page.getByRole('button', { name: /^Paper 0:/ }).click();
  await expect(page.locator('.hl-item')).toHaveCount(10);
  const picture = page.locator('.hl-picture');
  await picture.scrollIntoViewIfNeeded();
  await expect(picture.locator('img')).toBeAttached();
  expect(await picture.locator('img').evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth))).toBe(1);
});
