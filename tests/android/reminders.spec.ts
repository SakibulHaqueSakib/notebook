/** Reminders on the phone: shown by Android with the app closed, also after what a restart does, and opened by a tap. */
import { expect, test, type Page } from '@playwright/test';
import { APP_ID } from '../../src/shared/app';
import type { Desk, Result } from '../../src/shared/types';
import { adb, attach, disconnect, files, inApp, open, press } from './device';

let page: Page;
const onPhone = <T, A>(run: (desk: Desk, arg: A) => Promise<T>, arg: A): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
const turn = async (on: boolean) => {
  const done = await onPhone((d, value) => d.updateSettings({ reminders: { on: value, before: 0, linked: true, morning: null } }), on);
  expect(done.ok).toBe(true);
};
/** A meeting that many minutes ahead, by the phone's clock. */
const meeting = (title: string, minutes: number) => onPhone(async (d, [name, ahead]) => {
  const soon = new Date(Date.now() + Number(ahead) * 60_000);
  const made: Result<{ id: string; version: string }> = await d.addMeeting({ title: String(name), date: soon.toLocaleDateString('sv'), time: soon.toTimeString().slice(0, 5) });
  if (!made.ok) throw new Error(made.problem.message);
  return made.value;
}, [title, minutes]);
/** What the app has handed to Android. */
const kept = () => inApp('cat shared_prefs/reminders.xml 2>/dev/null || true');
/** Whether an alarm of the app is waiting. */
const alarm = () => new RegExp(`RTC_WAKEUP #\\d+: Alarm\\{[^\\n]*${APP_ID.replaceAll('.', '\\.')}\\}`).test(adb('dumpsys alarm'));
const shown = () => adb('dumpsys notification --noredact');
/** Only root may send what the system sends. The emulator's image lets the shell be root. */
async function become(command: 'root' | 'unroot', user: string): Promise<void> {
  files(command);
  await expect(async () => { expect(adb('id -u').trim()).toBe(user); }).toPass({ timeout: 30_000 });
}

test.beforeAll(() => { adb(`pm clear ${APP_ID}`); });
test.afterAll(async () => {
  await disconnect();
  adb('cmd statusbar collapse');
});

test('a reminder comes with the app closed, after a restart too, and a tap opens it', async () => {
  test.setTimeout(290_000);
  page = await open();
  await page.getByRole('button', { name: 'Start a new desk' }).click();
  await expect(page.getByRole('button', { name: 'Add first task' })).toBeVisible();
  adb(`pm grant ${APP_ID} android.permission.POST_NOTIFICATIONS`);
  await turn(true);

  // Two to three minutes ahead: all below is done before it is time.
  await meeting('Probe check', 3);
  const cancelled = await meeting('Cancelled call', 3);
  await expect.poll(kept).toContain('Cancelled call');
  expect((await onPhone((d, m) => d.removeNote(m.id, m.version), cancelled)).ok).toBe(true);
  await expect.poll(kept).not.toContain('Cancelled call');
  expect(kept()).toContain('Probe check');
  await expect.poll(alarm).toBe(true);

  // Stopped by force, which takes its alarms as a restart does; then what a restart tells it.
  await disconnect();
  adb(`am force-stop ${APP_ID}`);
  expect(alarm()).toBe(false);
  await become('root', '0');
  adb(`am broadcast --include-stopped-packages -a android.intent.action.BOOT_COMPLETED -n ${APP_ID}/.Reminders`);
  await become('unroot', '2000');
  await expect.poll(alarm).toBe(true);
  expect(shown()).not.toContain('Probe check');

  await expect.poll(shown, { timeout: 200_000, intervals: [2000] }).toContain('Probe check');
  expect(shown()).not.toContain('Cancelled call');
  // The page was not there for any of this.
  expect(adb('dumpsys activity activities | grep topResumedActivity || true')).not.toContain(APP_ID);

  adb('cmd statusbar expand-notifications');
  await press('Probe check[^"]*');
  page = await attach();
  await expect(page.getByRole('dialog', { name: 'Probe check' })).toBeVisible({ timeout: 30_000 });
});

test('turned off: nothing is left with Android', async () => {
  await turn(false);
  await expect.poll(kept).toContain('<string name="list">[]</string>');
  await meeting('Quiet meeting', 3);
  await page.waitForTimeout(5000);
  expect(kept()).not.toContain('Quiet meeting');
  expect(alarm()).toBe(false);
});
