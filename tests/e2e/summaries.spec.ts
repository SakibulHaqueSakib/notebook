/** Summaries by AI agents, and the text Docling made of a paper, in the built app on a real desk in a throwaway HOME. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Desk } from '../../src/shared/types';
import { launch, pick } from './launch';

test('a full paper summary has its own place, and the paper leads to it and to the paper text', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notebook-summaries-'));
  const fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  const { app, close } = await launch(home);
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 860 });
    await app.evaluate(({ shell }) => {
      const calls: string[] = [];
      Object.assign(globalThis, { calls });
      shell.openPath = async (path) => (calls.push('open ' + path), '');
      shell.showItemInFolder = (path) => void calls.push('show ' + path);
    });
    const folder = join(home, 'desk'), source = 'a'.repeat(64);
    await pick(app, page, folder);
    await page.evaluate(async (path) => {
      const { desk } = window as unknown as { desk: Desk };
      await desk.createDesk(path);
      await desk.updateSettings({ setupDone: true });
    }, folder);
    const nav = page.getByRole('navigation', { name: 'Screens' });
    await nav.getByRole('button', { name: 'Summaries' }).click();
    await expect(page.getByText('No summaries yet.')).toBeVisible();

    const paper = (id: string, title: string) =>
      writeFileSync(join(folder, 'Papers', `${id}.md`), `---\nid: ${id}\ntitle: ${title}\nauthors: [Orris Dale]\nyear: 2020\nvenue: ''\ndoi: ''\nzoteroKeys: []\ncitekeys: []\nstatus: reading\ntags: []\nsimilar: []\nwhy: ''\nadded: 2030-01-01\n---\n## My notes\n\n## To do\n\n## To explore\n`);
    const summary = (id: string, of: 'notes' | 'fullText', at: string, text: string) =>
      writeFileSync(join(folder, 'Summaries', `${id} (${of}).md`), `---\nid: ${id}-${of}\npaper: ${id}\nof: ${of}\nat: ${at}\nsource: ${id === 'rain' ? source : 'b'.repeat(64)}\n---\n${text}\n`);
    mkdirSync(join(folder, 'Papers'), { recursive: true });
    mkdirSync(join(folder, 'Summaries'), { recursive: true });
    paper('rain', 'Rain gauges on roofs');
    paper('wind', 'Wind in narrow streets');
    summary('rain', 'fullText', '2030-01-02T10:00:00.000Z', '# Question\n\nHow much rain is lost?\n\n- **Loss**: 4 %');
    summary('rain', 'notes', '2030-01-01T10:00:00.000Z', 'Short words on my notes.');
    summary('wind', 'fullText', '2030-01-03T10:00:00.000Z', 'Wind is slower near the ground.');
    const { deskId } = JSON.parse(readFileSync(join(home, 'deskState', 'settings.json'), 'utf8')) as { deskId: string };
    const text = join(home, 'deskState', 'desks', deskId, 'fulltext', `TEST0001-${source}`, 'paper.md');
    mkdirSync(join(text, '..'), { recursive: true });
    writeFileSync(text, '# Rain gauges on roofs\n');

    // The list: all of them, the newest first and open.
    const list = page.getByRole('navigation', { name: 'Summaries' });
    await expect(list.getByRole('listitem')).toHaveText([/Wind in narrow streets.*Full paper/, /Rain gauges on roofs.*Full paper/, /Rain gauges on roofs.*My notes/]);
    await expect(page.getByRole('article', { name: 'Summary' })).toContainText('Wind is slower near the ground.');
    await list.getByRole('button', { name: /Rain gauges on roofs.*Full paper/ }).click();
    const open = page.getByRole('article', { name: 'Summary' });
    await expect(open.getByText('How much rain is lost?')).toBeVisible();
    if (process.env['SHOTS']) await page.screenshot({ path: join(process.env['SHOTS'], 'summaries.png') });

    // The paper: both folded until clicked, each with a button to its own place.
    await page.getByRole('button', { name: 'Open paper' }).click();
    const ai = page.getByRole('region', { name: 'For AI' });
    const short = ai.getByText('Short words on my notes.'), long = ai.getByText('How much rain is lost?');
    await expect(ai.getByText('Summary of my notes')).toBeVisible();
    await expect(short).toBeHidden();
    await expect(long).toBeHidden();
    if (process.env['SHOTS']) await page.screenshot({ path: join(process.env['SHOTS'], 'closed.png') });
    await ai.getByText('Summary of my notes').click();
    await expect(short).toBeVisible();
    await expect(long).toBeHidden();
    await ai.getByText('Summary of the full paper').press('Enter');
    await expect(long).toBeVisible();
    if (process.env['SHOTS']) await page.screenshot({ path: join(process.env['SHOTS'], 'paper.png') });
    await ai.getByRole('button', { name: 'Open paper text' }).click();
    await ai.getByRole('button', { name: 'Show in folder' }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls)).toEqual(['open ' + text, 'show ' + text]);
    await ai.getByRole('button', { name: 'Open summary' }).first().click();
    await expect(open).toContainText('Short words on my notes.');
    await page.getByRole('button', { name: 'Open paper' }).click();
    await ai.getByRole('button', { name: 'Open summary' }).nth(1).click();
    await expect(open.getByText('How much rain is lost?')).toBeVisible();

    // Search leads to the summary itself; the other paper has no text here.
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('slower near the ground');
    await page.getByRole('option', { name: /Wind in narrow|wind/i }).first().click();
    await expect(open).toContainText('Wind is slower near the ground.');
    await page.getByRole('button', { name: 'Open paper' }).click();
    await expect(ai.getByRole('button', { name: 'Open summary' })).toBeVisible();
    await expect(ai.getByRole('button', { name: 'Open paper text' })).toHaveCount(0);
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
  }
});
