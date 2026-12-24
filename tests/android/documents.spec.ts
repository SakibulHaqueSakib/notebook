import { expect, test, type Page } from '@playwright/test';
import type { Phone } from '../../src/android/native';
import { APP_ID } from '../../src/shared/app';
import { adb, disconnect, inApp, open, press } from './device';

interface NativeWindow {
  phone: Phone;
  documentDone(id: number, answer: string, problem: string): void;
  documentProgress(id: number, bytes: number): void;
  response?: string;
  bytes?: number;
}

async function equip(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as NativeWindow;
    w.documentDone = (_, answer, problem) => { w.response = problem ? '!' + problem : answer; };
    w.documentProgress = (_, bytes) => { w.bytes = bytes; };
  });
}

async function answer(page: Page) {
  await expect.poll(() => page.evaluate(() => (window as unknown as NativeWindow).response), { timeout: 60000 }).toBeDefined();
  return page.evaluate(() => (window as unknown as NativeWindow).response!);
}

async function call(page: Page, op: 'fetch' | 'store' | 'release' | 'stamp', uri: string) {
  await page.evaluate(({ op, uri }) => {
    const w = window as unknown as NativeWindow;
    delete w.response;
    w.phone.document(700, op, uri, '/state/stream.zip');
  }, { op, uri });
  return answer(page);
}

test('Files: read 80 MB, stop, restart, write in place and lose a grant', async () => {
  test.setTimeout(300000);
  adb(`pm clear ${APP_ID}; for p in $(pm list packages documentsui | cut -d: -f2); do pm clear $p; done`);
  const pictures = '/sdcard/Download/Notebook93.zip';
  adb(`mkdir -p /sdcard/Download; dd if=/dev/zero of=${pictures} bs=1048576 count=80; am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://${pictures}`);
  try {
    let page = await open();
    await equip(page);
    await page.evaluate(() => (window as unknown as NativeWindow).phone.chooseDocuments(701));
    await press('Show roots');
    await press('Downloads');
    await press('Notebook93.zip');
    const reply = await answer(page);
    expect(reply).toMatch(/^\["content:/);
    const [uri] = JSON.parse(reply) as [string];
    expect(await call(page, 'stamp', uri)).toMatch(/^83886080:/);
    const stopped = call(page, 'fetch', uri).catch(() => '');
    await expect.poll(() => page.evaluate(() => (window as unknown as NativeWindow).bytes ?? 0), { timeout: 60000 }).toBeGreaterThan(0);
    await disconnect();
    adb('am force-stop ' + APP_ID);
    await stopped;
    page = await open();
    await equip(page);
    expect(await call(page, 'fetch', uri)).toBe('');
    expect(inApp('stat -c %s files/notebook/state/stream.zip').trim()).toBe('83886080');
    inApp('echo small > files/notebook/state/stream.zip');
    expect(await call(page, 'store', uri)).toBe('');
    expect(adb('cat ' + pictures)).toBe('small\n');
    await disconnect();
    adb('am force-stop ' + APP_ID);
    page = await open();
    await equip(page);
    expect(await call(page, 'stamp', uri)).toMatch(/^6:/);
    expect(await call(page, 'release', uri)).toBe('');
    expect(await call(page, 'stamp', uri)).toMatch(/^!/);
  } finally {
    await disconnect();
    adb('rm -f ' + pictures);
  }
});
