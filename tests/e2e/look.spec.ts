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

test('a paper in the list shows its status; the rest comes with the pointer or the keyboard', async () => {
  await nav(/^Papers/);
  const row = page.getByRole('listitem').filter({ hasText: 'Sensing soil moisture with cheap probes (1)' });
  const [now, other, update] = [row.getByRole('button', { name: 'Reading' }), row.getByRole('button', { name: 'Planned' }), row.getByRole('button', { name: 'Update notes' })];
  await page.mouse.move(1270, 60);
  await expect(now).toHaveCSS('opacity', '1');
  await expect(other).toHaveCSS('opacity', '0');
  await expect(update).toHaveCSS('opacity', '0');
  await row.hover();
  await expect(other).toHaveCSS('opacity', '1');
  await page.mouse.move(1270, 60);
  await expect(other).toHaveCSS('opacity', '0');
  await update.focus();
  await expect(update).toHaveCSS('opacity', '1');
  await expect(other).toHaveCSS('opacity', '1');
});

test('the statuses stand in one column, and stay there under the pointer', async () => {
  await nav(/^Papers/);
  const chips = page.locator('.paper-row .seg-btn[aria-pressed="true"]');
  await expect(chips.nth(4)).toBeVisible();
  const places = () => chips.evaluateAll((all) => all.slice(0, 5).map((el) => el.getBoundingClientRect()).map((r) => [r.left, r.width, r.top].map(Math.round)));
  const before = await places();
  expect(new Set(before.map(([left, width]) => `${left} ${width}`)).size).toBe(1);
  // What is new stands before it, on the same line.
  const row = page.getByRole('listitem').filter({ hasText: 'New highlights' }).first();
  const tag = (await row.getByText('New highlights').boundingBox())!;
  const chip = (await row.locator('.seg-btn[aria-pressed="true"]').boundingBox())!;
  expect(tag.x + tag.width).toBeLessThan(chip.x);
  expect(Math.abs(tag.y + tag.height / 2 - chip.y - chip.height / 2)).toBeLessThan(3);
  await row.hover();
  await expect(row.getByRole('button', { name: 'Update notes' })).toHaveCSS('opacity', '1');
  expect(await places()).toEqual(before);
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

for (const look of ['calm', 'clear']) {
  test(`axe finds nothing in the ${look} look`, async () => {
    test.setTimeout(120_000);
    await page.evaluate(readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8'));
    await page.evaluate((l) => (document.documentElement.dataset['look'] = l), look);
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
