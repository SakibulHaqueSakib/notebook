/** Putting things into a work item and seeing them as its own, in the built app on the real desk. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

let home: string;
let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;

const at = (name: string) => join(home, name);
const read = (name: string) => readFileSync(at('desk/' + name), 'utf8');
const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
/** `NOTEBOOK_SHOTS=<folder>` keeps pictures of the screens, to look at. */
const shot = async (name: string) => {
  const folder = process.env['NOTEBOOK_SHOTS'];
  if (!folder) return;
  for (const theme of ['light', 'dark'] as const) {
    await desk((d, t) => d.updateSettings({ theme: t as 'light' | 'dark' }), theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.screenshot({ path: join(folder, `${name}-${theme}.png`) });
  }
};
const nav = (name: RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();

test.beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'notebook-work-'));
  const fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  ({ app, close } = await launch(home));
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 860 });
  await pick(app, page, at('desk'));
  await desk(async (d, path) => {
    await d.createDesk(path);
    await d.updateSettings({ setupDone: true });
    await d.addWork({ title: 'Rain gauge chapter', status: 'now' });
    await d.addWork({ title: 'A very long title of a work item about calibrating every gauge on the roof', status: 'later' });
    await d.addTask({ text: 'Order the funnel', due: '2030-03-01' });
    await d.addThought({ body: 'Gauge idea' });
    await d.addMeeting({ title: 'Roof meeting' });
    await d.addDraft({ title: 'Methods report' });
  }, at('desk'));
  writeFileSync(at('desk/Papers/doe2030.md'), '---\nid: paper-1\ntitle: Counting rain with a funnel\nauthors: [Jane Doe]\nyear: 2030\n---\n');
});

test.afterEach(async () => {
  await close();
  rmSync(home, { recursive: true, force: true });
});

test('Add… on the work page puts tasks, papers, drafts, notes and files into it, and takes them out', async () => {
  mkdirSync(at('code'));
  writeFileSync(at('code/plot.py'), 'rain.plot()\n');
  await nav(/^Work/);
  await page.getByRole('button', { name: 'Rain gauge chapter', exact: true }).click();
  const section = page.getByRole('region', { name: 'Belongs to this work' });
  await section.getByRole('button', { name: 'Add…' }).click();

  // The box stays open while several are added.
  const box = page.getByRole('dialog', { name: 'Add to this work' });
  const search = box.getByRole('searchbox');
  await expect(search).toBeFocused();
  for (const [words, hit] of [['funnel', /^Order the funnel/], ['Counting', /^Counting rain/], ['Methods', /^Methods report/], ['Gauge idea', /^Gauge idea/], ['calibrating', /^A very long title/]] as const) {
    await search.fill(words);
    await box.getByRole('button', { name: hit }).press('Enter');
    await expect(box.getByRole('button', { name: hit })).toBeHidden();
    await expect(search).toBeFocused();
  }
  // It is not offered to itself.
  await search.fill('Rain gauge chapter');
  await expect(box.getByRole('button', { name: /^Rain gauge chapter/ })).toBeHidden();
  await pick(app, page, at('code/plot.py'));
  await box.getByRole('button', { name: 'Choose a file…' }).click();
  await expect(box.getByRole('status')).toHaveText('Added “plot.py”.');
  await shot('add-box');
  await box.getByRole('button', { name: 'Done' }).click();

  await expect.poll(() => read('Tasks.md')).toMatch(/- \[ \] Order the funnel link:desk\/\S+ due:2030-03-01/);
  // Under Belongs to this work, a task does not repeat the open work's own chip, while other work chips stay.
  await expect(section.locator('.task-row').getByRole('button', { name: 'Linked note Rain gauge chapter' })).toBeHidden();
  await desk(async (d) => {
    const other = (await d.listWork()).find((w) => w.title.startsWith('A very long'))!;
    const task = (await d.listTasks({})).find((t) => t.text === 'Order the funnel')!;
    await d.setWorkLink(other.id, { task: task.ref }, true);
  });
  await expect(section.locator('.task-row').getByRole('button', { name: /^Linked note A very long/ })).toBeVisible();
  await expect(section.locator('.task-row').getByRole('button', { name: 'Linked note Rain gauge chapter' })).toBeHidden();

  for (const [name, kind] of [
    ['Counting rain with a funnel', 'papers'],
    ['Methods report', 'drafts'],
    ['Gauge idea', 'thoughts'],
  ] as const) {
    const chip = section.getByRole('button', { name: `Linked note ${name}` });
    await expect(chip).toBeVisible();
    await expect(chip.locator('.kind-icon')).toHaveAttribute('data-kind', kind);
  }
  const fileChip = section.getByRole('button', { name: 'Linked file plot.py' });
  await expect(fileChip).toBeVisible();
  await expect(fileChip.locator('.kind-icon')).toHaveAttribute('data-kind', 'folder');
  await expect(section.getByRole('button', { name: 'Open Tasks' })).toBeHidden();
  await shot('work-page');

  // A file linked to a work item opens in the viewer.
  await fileChip.click();
  await page.getByRole('button', { name: 'Open', exact: true }).filter({ visible: true }).click();
  const viewer = page.getByRole('dialog', { name: 'plot.py' });
  await expect(viewer.getByText('rain.plot()')).toBeVisible();
  await viewer.getByRole('button', { name: 'Close' }).click();

  // Renaming a linked note updates its chip live.
  await desk(async (d) => {
    const [thought] = await d.listThoughts();
    await d.updateThought(thought!.id, { title: 'Gauge idea v2', version: thought!.version });
  });
  await expect(section.getByRole('button', { name: 'Linked note Gauge idea v2' })).toBeVisible();

  // Ticked here; the board counts it.
  await section.getByRole('checkbox', { name: 'Order the funnel' }).click();
  await expect.poll(() => read('Tasks.md')).toContain('- [x] Order the funnel');

  await section.getByRole('button', { name: 'Linked note Gauge idea v2' }).click();
  await page.getByRole('button', { name: 'Remove from this work' }).filter({ visible: true }).click();
  await expect(section.getByRole('button', { name: 'Linked note Gauge idea v2' })).toBeHidden();
  await section.getByRole('button', { name: 'Actions for Order the funnel' }).click();
  await page.getByRole('menuitem', { name: 'Remove from this work' }).click();
  await expect(section.getByRole('checkbox', { name: 'Order the funnel' })).toBeHidden();
  await expect.poll(() => read('Tasks.md')).toMatch(/- \[x\] Order the funnel link:desk\/\S+ due:2030-03-01/);
  expect(await desk(async (d) => (await d.listThoughts()).length)).toBe(1);

  // A note that was deleted stays as a line that can be taken out.
  await desk(async (d) => {
    const [paper] = (await d.search('Counting rain')).filter((hit) => hit.kind === 'paper');
    await d.removeNote(paper!.id, (await d.readNote(paper!.id))!.version);
  });
  await section.getByRole('button', { name: 'Linked note Not on this desk' }).click();
  await page.getByRole('button', { name: 'Remove from this work' }).filter({ visible: true }).click();
  await expect(section.getByRole('button', { name: 'Linked note Not on this desk' })).toBeHidden();
});

