import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk, Meeting } from '../../src/shared/types';
import { launch, pick } from './launch';

const desk = <T>(page: Page, run: (desk: Desk, arg: unknown) => Promise<T>, arg: unknown = null): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);

function localIso(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

function localClock(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Capture Electron Notifications without showing OS popups, so tests can inspect and click them. */
async function captureNotifications(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Notification }) => {
    const g = globalThis as unknown as {
      __capturedNotifications?: Array<{ title: string; body: string; emit: (ev: string) => void }>;
    };
    g.__capturedNotifications = [];
    Notification.isSupported = () => true;
    Notification.prototype.show = function (this: { title: string; body: string; emit: (ev: string) => void }) {
      g.__capturedNotifications!.push(this);
    };
  });
}

async function setupDesk(app: ElectronApplication, page: Page, deskDir: string): Promise<void> {
  await pick(app, page, deskDir);
  const created = await desk(page, (d, folder) => d.createDesk(folder as string), deskDir);
  expect(created.ok).toBe(true);
  await desk(page, (d) => d.updateSettings({ setupDone: true }));
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
}

test('turn on from Today, reminder click opens its entry, Not now stays off, and background hide/reopen/off works', async () => {
  const prevFake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  const home = mkdtempSync(join(tmpdir(), 'notebook-rem-e2e-'));
  const deskDir = join(home, 'desk');
  mkdirSync(deskDir, { recursive: true });
  const { app, close } = await launch(home);

  try {
    await captureNotifications(app);
    const page = await app.firstWindow();
    await setupDesk(app, page, deskDir);

    // Empty desk: no reminder prompt yet.
    const prompt = page.getByRole('region', { name: 'Reminders' });
    await expect(prompt).toHaveCount(0);

    // Add a timed meeting starting in 5 minutes (so a 10-minute lead reminder is immediately due once turned on).
    const soon = new Date(Date.now() + 5 * 60_000);
    // Avoid crossing midnight in the next 5 minutes.
    const meetingDate = localIso(soon);
    const meetingTime = localClock(soon);
    const end = new Date(soon.getTime() + 45 * 60_000);
    const meetingEnd = localClock(end);

    const added = await desk(
      page,
      (d, m) => d.addMeeting(m as Parameters<Desk['addMeeting']>[0]),
      { title: 'Group seminar', date: meetingDate, time: meetingTime, end: meetingEnd, place: 'Room 304' },
    );
    expect(added.ok).toBe(true);
    const meeting = (added as { ok: true; value: Meeting }).value;

    // Quiet prompt appears on Today while reminders.on is null.
    await expect(prompt).toBeVisible();
    await expect(prompt).toContainText('Reminders for meetings and due tasks?');

    // Turn on from Today -> prompt disappears and the immediately-due reminder fires.
    await prompt.getByRole('button', { name: 'Turn on' }).click();
    await expect(prompt).toHaveCount(0);
    await expect.poll(() => desk(page, (d) => d.getSettings()).then((s) => s.reminders?.on)).toBe(true);

    // Wait for the scheduler to show the Group seminar reminder, then click it.
    await expect
      .poll(() =>
        app.evaluate(() => {
          const list = (globalThis as unknown as { __capturedNotifications?: Array<{ title: string; body: string }> }).__capturedNotifications ?? [];
          return list.map((n) => ({ title: n.title, body: n.body }));
        }),
      )
      .toEqual(expect.arrayContaining([expect.objectContaining({ title: expect.stringContaining('Group seminar'), body: expect.stringContaining('Room 304') })]));

    await app.evaluate(() => {
      const list = (globalThis as unknown as { __capturedNotifications?: Array<{ title: string; emit: (ev: string) => void }> }).__capturedNotifications ?? [];
      const found = list.find((n) => n.title.includes('Group seminar'));
      found?.emit('click');
    });

    // Clicking the reminder opens Calendar with the meeting's popover.
    await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();
    const pop = page.locator('.cal-popover');
    await expect(pop).toBeVisible();
    await expect(pop).toContainText('Group seminar');
    await expect(pop).toContainText('Room 304');
    expect(meeting.id).toBeTruthy();

    // Open Settings -> Reminders: test controls, Show one now, background on -> close -> reopen -> background off.
    await page.getByRole('button', { name: 'Settings' }).click();
    const remindersSection = page.getByRole('region', { name: 'Reminders' });
    await remindersSection.scrollIntoViewIfNeeded();
    await expect(remindersSection).toBeVisible();

    await remindersSection.getByLabel('Before a meeting or event').selectOption('15');
    await expect.poll(() => desk(page, (d) => d.getSettings()).then((s) => s.reminders?.before)).toBe(15);

    const beforeTry = await app.evaluate(() => {
      return ((globalThis as unknown as { __capturedNotifications?: unknown[] }).__capturedNotifications ?? []).length;
    });
    await remindersSection.getByRole('button', { name: 'Show one now' }).click();
    await expect
      .poll(() =>
        app.evaluate(() => ((globalThis as unknown as { __capturedNotifications?: unknown[] }).__capturedNotifications ?? []).length),
      )
      .toBe(beforeTry + 1);

    // Enable Keep running in the background.
    const bgGroup = remindersSection.getByRole('group', { name: 'Keep running in the background' });
    await bgGroup.getByRole('button', { name: 'On' }).click();
    await expect.poll(() => desk(page, (d) => d.getSettings()).then((s) => s.background)).toBe(true);

    // Closing the window hides it instead of quitting.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.close();
    });
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(false);

    // A second start brings the window back.
    await app.evaluate(({ app: electronApp }) => {
      electronApp.emit('second-instance', {}, [], '');
    });
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(true);

    // Turn Keep running in the background back off.
    await bgGroup.getByRole('button', { name: 'Off' }).click();
    await expect.poll(() => desk(page, (d) => d.getSettings()).then((s) => s.background)).toBe(false);

    // Never wrote an autostart file when unpackaged (and never into real home).
    expect(existsSync(join(home, 'config', 'autostart', 'notebook.desktop'))).toBe(false);

    // Test "Not now" on Today: resets on to null, clicks Not now -> sets on to false and never comes back.
    await desk(page, (d) => d.updateSettings({ reminders: { on: null, before: 10, linked: true, morning: '08:00' } }));
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Today' }).click();
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'Not now' }).click();
    await expect(prompt).toHaveCount(0);
    await expect.poll(() => desk(page, (d) => d.getSettings()).then((s) => s.reminders?.on)).toBe(false);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await expect(prompt).toHaveCount(0);
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
    if (prevFake === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = prevFake;
  }
});

