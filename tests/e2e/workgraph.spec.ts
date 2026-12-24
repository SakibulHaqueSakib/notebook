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

for (const [name, size] of [['user', { works: 18, papers: 50, tasks: 20 }], ['big', { works: 60, papers: 500, tasks: 400 }]] as const) {
  test(`pictures: ${name}`, async () => {
    test.skip(!SHOTS, 'Only for looking.');
    seed(size);
    await start();
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: /^Work/ }).click();
    const began = Date.now();
    await button('Graph').click();
    await expect(canvas()).toBeVisible();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    console.log(name, 'all work opened in', Date.now() - began, 'ms');
    await shot(`${name}-all`);
    await button('Board').click();
    await page.locator('[data-work="work-0"]').click();
    if (name === 'user') await shot('user-work-page');
    const then = Date.now();
    await button('Graph').click();
    await expect(canvas()).toBeVisible();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    console.log(name, 'one work item opened in', Date.now() - then, 'ms');
    await shot(`${name}-one`);
    if (name === 'user') {
      for (const look of ['calm', 'plain']) {
        await page.evaluate((l) => (document.documentElement.dataset['look'] = l), look);
        await shot(`user-one-${look}`);
      }
      await page.evaluate(() => delete document.documentElement.dataset['look']);
      for (const width of [1000, 1600]) {
        await page.setViewportSize({ width, height: 860 });
        await page.waitForTimeout(200);
        await shot(`user-one-${width}`);
      }
    }
  });
}

/** Two work items that share a file and a paper, one finished, one with nothing. */
async function small(): Promise<void> {
  const root = join(folder, 'desk');
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  mkdirSync(join(folder, 'code'));
  writeFileSync(join(folder, 'code/plot.py'), 'print("a plot")\n');
  writeFileSync(join(folder, 'code/probe.bin'), '0101');
  // As the app writes paths, also on Windows.
  const code = join(folder, 'code').replaceAll('\\', '/');
  write('Work/Rig.md', `---\nid: rig\nstatus: now\nlinks: ["desk/p1", "${code}/plot.py:1", "${code}/probe.bin"]\n---\n## To do\n- [ ] Fix the clamp\n- [x] Buy screws done:2030-01-01\n`);
  write('Work/Chapter.md', '---\nid: chapter\nstatus: next\nlinks: [desk/p2]\n---\n');
  write('Work/Old study.md', '---\nid: old\nstatus: done\nlinks: [desk/p1]\n---\n');
  write('Work/New idea.md', '---\nid: idea\nstatus: later\n---\n');
  write('Papers/p1.md', '---\nid: p1\ntitle: Probes in clay\nsimilar: [p2]\n---\n');
  write('Papers/p2.md', '---\nid: p2\ntitle: Probes in sand\n---\n');
  write('Tasks.md', `- [ ] Redo the plot link:desk/chapter link:${code}/plot.py:7\n`);
  await start();
}

