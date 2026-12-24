/** The main path on a phone: start, write, tick, be stopped by Android at the worst moment, and find everything again. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _android, expect, test, type AndroidDevice, type Page } from '@playwright/test';
import { APP_ID } from '../../src/shared/app';
import { createDesk } from '../../src/node/desk';
import type { Desk, Result, Shell } from '../../src/shared/types';
import { writeDesk } from './seed';

type AppWindow = typeof globalThis & { desk: Desk; shell: Shell; goBack: () => boolean };
const serial = process.env['ANDROID_SERIAL']!;
const adb = (command: string) =>
  execFileSync(`${process.env['ANDROID_HOME']}/platform-tools/adb`, ['-s', serial, 'shell', command], { encoding: 'utf8' });
const files = (...command: string[]) => execFileSync(`${process.env['ANDROID_HOME']}/platform-tools/adb`, ['-s', serial, ...command], { maxBuffer: 32 * 1024 * 1024 });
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
  adb(`run-as ${APP_ID} kill -9 $(pidof ${APP_ID}); while pidof ${APP_ID} || dumpsys activity activities 2>/dev/null | grep "topResumedActivity.*${APP_ID}" >/dev/null; do sleep 0.1; done`);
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
    await page.getByRole('button', { name: /^Drift after rain/ }).click();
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
    await page.getByRole('button', { name: /^Drift after rain/ }).click();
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
      const native = (window as unknown as { phone: { open(url: string): boolean; read(path: string, from: number, length: number): string } }).phone;
      return {
        links: [await open('ftp://example.com'), await open('file:///sdcard/x'), await open('javascript:1'), native.open('ftp://example.com'), native.open('intent:#Intent;end')],
        outside: native.read('/../../shared_prefs/x', 0, 10).slice(0, 1),
        network: await fetch('https://example.com').then((r) => r.ok, () => false),
      };
    });
    expect(outcome).toEqual({ links: [false, false, false, false, false], outside: '!', network: false });
    await page.evaluate(() => { location.href = 'https://example.com/'; });
    await page.waitForTimeout(500);
    expect(page.url()).toBe('https://notebook.invalid/');
  });
});

test('overlay, font weight and theme changes keep the page, screen and words', async () => {
  const overlay = 'com.android.theme.font.notoserifsource';
  const beforeNight = /Night mode: yes/.test(adb('cmd uimode night')) ? 'yes' : 'no';
  const nextNight = beforeNight === 'yes' ? 'no' : 'yes';
  adb(`pm clear ${APP_ID}`);
  await start();
  const mark = () => page.evaluate(() => { (window as unknown as { kept?: number }).kept = 1; });
  const kept = () => page.evaluate(() => (window as unknown as { kept?: number }).kept);
  const configLog = () => adb('logcat -d -s ActivityTaskManager:I');
  try {
    // Same CONFIG_ASSETS_PATHS (0x80000000) change that SystemUI fires after boot and on wallpaper or theme changes.
    await expect(page.getByRole('button', { name: 'Start a new desk' })).toBeVisible();
    await mark();
    adb('logcat -c');
    adb(`cmd overlay enable ${overlay}`);
    await expect.poll(configLog).toContain('Config changes=80000000');
    await page.waitForTimeout(300);
    expect(await kept()).toBe(1);
    await page.getByRole('button', { name: 'Start a new desk' }).click();
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
    expect(inApp('ls -d files/notebook/desk*').trim()).toBe('files/notebook/desk');

    // On a note screen while typing: overlay, bold text (fontWeightAdjustment) and dark mode must not recreate the page.
    await menu('Thoughts');
    await page.getByRole('button', { name: 'New thought' }).click();
    await page.locator('dialog').getByRole('textbox').first().fill('After theme change');
    await page.locator('dialog').getByRole('button', { name: 'Save' }).click();
    await page.locator('.cm-content').click();
    await page.keyboard.type('Before change. ');
    adb('logcat -c');
    adb(`cmd overlay disable ${overlay}`);
    adb('settings put secure font_weight_adjustment 300');
    adb(`cmd uimode night ${nextNight}`);
    await expect.poll(configLog).toContain('Config changes=80000000');
    await expect.poll(configLog).toContain('Config changes=10000000');
    await expect.poll(configLog).toContain('Config changes=200');
    await page.waitForTimeout(300);
    expect(await kept()).toBe(1);
    await expect(page.locator('.cm-content')).toContainText('Before change.');
    await page.keyboard.type('Still on the same page.');
    await expect(page.locator('.cm-content')).toContainText('Before change. Still on the same page.');
    await expect.poll(() => inApp('cat files/notebook/desk/*/*After*')).toContain('Still on the same page.');
  } finally {
    adb(`cmd overlay disable ${overlay} >/dev/null 2>&1; settings put secure font_weight_adjustment 0; cmd uimode night no`);
  }
});

