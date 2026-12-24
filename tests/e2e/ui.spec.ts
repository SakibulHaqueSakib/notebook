/**
 * The main screens, in the built app. Each test adds its own data through the bridge, so it runs on
 * the fake desk (default) and on the real one (`NOTEBOOK_FAKE=0`, in a throwaway folder).
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

process.env['NOTEBOOK_FAKE'] ??= '1';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let folder: string;

/** Call the desk from the page, as the screens do. */
const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);

test.beforeEach(async () => {
  ({ app, close } = await launch());
  page = await app.firstWindow();
  folder = mkdtempSync(join(tmpdir(), 'notebook-ui-'));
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
});

const goTo = async (screen: string) => {
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: new RegExp(`^${screen}`) }).click();
  await expect(page.getByRole('heading', { level: 1, name: screen })).toBeVisible();
};
const tasks = () => desk((d) => d.listTasks({ includeDone: true }));
const taskNamed = async (text: string) => (await tasks()).find((t) => t.text === text);
const workNamed = async (title: string) => (await desk((d) => d.listWork())).find((w) => w.title === title);
const meetingNamed = async (title: string) => (await desk((d) => d.listMeetings())).find((m) => m.title === title);
const editor = () => page.getByRole('textbox', { name: 'Note text' });

test('add a task, give it a date, tick it', async () => {
  // An empty desk shows a welcome instead of the task box.
  await expect(page.getByRole('heading', { name: 'Your desk is ready' })).toHaveCount(
    process.env['NOTEBOOK_FAKE'] === '1' ? 0 : 1,
  );
  await desk((d) => d.addThought({ body: 'Something already here' }));
  await page.getByRole('textbox', { name: 'Add a task' }).fill('Order new filter paper');
  await page.keyboard.press('Enter');
  await expect.poll(() => taskNamed('Order new filter paper')).toBeTruthy();
  await expect(page.getByRole('textbox', { name: 'Add a task' })).toHaveValue('');

  await page.keyboard.press('ControlOrMeta+2');
  await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
  // What the system picker would set.
  const row = page.getByRole('listitem').filter({ hasText: 'Order new filter paper' });
  await row.locator('input[type=date]').fill('2030-05-17');
  await expect(row.getByRole('button', { name: /17 May 2030/ })).toBeVisible();
  await expect.poll(async () => (await taskNamed('Order new filter paper'))?.due).toBe('2030-05-17');

  const box = page.getByRole('checkbox', { name: 'Order new filter paper' });
  await box.focus();
  await page.keyboard.press('Space');
  await expect.poll(async () => (await taskNamed('Order new filter paper'))?.done).toBe(true);
  await expect(box).toBeHidden();
  await page.getByRole('checkbox', { name: /Show completed/ }).check();
  await expect(box).toBeChecked();
});

test('move work with arrow keys, the status menu and dragging', async () => {
  await desk((d) => d.addWork({ title: 'Rebuild the flow rig', status: 'now' }));
  await goTo('Work');
  const column = (name: string) => page.getByRole('region', { name, exact: true });
  const card = (name: string) => column(name).getByRole('button', { name: 'Rebuild the flow rig', exact: true });

  await card('Now').focus();
  await page.keyboard.press('ArrowRight');
  // The focus goes with the card, so it can be moved on.
  await expect(card('Next')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(card('Later')).toBeFocused();
  await expect.poll(async () => (await workNamed('Rebuild the flow rig'))?.status).toBe('later');

  await page.getByRole('combobox', { name: 'Status of Rebuild the flow rig' }).selectOption('done');
  await expect(card('Done')).toBeVisible();
  await expect.poll(async () => (await workNamed('Rebuild the flow rig'))?.finished).toBeTruthy();

  await column('Done').locator('li', { hasText: 'Rebuild the flow rig' }).dragTo(column('Now'));
  await expect(card('Now')).toBeVisible();
  await expect.poll(async () => (await workNamed('Rebuild the flow rig'))?.finished).toBeNull();
});

test('edit a meeting: typed words are saved, also when the window goes', async () => {
  await desk((d) => d.addMeeting({ title: 'Rig review', body: '## Notes\n\n' }));
  await goTo('Meetings');
  await page.getByRole('button', { name: /^Rig review/ }).click();

  await editor().click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('Pump leaks at the second joint.');
  await expect.poll(async () => (await meetingNamed('Rig review'))?.body).toContain('second joint.');

  await page.getByRole('textbox', { name: 'With' }).pressSequentially('Sam, Lee');
  await expect(page.getByRole('textbox', { name: 'With' })).toHaveValue('Sam, Lee');
  await expect.poll(async () => (await meetingNamed('Rig review'))?.with).toEqual(['Sam', 'Lee']);

  // Leave at once, before the pause that saves.
  await editor().click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' Order a seal.');
  await page.keyboard.press('ControlOrMeta+1');
  await expect.poll(async () => (await meetingNamed('Rig review'))?.body).toContain('Order a seal.');

  // Reload at once: the same road a closing window takes.
  await goTo('Meetings');
  await editor().click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' Ask Sam.');
  await page.reload();
  await expect.poll(async () => (await meetingNamed('Rig review'))?.body).toContain('Ask Sam.');
});