test('from a work item through a shared file to another one, and back', async () => {
  await small();
  // The menu of a card, by keyboard.
  await page.locator('[data-work="rig"]').focus();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Graph', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rig' })).toBeVisible();
  await expect(canvas()).toBeVisible();

  // The middle is chosen already: all it has, in words. Done tasks only when asked for.
  await expect(picked().getByRole('heading', { level: 2 })).toHaveText('Rig');
  await expect(picked().getByRole('button', { name: 'Fix the clamp' })).toBeVisible();
  await expect(picked().getByRole('button', { name: 'Buy screws' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Done tasks' }).check();
  await expect(picked().getByRole('button', { name: 'Buy screws' })).toBeVisible();
  await shot('small-one');

  // A file: opened by the rules for linked files. What the app does not know is only shown in its folder.
  await picked().getByRole('button', { name: 'probe.bin' }).click();
  await expect(picked().getByRole('button', { name: 'Show in folder' })).toBeVisible();
  await expect(picked().getByRole('button', { name: 'Open', exact: true })).toHaveCount(0);
  await picked().getByRole('button', { name: 'Rig', exact: true }).click();
  await picked().getByRole('button', { name: 'plot.py' }).click();
  await picked().getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'plot.py' })).toContainText('a plot');
  await button('Close').last().click();

  // The other task's line 7 is the same file: one dot, which leads to the other work item.
  await expect(picked().getByRole('button', { name: 'Redo the plot' })).toBeVisible();
  await picked().getByRole('button', { name: 'Show its links' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'plot.py' })).toBeVisible();
  await picked().getByRole('button', { name: 'Redo the plot' }).click();
  await picked().getByRole('button', { name: 'Chapter' }).click();
  await picked().getByRole('button', { name: 'Show its links' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Chapter' })).toBeVisible();
  await button('Back').click();
  await expect(page.getByRole('heading', { level: 1, name: 'plot.py' })).toBeVisible();
  await button('Back').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rig' })).toBeVisible();
  await button('Back').click();
  await expect(page.locator('[data-work="rig"]')).toBeVisible();

  // One with nothing says what to do. From its own page.
  await page.locator('[data-work="idea"]').click();
  await button('Graph').click();
  await expect(page.getByText('Add tasks, papers and files to this work item, and they appear here.')).toBeVisible();
  await shot('small-empty');
});

test('all work: Board or Graph, a click picks and a second opens, and the same as a list', async () => {
  await small();
  await button('Graph').click();
  await expect(canvas()).toBeVisible();
  await expect(page.getByText('3 work items')).toBeVisible();

  // Look for a work item: the canvas names what is under the pointer.
  const { name, x, y } = await canvas().evaluate((el: HTMLCanvasElement) => {
    const box = el.getBoundingClientRect();
    for (let y = box.top + 10; y < box.bottom; y += 10) {
      for (let x = box.left + 10; x < box.right; x += 10) {
        el.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, pointerType: 'mouse' }));
        if (['Rig', 'Chapter', 'New idea'].includes(el.title)) return { name: el.title, x, y };
      }
    }
    throw new Error('No work item in the graph.');
  });
  await page.mouse.click(x, y);
  await expect(picked().getByRole('heading', { level: 2 })).toHaveText(name);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(name);
  await button('Back to graph').click();
  await expect(canvas()).toBeVisible();

  await button('As a list').click();
  const papers = page.getByRole('region', { name: 'Papers and their links' });
  await expect(papers.getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('region', { name: 'Work items and their links' })).not.toContainText('Old study');
  await page.getByRole('checkbox', { name: 'Finished work' }).check();
  await expect(papers.getByRole('listitem').first()).toContainText('Belongs to:Old studyRig');
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Files' }).click();
  await expect(papers).toHaveCount(0);
  await shot('small-list');
  // By keyboard: into the panel and back to the row.
  await page.locator('[data-dot="chapter"]').focus();
  await page.keyboard.press('Enter');
  await expect(picked().getByRole('heading', { level: 2 })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-dot="chapter"]')).toBeFocused();
  await page.getByRole('searchbox', { name: 'Search the graph' }).fill('no such thing');
  await expect(page.locator('.graph-row')).toHaveCount(0);
  await button('Board').click();
  await expect(page.locator('[data-work="rig"]')).toBeVisible();
});

