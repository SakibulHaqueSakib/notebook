/**
 * The last corrections before 1.1.0, on a real desk: what is typed or asked for is saved once, in the right place, and
 * nothing is made that nobody asked for.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let folder: string;
let root: string;
let fake: string | undefined;

const desk = <T>(run: (desk: Desk, arg: never) => Promise<T>, arg: unknown = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const files = () => {
  try { return readdirSync(join(root, 'Meetings')).sort(); } catch { return []; }
};
const add = (meeting: object) => desk(async (d, m) => {
  const r = await d.addMeeting(m);
  if (!r.ok) throw new Error(r.problem.message);
  return r.value;
}, meeting);
const get = (id: string) => desk((d, x) => d.getMeeting(x), id);
const tasks = () => desk((d) => d.listTasks({ includeDone: true }));
const coming = () => desk((d, range: [string, string]) => d.listCalendar(...range), [day(0), day(40)]);
const dialog = () => page.getByRole('dialog', { name: 'Add to calendar' });
const editDialog = () => page.getByRole('dialog', { name: 'Edit calendar entry' });
const popover = () => page.locator('.cal-popover');
const chip = (date: string, title: string) => page.locator(`[data-cal-entry-date="${date}"]`, { hasText: title }).first();

async function list() {
  await page.keyboard.press('ControlOrMeta+0');
  await page.getByRole('button', { name: 'List', exact: true }).click();
}
async function openMeeting(title: string) {
  await page.keyboard.press('ControlOrMeta+6');
  await page.locator('.note-list-item', { hasText: title }).first().click();
  await expect(page.locator('.editor-title-input')).toHaveValue(title);
}

test.beforeEach(async () => {
  fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  ({ app, close } = await launch());
  page = await app.firstWindow();
  folder = mkdtempSync(join(tmpdir(), 'notebook-last-'));
  root = join(folder, 'desk');
  await pick(app, page, root);
  await desk(async (d, path) => {
    await d.createDesk(path);
    await d.updateSettings({ setupDone: true });
  }, root);
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
});

test.afterEach(async () => {
  await close();
  rmSync(folder, { recursive: true, force: true });
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
});

test('Change this date makes the note only on Save', async () => {
  const series = await add({ event: true, title: 'Gym', date: day(1), time: '18:00', repeat: 'FREQ=WEEKLY' });
  await list();
  await chip(day(8), 'Gym').click();
  await popover().getByRole('button', { name: 'Change this date' }).click();
  await expect(editDialog()).toBeVisible();
  await expect(editDialog().locator('input[type=date]').first()).toHaveValue(day(8));
  await page.keyboard.press('Escape');
  await chip(day(8), 'Gym').click();
  await popover().getByRole('button', { name: 'Change this date' }).click();
  await editDialog().getByRole('button', { name: 'Save' }).click();
  await expect(editDialog()).toBeHidden();
  expect(files()).toHaveLength(1);

  await chip(day(8), 'Gym').click();
  await popover().getByRole('button', { name: 'Change this date' }).click();
  await editDialog().getByLabel('Place').fill('Pool');
  await editDialog().getByRole('button', { name: 'Save' }).click();
  await expect(editDialog()).toBeHidden();
  expect(files()).toHaveLength(2);
  expect((await coming()).slice(0, 2).map((e) => [e.date, e.time, e.place ?? ''])).toEqual([[day(1), '18:00', ''], [day(8), '18:00', 'Pool']]);
  expect((await get(series.id))!.place).toBeUndefined();
});

test('Quick add does not save a repeat whose end is missing or too early', async () => {
  await page.keyboard.press('ControlOrMeta+n');
  const quick = page.getByRole('dialog', { name: 'Quick add' });
  await quick.getByRole('button', { name: 'Meeting' }).click();
  await quick.getByLabel('Title').fill('Stand-up');
  await quick.getByLabel('Repeat', { exact: true }).selectOption('FREQ=DAILY');
  await quick.getByLabel('Repeat ends').selectOption('until');
  await quick.getByRole('button', { name: 'Save' }).click();
  await expect(quick.getByRole('alert')).toHaveText('Choose an end date.');
  await quick.locator('input[type=date]').last().fill(day(-3));
  await quick.getByRole('button', { name: 'Save' }).click();
  await expect(quick.getByRole('alert')).toHaveText('The end is before the first date.');
  expect(files()).toHaveLength(0);
  await quick.locator('input[type=date]').last().fill(day(3));
  await quick.getByRole('button', { name: 'Save' }).click();
  await expect(quick).toBeHidden();
  expect((await desk((d) => d.listMeetings()))[0]!.repeat).toBe(`FREQ=DAILY;UNTIL=${day(3).replaceAll('-', '')}`);
});

test('a typed time is saved when the screen changes or the window closes; an untouched one follows the desk', async () => {
  const meeting = await add({ title: 'Review', date: day(1), time: '14:00' });
  const time = async () => (await get(meeting.id))!.time;
  await openMeeting('Review');
  const start = page.getByLabel('Start time');

  // Changed elsewhere while the cursor is in the untouched field.
  await start.focus();
  await desk(async (d, id: string) => {
    await d.updateMeeting(id, { time: '16:30', version: (await d.getMeeting(id))!.version });
  }, meeting.id);
  await expect(start).toHaveValue('16:30');
  await page.locator('.editor-title-input').click();
  await page.waitForTimeout(400);
  expect(await time()).toBe('16:30');

  // Typed, then another screen by keyboard.
  await start.fill('10:15');
  await page.keyboard.press('ControlOrMeta+1');
  await expect.poll(time).toBe('10:15');

  // Typed, then the window goes away.
  await openMeeting('Review');
  await start.fill('11:45');
  await page.reload();
  await expect.poll(time).toBe('11:45');
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
});

test('a double click does a popover action once', async () => {
  const id = '11111111-2222-3333-4444-555555555555';
  mkdirSync(join(root, 'Calendar'), { recursive: true });
  writeFileSync(join(root, 'Calendar', `${id}.json`), JSON.stringify({
    version: 1, id, name: 'Lab', color: 0, from: 'google', device: 'other', first: day(-60), last: day(300),
    events: [{ title: 'Seminar', start: day(2), end: day(2) }, { title: 'Viva', start: day(3), end: day(3) }],
  }) + '\n');
  await list();
  await chip(day(2), 'Seminar').click();
  await popover().getByRole('button', { name: 'Make task' }).dblclick();
  await chip(day(3), 'Viva').click();
  await popover().getByRole('button', { name: 'Make meeting notes' }).dblclick();
  await expect(page.getByRole('heading', { level: 1, name: 'Meetings' })).toBeVisible();
  await page.waitForTimeout(500);
  expect((await tasks()).map((t) => t.text)).toEqual(['Seminar']);
  expect(files()).toEqual(['Viva.md']);
});

test('an action that ends late leaves the entry opened meanwhile alone', async () => {
  await add({ title: 'Viva', date: day(3), event: true });
  // As on a slow computer.
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    const own = handlers.get('desk:addTask')!;
    handlers.set('desk:addTask', async (...args) => { await new Promise((done) => setTimeout(done, 1500)); return own(...args); });
  });
  const id = '11111111-2222-3333-4444-555555555555';
  mkdirSync(join(root, 'Calendar'), { recursive: true });
  writeFileSync(join(root, 'Calendar', `${id}.json`), JSON.stringify({
    version: 1, id, name: 'Lab', color: 0, from: 'google', device: 'other', first: day(-60), last: day(300),
    events: [{ title: 'Colloquium', start: day(4), end: day(4) }],
  }) + '\n');
  await list();
  await chip(day(4), 'Colloquium').click();
  await popover().getByRole('button', { name: 'Make task' }).click();
  await chip(day(3), 'Viva').click();
  await expect.poll(async () => (await tasks()).length).toBe(1);
  await page.waitForTimeout(300);
  await expect(popover()).toContainText('Viva');
});

test('Stop repeating twice in a row says nothing went wrong', async () => {
  await add({ title: 'Standup', date: day(1), repeat: 'FREQ=WEEKLY' });
  await openMeeting('Standup');
  await page.getByText('More dates').click();
  await page.getByRole('button', { name: 'Stop repeating' }).dblclick();
  await page.waitForTimeout(500);
  await expect(page.locator('.toast')).toContainText('Stopped repeating.');
});

test('removing one date of a series in Meetings leaves the date out, and Undo brings the note back', async () => {
  const series = await add({ title: 'Standup', date: day(1), repeat: 'FREQ=WEEKLY' });
  const written = await desk((d, a: [string, string]) => d.writeOccurrence(...a), [series.id, day(8)]);
  expect(written.ok).toBe(true);
  await page.keyboard.press('ControlOrMeta+6');
  // The written date is the newest note, so the first row.
  const row = page.locator('.note-list-item', { hasText: 'Standup' }).first();
  await row.click();
  await expect(page.getByText(/Part of/)).toBeVisible();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Delete/ }).click();
  const ask = page.getByRole('dialog', { name: 'Delete meeting' });
  await expect(ask).toContainText('Only this date goes. The series stays.');
  await ask.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => files().length).toBe(1);
  expect((await coming()).map((e) => e.date)).not.toContain(day(8));
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => files().length).toBe(2);
  expect((await coming()).filter((e) => e.date === day(8))).toHaveLength(1);
});

test('New keeps its words, a click on another day takes that day, and changes of an entry are offered again', async () => {
  await page.keyboard.press('ControlOrMeta+0');
  const newButton = page.getByRole('button', { name: 'New', exact: true });
  await newButton.click();
  await dialog().getByRole('button', { name: 'Entry' }).click();
  await dialog().getByLabel('Title').fill('Long title typed once');
  await page.keyboard.press('Escape');
  await newButton.click();
  await expect(dialog().getByLabel('Title')).toHaveValue('Long title typed once');
  await page.keyboard.press('Escape');

  // Another window, closed with words of its own, does not take these away.
  const entry = await add({ event: true, title: 'Dentist', date: day(0), place: 'Town' });
  await chip(day(0), 'Dentist').click();
  await popover().getByRole('button', { name: 'Change' }).click();
  await editDialog().getByLabel('Place').fill('Harbour');
  await page.keyboard.press('Escape');

  const other = day(0).endsWith('-15') ? day(1) : `${day(0).slice(0, 8)}15`;
  await page.locator(`[data-cal-day="${other}"]`).click({ position: { x: 10, y: 10 } });
  await expect(dialog().getByLabel('Title')).toHaveValue('Long title typed once');
  await expect(dialog().locator('input[type=date]').first()).toHaveValue(other);
  await dialog().getByLabel('Title').fill('');
  await page.keyboard.press('Escape');
  await newButton.click();
  await expect(dialog().getByLabel('Title')).toHaveValue('');
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+0');
  await chip(day(0), 'Dentist').click();
  await popover().getByRole('button', { name: 'Change' }).click();
  await expect(editDialog().getByLabel('Place')).toHaveValue('Town');
  await editDialog().getByRole('button', { name: 'Bring them back' }).click();
  await expect(editDialog().getByLabel('Place')).toHaveValue('Harbour');
  await editDialog().getByRole('button', { name: 'Save' }).click();
  await expect(editDialog()).toBeHidden();
  expect((await get(entry.id))!.place).toBe('Harbour');
  await chip(day(0), 'Dentist').click();
  await popover().getByRole('button', { name: 'Change' }).click();
  await expect(editDialog().getByRole('button', { name: 'Bring them back' })).toHaveCount(0);
});

test('a task from Add to calendar goes to the note it came from, without a date', async () => {
  await desk((d) => d.addWork({ title: 'Chapter 2' }));
  await page.keyboard.press('ControlOrMeta+4');
  await page.getByRole('button', { name: /Chapter 2/ }).first().click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add to calendar…' }).click();
  await dialog().getByRole('button', { name: 'Task', exact: true }).click();
  await expect(dialog().getByLabel('Add to').locator('option:checked')).toHaveText('Chapter 2');
  await dialog().getByRole('button', { name: 'Save' }).click();
  await expect(dialog()).toBeHidden();
  expect((await tasks()).map((t) => [t.text, t.due, t.source.kind])).toEqual([['Chapter 2', null, 'work']]);
});

test('a task for a past meeting has no date', async () => {
  await add({ title: 'Old talk', date: day(-3) });
  await list();
  await page.getByRole('button', { name: 'Previous' }).click();
  await chip(day(-3), 'Old talk').click();
  await popover().getByRole('button', { name: 'Add task' }).click();
  await dialog().getByLabel('Title').fill('Send slides');
  await dialog().getByRole('button', { name: 'Save' }).click();
  await expect(dialog()).toBeHidden();
  expect((await tasks()).map((t) => [t.text, t.due, t.source.kind])).toEqual([['Send slides', null, 'meeting']]);
});

test('the first note of a series says what a change does', async () => {
  await add({ title: 'Seminar', date: day(1), repeat: 'FREQ=WEEKLY' });
  await openMeeting('Seminar');
  await expect(page.getByText('Date, time and place change the whole series.')).toBeVisible();
});

test('search opens the next date of a repeating entry', async () => {
  await add({ event: true, title: 'Yoga class', date: day(-200), repeat: 'FREQ=WEEKLY' });
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox', { name: /Search notes/ }).fill('Yoga class');
  await expect(page.locator('#cmdk-list [role="option"]').first().locator('.cmdk-item-meta')).toHaveText('Entry');
  await page.keyboard.press('Enter');
  // 200 days back in weeks: the next one is in three days.
  await expect(popover()).toContainText(new Date(`${day(3)}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
});