test('dates on a meeting and a work item are saved; a note can be removed', async () => {
  await desk((d) => d.addMeeting({ title: 'Dated', date: '2030-01-01' }));
  await desk((d) => d.addWork({ title: 'Timed', status: 'now' }));
  const date = () => page.locator('.props-strip input[type=date]').first();

  await goTo('Meetings');
  await page.getByRole('button', { name: /^Dated/ }).click();
  await date().fill('2030-02-03');
  await expect.poll(async () => (await meetingNamed('Dated'))?.date).toBe('2030-02-03');
  await expect(page.getByRole('button', { name: /^Date: 3 Feb 2030/ })).toBeVisible();

  await goTo('Work');
  await page.getByRole('button', { name: 'Timed', exact: true }).click();
  await date().fill('2030-02-04');
  await expect.poll(async () => (await workNamed('Timed'))?.started).toBe('2030-02-04');

  await goTo('Meetings');
  await page.getByRole('button', { name: /^Dated/ }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete meeting…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => meetingNamed('Dated')).toBeUndefined();
});

test('a change from elsewhere never drops typed words', async () => {
  await desk((d) => d.addMeeting({ title: 'Two places', body: 'Start.' }));
  await goTo('Meetings');
  await page.getByRole('button', { name: /^Two places/ }).click();
  await editor().click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' Mine.');
  await desk(async (d) => {
    const meeting = (await d.listMeetings()).find((m) => m.title === 'Two places')!;
    await d.updateMeeting(meeting.id, { body: { text: 'Start. Theirs.', version: meeting.version } });
  });
  await expect(page.getByText('This changed somewhere else')).toBeVisible();
  await expect(editor()).toContainText('Mine.');
  await page.getByRole('button', { name: 'Keep both' }).click();
  await expect.poll(async () => (await meetingNamed('Two places'))?.body).toMatch(/Theirs\.[\s\S]*Mine\./);
});

test('Windows line endings stay as they were', async () => {
  await desk((d) => d.addMeeting({ title: 'From Windows', body: 'One\r\nTwo' }));
  await goTo('Meetings');
  await page.getByRole('button', { name: /^From Windows/ }).click();
  await editor().click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Three');
  await expect.poll(async () => (await meetingNamed('From Windows'))?.body).toContain('One\r\nTwo\r\nThree');
});

test('make a task from the current line', async () => {
  await desk((d) => d.addMeeting({ title: 'Line to task', body: 'Some talk.\nSend the drawings' }));
  await goTo('Meetings');
  await page.getByRole('button', { name: /^Line to task/ }).click();
  await editor().getByText('Send the drawings').click();
  await page.keyboard.press('ControlOrMeta+Shift+T');
  await expect.poll(() => taskNamed('Send the drawings')).toBeTruthy();
  await expect.poll(async () => (await meetingNamed('Line to task'))?.body).toContain('- [ ] Send the drawings');
  await expect(page.getByRole('checkbox', { name: 'Send the drawings', exact: true })).toBeVisible();
});

