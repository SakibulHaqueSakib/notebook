/** Highlight meanings on a paper, and from there into the graph and back, in the built app on the fake desk. */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch } from './launch';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let fake: string | undefined;

const PAPER = 'Sensing soil moisture with cheap probes (1)';
const heading = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const button = (name: string) => page.getByRole('button', { name, exact: true });

test.beforeEach(async () => {
  fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '1';
  ({ app, close } = await launch());
  page = await app.firstWindow();
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Papers/ }).click();
  await expect(heading('My papers')).toBeVisible();
});

test.afterEach(async () => {
  await close();
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
});

test('meanings are edited on the paper; the paper shows in the graph, and the list has its links', async () => {
  await button(PAPER).click();
  await button('Edit meanings').click();
  const dialog = page.getByRole('dialog', { name: 'Highlight meanings' });
  await expect(dialog.getByText('Zotero only stores colours. What they mean is up to you.')).toBeVisible();
  const yellow = dialog.getByRole('textbox', { name: 'Meaning of yellow' });
  await yellow.fill('worth quoting');
  await yellow.press('Enter');
  const red = dialog.getByRole('textbox', { name: 'Meaning of red' });
  await red.fill('');
  await red.press('Enter');
  await dialog.getByRole('button', { name: 'Done' }).click();
  const chips = page.getByRole('group', { name: 'Show by colour' });
  await expect(chips.getByRole('button', { name: 'worth quoting' })).toBeVisible();
  // An empty meaning shows the colour's name.
  await expect(chips.getByRole('button', { name: 'red', exact: true })).toBeVisible();

  // The paper comes up in the middle of the graph: a click there opens it again.
  await button('Show in graph').click();
  await expect(button('Graph')).toHaveAttribute('aria-pressed', 'true');
  const canvas = page.getByRole('img', { name: /^Graph of papers and tags/ });
  // Dragging moves the dot without opening it; it stays where it was put.
  const box = (await canvas.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 90, y + 60, { steps: 5 });
  await page.mouse.up();
  await expect(canvas).toBeVisible();
  await page.mouse.click(x + 90, y + 60);
  await expect(page.getByRole('heading', { level: 1, name: PAPER })).toBeVisible();

  // Back returns to the graph. The keyboard way: the same links as a list.
  await button('Papers').last().click();
  await expect(canvas).toBeVisible();
  await button('As a list').click();
  const list = page.getByRole('region', { name: 'Papers and their links' });
  const row = list.getByRole('listitem').filter({ has: page.locator('.graph-row-title', { hasText: PAPER }) });
  await expect(row.getByText('Similar:')).toBeVisible();
  await row.getByRole('button', { name: 'methods', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(button('Show all tags, not only methods')).toBeVisible();
  const filtered = await list.getByRole('listitem').count();
  await button('Show all tags, not only methods').click();
  await expect.poll(() => list.getByRole('listitem').count()).toBeGreaterThan(filtered);

  await page.getByRole('searchbox', { name: 'Search the graph' }).fill('no such paper');
  await expect(list.getByRole('listitem')).toHaveCount(0);
  await button('List').click();
  await expect(page.getByRole('navigation', { name: 'Collections' })).toBeVisible();
});
