/** The emulator that `npm run android:test` started, and the app in it. */
import { execFileSync } from 'node:child_process';
import { _android, expect, type AndroidDevice, type Page } from '@playwright/test';
import { APP_ID } from '../../src/shared/app';

const serial = process.env['ANDROID_SERIAL']!;
const program = `${process.env['ANDROID_HOME']}/platform-tools/adb`;
export const adb = (command: string) => execFileSync(program, ['-s', serial, 'shell', command], { encoding: 'utf8' });
export const files = (...command: string[]) => execFileSync(program, ['-s', serial, ...command], { maxBuffer: 32 * 1024 * 1024 });
export const inApp = (command: string) => adb(`run-as ${APP_ID} sh -c '${command}'`);

let device: AndroidDevice | undefined;
export const disconnect = async () => { await device?.close().catch(() => undefined); device = undefined; };
/**
 * The app's page as it is, without bringing the app to the front.
 * Playwright reads which app a page belongs to once, when it first sees its debugger socket: after a restart that
 * reading can come out wrong, and that device object then waits for ever. A new one reads again. Three times,
 * each said in the log: a page that does not start still fails. `again`: before each new try.
 */
export async function attach(again: () => void = () => undefined): Promise<Page> {
  for (let n = 1; ; n++) {
    await disconnect();
    device = (await _android.devices({ port: Number(process.env['ANDROID_ADB_SERVER_PORT'] ?? 5037) })).find((d) => d.serial() === serial)!;
    try {
      const page = await (await device.webView({ pkg: APP_ID }, { timeout: 20_000 })).page();
      page.setDefaultTimeout(10_000);
      return page;
    } catch (error) {
      const seen = `App process: ${adb(`pidof ${APP_ID} || true`).trim() || 'none'}. Debugger sockets: ${adb('grep -a devtools_remote /proc/net/unix || true').trim() || 'none'}`;
      if (n === 3) throw new Error(`The app's page did not come in three tries. ${seen}`, { cause: error });
      console.log(`The app's page did not come (try ${n} of 3). ${seen}\n${String(error)}`);
      again();
    }
  }
}
const start = () => { adb(`am start -W -n ${APP_ID}/.MainActivity`); };
export async function open(): Promise<Page> {
  start();
  return attach(start);
}
/** As Android does it: without a word to the app. */
export function kill(): void {
  adb(`run-as ${APP_ID} kill -9 $(pidof ${APP_ID}); while pidof ${APP_ID} || dumpsys activity activities 2>/dev/null | grep "topResumedActivity.*${APP_ID}" >/dev/null; do sleep 0.1; done`);
}
/** Press something in one of Android's own screens or another app, such as the file picker. */
export async function press(words: string, hold = false): Promise<void> {
  await expect(async () => {
    const seen = adb('uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; cat /sdcard/ui.xml').split('<node ');
    const found = seen.find((node) => new RegExp(`(text|content-desc)="${words}"`).test(node) && node.includes('enabled="true"'));
    const [left, top, right, bottom] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(found ?? '')!.slice(1).map(Number) as [number, number, number, number];
    const place = `${(left + right) / 2} ${(top + bottom) / 2}`;
    adb(hold ? `input swipe ${place} ${place} 1200` : `input tap ${place}`);
  }).toPass({ timeout: 20_000, intervals: [300] });
}