test('quick add keeps what was typed until it is saved', async () => {
  await page.keyboard.press('ControlOrMeta+n');
  const box = page.getByRole('dialog', { name: 'Quick add' });
  await box.getByRole('textbox', { name: 'Task' }).fill('Water the reference plants');
  await page.keyboard.press('Escape');
  await expect(box).toBeHidden();
  await page.keyboard.press('ControlOrMeta+n');
  await expect(box.getByRole('textbox', { name: 'Task' })).toHaveValue('Water the reference plants');
  await page.keyboard.press('Enter');
  await expect(box).toBeHidden();
  await expect.poll(() => taskNamed('Water the reference plants')).toBeTruthy();

  await page.keyboard.press('ControlOrMeta+n');
  await box.getByRole('button', { name: 'Thought' }).click();
  await box.getByRole('textbox', { name: 'Thought' }).fill('Maybe the sensor warms itself');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Thoughts' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Maybe the sensor warms itself');
});

test('search and commands', async () => {
  await desk((d) => d.addWork({ title: 'Zebra calibration run', status: 'next' }));
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('combobox', { name: /Search notes/ });
  await search.fill('zebra');
  await expect(page.getByRole('option', { name: /Zebra calibration run/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Work' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Zebra calibration run');

  await page.keyboard.press('ControlOrMeta+k');
  await search.fill('go to tasks');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
});

test('note text is shown safely', async () => {
  const body = '<img src=x onerror=alert(1)> ![pic](https://example.invalid/a.png) [bad](javascript:alert(1)) [ok](https://example.invalid/)';
  await desk((d, text) => d.addMeeting({ title: 'Odd text', body: text }), body);
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = async (url) => void opened.push(url);
  });
  await goTo('Meetings');
  await page.getByRole('button', { name: /^Odd text/ }).click();
  await page.getByRole('button', { name: 'Read' }).click();
  const text = page.locator('.note-text');
  await expect(text.locator('img, script')).toHaveCount(0);
  await expect(text.locator('a[href^="javascript"]')).toHaveCount(0);
  await text.getByRole('link', { name: 'ok' }).click();
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
    .toEqual(['https://example.invalid/']);
});

const axeSource = readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8');

test('axe finds nothing on each screen, in both themes', async () => {
  test.setTimeout(180_000);
  await desk(async (d) => {
    await d.addWork({ title: 'Checked item', status: 'now', area: 'Lab' });
    await d.addMeeting({ title: 'Checked meeting', with: ['Sam'], body: '## Notes\n\n- [ ] A task due:2020-01-01\n' });
    await d.addThought({ body: 'Checked thought' });
    await d.addTask({ text: 'Checked task', due: '2020-01-01' });
    await d.logDone({ done: 'Checked entry', check: 'Look at it' });
  });
  await page.evaluate(axeSource);

  const found: string[] = [];
  const check = async (where: string) => {
    // Colour changes fade; measure the settled colours.
    await page.waitForTimeout(250);
    const problems = await page.evaluate(async () => {
      const { axe } = window as unknown as { axe: typeof import('axe-core') };
      const result = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
      return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
    });
    found.push(...problems.map((p) => `${where} ${p}`));
  };

  for (const theme of ['light', 'dark'] as const) {
    await desk((d, t) => d.updateSettings({ theme: t as 'light' | 'dark' }), theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const screen of ['Today', 'Tasks', 'Work', 'Meetings', 'Thoughts']) {
      await goTo(screen);
      await check(`${theme} ${screen}`);
    }
    await goTo('Work');
    await page.getByRole('button', { name: 'Checked item', exact: true }).click();
    await check(`${theme} work item`);
    await page.keyboard.press('ControlOrMeta+n');
    await check(`${theme} quick add`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('combobox', { name: /Search notes/ }).fill('checked');
    await expect(page.getByRole('option', { name: /Checked item/ })).toBeVisible();
    await check(`${theme} search`);
    await page.keyboard.press('Escape');
  }
  expect(found).toEqual([]);
});
