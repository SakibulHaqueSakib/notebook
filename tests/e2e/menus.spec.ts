/** The ⋯ and right-click menus on rows, the + in the left bar, and deleting. On the real desk. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let folder: string;
let fake: string | undefined;
/** Set to keep pictures of the menus, dark and light. */
const SHOTS = process.env['MENU_SHOTS'];

const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);

test.beforeEach(async () => {
  fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  ({ app, close } = await launch());
  page = await app.firstWindow();
  folder = mkdtempSync(join(tmpdir(), 'notebook-menus-'));
  await pick(app, page, join(folder, 'desk'));
  await desk(async (d, path) => {
    await d.createDesk(path);
    await d.updateSettings({ setupDone: true });
  }, join(folder, 'desk'));
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
});

test.afterEach(async () => {
  await close();
  rmSync(folder, { recursive: true, force: true });
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
});

const nav = (name: RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
const button = (name: string) => page.getByRole('button', { name, exact: true });
const item = (name: string) => page.getByRole('menuitem', { name, exact: true });
const title = () => page.getByRole('textbox', { name: 'Title' });
const shot = async (name: string) => {
  if (!SHOTS) return;
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => (document.documentElement.dataset['theme'] = t), theme);
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) });
  }
  await page.evaluate(() => delete document.documentElement.dataset['theme']);
};

test('the menu of a row: by ⋯, right click and keyboard; deleting opens the neighbour', async () => {
  await desk(async (d) => {
    for (const title of ['Third thought', 'Second thought', 'First thought']) await d.addThought({ title, body: 'Words.' });
  });
  await nav(/^Thoughts/);
  const rows = page.getByRole('navigation', { name: 'Thoughts' });
  await expect(title()).toHaveValue(/./);
  const names = await rows.locator('.note-list-title').allTextContents();
  const [first, second, third] = names as [string, string, string];
  await expect(title()).toHaveValue(first);

  // The keyboard: arrows go round, Home and End, Escape gives the focus back.
  const more = button(`Actions for ${second}`);
  await more.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: `Actions for ${second}` });
  await expect(menu.getByRole('menuitem')).toHaveText(['Rename', 'Add to work…', 'Add to calendar…', 'Older versions', 'New thought', 'Delete thought…']);
  await expect(item('Rename')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(item('Delete thought…')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(item('Rename')).toBeFocused();
  await page.keyboard.press('End');
  await expect(item('Delete thought…')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();

  // The menu key of a keyboard, on the row itself.
  await rows.getByRole('button', { name: new RegExp(`^${second}`) }).focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(rows.getByRole('button', { name: new RegExp(`^${second}`) })).toBeFocused();

  // A press outside closes it; the ⋯ pressed again too.
  await more.click();
  await page.getByRole('heading', { level: 1 }).click();
  await expect(menu).toBeHidden();
  await more.click();
  await more.click();
  await expect(menu).toBeHidden();

  // The right button, near the bottom corner: the menu stays in the window.
  const row = rows.getByRole('button', { name: new RegExp(`^${second}`) });
  await row.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await shot('row-menu');
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await page.keyboard.press('Escape');
  await row.dispatchEvent('contextmenu', { clientX: size.width - 2, clientY: size.height - 2 });
  const box = (await menu.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);

  // Deleting a row that is not open leaves the open one.
  await item('Delete thought…').click();
  await expect(page.getByRole('dialog')).toContainText('bring it back for 90 days');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(rows.locator('.note-list-title')).toHaveText([first, third]);
  await expect(title()).toHaveValue(first);

  // Deleting the open one opens its neighbour.
  await button('More').click();
  await item('Delete thought…').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(title()).toHaveValue(third);
  await expect(rows.locator('.note-list-title')).toHaveText([third]);

  // Rename goes to the title.
  await button(`Actions for ${third}`).click();
  await item('Rename').click();
  await expect(title()).toBeFocused();
});

test('the + and the right button add by place; tasks are deleted with undo', async () => {
  // + in the left bar: a new one, with the cursor in its title.
  const bar = page.getByRole('navigation', { name: 'Screens' });
  await bar.getByRole('button', { name: /^Meetings/ }).hover();
  await shot('rail-plus');
  for (const [add, name] of [['New thought', /^Untitled thought$/], ['New meeting', /^Meeting /], ['New work', /^Untitled work$/], ['New draft', /^Untitled draft$/]] as const) {
    await button(add).first().click();
    await expect(title()).toBeFocused();
    await expect(title()).toHaveValue(name);
  }
  await page.keyboard.type('Invented report');
  await expect.poll(async () => (await desk((d) => d.listDrafts()))[0]?.title).toBe('Invented report');

  // Papers come from Zotero: the + goes to the collections, and says so when there are none.
  // The message goes by itself after some seconds: look for it from the start.
  const said = expect(page.getByText('No Zotero collections yet.')).toBeVisible();
  await button('Add papers from Zotero').click();
  await expect(page.getByRole('heading', { level: 1, name: 'My papers' })).toBeVisible();
  await said;

  // The right button on the bar, and on the empty part of a list.
  await bar.getByRole('button', { name: /^Thoughts/ }).click({ button: 'right' });
  await item('New thought').click();
  await expect(title()).toBeFocused();
  await nav(/^Meetings/);
  await page.getByRole('navigation', { name: 'Meetings' }).click({ button: 'right', position: { x: 40, y: 300 } });
  await item('New meeting').click();
  await expect.poll(async () => (await desk((d) => d.listMeetings())).length).toBe(2);

  // A status from the menu of a work card.
  await nav(/^Work/);
  await button('Actions for Untitled work').click();
  await shot('work-menu');
  // Nothing for axe to find with a menu open.
  await page.evaluate(readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8'));
  const problems = await page.evaluate(async () => {
    const { axe } = window as unknown as { axe: typeof import('axe-core') };
    return (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] })).violations.map((v) => v.id);
  });
  expect(problems).toEqual([]);
  await page.getByRole('menuitemradio', { name: 'Now' }).click();
  await expect.poll(async () => (await desk((d) => d.listWork()))[0]?.status).toBe('now');

  // A task: date, delete, undo.
  await desk(async (d) => {
    await d.addTask({ text: 'Order seals' });
    await d.addTask({ text: 'Call the lab' });
  });
  await nav(/^Tasks/);
  const tasks = async () => (await desk((d) => d.listTasks({}))).map((t) => t.text).sort();
  await page.getByText('Order seals', { exact: true }).click({ button: 'right' });
  await shot('task-menu');
  await item('Set a date…').click();
  const date = page.getByRole('dialog').getByRole('textbox', { name: 'Due date' });
  await date.fill('2030-05-17');
  await date.press('Enter');
  await expect.poll(async () => (await desk((d) => d.listTasks({}))).find((t) => t.text === 'Order seals')?.due).toBe('2030-05-17');
  await button('Actions for Order seals').click();
  await item('Delete task').click();
  await expect.poll(tasks).toEqual(['Call the lab']);
  await shot('task-deleted');
  await button('Undo').click();
  await expect.poll(tasks).toEqual(['Call the lab', 'Order seals']);
  // And by key.
  await button('Actions for Call the lab').click();
  await item('Delete task').click();
  await expect.poll(tasks).toEqual(['Order seals']);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(tasks).toEqual(['Call the lab', 'Order seals']);
});