test('Add… links, live rename/delete, ticking a picked task, sync without jumping, and twin files (?file=)', async () => {
  await small();
  // Add a second work item inside Rig and Rig inside Chapter via the real Add… dialog, plus a file with a line.
  await page.locator('[data-work="rig"]').click();
  const belongs = page.getByRole('region', { name: 'Belongs to this work' });
  await belongs.getByRole('button', { name: 'Add…' }).click();
  const box = page.getByRole('dialog', { name: 'Add to this work' });
  await box.getByRole('searchbox').fill('Chapter');
  await box.getByRole('button', { name: /^Chapter/ }).click();
  await pick(app, page, join(folder, 'code/plot.py'));
  await box.getByRole('spinbutton', { name: 'Line (optional)' }).fill('12');
  await box.getByRole('button', { name: 'Choose a file…' }).click();
  await box.getByRole('button', { name: 'Done' }).click();

  await button('Back to board').click();
  await page.locator('[data-work="chapter"]').click();
  await belongs.getByRole('button', { name: 'Add…' }).click();
  await box.getByRole('searchbox').fill('Rig');
  await box.getByRole('button', { name: /^Rig/ }).click();
  await box.getByRole('button', { name: 'Done' }).click();

  // Connect a folder remote before opening the graph so we can sync live changes.
  const remote = join(folder, 'remote');
  mkdirSync(remote, { recursive: true });
  await pick(app, page, remote);
  await desk(async (d, path) => {
    const r = await d.connectStorage({ kind: 'folder', path });
    if (!r.ok) throw new Error(r.problem.message);
  }, remote);

  // Open Rig's graph: mutual work items show both Belongs to and Work items, and plot.py stays one dot.
  await button('Back to board').click();
  await page.locator('[data-work="rig"]').click();
  await button('Graph').click();
  await expect(canvas()).toBeVisible();
  await expect(picked().getByRole('heading', { level: 3, name: 'Belongs to' })).toBeVisible();
  await expect(picked().getByRole('heading', { level: 3, name: 'Work items' })).toBeVisible();
  await expect(picked().getByRole('button', { name: 'plot.py' })).toHaveCount(1);

  // Record Rig's position on the canvas before a live sync.
  const findDot = (title: string) =>
    canvas().evaluate((el: HTMLCanvasElement, wanted: string) => {
      const box = el.getBoundingClientRect();
      for (let y = box.top + 8; y < box.bottom; y += 8) {
        for (let x = box.left + 8; x < box.right; x += 8) {
          el.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, pointerType: 'mouse' }));
          if (el.title === wanted) return { x, y };
        }
      }
      return null;
    }, title);
  const rigAt = (await findDot('Rig'))!;
  expect(rigAt).not.toBeNull();

  // A sync brings a new paper linked to Rig: it appears, and Rig does not jump.
  writeFileSync(join(remote, 'Papers/p3.md'), '---\nid: p3\ntitle: Synced clay paper\n---\n');
  const remoteRig = join(remote, 'Work/Rig.md');
  const rigText = await desk(async (d) => (await d.readNote('rig'))!.body);
  writeFileSync(remoteRig, `---\nid: rig\nstatus: now\nlinks: ["desk/p1", "desk/p3", "${join(folder, 'code').replaceAll('\\', '/')}/plot.py:1", "${join(folder, 'code').replaceAll('\\', '/')}/probe.bin", "desk/chapter"]\n---\n${rigText}`);
  await desk(async (d) => {
    const r = await d.syncNow();
    if (!r.ok) throw new Error(r.problem.message);
  });
  await expect(picked().getByRole('button', { name: 'Synced clay paper' })).toBeVisible();
  const titleAfterSync = await canvas().evaluate((el: HTMLCanvasElement, at: { x: number; y: number }) => {
    el.dispatchEvent(new PointerEvent('pointermove', { clientX: at.x, clientY: at.y, pointerType: 'mouse' }));
    return el.title;
  }, rigAt);
  expect(titleAfterSync).toBe('Rig');

  // Rename a note while the graph is open: its name updates live.
  await desk(async (d) => {
    const n = (await d.readNote('chapter'))!;
    await d.updateWork('chapter', { title: 'Chapter renamed', version: n.version });
  });
  await expect(picked().getByRole('button', { name: 'Chapter renamed' }).first()).toBeVisible();

  // Delete a note while it is picked: the panel closes cleanly instead of breaking.
  await picked().getByRole('button', { name: 'Synced clay paper' }).click();
  await expect(picked().getByRole('heading', { level: 2 })).toHaveText('Synced clay paper');
  await desk(async (d) => {
    const n = (await d.readNote('p3'))!;
    await d.removeNote('p3', n.version);
  });
  await expect(picked()).toHaveCount(0);

  // Pick a task while Done tasks is off, then tick it elsewhere: it stays picked as "Task, done" until closed.
  const rigNow = (await findDot('Rig'))!;
  expect(rigNow).not.toBeNull();
  await page.mouse.click(rigNow.x, rigNow.y);
  await expect(picked().getByRole('heading', { level: 2 })).toHaveText('Rig');
  await picked().getByRole('button', { name: 'Fix the clamp' }).click();
  await expect(picked().getByRole('heading', { level: 2 })).toHaveText('Fix the clamp');
  await desk(async (d) => {
    const task = (await d.listTasks({ noteId: 'rig' })).find((t) => t.text === 'Fix the clamp')!;
    await d.setTaskDone(task.ref, true);
  });
  await expect(picked()).toContainText('Task, done');
  await picked().getByRole('button', { name: 'Close' }).click();
  await expect(picked()).toHaveCount(0);

  // Second file of one note (?file=): opening Graph from the twin's page works.
  writeFileSync(join(folder, 'desk/Work/Rig2.md'), '---\nid: rig\nstatus: now\nlinks: [desk/p1]\n---\n## To do\n- [ ] Twin task\n');
  await button('Back').click();
  await button('Back to board').click();
  await page.locator('[data-work^="rig?file="]').click();
  await button('Graph').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rig' })).toBeVisible();
  await expect(picked().getByRole('button', { name: 'Twin task' })).toBeVisible();
});

