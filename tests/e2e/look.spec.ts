/** Where am I, where does each section begin, what is this: the headlines and the hues of kinds. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launch } from './launch';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
const fake = process.env['NOTEBOOK_FAKE'];

test.beforeEach(async () => {
  process.env['NOTEBOOK_FAKE'] = '1';
  ({ app, close } = await launch());
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
});

test.afterEach(async () => {
  await close();
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
});

const nav = (name: RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
const css = (at: Locator, name: string) => at.first().evaluate((el, n) => getComputedStyle(el).getPropertyValue(n), name);
const size = async (at: Locator) => parseFloat(await css(at, 'font-size'));

test('three levels of headline, each larger than the rows', async () => {
  const papers = page.getByRole('region', { name: 'Papers' });
  const screen = await size(page.getByRole('heading', { level: 1 }));
  const section = await size(papers.getByRole('heading', { level: 2 }));
  const group = papers.getByRole('heading', { level: 3, name: 'Reading' });
  const row = papers.locator('.list-row-title');
  expect(screen).toBeGreaterThan(section);
  expect(section).toBeGreaterThan(await size(group));
  expect(Number(await css(group, 'font-weight'))).toBeGreaterThan(Number(await css(row, 'font-weight')));
  expect(await css(group, 'color')).not.toBe(await css(row, 'color'));
  // Only the page scrolls, never the window around it.
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);
});

test('a kind has one hue: in the bar, its headline and its links', async () => {
  const hue = await css(page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Meetings/ }).locator('.kind-icon'), 'color');
  expect(await css(page.getByRole('region', { name: /^Latest/ }).locator('.section-head .kind-icon'), 'color')).toBe(hue);
  expect(await css(page.getByTitle('Open Supervision with Dr. Rowan').locator('.kind-icon'), 'color')).toBe(hue);
  expect(await css(page.getByRole('region', { name: 'Papers' }).locator('.section-head .kind-icon'), 'color')).not.toBe(hue);
  await nav(/^Meetings/);
  await expect(page.locator('main')).toHaveAttribute('data-kind', 'meetings');
  expect(await css(page.locator('.screen-title-group .kind-icon'), 'color')).toBe(hue);
});

test('the statuses are always there, in one column; the rest comes with the pointer or the keyboard', async () => {
  await nav(/^Papers/);
  const pickers = page.locator('.paper-row .status-picker');
  await expect(pickers.nth(4)).toBeVisible();
  const places = () => pickers.evaluateAll((all) => all.slice(0, 5).map((el) => el.getBoundingClientRect()).map((r) => [r.left, r.width, r.top].map(Math.round)));
  // Rows get their real height as they come into view: measure once they have it.
  let before = await places();
  await expect.poll(async () => {
    const last = JSON.stringify(before);
    before = await places();
    return JSON.stringify(before) === last;
  }, { intervals: [250] }).toBe(true);
  expect(new Set(before.map(([left, width]) => `${left} ${width}`)).size).toBe(1);

  const row = page.getByRole('listitem').filter({ hasText: 'New highlights' }).first();
  const status = (name: string) => row.getByRole('button', { name, exact: true });
  const update = row.getByRole('button', { name: 'Update notes' });
  await page.mouse.move(1270, 60);
  for (const name of ['Planned', 'Reading', 'Read']) await expect(status(name)).toHaveCSS('opacity', '1');
  await expect(update).toHaveCSS('opacity', '0');
  await row.hover();
  await expect(update).toHaveCSS('opacity', '1');
  expect(await places()).toEqual(before);
  await page.mouse.move(1270, 60);
  await update.focus();
  await expect(update).toHaveCSS('opacity', '1');

  // One click switches, and only the chosen one is filled; a second click clears it.
  await status('Planned').click();
  await expect(status('Planned')).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(1270, 60);
  const fills = async () => Promise.all(['Planned', 'Reading', 'Read'].map((name) => css(status(name), 'background-color')));
  await expect.poll(async () => { const [planned, reading, read] = await fills(); return reading === read && planned !== reading; }).toBe(true);
  await status('Planned').click();
  await page.mouse.move(1270, 60);
  await expect.poll(async () => new Set(await fills()).size).toBe(1);
});

test('Settings has three looks; the choice stays', async () => {
  const look = page.locator('html');
  await expect(look).toHaveAttribute('data-look', 'clear');
  const icon = page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Papers/ }).locator('.kind-icon');
  const hue = await css(icon, 'color');
  await page.keyboard.press('ControlOrMeta+,');
  for (const [name, value] of [['Calm', 'calm'], ['Plain', 'plain']] as const) {
    await page.getByRole('radio', { name: new RegExp(`^${name}`) }).check();
    await expect(look).toHaveAttribute('data-look', value);
  }
  // Plain has no hue for a kind.
  expect(await css(icon, 'color')).not.toBe(hue);
  expect(await css(icon, 'color')).toBe(await css(page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Work/ }).locator('.kind-icon'), 'color'));
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await expect(look).toHaveAttribute('data-look', 'plain');
});

test('in a narrow window nothing scrolls sideways', async () => {
  await page.setViewportSize({ width: 1000, height: 760 });
  const wide = () => page.evaluate(() => [...document.querySelectorAll('main, main *')].filter((el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth).map((el) => el.className));
  for (const name of ['Today', 'Tasks', 'Papers', 'Work', 'Drafts', 'Meetings']) {
    await nav(new RegExp(`^${name}`));
    expect(await wide(), name).toEqual([]);
  }
  await nav(/^Drafts/);
  await page.locator('.draft-row').first().click();
  await expect(page.getByRole('heading', { level: 2, name: 'Edits' })).toBeVisible();
  expect(await wide(), 'a draft').toEqual([]);
  await nav(/^Papers/);
  const pickers = page.locator('.paper-row .status-picker');
  await expect(pickers.first()).toBeVisible();
  const lefts = await pickers.evaluateAll((all) => all.slice(0, 5).map((el) => Math.round(el.getBoundingClientRect().left)));
  expect(new Set(lefts).size).toBe(1);
});

test('a menu has the hue of what it is about', async () => {
  const bar = page.getByRole('navigation', { name: 'Screens' });
  await bar.getByRole('button', { name: /^Meetings/ }).click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'New meeting' })).toHaveAttribute('data-kind', 'meetings');
  expect(await css(page.getByRole('menuitem', { name: 'New meeting' }).locator('.kind-icon'), 'color')).toBe(await css(bar.getByRole('button', { name: /^Meetings/ }).locator('.kind-icon'), 'color'));
  await page.keyboard.press('Escape');
  await nav(/^Tasks/);
  await page.locator('.task-row').first().click({ button: 'right', position: { x: 200, y: 10 } });
  await expect(page.getByRole('menu')).toHaveAttribute('data-kind', 'tasks');
});

for (const look of ['clear', 'calm', 'plain']) {
  test(`axe finds nothing in the ${look} look`, async () => {
    test.setTimeout(120_000);
    await page.evaluate((l) => localStorage.setItem('notebook:look', l), look);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-look', look);
    await page.evaluate(readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8'));
    const found: string[] = [];
    const check = async (where: string) => {
      await page.waitForTimeout(250);
      const problems = await page.evaluate(async () => {
        const { axe } = window as unknown as { axe: typeof import('axe-core') };
        const result = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
        return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
      });
      found.push(...problems.map((p) => `${where} ${p}`));
    };
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => window.desk!.updateSettings({ theme: t }), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const name of ['Today', 'Tasks', 'Papers', 'Work', 'Drafts', 'Meetings', 'AI log']) {
        await nav(new RegExp(`^${name}`));
        await check(`${theme} ${name}`);
      }
      await nav(/^Papers/);
      await page.getByRole('button', { name: 'Modelling soil moisture with drones (2)', exact: true }).click();
      await check(`${theme} a paper`);
      await page.keyboard.press('ControlOrMeta+,');
      await expect(page.getByRole('heading', { level: 2, name: 'Look' })).toBeAttached();
      await check(`${theme} Settings`);
    }
    expect(found).toEqual([]);
  });
}
