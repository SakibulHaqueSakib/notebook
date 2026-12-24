/** The graph of the work, on real desks: one like a user's, and a big one. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
/** Set to keep pictures, dark and light. */
const SHOTS = process.env['WORK_GRAPH_SHOTS'];

const desk = <T>(run: (desk: Desk, arg: string) => Promise<T>, arg = ''): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.desk, ${JSON.stringify(arg)})`);

test.beforeEach(async () => {
  fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '0';
  ({ app, close } = await launch());
  page = await app.firstWindow();
  folder = mkdtempSync(join(tmpdir(), 'notebook-workgraph-'));
  await pick(app, page, join(folder, 'desk'));
  await desk(async (d, path) => {
    await d.createDesk(path);
  }, join(folder, 'desk'));
});

test.afterEach(async () => {
  await close();
  rmSync(folder, { recursive: true, force: true });
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
});

const VERBS = ['Calibrate', 'Write up', 'Plan', 'Compare', 'Clean', 'Review', 'Measure', 'Draw'];
const THINGS = ['the probe rig', 'chapter three', 'field season', 'two sensor types', 'rain gauge data', 'the sampling design', 'dry-down curves', 'figure two', 'root growth'];
const pickOf = (list: string[], i: number) => list[i % list.length]!;

/** Invented work items, papers and tasks, linked unevenly, written as the app writes them. */
function seed({ works, papers, tasks }: { works: number; papers: number; tasks: number }): void {
  const root = join(folder, 'desk');
  // The same numbers each time.
  let state = 7;
  const random = (below: number) => (state = (state * 48271) % 2147483647) % below;
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  mkdirSync(root, { recursive: true });
  for (let i = 0; i < papers; i++) {
    const similar = i % 6 === 5 ? `similar: [paper-${random(papers)}]\n` : '';
    write(`Papers/paper-${i}.md`, `---\nid: paper-${i}\ntitle: ${pickOf(['Sensing', 'Modelling', 'Mapping'], i)} ${pickOf(THINGS, i)} with ${pickOf(['drones', 'cheap probes', 'long records', 'mixed models'], i >> 1)} (${i + 1})\nstatus: read\n${similar}---\n`);
  }
  for (let i = 0; i < works; i++) {
    const links = Array.from({ length: 1 + random((2 * papers) / works) }, () => `desk/paper-${random(papers)}`);
    if (i % 3 === 0) links.push(`~/code/plot-${random(works / 3)}.py`);
    const own = Array.from({ length: Math.floor(tasks / works / 2) }, (_, n) => `- [ ] ${pickOf(VERBS, i + n)} ${pickOf(THINGS, i * 3 + n)}\n`).join('');
    write(`Work/${pickOf(VERBS, i)} ${pickOf(THINGS, i)} ${i + 1}.md`, `---\nid: work-${i}\nstatus: ${pickOf(['now', 'next', 'later', 'next', 'done', 'later'], i)}\nlinks: ${JSON.stringify([...new Set(links)])}\n---\n## To do\n${own}`);
  }
  for (let i = 0; i < 4; i++) {
    write(`Drafts/Draft ${i + 1}.md`, `---\nid: draft-${i}\nwork: work-${i * 2}\n---\n## Notes\n`);
    write(`Meetings/Meeting ${i + 1}.md`, `---\nid: meeting-${i}\ndate: 2030-01-0${i + 1}\n---\n## To do\n- [ ] Ask about ${pickOf(THINGS, i)} link:desk/work-${i} link:desk/work-${i + 3}\n`);
  }
  const loose = tasks - works * Math.floor(tasks / works / 2) - 4;
  write('Tasks.md', Array.from({ length: loose }, (_, i) => `- [ ] ${pickOf(VERBS, i)} ${pickOf(THINGS, i + 4)} link:desk/work-${random(works)} link:~/code/plot-${random(works / 3)}.py:${i + 1}\n`).join(''));
}
const start = async () => {
  await desk(async (d) => {
    await d.updateSettings({ setupDone: true });
  });
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Work/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Work' })).toBeVisible();
};

const button = (name: string) => page.getByRole('button', { name, exact: true });
const picked = () => page.getByRole('region', { name: 'Picked' });
const canvas = () => page.getByRole('img', { name: /^Graph of/ });
const shot = async (name: string) => {
  if (!SHOTS) return;
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => (document.documentElement.dataset['theme'] = t), theme);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) });
  }
  await page.evaluate(() => delete document.documentElement.dataset['theme']);
};

test('pictures of a desk like a user’s, and of a big one', async () => {
  test.skip(!SHOTS, 'Only for looking.');
  for (const [name, size] of [['user', { works: 18, papers: 50, tasks: 20 }], ['big', { works: 60, papers: 500, tasks: 400 }]] as const) {
    seed(size);
    if (name === 'user') await start();
    else await page.waitForTimeout(1500);
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Work/ }).click();
    const began = Date.now();
    await button('Graph').click();
    await expect(canvas()).toBeVisible();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    console.log(name, 'all work opened in', Date.now() - began, 'ms');
    await shot(`${name}-all`);
    await button('Board').click();
    await page.locator('[data-work="work-0"]').click();
    const then = Date.now();
    await button('Graph').click();
    await expect(canvas()).toBeVisible();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    console.log(name, 'one work item opened in', Date.now() - then, 'ms');
    await shot(`${name}-one`);
  }
});
