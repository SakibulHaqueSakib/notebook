/**
 * Everyday polish, on the fake desk. Problems the fake desk cannot make (offline, sync error,
 * removals, a broken note) are made by replacing the answers in the main process.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk, SyncState } from '../../src/shared/types';
import { launch } from './launch';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let fake: string | undefined;

/** Call the desk from the page, as the screens do. */
const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
const nav = (name: RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
const editor = () => page.getByRole('textbox', { name: 'Note text' });

/** From now on the desk gives this answer. */
const answer = (channel: string, value: unknown) =>
  app.evaluate(
    ({ ipcMain, BrowserWindow }, [name, fixed]) => {
      ipcMain.removeHandler(name);
      ipcMain.handle(name, () => fixed);
      BrowserWindow.getAllWindows()[0]!.webContents.send('desk:changed');
    },
    [channel, value] as const,
  );

test.beforeEach(async () => {
  fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '1';
  ({ app, close } = await launch());
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 860 });
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
});

test.afterEach(async () => {
  await close();
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
});

test('Today fits one 1600x860 screen', async () => {
  const doNow = page.getByRole('region', { name: 'Do now' });
  const dated = doNow.getByRole('list').first().getByRole('listitem');
  const undated = doNow.getByRole('list').nth(1).getByRole('listitem');
  await expect(dated).toHaveCount(6);
  await expect(doNow.getByRole('heading', { name: 'No date yet' })).toBeVisible();
  await expect(undated).toHaveCount(5);
  await expect(page.getByRole('region', { name: 'Working on' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('region', { name: 'Coming up' })).toBeInViewport({ ratio: 1 });
  const spare = () => page.locator('.screen-scroll').evaluate((el) => el.clientHeight - el.scrollHeight);
  expect(await spare()).toBeGreaterThanOrEqual(0);
  await expect(page.getByText('Loose', { exact: true })).toHaveCount(0);

  const all = (await desk((d) => d.overview())).doNow.length;
  await page.getByRole('button', { name: `Show all ${all} tasks to do now` }).click();
  await expect(dated).toHaveCount(all);
  const none = (await desk((d) => d.listTasks({}))).filter((t) => !t.due).length;
  await page.getByRole('button', { name: `Show all ${none} tasks with no date` }).click();
  await expect(undated).toHaveCount(none);
});

test('dates: no mm/dd/yyyy, the picker works with the keyboard', async () => {
  await desk((d) => d.addTask({ text: 'No date yet' }));
  await nav(/^Tasks/);
  const add = page.getByRole('button', { name: 'Due date for No date yet: Add date' });
  await expect(add).toHaveCSS('opacity', '0');
  await add.focus();
  await expect(add).toHaveCSS('opacity', '1');
  await expect(page.locator('input[type=date]:not(.date-native)')).toHaveCount(0);

  await nav(/^Meetings/);
  const meeting = (await desk((d) => d.listMeetings()))[0]!;
  const button = page.getByRole('button', { name: /^Date: \d{1,2} [A-Z][a-z]{2,3}/ });
  const next = new Date(`${meeting.date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const saved = async () => (await desk((d) => d.listMeetings())).find((m) => m.id === meeting.id)?.date;
  // Nothing tells when the system's picker is open. On a busy computer the keys can come too early: once more then.
  await expect(async () => {
    if (await saved() === meeting.date) {
      await page.keyboard.press('Escape');
      await button.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(500);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
    }
    await expect.poll(saved, { timeout: 1500 }).toBe(next.toISOString().slice(0, 10));
  }).toPass({ timeout: 15_000 });
  await expect(button).toBeFocused();
});

test('the editor hides marks away from the cursor and ticks boxes; the text stays', async () => {
  const body = '## Plan\n\n**Bold** and [a link](https://example.invalid/x).\n\n> Quoted\n\n- A point\n\n- [ ] Order seals due:2030-01-02\n- [x] Done thing\n';
  await desk((d) => d.addMeeting({ title: 'Marks', date: '2030-01-01', body: '' }));
  await desk(async (d, text) => {
    const m = (await d.listMeetings()).find((x) => x.title === 'Marks')!;
    await d.updateMeeting(m.id, {
      body: { text, version: m.version },
    });
  }, body);
  const stored = async () => (await desk((d) => d.listMeetings())).find((m) => m.title === 'Marks')!.body;
  await nav(/^Meetings/);
  await page.getByRole('button', { name: /^Marks/ }).click();
  await expect(editor()).toContainText('Plan');
  await expect(editor()).not.toContainText('##');
  await expect(editor()).not.toContainText('**');
  await expect(editor()).not.toContainText('example.invalid');
  await expect(editor().locator('.cm-h2')).toHaveText('Plan');
  await expect(editor().locator('.cm-quote')).toHaveText('Quoted');
  await expect(editor()).toContainText('• A point');
  await expect(editor().getByRole('checkbox')).toHaveCount(2);
  expect(await stored()).toBe(body);

  // The line with the cursor shows its marks.
  await editor().getByText('Plan').click();
  await expect(editor()).toContainText('## Plan');
  await expect(editor()).not.toContainText('**');

  await editor().getByRole('checkbox', { name: 'In text: Order seals' }).click();
  await expect.poll(stored).toMatch(/- \[x\] Order seals due:2030-01-02 done:\d{4}-\d{2}-\d{2}\n/);
  await editor().getByRole('checkbox', { name: 'In text: Order seals' }).click();
  await expect.poll(stored).toBe(body);
});

test('link a similar paper by typing', async () => {
  await nav(/^Papers/);
  const papers = await desk((d) => d.listPapers({}));
  const other = papers.find((p) => p.id === 'paper-5')!;
  await page.getByRole('button', { name: papers[0]!.title, exact: true }).click();
  const find = page.getByRole('searchbox', { name: 'Find a paper to link' });
  await find.fill('nothing like this');
  await expect(page.getByText('No paper matches.')).toBeVisible();
  // Author and year together.
  await find.fill(`${other.authors[0]!.split(' ')[1]} ${other.year}`);
  await find.press('ArrowDown');
  await expect(page.locator('.link-choice').first()).toBeFocused();
  await find.fill(other.title);
  await find.press('Enter');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await desk((d) => d.getPaper({ id: 'paper-0' })))?.similar.map((p) => p.id)).toContain('paper-5');
});

test('a broken note is one quiet line', async () => {
  await answer('desk:listBrokenFiles', [{ path: 'Meetings/Odd.md', message: 'The properties cannot be read.' }]);
  await expect(page.getByText('A note could not be read.')).toBeVisible();
  await expect(page.getByText('Meetings/Odd.md')).toBeHidden();
  await page.getByText('Show details').click();
  await expect(page.getByText('Meetings/Odd.md')).toBeVisible();
});

for (const [screen, list] of [
  ['meeting', 'listMeetings'],
  ['thought', 'listThoughts'],
] as const) {
  test(`remove a ${screen}, asked once`, async () => {
    await nav(new RegExp(`^${screen}s`, 'i'));
    const count = () => page.evaluate(async (l) => (await (window as unknown as { desk: Desk }).desk[l]()).length, list);
    const before = await count();
    const title = await page.getByRole('textbox', { name: 'Title' }).inputValue();
    const open = async () => {
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('menuitem', { name: `Delete ${screen}…` }).click();
    };
    await open();
    await page.getByRole('button', { name: 'Keep it' }).click();
    expect(await count()).toBe(before);
    await open();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(count).toBe(before - 1);
    await expect(page.getByRole('textbox', { name: 'Title' })).not.toHaveValue(title);
    await expect(page.getByText('not saved yet')).toHaveCount(0);
  });
}

test('offline, sync error and removals to approve', async () => {
  const state: SyncState = { status: 'offline', lastSyncAt: null, problem: null, removals: null, conflicts: 0 };
  await answer('desk:getSyncState', state);
  await expect(page.getByRole('status').filter({ hasText: 'Offline. Everything here still works.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry sync' })).toBeVisible();

  await answer('desk:getSyncState', { ...state, status: 'error', problem: { code: 'storage', message: 'The folder is full.' } });
  await expect(page.getByRole('alert').filter({ hasText: 'Sync stopped. The folder is full.' })).toBeVisible();
  await page.getByRole('button', { name: 'Open sync settings' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

  await app.evaluate(({ ipcMain }) => {
    const approved: unknown[] = [];
    Object.assign(globalThis, { approved });
    ipcMain.removeHandler('desk:approveRemovals');
    ipcMain.handle('desk:approveRemovals', (_event, id) => {
      approved.push(id);
      return { ok: false, problem: { code: 'busy', message: 'Sync is already running.' } };
    });
  });
  await answer('desk:getSyncState', {
    ...state,
    status: 'needsApproval',
    removals: { runId: 'run-1', paths: ['Meetings/Old one.md', 'Thoughts/Old two.md'] },
  });
  await nav(/^Today/);
  await expect(page.getByText('Sync stopped before removing 2 files.')).toBeVisible();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await page.getByRole('button', { name: 'Remove 2 files' }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { approved: unknown[] }).approved)).toEqual(['run-1']);
  await expect(page.getByText('Sync is already running.')).toBeVisible();
});

test('words that will not save can be copied', async () => {
  await nav(/^Meetings/);
  await expect(editor()).toBeVisible();
  await answer('desk:updateMeeting', { ok: false, problem: { code: 'storage', message: 'The disk is full.' } });
  await editor().click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('Keep me safe.');
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  // Test apps side by side share one clipboard: another may write in between. Then once more.
  await expect(async () => {
    await app.evaluate(({ clipboard }) => clipboard.writeText(''));
    await page.getByRole('dialog').getByRole('button', { name: 'Copy' }).click();
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 1000 }).toContain('Keep me safe.');
  }).toPass();
});
