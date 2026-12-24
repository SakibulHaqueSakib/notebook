/**
 * Files linked to a task, in the built app on the real desk, in a throwaway HOME. The system's
 * programs and dialogs are stand-ins: nothing is opened for real.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

test('link files and a note to a task, open them, and find a moved one', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notebook-links-'));
  const fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  const { app, close } = await launch(home);
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
  try {
    const page = await app.firstWindow();
    const at = (name: string) => join(home, name);
    const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
      page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
    mkdirSync(at('code'));
    mkdirSync(at('moved'));
    writeFileSync(at('code/plot.py'), 'import rain\n\nrain.plot()\n');
    writeFileSync(at('code/report.pdf'), '%PDF-1.4\n');
    writeFileSync(at('code/run.desktop'), '[Desktop Entry]\n');
    writeFileSync(at('moved/old.py'), 'print("moved")\n');
    writeFileSync(at('moved/next.py'), 'print("next")\n');
    await app.evaluate(({ shell }) => {
      const calls: string[] = [];
      Object.assign(globalThis, { calls });
      shell.openPath = async (path) => (calls.push('open ' + path), '');
      shell.showItemInFolder = (path) => void calls.push('show ' + path);
    });
    const calls = () => app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls);

    await pick(app, page, at('desk'));
    await desk(async (d, path) => {
      await d.createDesk(path);
      await d.updateSettings({ setupDone: true });
      await d.addThought({ body: 'Rain gauge idea' });
    }, at('desk'));

    // In the new-task form: a file picked, with a line.
    await page.keyboard.press('ControlOrMeta+n');
    const form = page.getByRole('dialog', { name: 'Quick add' });
    await form.getByRole('textbox', { name: 'Task' }).fill('Fix the axis');
    await pick(app, page, at('code/plot.py'));
    await form.getByRole('button', { name: 'Link a file…' }).click();
    const box = page.getByRole('dialog', { name: 'Link to this task' });
    // Escape closes only the box on top.
    await page.keyboard.press('Escape');
    await expect(box).toBeHidden();
    await expect(form).toBeVisible();
    await form.getByRole('button', { name: 'Link a file…' }).click();
    await box.getByRole('spinbutton', { name: 'Line (optional)' }).fill('3');
    await box.getByRole('button', { name: 'Choose a file…' }).click();
    await expect(form.getByRole('button', { name: 'Linked file plot.py:3' })).toBeVisible();
    await form.getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => readFileSync(at('desk/Tasks.md'), 'utf8')).toContain('- [ ] Fix the axis link:~/code/plot.py:3');

    // On the row: a document, a launcher, and a thought found by search.
    await page.keyboard.press('ControlOrMeta+2');
    const row = page.getByRole('listitem').filter({ hasText: 'Fix the axis' });
    const linkFile = async (task: typeof row) => {
      await task.click({ button: 'right', position: { x: 60, y: 8 } });
      await page.getByRole('menuitem', { name: 'Link a file…' }).click();
    };
    for (const name of ['report.pdf', 'run.desktop']) {
      await pick(app, page, at('code/' + name));
      await linkFile(row);
      await box.getByRole('button', { name: 'Choose a file…' }).press('Enter');
      await expect(row.getByRole('button', { name: 'Linked file ' + name })).toBeVisible();
    }
    await linkFile(row);
    await box.getByRole('searchbox').fill('rain gauge');
    await box.getByRole('button', { name: /Rain gauge idea/ }).click();
    await expect(row.getByRole('button', { name: 'Linked note Rain gauge idea' })).toBeVisible();

    const choose = async (chip: string, item: string) => {
      await row.getByRole('button', { name: chip }).click();
      await page.getByRole('button', { name: item, exact: true }).filter({ visible: true }).click();
    };
    // Code is shown here, at its line, and never handed to the system.
    await choose('Linked file plot.py:3', 'Open');
    const view = page.getByRole('dialog', { name: 'plot.py:3' });
    await expect(view.locator('.is-target')).toHaveText('rain.plot()');
    await page.screenshot({ path: 'test-results/links-view.png' });
    await view.getByRole('button', { name: 'Close' }).click();
    await choose('Linked file report.pdf', 'Open');
    await expect.poll(calls).toEqual(['open ' + at('code/report.pdf')]);
    // A launcher can only be shown in its folder.
    const chip = row.getByRole('button', { name: 'Linked file run.desktop' });
    await chip.click();
    // The menu is beside its chip, not in a corner of the window.
    const [on, menu] = [(await chip.boundingBox())!, (await page.locator('.link-menu:popover-open').boundingBox())!];
    expect(Math.min(Math.abs(menu.y - on.y - on.height), Math.abs(on.y - menu.y - menu.height))).toBeLessThan(8);
    expect(Math.min(Math.abs(menu.x - on.x), Math.abs(menu.x + menu.width - on.x - on.width))).toBeLessThan(8);
    await expect(page.getByRole('button', { name: 'Open', exact: true }).filter({ visible: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await choose('Linked file run.desktop', 'Show in folder');
    await expect.poll(calls).toContain('show ' + at('code/run.desktop'));
    // The page cannot open what no task links to.
    expect(await page.evaluate((file) => window.shell!.openFile(file, 'show'), '~/code/other.pdf')).toMatchObject({ ok: false });
    await choose('Linked file run.desktop', 'Remove link');
    await expect(row.getByRole('button', { name: 'Linked file run.desktop' })).toHaveCount(0);

    // A file dropped on the task, as the system would send it.
    writeFileSync(at('code/notes.md'), '# Notes\n');
    const box2 = (await row.getByRole('checkbox').boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const data = { items: [], files: [at('code/notes.md')], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const)
      await cdp.send('Input.dispatchDragEvent', { type, x: box2.x + 60, y: box2.y + 5, data });
    await expect(row.getByRole('button', { name: 'Linked file notes.md' })).toBeVisible();

    // Two files from a folder that is not on this computer.
    await desk(async (d) => {
      await d.addTask({ text: 'Check the old code', links: [{ file: '~/gone/old.py', line: null }, { file: '~/gone/next.py', line: null }] });
    });
    const old = page.getByRole('listitem').filter({ hasText: 'Check the old code' });
    await expect(old.getByText('Not on this computer')).toHaveCount(2);
    await page.screenshot({ path: 'test-results/links-light.png' });
    await desk((d) => d.updateSettings({ theme: 'dark' }));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await row.getByRole('button', { name: 'Linked file plot.py:3' }).click();
    await page.screenshot({ path: 'test-results/links-dark.png' });
    await page.keyboard.press('Escape');
    await linkFile(row);
    await box.getByRole('searchbox').fill('rain');
    await expect(box.getByRole('button', { name: /Rain gauge idea/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/links-box-dark.png' });
    await box.getByRole('button', { name: 'Cancel' }).click();

    await pick(app, page, at('moved/old.py'));
    await old.getByRole('button', { name: 'Find it…' }).first().click();
    await expect(old.getByText('Not on this computer')).toHaveCount(1);
    await old.getByRole('button', { name: 'Use the one found' }).click();
    await expect(old.getByText('Not on this computer')).toHaveCount(0);
    // The note keeps the path it had: the answer is for this computer only.
    expect(readFileSync(at('desk/Tasks.md'), 'utf8')).toContain('link:~/gone/old.py link:~/gone/next.py');
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
  }
});