test('Add to work… in a row’s menu, and the chip that says where it belongs', async () => {
  const add = async (row: string) => {
    await page.getByRole('button', { name: `Actions for ${row}` }).click();
    await page.getByRole('menuitem', { name: 'Add to work…' }).click();
  };
  const box = page.getByRole('dialog', { name: 'Add to work' });
  const chip = page.getByRole('main').getByRole('button', { name: 'Work: Rain gauge chapter' });

  await nav(/^Thoughts/);
  await add('Gauge idea');
  // Now before Later.
  await expect(box.getByRole('checkbox')).toHaveCount(2);
  await expect(box.getByRole('checkbox').first()).toHaveAccessibleName(/^Rain gauge chapter/);
  await box.getByRole('checkbox', { name: /^Rain gauge/ }).press('Space');
  await expect(box.getByRole('checkbox', { name: /^Rain gauge/ })).toBeChecked();
  await box.getByRole('textbox', { name: 'New work item' }).fill('Roof survey');
  await box.getByRole('textbox', { name: 'New work item' }).press('Enter');
  await expect(box.getByRole('checkbox', { name: /^Roof survey/ })).toBeChecked();
  await shot('choose-work');
  await box.getByRole('button', { name: 'Done' }).click();
  // On the row and on the page.
  await expect(chip).toHaveCount(2);
  await shot('thoughts');

  await nav(/^Drafts/);
  await add('Methods report');
  await box.getByRole('checkbox', { name: /^Rain gauge/ }).click();
  await expect(box.getByRole('checkbox', { name: /^Rain gauge/ })).toBeChecked();
  await box.getByRole('checkbox', { name: /^A very long/ }).click();
  await expect(box.getByRole('checkbox', { name: /^A very long/ })).toBeChecked();
  await box.getByRole('button', { name: 'Done' }).click();
  await expect(chip).toBeVisible();
  await shot('drafts');

  await nav(/^Meetings/);
  await add('Roof meeting');
  await box.getByRole('checkbox', { name: /^Rain gauge/ }).click();
  await expect(box.getByRole('checkbox', { name: /^Rain gauge/ })).toBeChecked();
  await box.getByRole('button', { name: 'Done' }).click();
  await expect(chip).toHaveCount(2);

  // A task's link to the work is its chip: there is no second one. Two quick clicks both stick.
  await nav(/^Tasks/);
  await add('Order the funnel');
  await box.getByRole('checkbox', { name: /^Rain gauge/ }).click();
  await box.getByRole('checkbox', { name: /^Roof survey/ }).click();
  await expect(box.getByRole('checkbox', { name: /^Rain gauge/ })).toBeChecked();
  await expect(box.getByRole('checkbox', { name: /^Roof survey/ })).toBeChecked();
  await box.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: 'Linked note Rain gauge chapter' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Linked note Roof survey' })).toBeVisible();
  await expect(chip).toBeHidden();
  await shot('tasks');

  await nav(/^Today/);
  await expect(chip.first()).toBeVisible();
  await shot('today');
  await nav(/^Work/);
  await expect(page.getByText('0 / 1 tasks')).toHaveCount(2);
  await shot('board');

  // A paper: from its row, and on its page.
  await desk((d) => d.updatePaper({ id: 'paper-1' }, { status: 'reading' }));
  await nav(/^Papers/);
  await add('Counting rain with a funnel');
  await box.getByRole('checkbox', { name: /^Rain gauge/ }).click();
  await expect(box.getByRole('checkbox', { name: /^Rain gauge/ })).toBeChecked();
  await box.getByRole('button', { name: 'Done' }).click();
  await expect(chip).toBeVisible();
  await shot('papers');
  await page.getByRole('button', { name: 'Counting rain with a funnel', exact: true }).click();
  await expect(chip).toBeVisible();
  await shot('paper-page');
  expect(read('Work/Rain gauge chapter.md')).toContain('desk/paper-1');

  await nav(/^Meetings/);
  await chip.first().click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Rain gauge chapter');
});