/** RGB hex (`#rrggbb`) of one pixel on the emulator screen, via raw `screencap`. */
function screenPixel(x: number, y: number): string {
  const raw = files('exec-out', 'screencap');
  const width = raw.readUInt32LE(0);
  const height = raw.readUInt32LE(4);
  const header = raw.length - width * height * 4;
  const py = y < 0 ? height + y : y;
  const offset = header + (py * width + x) * 4;
  return '#' + raw.subarray(offset, offset + 3).toString('hex');
}

test('dark mode follows the phone and Settings (System, Light, Dark) with matching system bars', async () => {
  adb(`pm clear ${APP_ID}`);
  adb('cmd uimode night no');
  try {
    await start();
    // Playwright overrides prefers-color-scheme to "light" by default; clear it to test the real WebView.
    await page.emulateMedia({ colorScheme: null });
    await page.getByRole('button', { name: 'Start a new desk' }).click();
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
    const state = () => page.evaluate(() => ({
      prefersDark: matchMedia('(prefers-color-scheme: dark)').matches,
      scheme: getComputedStyle(document.documentElement).colorScheme,
    }));
    const bars = () => ({ top: screenPixel(20, 12), bottom: screenPixel(20, -12) });
    const shots = process.env['ANDROID_SHOTS'];
    const snap = (name: string) => { if (shots) writeFileSync(join(shots, `${name}.png`), files('exec-out', 'screencap', '-p')); };

    // System light + Theme = Same as system
    await expect.poll(state).toEqual({ prefersDark: false, scheme: 'light' });
    await expect.poll(bars).toEqual({ top: '#ffffff', bottom: '#efece5' });
    snap('today-light');

    // Live toggle to system dark: WebView sees prefers-color-scheme: dark and bars turn dark.
    adb('cmd uimode night yes');
    await expect.poll(state).toEqual({ prefersDark: true, scheme: 'dark' });
    await expect.poll(bars).toEqual({ top: '#1c1b18', bottom: '#10100e' });
    snap('today-dark');

    // Settings -> Light while system is dark, including after a cold restart (regression check for #fff).
    await menu('Settings');
    const group = page.getByRole('group', { name: 'Theme' });
    await group.getByRole('button', { name: 'Light', exact: true }).click();
    await expect.poll(state).toEqual({ prefersDark: true, scheme: 'light' });
    await expect.poll(bars).toEqual({ top: '#ffffff', bottom: '#efece5' });
    snap('settings-light-under-sysdark');

    adb(`am force-stop ${APP_ID}`);
    await start();
    await page.emulateMedia({ colorScheme: null });
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
    await expect.poll(state).toEqual({ prefersDark: true, scheme: 'light' });
    await expect.poll(bars).toEqual({ top: '#ffffff', bottom: '#efece5' });

    // System light + Settings -> Dark
    adb('cmd uimode night no');
    await menu('Settings');
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Dark', exact: true }).click();
    await expect.poll(state).toEqual({ prefersDark: false, scheme: 'dark' });
    await expect.poll(bars).toEqual({ top: '#1c1b18', bottom: '#10100e' });
    snap('settings-dark-under-syslight');

    // Back to Same as system (light), then cold start in system dark.
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Same as system', exact: true }).click();
    await expect.poll(state).toEqual({ prefersDark: false, scheme: 'light' });
    await expect.poll(bars).toEqual({ top: '#ffffff', bottom: '#efece5' });

    adb('cmd uimode night yes');
    adb(`am force-stop ${APP_ID}`);
    await start();
    await page.emulateMedia({ colorScheme: null });
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
    await expect.poll(state).toEqual({ prefersDark: true, scheme: 'dark' });
    await expect.poll(bars).toEqual({ top: '#1c1b18', bottom: '#10100e' });
  } finally {
    adb('cmd uimode night no');
  }
});

