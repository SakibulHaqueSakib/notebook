/** Undo and redo of what was done with a click: by key, by the message, and by command. On the real desk. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

/** Set to keep pictures of the messages, dark and light. */
const SHOTS = process.env['SHOTS'];

test('a tag, a link and a paper come back, and typed words stay', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notebook-undo-'));
  const fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  const { app, close } = await launch(home);
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    await page.setViewportSize({ width: 1400, height: 860 });
    const folder = join(home, 'desk');
    await pick(app, page, folder);
    await page.evaluate(async (path) => {
      const { desk } = window as unknown as { desk: Desk };
      await desk.createDesk(path);
      await desk.updateSettings({ setupDone: true });
    }, folder);
    const file = (id: string) => join(folder, 'Papers', `${id}.md`);
    const paper = (id: string, title: string, similar: string) =>
      writeFileSync(file(id), `---\nid: ${id}\ntitle: ${title}\nstatus: reading\ntags: [methods, key paper]\nsimilar: [${similar}]\n---\n## My notes\n\n## To do\n\n## To explore\n- Dale 2019\n`);
    paper('rain', 'Rain gauges on roofs', 'wind');
    paper('wind', 'Wind in narrow streets', '');
    const text = (id = 'rain') => readFileSync(file(id), 'utf8');
    const shot = async (name: string) => {
      if (!SHOTS) return;
      for (const theme of ['dark', 'light'] as const) {
        await page.evaluate((t) => { document.documentElement.dataset['theme'] = t; }, theme);
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(SHOTS, `undo-${name}-${theme}.png`) });
      }
    };
    const message = page.locator('.toast');
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });

    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Papers/ }).click();
    await button(/^Rain gauges on roofs/).first().click();
    await button('Remove tag methods').click();
    await expect(message).toContainText('Tag “methods” removed.');
    await expect.poll(text).toContain('tags: [key paper]');
    await shot('tag');

    // In the editor the key takes back typed words, not the tag.
    const notes = page.getByRole('textbox', { name: 'My notes' });
    await notes.click();
    await page.keyboard.type('Typed after that.');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(notes).not.toContainText('Typed after that.');
    expect(text()).toContain('tags: [key paper]');
    await page.keyboard.type('These words stay.');

    // Outside it, the tag. The words that were still being typed are saved first.
    await page.getByRole('heading', { name: 'Similar papers' }).click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('ControlOrMeta+z');
    await expect(message).toContainText('Undone in “Rain gauges on roofs”.');
    await expect(button('Remove tag methods')).toBeVisible();
    expect(text()).toContain('These words stay.');
    await shot('undone');
    await message.getByRole('button', { name: 'Redo' }).click();
    await expect(button('Remove tag methods')).toBeHidden();
    await expect(message).toContainText('Done again');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(button('Remove tag methods')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(button('Remove tag methods')).toBeHidden();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(button('Remove tag methods')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+y');
    await expect(button('Remove tag methods')).toBeHidden();

    // The button of a message takes back its own step, not what came after.
    await button('Unlink Wind in narrow streets').click();
    await expect(message).toContainText('Unlinked.');
    await page.evaluate(() => (window as unknown as { desk: Desk }).desk.updatePaper({ id: 'rain' }, { status: 'read' }));
    await message.getByRole('button', { name: 'Undo' }).click();
    await expect(button('Unlink Wind in narrow streets')).toBeVisible();
    expect(text()).toContain('status: read\n');

    await button('Remove Dale 2019').click();
    await expect(message).toContainText('Reference removed.');
    await message.getByRole('button', { name: 'Undo' }).click();
    await expect(button('Remove Dale 2019')).toBeVisible();

    // By command: the newest that is left is the status.
    const command = async (name: string) => {
      await page.keyboard.press('ControlOrMeta+k');
      await page.keyboard.type(name);
      await page.getByRole('option', { name: new RegExp(`^${name}`) }).first().click();
    };
    await command('Undo');
    await expect.poll(text).toContain('status: reading\n');
    await command('Redo');
    await expect.poll(text).toContain('status: read\n');

    // A dialog keeps the key; a deleted paper comes back whole.
    const before = text();
    await button('More').click();
    await page.getByRole('menuitem', { name: 'Delete paper…' }).click();
    const sure = page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true });
    await expect(sure).toBeVisible();
    await page.keyboard.press('ControlOrMeta+z');
    await page.evaluate(() => (window as unknown as { desk: Desk }).desk.undoState());
    expect(text()).toBe(before);
    await sure.click();
    await expect(message).toContainText('Deleted.');
    await message.getByRole('button', { name: 'Undo' }).click();
    await expect(button(/^Rain gauges on roofs/).first()).toBeVisible();
    expect(text()).toBe(before);

    // Changed elsewhere since: said, and nothing touched.
    await button('Remove tag key paper').first().click();
    await expect(message).toContainText('removed.');
    const elsewhere = (id: string) => text(id).replace(/tags: .*/, 'tags: [other]');
    for (const id of ['rain', 'wind']) writeFileSync(file(id), elsewhere(id));
    await page.keyboard.press('ControlOrMeta+z');
    await expect(message).toHaveText('This has changed since. See Older versions.');
    expect(text() + text('wind')).not.toContain('key paper');
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
  }
});
