/**
 * Older versions, the narrow paper page, readable dates and the agent setup, on the real desk in a
 * throwaway folder. `SHOTS=1` also saves pictures of them.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mcpSetup } from '../../src/agent/setup';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let folder: string;
let fake: string | undefined;

const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
const nav = (name: RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
const button = (name: string) => page.getByRole('button', { name, exact: true });
const item = (name: string) => page.getByRole('menuitem', { name, exact: true });
const editor = () => page.getByRole('textbox', { name: 'Note text' });

async function shot(name: string) {
  if (!process.env['SHOTS']) return;
  const before = page.viewportSize()!;
  for (const width of [1000, 1600]) {
    await page.setViewportSize({ width, height: 860 });
    for (const theme of ['light', 'dark'] as const) {
      await desk((d, t) => d.updateSettings({ theme: t as 'light' }), theme);
      await page.waitForTimeout(400);
      await page.screenshot({ path: resolve('.agents/shots', `${name}-${width}-${theme}.png`) });
    }
  }
  await desk((d) => d.updateSettings({ theme: 'system' }));
  await page.setViewportSize(before);
}

test.beforeEach(async () => {
  fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  ({ app, close } = await launch());
  page = await app.firstWindow();
  // What an AppImage sets: an invented program path, so no path of this computer is in a picture.
  // Only once the window is up: at start it would mean a real AppImage without its sandbox.
  await app.evaluate(() => void (process.env['APPIMAGE'] = '/opt/notebook/Notebook.AppImage'));
  await page.setViewportSize({ width: 1600, height: 860 });
  folder = mkdtempSync(join(tmpdir(), 'notebook-restore-'));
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

test('bring back a removed meeting, then an older version of it', async () => {
  await desk((d) => d.addMeeting({ title: 'Probe review', body: '## Notes\n\nSeals leak.\n' }));
  await nav(/^Meetings/);
  await button('More').click();
  await item('Delete meeting…').click();
  await expect(page.getByRole('dialog')).toContainText('bring it back for 90 days');
  await shot('remove');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(async () => (await desk((d) => d.listMeetings())).length).toBe(0);

  await page.keyboard.press('ControlOrMeta+,');
  await button('Older versions').click();
  await page.getByRole('searchbox', { name: 'Search older versions' }).fill('nothing like this');
  await expect(page.getByText('Nothing matches.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search older versions' }).fill('probe removed');
  await page.getByRole('button', { name: /^Probe review.*Removed.*Not on your desk/ }).click();
  await expect(page.getByRole('region', { name: 'Preview' })).toContainText('Seals leak.');
  await shot('older-versions');
  await button('Restore').click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Probe review');
  await expect(editor()).toContainText('Seals leak.');

  // Change it, then go back from the note's own menu.
  await editor().click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('Added later.');
  await button('More').click();
  await shot('note-menu');
  await item('Older versions').click();
  await page.getByRole('button', { name: /^Probe review.*· Changed ·/ }).first().click();
  await expect(page.getByRole('region', { name: 'Preview' })).not.toContainText('Added later.');
  await button('Restore').click();
  await expect(editor()).toContainText('Seals leak.');
  await expect(editor()).not.toContainText('Added later.');
  const versions = await desk(async (d) => Promise.all((await d.listHistory(null)).map((v) => d.readOldVersion(v.id))));
  expect(versions.some((v) => v!.text.includes('Added later.'))).toBe(true);
});

test('dates in a note read as words; the file keeps them', async () => {
  const body = '- [ ] Order seals due:2030-01-02\n- [x] Sent done:2030-01-03\n\nRaw `due:2030-01-04` stays.\n';
  await desk((d, text) => d.addMeeting({ title: 'Dates', body: text }), body);
  await nav(/^Meetings/);
  await expect(editor()).toContainText('Order seals due 2 Jan 2030');
  await expect(editor()).toContainText('Sent done 3 Jan 2030');
  await expect(editor()).toContainText('due:2030-01-04');
  await shot('dates');
  await editor().getByText('Order seals').click();
  await expect(editor()).toContainText('due:2030-01-02');
  await button('Read').click();
  const read = page.locator('.note-text');
  await expect(read).toContainText('Order seals due 2 Jan 2030');
  await expect(read).toContainText('due:2030-01-04');
  expect((await desk((d) => d.listMeetings()))[0]!.body).toBe(body);
});

test('a narrow paper page has two tabs and remembers the last', async () => {
  const root = (await desk((d) => d.getSettings())).folder!;
  writeFileSync(join(root, 'Papers', 'p.md'), '---\nid: p1\ntitle: Invented probe drift\nstatus: reading\n---\n## My notes\n\nUseful.\n');
  const mine = page.getByRole('region', { name: 'My notes' });
  const theirs = page.getByRole('region', { name: 'Imported notes' });
  const tabs = page.getByRole('group', { name: 'Part of the paper' });
  const open = async () => {
    await nav(/^Papers/);
    await button('Invented probe drift').click();
  };
  await open();
  await expect(tabs).toBeHidden();
  await expect(mine).toBeVisible();
  await expect(theirs).toBeVisible();

  await page.setViewportSize({ width: 1199, height: 800 });
  await expect(theirs).toBeVisible();
  await expect(mine).toBeHidden();
  await shot('paper-highlights');
  await tabs.getByRole('button', { name: 'My notes' }).click();
  await expect(theirs).toBeHidden();
  for (const name of ['My notes', 'To do', 'Similar papers', 'References to explore']) {
    await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
  }
  await shot('paper-notes');
  await nav(/^Today/);
  await open();
  await expect(tabs.getByRole('button', { name: 'My notes' })).toHaveAttribute('aria-pressed', 'true');
  await expect(mine).toBeVisible();
});

test('settings show the setup of this program for each client', async () => {
  await desk((d) => d.updateSettings({ agentAccess: 'read' }));
  await page.keyboard.press('ControlOrMeta+,');
  const setup = mcpSetup('/opt/notebook/Notebook.AppImage');
  for (const [name, text] of [['Claude Code', setup.claudeCode], ['Claude Desktop', setup.claudeDesktop], ['Codex', setup.codex], ['Antigravity', setup.antigravity], ['Other apps', setup.claudeDesktop]] as const) {
    // Test apps side by side share one clipboard: another may write in between. Then once more.
    await expect(async () => {
      await app.evaluate(({ clipboard }) => clipboard.writeText(''));
      await page.getByRole('group', { name: 'Set up' }).getByRole('button', { name, exact: true }).click();
      await button(`Copy ${name} setup`).click();
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 1000 }).toBe(text);
    }).toPass();
  }
  await page.getByRole('heading', { name: 'AI agents' }).scrollIntoViewIfNeeded();
  await shot('agent-setup');
});

test('a work item and a paper are removed and brought back; search finds old words', async () => {
  await desk(async (d) => {
    const work = await d.addWork({ title: 'Rig rebuild', status: 'now', body: 'Gaskets are torn.' });
    if (!work.ok) throw new Error();
    await d.updateWork(work.value.id, { body: { text: 'Fixed now.', version: work.value.version } });
  });
  const root = (await desk((d) => d.getSettings())).folder!;
  writeFileSync(join(root, 'Papers', 'sealed.md'), '---\nid: paper-sealed\ntitle: Sealed probes\nstatus: reading\n---\n## My notes\nKeep this.\n');
  writeFileSync(join(root, 'Highlights', 'sealed.json'), JSON.stringify({ paperId: 'paper-sealed', importedAt: '2026-01-01T00:00:00Z', tags: [], annotations: [] }));

  await nav(/^Work/);
  await button('Rig rebuild').click();
  await button('More').click();
  await item('Delete work…').click();
  await expect(page.getByRole('dialog')).toContainText('bring it back for 90 days');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(async () => (await desk((d) => d.listWork())).length).toBe(0);

  await nav(/^Papers/);
  await page.getByRole('button', { name: /Sealed probes/ }).first().click();
  await button('More').click();
  await item('Delete paper…').click();
  await expect(page.getByRole('dialog')).toContainText('highlights');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(async () => (await desk((d) => d.listPapers({}))).length).toBe(0);
  expect(existsSync(join(root, 'Highlights', 'sealed.json'))).toBe(false);

  await page.keyboard.press('ControlOrMeta+,');
  await button('Older versions').click();
  const search = page.getByRole('searchbox', { name: 'Search older versions' });
  // A word only an older version holds, beside one from its title.
  await search.fill('rig gaskets');
  await page.getByRole('button', { name: /^Rig rebuild/ }).click();
  await expect(page.getByRole('region', { name: 'Preview' })).toContainText('Gaskets are torn.');
  await button('Restore').click();
  await expect(editor()).toContainText('Gaskets are torn.');

  await page.keyboard.press('ControlOrMeta+,');
  await button('Older versions').click();
  await search.fill('keep this');
  await page.getByRole('button', { name: /^Sealed probes.*Removed/ }).click();
  await button('Restore').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sealed probes' })).toBeVisible();
  await expect.poll(() => existsSync(join(root, 'Highlights', 'sealed.json'))).toBe(true);
});

test('a date can be typed beside the picker', async () => {
  await desk((d) => d.addTask({ text: 'Order seals' }));
  await nav(/^Tasks/);
  const field = () => page.getByRole('textbox', { name: 'Due date for Order seals' });
  const due = async () => (await desk((d) => d.listTasks({})))[0]!.due;
  await field().focus();
  await field().fill('2030-03-04');
  await page.keyboard.press('Enter');
  await expect.poll(due).toBe('2030-03-04');
  await expect(field()).toHaveValue('4 Mar 2030');
  // Not a date: the words stay and nothing changes.
  await field().fill('soonish');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(field()).toHaveValue('soonish');
  expect(await due()).toBe('2030-03-04');
  await field().focus();
  await page.keyboard.press('Escape');
  await expect(field()).toHaveValue('4 Mar 2030');
  await field().fill('');
  await field().blur();
  await expect.poll(due).toBeNull();

  // In quick add, Enter takes the date first and saves second.
  await page.keyboard.press('ControlOrMeta+n');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Task', exact: true }).fill('Call the workshop');
  const date = dialog.getByRole('textbox', { name: 'Due date' });
  await date.fill('not a date');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeVisible();
  await date.fill('6 May 2030');
  await date.press('Enter');
  await expect(dialog).toBeVisible();
  await date.press('Enter');
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await desk((d) => d.listTasks({}))).find((t) => t.text === 'Call the workshop')?.due).toBe('2030-05-06');
});