test('the morning time is saved as typed, and a long task beside a note keeps room for its words', async () => {
  const prevFake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  const home = mkdtempSync(join(tmpdir(), 'notebook-rem-time-'));
  const deskDir = join(home, 'desk');
  mkdirSync(deskDir, { recursive: true });
  const { app, close } = await launch(home);
  try {
    const page = await app.firstWindow();
    await setupDesk(app, page, deskDir);
    await desk(page, (d) => d.updateSettings({ reminders: { on: true, before: 10, linked: true, morning: '08:00' } }));
    const nav = (name: string) => page.locator('.rail').getByRole('button', { name: new RegExp(`^${name}`) }).first().click();
    const saved = () => desk(page, async (d) => (await d.getSettings()).reminders?.morning);

    await nav('Settings');
    const time = page.getByLabel('Morning summary time');
    for (const [keys, clock] of [['1030a', '10:30'], ['0730a', '07:30'], ['1145a', '11:45']] as const) {
      await time.click({ position: { x: 12, y: 10 } });
      await page.keyboard.type(keys, { delay: 60 });
      await page.keyboard.press('Enter');
      await expect.poll(saved).toBe(clock);
      await expect(time).toHaveValue(clock);
    }
    // Half emptied, it goes back.
    await time.click({ position: { x: 12, y: 10 } });
    await page.keyboard.press('Backspace');
    await time.blur();
    await expect(time).toHaveValue('11:45');
    expect(await saved()).toBe('11:45');

    await desk(page, async (d) => {
      const made = await d.addMeeting({ title: 'Lab', date: '2026-04-01' });
      if (!made.ok) throw new Error(made.problem.message);
      const note = await d.readNote(made.value.id);
      await d.updateMeeting(made.value.id, { body: { text: '- [ ] send the signed ethics form to the department office before the review', version: note!.version } });
    });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1366, 800));
    await nav('Meetings');
    await page.getByRole('main').getByText('Lab', { exact: true }).first().click();
    const row = page.locator('.note-extra .task-row').first();
    await expect(row).toBeVisible();
    const [whole, words] = await Promise.all([row.boundingBox(), row.locator('.task-text').boundingBox()]);
    expect(words!.width).toBeGreaterThan(whole!.width * 0.8);
    if (process.env['SHOTS']) await page.screenshot({ path: join(process.env['SHOTS'], 'beside.png') });
  } finally {
    await close();
    if (prevFake === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = prevFake;
    rmSync(home, { recursive: true, force: true });
  }
});
