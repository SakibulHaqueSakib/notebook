/** Failing UI tests for real faults found during the undo/redo review. On the real desk. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

async function openRealDesk(): Promise<{
  app: ElectronApplication;
  page: Page;
  folder: string;
  close: () => Promise<void>;
}> {
  const home = mkdtempSync(join(tmpdir(), 'notebook-undo-review-'));
  const fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  const launched = await launch(home);
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
  const page = await launched.app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.setViewportSize({ width: 1400, height: 860 });
  const folder = join(home, 'desk');
  await pick(launched.app, page, folder);
  await page.evaluate(async (path) => {
    const { desk } = window as unknown as { desk: Desk };
    await desk.createDesk(path);
    await desk.updateSettings({ setupDone: true });
  }, folder);
  return {
    app: launched.app,
    page,
    folder,
    close: async () => {
      await launched.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test('editor Ctrl+Z after an app undo does not overwrite the undone task back onto disk', async () => {
  const { page, folder, close } = await openRealDesk();
  try {
    const file = join(folder, 'Meetings', 'Lab.md');
    writeFileSync(file, '---\nid: m1\ndate: 2026-12-25\n---\n## Notes\n\n## To do\n- [ ] Order seals\n');
    const text = () => readFileSync(file, 'utf8');

    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Meetings/ }).click();
    await page.getByRole('button', { name: /^Lab/ }).first().click();

    // Autosave 1 in the editor.
    const editor = page.getByRole('textbox', { name: 'Note text' });
    await editor.click();
    await page.keyboard.type('First.');
    await expect.poll(text).toContain('First.');

    // Click change between two autosaves: tick the task.
    await page.getByRole('checkbox', { name: 'Order seals', exact: true }).click();
    await expect.poll(text).toContain('- [x] Order seals');

    // Autosave 2 in the editor.
    await editor.click();
    await page.keyboard.type(' Second.');
    await expect.poll(text).toContain('Second.');

    // App Ctrl+Z outside the editor unticks the task and keeps both typed words.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(text).toContain('- [ ] Order seals');
    expect(text()).toContain('Second.');

    // Editor Ctrl+Z should undo "Second.", not undo the app's untick and re-tick the task on disk.
    await editor.click();
    await page.keyboard.press('ControlOrMeta+z');
    await page.waitForTimeout(800);
    expect(text()).toContain('- [ ] Order seals');
    expect(text()).not.toContain('- [x] Order seals');
  } finally {
    await close();
  }
});

test('Ctrl+Z does not run app undo while a task link popover menu is open', async () => {
  const { page, folder, close } = await openRealDesk();
  try {
    const file = join(folder, 'Tasks.md');
    writeFileSync(file, '- [ ] First\n- [ ] Check link:desk/w1\n');
    writeFileSync(join(folder, 'Work', 'Rig.md'), '---\nid: w1\nstatus: next\nabout: ""\narea: ""\nstarted: null\nfinished: null\n---\n');
    const text = () => readFileSync(file, 'utf8');

    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Tasks/ }).click();
    await page.getByRole('checkbox', { name: 'First', exact: true }).click();
    await expect.poll(text).toContain('- [x] First');

    // Open the link chip's popover menu on the second task, then press Ctrl+Z.
    const chip = page.getByRole('button', { name: /Rig/ }).first();
    await chip.click();
    await expect(page.locator('.link-menu:popover-open')).toBeVisible();
    await page.locator('.link-menu:popover-open button').first().focus();
    await page.keyboard.press('ControlOrMeta+z');
    await page.waitForTimeout(300);

    // The open popover menu should keep Ctrl+Z from undoing behind it.
    expect(text()).toContain('- [x] First');
  } finally {
    await close();
  }
});

test('Ctrl+Z undoes a click in note A instead of reverting unsaved words in note B’s field', async () => {
  const { page, folder, close } = await openRealDesk();
  try {
    const fileA = join(folder, 'Work', 'Alpha.md');
    const fileB = join(folder, 'Work', 'Beta.md');
    writeFileSync(fileA, '---\nid: w1\nstatus: next\nabout: ""\narea: ""\nstarted: null\nfinished: null\n---\n## To do\n');
    writeFileSync(fileB, '---\nid: w2\nstatus: next\nabout: ""\narea: ""\nstarted: null\nfinished: null\n---\n## To do\n');

    // Click change in note A: move Alpha to now.
    await page.evaluate(() => (window as unknown as { desk: Desk }).desk.updateWork('w1', { status: 'now' }));
    await expect.poll(() => readFileSync(fileA, 'utf8')).toContain('status: now');

    // Open note B and type in its About field (unsaved when Ctrl+Z fires after blur).
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Work/ }).click();
    await page.getByRole('button', { name: /^Beta/ }).first().click();
    const about = page.getByRole('textbox', { name: 'About' });
    await about.click();
    await page.keyboard.type('Rain study');

    // Blur and press Ctrl+Z right away: flushAll saves Beta's About, which must not swallow Alpha's undo.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.toast')).toContainText('Undone');
    expect(readFileSync(fileA, 'utf8')).toContain('status: next');
    expect(readFileSync(fileB, 'utf8')).toContain('about: Rain study');
  } finally {
    await close();
  }
});

test('Ctrl+Z still undoes note A when an unrelated note B has an unsaved edit that fails to save', async () => {
  const { page, folder, close } = await openRealDesk();
  try {
    const fileA = join(folder, 'Papers', 'rain.md');
    const fileB = join(folder, 'Thoughts', 'Idea.md');
    writeFileSync(fileA, '---\nid: rain\ntitle: Rain gauges\nstatus: reading\ntags: [methods, key paper]\n---\n## My notes\n\n## To do\n\n## To explore\n');
    writeFileSync(fileB, '---\nid: t1\ndate: 2026-12-25\n---\nStart\n');

    // Open note B, start typing (before autosave), and change note B on disk so flushing B conflicts.
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Thoughts/ }).click();
    await page.getByRole('button', { name: /^Idea/ }).first().click();
    const editor = page.getByRole('textbox', { name: 'Note text' });
    await editor.click();
    writeFileSync(fileB, '---\nid: t1\ndate: 2026-12-25\n---\nChanged externally\n');
    await page.keyboard.type('Unsaved in B');

    // Make a click change in note A, then press Ctrl+Z.
    await page.evaluate(() => (window as unknown as { desk: Desk }).desk.updatePaper({ id: 'rain' }, { tags: ['key paper'] }));
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.toast')).not.toBeEmpty();
    await expect(page.locator('.toast')).not.toContainText('Something went wrong');
    expect(readFileSync(fileA, 'utf8')).toContain('methods');
  } finally {
    await close();
  }
});
