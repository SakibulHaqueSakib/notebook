/** Phone sync through three files: the app with Android's own Files, and a computer's desk service that keeps the same files over adb. */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createDesk } from '../../src/node/desk';
import { listFolder } from '../../src/node/remotes/folder';
import { APP_ID } from '../../src/shared/app';
import type { Desk, Result, SyncState } from '../../src/shared/types';
import { adb, attach, disconnect, files, inApp, kill, open, press } from './device';
import { writeDesk } from './seed';

const NAMES = ['Notebook 1 notes.zip', 'Notebook 2 pictures.zip', 'Notebook 3 from phone.zip'] as const;
const [NOTES, PICTURES, FROM_PHONE] = NAMES;
const MB = 1024 * 1024;
const there = '/sdcard/Lab phone';
const value = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
};
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

let page: Page;
let dir: string;
let computer: Desk;
const onPhone = <T, A>(run: (desk: Desk, arg: A) => Promise<T>, arg: A): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
const start = async () => { page = await open(); };
const button = (name: string) => page.getByRole('button', { name, exact: true });
const ticks = () => page.getByRole('list', { name: 'Files for sync' }).getByText('Chosen').count();

/** What a cloud's own app does: each file keeps its place, and gets the other side's content. */
function toPhone(name: string): void {
  files('push', join(dir, 'cloud', 'Lab phone', name), '/data/local/tmp/box.zip');
  adb(`cat /data/local/tmp/box.zip > "${there}/${name}"; rm /data/local/tmp/box.zip`);
}
function fromPhone(): void {
  files('pull', `${there}/${FROM_PHONE}`, join(dir, 'box.zip'));
  writeFileSync(join(dir, 'cloud', 'Lab phone', FROM_PHONE), readFileSync(join(dir, 'box.zip')));
}
let pictures = '';
async function onComputer(): Promise<SyncState> {
  fromPhone();
  const state = value(await computer.syncNow());
  toPhone(NOTES);
  const { mtimeMs } = statSync(join(dir, 'cloud', 'Lab phone', PICTURES));
  if (pictures !== String(mtimeMs)) toPhone(PICTURES);
  pictures = String(mtimeMs);
  return state;
}
async function settled(): Promise<void> {
  await expect.poll(async () => (await onPhone((d) => d.getSyncState(), null)).status, { timeout: 60_000 }).toBe('idle');
}
/** The user goes to another app and comes back: nothing is pressed. */
async function away(): Promise<void> {
  // To a page that is looked at from here, it is always in front.
  await disconnect();
  adb('input keyevent KEYCODE_HOME');
}
async function back(): Promise<void> {
  adb(`am start -W -n ${APP_ID}/.MainActivity`);
  page = await attach();
}
/** Sync now, after a run that began by itself. */
async function syncPhone(): Promise<void> {
  await expect(async () => { value(await onPhone((d) => d.syncNow(), null)); }).toPass({ timeout: 60_000 });
}
/** Both ways, until both have all. */
async function both(): Promise<void> {
  for (let n = 0; n < 2; n++) {
    await syncPhone();
    await onComputer();
  }
  await syncPhone();
}
async function same(): Promise<string[]> {
  const root = join(dir, 'desk');
  const here = (await listFolder(root)).map((rel) => `${sha256(readFileSync(join(root, rel)))}  ./${rel}`).sort();
  const phone = inApp('cd files/notebook/desk && find . -type f ! -name ".notebook-tmp-*" -exec sha256sum {} +').trim().split('\n').sort();
  expect(phone).toEqual(here);
  return here;
}
const words = async (desk: Desk, id: string) => (await desk.listThoughts()).find((t) => t.id === id)?.body.trim();
const change = async (d: Desk, [id, text]: string[]) => {
  const { version } = (await d.listThoughts()).find((t) => t.id === id)!;
  return (await d.updateThought(id!, { body: { text: text!, version } })).ok;
};
/** In Android's file window. It opens where it was the last time. */
async function pickAll(): Promise<void> {
  await press('Show roots');
  await press(adb('getprop ro.product.model').trim());
  await press('Lab phone');
  await pickThree();
}
async function pickThree(): Promise<void> {
  await press(NOTES.replaceAll('.', '\\.'), true);
  await press(PICTURES.replaceAll('.', '\\.'));
  await press(FROM_PHONE.replaceAll('.', '\\.'));
  await press('Select');
}
/** What the app may use again after a restart. */
const grants = () => adb('dumpsys activity permissions').split('UriPermission{').filter((one) => one.includes(`targetPkg=${APP_ID}\n`) && one.includes('persisted=0x3'));

