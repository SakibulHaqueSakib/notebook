/**
 * What the first run with real notes asked for: maths, rules, papers, grouped older versions.
 * Invented notes in a throwaway desk. `SHOTS=<folder>` also saves pictures.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
let errors: string[];

const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);
const nav = (name: RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
const button = (name: string) => page.getByRole('button', { name, exact: true });
const shot = async (name: string) => {
  const to = process.env['SHOTS'];
  if (to) await page.screenshot({ path: join(to, `real-use-${name}.png`) });
};

async function start(fakeDesk: boolean) {
  process.env['THESIS_DESK_FAKE'] = fakeDesk ? '1' : '0';
  ({ app, close } = await launch());
  page = await app.firstWindow();
  errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1600, height: 860 });
  folder = mkdtempSync(join(tmpdir(), 'thesis-desk-use-'));
  if (!fakeDesk) {
    await pick(app, page, join(folder, 'desk'));
    await desk(async (d, path) => {
      await d.createDesk(path);
      await d.updateSettings({ setupDone: true });
    }, join(folder, 'desk'));
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
}

test.beforeEach(() => {
  fake = process.env['THESIS_DESK_FAKE'];
});

test.afterEach(async () => {
  await close();
  rmSync(folder, { recursive: true, force: true });
  if (fake === undefined) delete process.env['THESIS_DESK_FAKE'];
  else process.env['THESIS_DESK_FAKE'] = fake;
});

const NOTE = [
  '## Energy $E = mc^2$',
  '',
  'Angle \\(\\theta_1 + \\theta_2\\) and $a_i * b_i$ on one line.',
  '',
  '$$',
  '\\sum_{i=1}^{n} x_i',
  '= 0',
  '- y',
  '$$',
  '',
  'Parts cost $5 and $6. Broken: $\\frac{1$ stays. Code `$z$` stays.',
  '',
  '---',
  '',
  'Last line.',
  '',
].join('\n');

test('maths and rules are drawn, and the text stays as typed', async () => {
  await start(false);
  await desk((d) => d.addMeeting({ title: 'Plain', date: '2030-01-01', body: 'No sums here.\n' }));
  await nav(/^Meetings/);
  const editor = page.getByRole('textbox', { name: 'Note text' });
  await expect(editor).toContainText('No sums here.');
  const katexStyles = () =>
    page.evaluate(() => [...document.styleSheets].some((s) => [...s.cssRules].some((r) => r.cssText.startsWith('.katex '))));
  expect(await katexStyles()).toBe(false);

  await desk((d, body) => d.addMeeting({ title: 'Sums', date: '2030-01-02', body }), NOTE);
  await button('Sums').or(page.getByRole('button', { name: /^Sums/ })).first().click();
  // Heading, two in a line, one block. Not the price, the code or the broken one.
  await expect(editor.locator('.maths .katex')).toHaveCount(4);
  await expect(editor.locator('.cm-heading .katex')).toHaveCount(1);
  await expect(editor).toContainText('Parts cost $5 and $6. Broken: $\\frac{1$ stays. Code $z$ stays.');
  await expect(editor.locator('.cm-rule')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => [...document.fonts].some((f) => f.family.includes('KaTeX') && f.status === 'loaded'))).toBe(true);
  await shot('editor');

  // The arrow keys reach the typed text of a block, and of the rule.
  await editor.getByText('Angle').click();
  await expect(editor).toContainText('\\(\\theta_1 + \\theta_2\\)');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(editor).toContainText('\\sum_{i=1}^{n} x_i');
  await expect(editor.locator('.maths-display')).toHaveCount(0);
  await editor.locator('.cm-rule').click();
  await expect(editor.locator('.cm-rule')).toHaveCount(0);
  await expect(editor).toContainText('---');
  await expect(editor.locator('.maths-display .katex')).toHaveCount(1);

  await button('Read').click();
  const read = page.locator('.note-text');
  await expect(read.locator('.maths .katex')).toHaveCount(4);
  await expect(read.locator('h2 .katex')).toHaveCount(1);
  await expect(read.locator('hr')).toHaveCount(1);
  await expect(read).toContainText('Parts cost $5 and $6. Broken: $\\frac{1$ stays.');
  await expect(read.locator('code')).toHaveText('$z$');
  await shot('read');
  expect((await desk((d) => d.listMeetings()))[0]!.body).toBe(NOTE);
  // Nothing refused by the content policy.
  expect(errors).toEqual([]);
});

test('a note cannot make links, pictures or huge boxes out of maths', async () => {
  await start(false);
  const body = '$\\href{https://example.org}{go}$ $\\includegraphics{x.png}$ $\\rule{9999em}{9999em}$ $\\def\\a{\\a\\a}\\a$\n';
  await desk((d, text) => d.addMeeting({ title: 'Hostile', body: text }), body);
  await nav(/^Meetings/);
  await button('Read').click();
  const read = page.locator('.note-text');
  await expect(read.locator('.maths')).toHaveCount(4);
  await expect.poll(() => read.locator('.katex').count()).toBeGreaterThan(0);
  await expect(read.locator('a, img')).toHaveCount(0);
  // A macro that never ends stays as typed.
  await expect(read).toContainText('\\def\\a{\\a\\a}\\a');
  expect((await read.boundingBox())!.height).toBeLessThan(800);
});

test('Today says when no paper is marked', async () => {
  await start(false);
  const root = (await desk((d) => d.getSettings())).folder!;
  writeFileSync(join(root, 'Papers', 'p.md'), '---\nid: p1\ntitle: Invented probe drift\n---\n## My notes\n');
  writeFileSync(join(root, 'Highlights', 'p.json'), JSON.stringify({ paperId: 'p1', importedAt: '2030-01-01T00:00:00Z', tags: [], annotations: [] }));
  await desk((d) => d.addTask({ text: 'Order seals' }));
  const papers = page.getByRole('region', { name: 'Papers' });
  await expect(papers).toContainText('Nothing marked Reading or Planned.');
  await expect(page.getByRole('region', { name: 'Do now' })).toContainText('Order seals');
  await shot('today-unmarked');
  await papers.getByRole('button', { name: 'Open Papers' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'My papers' })).toBeVisible();
  await expect(page.locator('.paper-row')).not.toContainText('No notes');
});

test('all papers with new highlights are updated with one button', async () => {
  await start(true);
  await nav(/^Papers/);
  await expect(page.getByText('New highlights', { exact: true })).toHaveCount(2);
  await shot('papers');
  await button('Update all (2)').click();
  await expect(page.locator('.update-line')).toHaveText('Updated 2 papers: 0 new highlights.');
  await expect(page.getByRole('button', { name: /^Update all/ })).toHaveCount(0);
  await expect(page.getByText('New highlights', { exact: true })).toHaveCount(0);
});

test('saves close together are one older version, and each can be restored', async () => {
  await start(false);
  await desk((d) => d.addThought({ title: 'Drift', body: 'first' }));
  await desk(async (d) => {
    for (const text of ['second', 'third']) {
      const [note] = await d.listThoughts();
      await d.updateThought(note!.id, { body: { text, version: note!.version } });
    }
  });
  await page.keyboard.press('Control+,');
  await button('Older versions').click();
  const rows = page.getByRole('list', { name: 'Versions', exact: true }).getByRole('button', { name: /^Drift/ });
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('2 versions');
  await rows.click();
  const preview = page.getByRole('region', { name: 'Preview' });
  await expect(preview).toContainText('second');
  const times = page.getByRole('list', { name: 'Versions of Drift' }).getByRole('button');
  await expect(times).toHaveCount(2);
  await times.nth(1).click();
  await expect(preview).toContainText('first');
  await shot('versions');
  await button('Restore').click();
  await expect(page.getByRole('textbox', { name: 'Note text' })).toContainText('first');
});