test('opening a paper, draft, meeting, work item or loose task from a graph has Back straight to that dot', async () => {
  await small();
  const root = join(folder, 'desk');
  writeFileSync(join(root, 'Drafts/d1.md'), '---\nid: d1\ntitle: Rig draft\nwork: rig\n---\n## Notes\n');
  writeFileSync(join(root, 'Meetings/m1.md'), '---\nid: m1\ndate: 2030-01-02\ntitle: Rig meeting\n---\n## To do\n- [ ] Ask about rig link:desk/rig\n');

  await page.locator('[data-work="rig"]').click();
  await button('Graph').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rig' })).toBeVisible();

  // Open a paper, then come straight back to Rig's graph.
  await picked().getByRole('button', { name: 'Probes in clay' }).click();
  await picked().getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Probes in clay' })).toBeVisible();
  await button('Back to graph').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rig' })).toBeVisible();

  // Open a draft, then come straight back to Rig's graph.
  await picked().getByRole('button', { name: 'Rig draft' }).click();
  await picked().getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Rig draft');
  await button('Back to graph').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rig' })).toBeVisible();

  // Open a meeting (via its task), then come straight back to Rig's graph.
  await picked().getByRole('button', { name: 'Ask about rig' }).click();
  await picked().getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Rig meeting');
  await button('Back to graph').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rig' })).toBeVisible();

  // Walk to plot.py in the middle, open a loose task (Tasks.md), then come straight back to plot.py in the middle.
  await picked().getByRole('button', { name: 'plot.py' }).click();
  await picked().getByRole('button', { name: 'Show its links' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'plot.py' })).toBeVisible();
  await picked().getByRole('button', { name: 'Redo the plot' }).click();
  await picked().getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
  await button('Back to graph').click();
  await expect(page.getByRole('heading', { level: 1, name: 'plot.py' })).toBeVisible();

  // Open a work item from plot.py's graph, then come straight back to plot.py (not the board).
  await picked().getByRole('button', { name: 'Rig' }).click();
  await picked().getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Rig');
  await button('Back to graph').click();
  await expect(page.getByRole('heading', { level: 1, name: 'plot.py' })).toBeVisible();
});