test.beforeAll(async () => {
  test.setTimeout(120_000);
  dir = mkdtempSync(join(tmpdir(), 'phone-files-'));
  process.env['NOTEBOOK_STATE'] = join(dir, 'state');
  writeDesk(join(dir, 'desk'), 60);
  // A desk like the user's: 80 MB of pictures.
  for (let i = 0; i < 40; i++) writeFileSync(join(dir, 'desk', 'Highlights', 'pictures', `made-up-${i}.png`), randomBytes(2 * MB));
  mkdirSync(join(dir, 'cloud', 'Lab'), { recursive: true });
  computer = createDesk({ who: 'user' });
  value(await computer.openDesk(join(dir, 'desk')));
  value(await computer.updateSettings({ syncMode: 'manual', deviceName: 'Lab computer' }));
  value(await computer.connectStorage({ kind: 'folder', path: join(dir, 'cloud', 'Lab') }));
  value(await computer.setUpPhone());
  adb(`pm clear ${APP_ID}; for app in $(pm list packages documentsui | cut -d: -f2); do pm clear $app; done; rm -rf "${there}"; mkdir -p "${there}"`);
  for (const name of NAMES) toPhone(name);
  pictures = String(statSync(join(dir, 'cloud', 'Lab phone', PICTURES)).mtimeMs);
});
test.afterAll(async () => {
  await disconnect();
  adb(`rm -rf "${there}" /sdcard/ui.xml`);
  rmSync(dir, { recursive: true, force: true });
});
test.describe.configure({ mode: 'serial' });

test('first run: chosen while Android stops the app, stopped while reading 80 MB and while opening, and all of it arrives', async () => {
  test.setTimeout(240_000);
  await start();
  await button('Open your synced desk').click();
  await button('Choose the files').click();
  await expect.poll(() => adb('dumpsys activity activities | grep topResumedActivity || true')).toContain('documentsui');
  await disconnect();
  // A phone with little memory: Android stops the app behind its own window, once it has put its state away.
  await expect.poll(() => adb(`dumpsys activity activities | grep -A40 "Hist.*${APP_ID}" | grep mHaveState || true`)).toContain('mHaveState=true');
  adb(`run-as ${APP_ID} kill -9 $(pidof ${APP_ID})`);
  await pickAll();
  await expect.poll(() => adb(`pidof ${APP_ID} || true`)).not.toBe('');
  page = await attach();
  const reading = page.getByRole('status');
  await expect(reading.or(button('Open desk')).first()).toBeVisible();
  await reading.getByText(/pictures\.zip: \d+ MB/).waitFor({ timeout: 5000 }).catch(() => undefined);
  const wasReading = await reading.isVisible();
  kill();
  await start();
  await expect(button('Open desk')).toBeVisible({ timeout: 60_000 });
  expect(await ticks()).toBe(3);
  expect(grants()).toHaveLength(3);
  await expect(page.getByText(/^8\d\.\d MB in three files\.$/)).toBeVisible();

  const web = () => adb("ps -A -o PID,NAME | grep 'webview:sandboxed'").trim().split(/\s+/)[0]!;
  const memory = (of: string) => Number(/TOTAL PSS:\s+(\d+)/.exec(adb(`dumpsys meminfo ${of}`))?.[1] ?? 0) / 1024;
  const before = [memory(APP_ID), memory(web())];
  await button('Open desk').click();
  await expect(page.getByRole('progressbar')).toBeVisible();
  await expect.poll(() => page.getByRole('progressbar').evaluate((bar: HTMLProgressElement) => bar.value)).toBeGreaterThan(20);
  await button('Cancel').click();
  await expect(page.getByText('Stopped. Tap Open desk to go on from there.')).toBeVisible();
  await button('Open desk').click();
  await expect.poll(() => page.getByRole('progressbar').evaluate((bar: HTMLProgressElement) => bar.value)).toBeGreaterThan(20);
  kill();
  await start();
  const began = Date.now();
  await button('Open desk').click();
  const most = [0, 0];
  const today = page.getByRole('heading', { name: 'Today' });
  while (!await today.isVisible()) {
    [memory(APP_ID), memory(web())].forEach((now, i) => { most[i] = Math.max(most[i]!, now); });
    expect(Date.now() - began).toBeLessThan(120_000);
  }
  console.log(`80 MB: stopped while reading: ${wasReading}; opened in ${Date.now() - began} ms; most MB in memory: app ${Math.round(most[0]!)} (before ${Math.round(before[0]!)}), page ${Math.round(most[1]!)} (before ${Math.round(before[1]!)})`);
  expect(most[0]! - before[0]!).toBeLessThan(150);
  expect(most[1]! - before[1]!).toBeLessThan(300);
  await settled();
  await same();
  expect(inApp('cd files/notebook && find desk .notebook-* -name ".notebook-*" 2>/dev/null || true')).toBe('');
});