test('a desk of 100 papers opens, with its highlights and pictures', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'phone-desk-'));
  const there = '/data/local/tmp/notebook-test';
  try {
    writeDesk(join(folder, 'desk'), 100);
    adb(`pm clear ${APP_ID}; rm -rf ${there}`);
    files('push', folder, there);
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
  // Rows get their real height as they come into view, so the first scroll can stop short.
  await expect(async () => {
    await picture.scrollIntoViewIfNeeded();
    await expect(picture.locator('img')).toBeAttached({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
  expect(await picture.locator('img').evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth))).toBe(1);
});

/** Press something in one of Android's own screens, such as the file picker. */
async function press(words: string): Promise<void> {
  await expect(async () => {
    const seen = adb('uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; cat /sdcard/ui.xml').split('<node ');
    const found = seen.find((node) => new RegExp(`(text|content-desc)="${words}"`).test(node) && node.includes('enabled="true"'));
    const [left, top, right, bottom] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(found ?? '')!.slice(1).map(Number) as [number, number, number, number];
    adb(`input tap ${(left + right) / 2} ${(top + bottom) / 2}`);
  }).toPass({ timeout: 20_000, intervals: [300] });
}
const onPhone = <T, A>(run: (desk: Desk, arg: A) => Promise<T>, arg: A): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
const value = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
};

/** A PDF of one empty page. */
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Size 4/Root 1 0 R>>\n%%EOF';