test('a change each way, both one note, a removal each way, a new picture: by itself', async () => {
  test.setTimeout(240_000);
  expect(await onPhone(change, ['thought-1', 'From the phone'])).toBe(true);
  // Leaving at once: before the few seconds that sync waits after a change.
  await away();
  await expect.poll(async () => { await onComputer(); return words(computer, 'thought-1'); }, { timeout: 30_000 }).toBe('From the phone');
  await change(computer, ['thought-2', 'From the computer']);
  await onComputer();
  await back();
  await expect.poll(() => onPhone(async (d) => (await d.listThoughts()).find((t) => t.id === 'thought-2')?.body.trim(), null)).toBe('From the computer');

  await change(computer, ['thought-3', 'Computer words']);
  expect(await onPhone(change, ['thought-3', 'Phone words'])).toBe(true);
  await syncPhone();
  await onComputer();
  await both();
  expect(await words(computer, 'thought-3')).toBe('Computer words');
  const conflicts = await onPhone((d) => d.listConflicts(), null);
  expect(conflicts.map((c) => c.copyText)).toEqual([expect.stringContaining('Phone words')]);
  await same();
  // Settled on the phone, both kept.
  const [one] = conflicts;
  value(await onPhone((d, c) => d.resolveConflict(c!.id, 'both', c!.version, c!.copyVersion), one));

  const drop = async (d: Desk, id: string) => {
    const { version } = (await d.listThoughts()).find((t) => t.id === id)!;
    return (await d.removeNote(id, version)).ok;
  };
  expect(await onPhone(drop, 'thought-4')).toBe(true);
  expect(await drop(computer, 'thought-5')).toBe(true);
  writeFileSync(join(dir, 'desk', 'Highlights', 'pictures', 'new.png'), randomBytes(3 * MB));
  await both();
  await same();
  expect(await computer.listConflicts()).toEqual([]);
  // Android gives an app that was left some ten seconds: the whole desk is looked through in a small part of that.
  const took = await onPhone(async (d) => {
    const began = performance.now();
    await d.syncNow();
    return Math.round(performance.now() - began);
  }, null);
  console.log(`A sync of the 80 MB desk with nothing new: ${took} ms`);
  expect(took).toBeLessThan(2500);
  const left = (await computer.listThoughts()).map((t) => t.id);
  expect(left).not.toContain('thought-4');
  expect(left).not.toContain('thought-5');
  expect((await computer.listThoughts()).filter((t) => t.body.includes('words'))).toHaveLength(2);
});

test('stopped by Android again and again while it syncs: nothing is lost or doubled', async () => {
  test.setTimeout(240_000);
  for (const [n, wait] of [30, 90, 180, 300, 450, 700].entries()) {
    expect(await onPhone(change, ['thought-6', `Phone, time ${n}`])).toBe(true);
    await change(computer, ['thought-7', `Computer, time ${n}`]);
    if (n % 2) await onComputer();
    void onPhone((d) => d.syncNow(), null).catch(() => undefined);
    await page.waitForTimeout(wait);
    kill();
    await start();
    await settled();
  }
  await both();
  await same();
  expect(await words(computer, 'thought-6')).toBe('Phone, time 5');
  expect(await onPhone((d) => d.listConflicts(), null)).toEqual([]);
});

test('a file that is taken away, and a permission: named, and chosen again', async () => {
  test.setTimeout(180_000);
  const settings = async () => {
    await page.locator('.rail').getByRole('button', { name: 'More' }).click();
    await page.locator('.rail').getByRole('button', { name: /^Settings/ }).click();
    await expect(page.getByText(/^Last from your computers: Today, \d\d:\d\d\.$/)).toBeVisible();
  };
  await settings();
  await expect(button('Choose the missing file')).toBeHidden();
  adb(`mv "${there}/${NOTES}" "${there}/away.zip"`);
  await button('Sync now').click();
  await expect(page.getByText(`Notebook cannot open ${NOTES} any more. Choose it again.`)).toBeVisible();
  expect(await ticks()).toBe(2);
  adb(`mv "${there}/away.zip" "${there}/${NOTES}"`);
  await change(computer, ['thought-8', 'While it was away']);
  await onComputer();
  await button('Choose the missing file').click();
  await press(NOTES.replaceAll('.', '\\.'));
  await expect(button('Choose the missing file')).toBeHidden({ timeout: 30_000 });
  await expect.poll(() => onPhone(async (d) => (await d.listThoughts()).find((t) => t.id === 'thought-8')?.body.trim(), null)).toBe('While it was away');

  // Android's permission is gone, for all three.
  await page.evaluate(() => { (window as unknown as { phone: { keepDocuments(uris: string): void } }).phone.keepDocuments('[]'); });
  expect(grants()).toHaveLength(0);
  await button('Sync now').click();
  await expect(button('Choose the files')).toBeVisible();
  expect(await ticks()).toBe(0);
  await button('Choose the files').click();
  await pickThree();
  await expect.poll(() => grants().length).toBe(3);
  await expect(page.getByRole('list', { name: 'Files for sync' })).toBeHidden({ timeout: 30_000 });
  await both();
  await same();

  // Disconnected: Android's permissions go too, the desk stays.
  await button('Disconnect').click();
  await expect(button('Choose the files')).toBeVisible();
  expect(grants()).toHaveLength(0);
  await same();
});

test('Open in Zotero without the Zotero app says so', async () => {
  await page.locator('.rail').getByRole('button', { name: /^Papers/ }).click();
  await page.getByRole('button', { name: /^Open Paper 1:.* in Zotero$/ }).first().click();
  await expect(page.getByText('The Zotero app is not on this phone.')).toBeVisible();
});