test('the computer\'s desk comes over as a copy, is used by touch, and changes go both ways', async () => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'phone-copy-'));
  const copy = join(dir, 'Notebook.zip');
  const there = '/sdcard/Download/Notebook.zip';
  process.env['NOTEBOOK_STATE'] = join(dir, 'state');
  const computer = createDesk({ who: 'user' });
  const thought = async (id: string) => (await computer.listThoughts()).find((t) => t.id === id)!;
  const write = async (id: string, text: string) => {
    const { version } = await thought(id);
    value(await computer.updateThought(id, { body: { text, version } }));
  };
  const give = async () => {
    value(await computer.saveCopy(copy));
    adb(`rm -f /sdcard/Download/Notebook*.zip`);
    files('push', copy, there);
  };
  try {
    writeDesk(join(dir, 'desk'), 40);
    mkdirSync(join(dir, 'tex'));
    writeFileSync(join(dir, 'tex', 'main.tex'), '\\documentclass{article}\n\\begin{document}Invented\\end{document}');
    writeFileSync(join(dir, 'tex', 'main.pdf'), PDF);
    value(await computer.openDesk(join(dir, 'desk')));
    const draft = value(await computer.addDraft({ title: 'Invented paper' })).id;
    value(await computer.linkDraftFolder(draft, join(dir, 'tex')));
    value(await computer.keepDraftVersion(draft, 'Sent to Sam'));
    await give();
    // The picker too: it opens where it was used last.
    adb(`pm clear ${APP_ID}; for app in $(pm list packages documentsui | cut -d: -f2); do pm clear $app; done`);
    await start();

    await test.step('first run: bring in the copy', async () => {
      await page.getByRole('button', { name: 'Bring in a copy' }).click();
      await press('Show roots');
      await press('Downloads');
      await press('Notebook.zip');
      await expect(page.getByText(/^\d+ files to bring in\.$/)).toBeVisible();
      await page.getByRole('button', { name: 'Bring in', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible({ timeout: 30_000 });
      expect(await onPhone(async (d) => [(await d.listThoughts()).length, (await d.listPapers({})).length], null)).toEqual([14, 40]);
    });

    await test.step('graph: tap picks, a second tap opens, two fingers zoom', async () => {
      await bar('Papers');
      await page.getByRole('button', { name: 'Graph', exact: true }).click();
      const box = (await page.locator('.graph-canvas').boundingBox())!;
      const touch = await page.context().newCDPSession(page);
      const send = (type: string, ...points: [number, number][]) =>
        touch.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: points.map(([x, y], id) => ({ x: box.x + x, y: box.y + y, id })) });
      const tap = async (x: number, y: number) => { await send('touchStart', [x, y]); await send('touchEnd'); };
      const look = () => page.locator('.graph-canvas').evaluate((el: HTMLCanvasElement) => el.toDataURL());
      const picked = page.getByRole('region', { name: 'Picked' });
      let spot: [number, number] | null = null;
      for (let y = 60; !spot && y < box.height - 60; y += 25) {
        for (let x = 40; !spot && x < box.width - 40; x += 25) {
          await tap(x, y);
          if (await picked.getByRole('button', { name: 'Open', exact: true }).isVisible()) spot = [x, y];
          else if (await picked.isVisible()) await picked.getByRole('button', { name: 'Close' }).click();
        }
      }
      expect(spot).not.toBeNull();
      const name = await picked.getByRole('heading').innerText();
      const before = await look();
      const [cx, cy] = [box.width / 2, 120];
      await send('touchStart', [cx - 30, cy], [cx + 30, cy]);
      for (let by = 40; by <= 90; by += 10) await send('touchMove', [cx - by, cy], [cx + by, cy]);
      await send('touchEnd');
      await expect.poll(look).not.toBe(before);
      await expect(picked.getByRole('heading')).toHaveText(name);
      for (let by = 90; by >= 30; by -= 10) await send(by === 90 ? 'touchStart' : 'touchMove', [cx - by, cy], [cx + by, cy]);
      await send('touchEnd');
      await tap(...spot!);
      await expect(page.getByRole('heading', { name })).toBeVisible();
    });

    await test.step('a kept version of a draft opens as a PDF', async () => {
      await menu('Drafts');
      await page.getByRole('button', { name: /^Invented paper/ }).click();
      await expect(page.getByText('Make PDF')).toBeHidden();
      await page.getByRole('button', { name: 'PDF of Sent to Sam' }).click();
      await expect(page.locator('.pdf-page-box canvas')).toBeVisible();
      back();
      await expect(page.getByRole('heading', { name: 'Kept versions' })).toBeVisible();
    });

    const change = async (d: Desk, [id, text]: string[]) => {
      const { version } = (await d.listThoughts()).find((t) => t.id === id)!;
      return (await d.updateThought(id!, { body: { text: text!, version } })).ok;
    };
    await test.step('both change: the phone\'s copy joins on the computer', async () => {
      expect(await onPhone(change, ['thought-1', 'From the phone'])).toBe(true);
      expect(await onPhone(change, ['thought-2', 'Phone words'])).toBe(true);
      await write('thought-2', 'Computer words');
      await write('thought-3', 'From the computer');
      adb('rm -f /sdcard/Download/Notebook*.zip');
      await menu('Settings');
      await page.getByRole('button', { name: 'Save a copy' }).click();
      await press('(SAVE|Save)');
      await expect(page.getByText('Copy saved.')).toBeVisible({ timeout: 30_000 });
      files('pull', there, copy);
      expect(value(await computer.previewCopy(copy))).toMatchObject({ download: 1, differ: 1 });
      value(await computer.bringCopy(copy, null));
      expect((await thought('thought-1')).body.trim()).toBe('From the phone');
      expect((await thought('thought-2')).body.trim()).toBe('Computer words');
      expect((await thought('thought-3')).body.trim()).toBe('From the computer');
      expect((await computer.listConflicts()).map((c) => c.copyText)).toEqual([expect.stringContaining('Phone words')]);
    });

    await test.step('and back, shared from another app: nothing lost, and no new conflict', async () => {
      await give();
      const share = () => {
        adb(`content call --method scan_file --uri content://media --arg ${there} >/dev/null 2>&1; true`);
        const id = /_id=(\d+), _display_name=Notebook\.zip/.exec(adb('content query --uri content://media/external/downloads --projection _id:_display_name'))![1];
        const uri = `content://media/external/downloads/${id}`;
        // Between apps Android passes the right to read along by itself; from here only for the data.
        adb(`am start -a android.intent.action.SEND -d ${uri} -t application/zip --eu android.intent.extra.STREAM ${uri} --grant-read-uri-permission -n ${APP_ID}/.MainActivity`);
      };
      share();
      const dialog = page.getByRole('dialog', { name: 'Bring in a copy' });
      await expect(dialog.getByText('3 files to bring in.')).toBeVisible();
      await dialog.getByRole('button', { name: 'Bring in', exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 30_000 });
      const all = await onPhone(async (d) => ({ thoughts: (await d.listThoughts()).map((t) => t.body.trim()), conflicts: (await d.listConflicts()).length }), null);
      expect(all.thoughts).toEqual(expect.arrayContaining(['From the phone', 'Computer words', 'From the computer']));
      expect(all.conflicts).toBe(1);
      share();
      await expect(dialog.getByText('Nothing new in this copy.')).toBeVisible();
      back();
      await expect(dialog).toBeHidden();
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    adb('rm -f /sdcard/Download/Notebook*.zip /sdcard/ui.xml');
  }
});
