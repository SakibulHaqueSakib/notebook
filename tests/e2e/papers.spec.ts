/** Papers in the built app, on the fake desk. Zotero links are caught: none reaches the system. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Desk, PaperPage, ZoteroAnnotation } from '../../src/shared/types';
import { launch } from './launch';

const FIRST = 'Sensing soil moisture with cheap probes (1)';
const UNREAD = 'An unread paper about field sensors, part 6';

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let fake: string | undefined;

/** Call the desk from the page, as the screens do. */
const desk = <T>(run: (desk: Desk) => Promise<T>): Promise<T> => page.evaluate(`(${run.toString()})(window.desk)`);
const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
const nav = (name: RegExp) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name }).click();
const tree = () => page.getByRole('navigation', { name: 'Collections' });
const row = (title: string) => page.getByRole('listitem').filter({ has: page.getByRole('button', { name: title, exact: true }) });
const firstPaper = () => desk((d) => d.getPaper({ id: 'paper-0' }));

test.beforeEach(async () => {
  fake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '1';
  ({ app, close } = await launch());
  await app.evaluate(({ shell }) => {
    const links: string[] = [];
    Object.assign(globalThis, { opened: links });
    shell.openExternal = async (url) => void links.push(url);
  });
  page = await app.firstWindow();
  // Both halves of a paper page, also on a small screen (below 1200 px they are tabs).
  await page.setViewportSize({ width: 1280, height: 820 });
  await nav(/^Papers/);
  await expect(page.getByRole('heading', { level: 1, name: 'My papers' })).toBeVisible();
});

test.afterEach(async () => {
  await close();
  if (fake === undefined) delete process.env['NOTEBOOK_FAKE'];
  else process.env['NOTEBOOK_FAKE'] = fake;
});

test('filter papers by Zotero tag on the desk and before importing', async () => {
  const cards = await desk(d => d.listPapers({}));
  const papers = await desk(d => d.listZoteroPapers(null));
  await app.evaluate(({ ipcMain }, { cards, papers, first, unread }) => {
    ipcMain.removeHandler('desk:listPapers');
    ipcMain.handle('desk:listPapers', () => cards.map(c => c.title === first ? { ...c, zoteroTags: ['Fen survey'] } : c));
    ipcMain.removeHandler('desk:listZoteroPapers');
    ipcMain.handle('desk:listZoteroPapers', () => papers.map(p => p.title === unread ? { ...p, zoteroTags: ['Fen survey'] } : p));
  }, { cards, papers, first: FIRST, unread: UNREAD });
  await nav(/^Tasks/);
  await nav(/^Papers/);
  const filter = page.getByRole('searchbox', { name: 'Filter papers' });
  await filter.fill('fen survey');
  await expect(page.locator('.paper-row-title')).toHaveText([FIRST]);
  await tree().getByRole('button', { name: 'All of Zotero' }).click();
  await filter.fill('fen survey');
  await expect(page.locator('.paper-row-title')).toHaveText([FIRST, UNREAD]);
});

test('Zotero reading order and saved tabs work across lists and visits', async () => {
  const sort = page.getByRole('combobox', { name: 'Sort' });
  const tabs = page.locator('.papers-toolbar').getByRole('button', { name: 'Open in Zotero', exact: true });
  const titles = page.locator('.paper-row-title');
  await sort.selectOption({ label: 'Recently opened in Zotero' });
  await expect(row(FIRST).getByText('Opened yesterday')).toBeVisible();
  await tree().getByRole('button', { name: 'All of Zotero' }).click();
  await expect(titles.first()).toHaveText(UNREAD);
  await expect(titles.nth(1)).toHaveText(FIRST);
  await expect(titles).toHaveCount(21);
  await expect(row(UNREAD).getByText(/^Opened today /)).toBeVisible();
  await tabs.focus();
  await page.keyboard.press('Space');
  await expect(tabs).toHaveAttribute('aria-pressed', 'true');
  await expect(titles).toHaveCount(2);
  await expect(page.getByText('Zotero is closed. These were open when it closed.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Filter papers' }).fill('field sensors');
  await expect(titles).toHaveCount(1);
  await tree().getByRole('button', { name: /^Methods/ }).click();
  await expect(titles.first()).toHaveText(UNREAD);
  await nav(/^Tasks/);
  await nav(/^Papers/);
  await expect(tabs).toHaveAttribute('aria-pressed', 'true');
  await expect(sort).toHaveValue('recent');
  await tree().getByRole('button', { name: /^My papers/ }).click();
  await expect(titles).toHaveText([FIRST]);
  await page.getByRole('group', { name: 'Show by status' }).getByRole('button', { name: 'Read', exact: true }).click();
  await expect(titles).toHaveCount(0);
  await expect.poll(opened).toEqual([]);
});

test('focus and Check Zotero refresh reading without a timer or a full check on focus', async () => {
  await app.evaluate(({ ipcMain }) => {
    let reads = 0;
    ipcMain.removeHandler('desk:getZoteroReading');
    ipcMain.handle('desk:getZoteroReading', () => ({
      ok: true, value: {
        running: true, recorded: ++reads > 1, opened: [],
        open: reads === 2 ? [{ groupId: null, key: 'ITEM1000' }] : [],
      },
    }));
  });
  await page.getByRole('combobox', { name: 'Sort' }).selectOption('recent');
  await expect(page.getByText('This Zotero does not record it.')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(row(FIRST).getByText('Open in Zotero', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Check Zotero' }).click();
  await expect(row(FIRST).getByText('Open in Zotero', { exact: true })).toHaveCount(0);
});

test('Open in Zotero handles loading, rapid focus, unseen papers, group copies and no-Zotero desks', async () => {
  // 1. Filter on while nothing has been read yet must not flash "No paper matches."
  await app.evaluate(({ ipcMain }) => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    Object.assign(globalThis, { readingCalls: () => calls, releaseReading: release });
    ipcMain.removeHandler('desk:getZoteroReading');
    ipcMain.handle('desk:getZoteroReading', async () => {
      calls++;
      await gate;
      return {
        ok: true,
        value: {
          running: true,
          recorded: true,
          opened: [{ ref: { groupId: 42, key: 'GROUP999' }, at: new Date().toISOString() }],
          open: [{ groupId: 42, key: 'GROUP999' }, { groupId: null, key: 'ADDED999' }],
          copies: [[{ groupId: 42, key: 'GROUP999' }, { groupId: null, key: 'ITEM1000' }]],
          unseenOpen: 1,
        },
      };
    });
  });
  await page.evaluate(() => {
    localStorage.setItem('notebook:papers:open', 'true');
    localStorage.setItem('notebook:papers:recent', 'true');
  });
  await nav(/^Tasks/);
  await nav(/^Papers/);
  await expect(page.getByText('Loading…')).toBeVisible();
  await expect(page.getByText('No paper matches.')).toHaveCount(0);

  // 2. Rapid focus events while a read is running do not start extra reads.
  await page.evaluate(() => {
    for (let i = 0; i < 5; i++) window.dispatchEvent(new Event('focus'));
  });
  const readings = () => app.evaluate(() => (globalThis as unknown as { readingCalls: () => number }).readingCalls());
  await expect.poll(readings).toBe(1);
  await page.waitForTimeout(100);
  expect(await readings()).toBe(1);

  // 3. Release reading: group copy alias matches FIRST (ITEM1000) and unseen open paper tells user to press Check Zotero.
  await app.evaluate(() => (globalThis as unknown as { releaseReading: () => void }).releaseReading());
  await expect(row(FIRST)).toBeVisible();
  await expect(page.getByText('1 open paper was added in Zotero since the last check. Press Check Zotero to include it.')).toBeVisible();

  // 4. Desk without Zotero ignores saved open/recent/All of Zotero choices and still shows desk papers.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('desk:getZoteroStatus');
    ipcMain.handle('desk:getZoteroStatus', () => ({ folder: null, checkedAt: null, papersWithNewNotes: 0, problem: null }));
    ipcMain.removeHandler('desk:listZoteroCollections');
    ipcMain.handle('desk:listZoteroCollections', () => []);
  });
  await page.evaluate(() => localStorage.setItem('notebook:papers:view', 'zotero'));
  await nav(/^Tasks/);
  await nav(/^Papers/);
  await expect(page.getByRole('heading', { level: 1, name: 'My papers' })).toBeVisible();
  await expect(row(FIRST)).toBeVisible();
  await expect(page.getByText('No paper matches.')).toHaveCount(0);
});

test('1,500 papers in All of Zotero stay quick to open, sort and search', async () => {
  const many = Array.from({ length: 1500 }, (_, i) => ({
    ref: { groupId: null, key: `BIG${String(i).padStart(5, '0')}` },
    title: `Invented study ${i} on calibration drift and field probes`,
    authors: [`Author ${i % 40}`, `Coauthor ${i % 17}`],
    year: 2010 + (i % 17),
    venue: `Journal of Measurements ${i % 12}`,
    doi: `10.1234/big.${i}`,
    citekey: `author${i}`,
    paperId: null,
    status: i % 5 === 0 ? 'reading' : null,
    hasNotes: false,
    newNotes: false,
    annotationCount: 0,
    link: `zotero://select/library/items/BIG${String(i).padStart(5, '0')}`,
  }));
  const reading = {
    ok: true,
    value: {
      running: true,
      recorded: true,
      opened: many.slice(0, 600).map((p, i) => ({
        ref: p.ref,
        at: new Date(Date.now() - (600 - i) * 60_000).toISOString(),
      })),
      open: [many[599]!.ref, many[598]!.ref],
    },
  };
  await app.evaluate(({ ipcMain }, payload) => {
    ipcMain.removeHandler('desk:listZoteroPapers');
    ipcMain.handle('desk:listZoteroPapers', () => payload.many);
    ipcMain.removeHandler('desk:getZoteroReading');
    ipcMain.handle('desk:getZoteroReading', () => payload.reading);
  }, { many, reading });

  const measure = async (name: string, act: () => Promise<unknown>) => {
    const start = Date.now();
    await act();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const ms = Date.now() - start;
    console.log(`1500 papers, ${name}: ${ms} ms`);
    return ms;
  };

  const openMs = await measure('open All of Zotero', async () => {
    await tree().getByRole('button', { name: 'All of Zotero' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'All of Zotero' })).toBeVisible();
    await expect(page.locator('.paper-row').first()).toBeVisible();
  });
  const sortMs = await measure('sort recently opened', async () => {
    await page.getByRole('combobox', { name: 'Sort' }).selectOption('recent');
    await expect(page.locator('.paper-row-title').first()).toContainText('Invented study 599');
  });
  const broadSearchMs = await measure('type broad search (all 1500 match)', async () => {
    const box = page.getByRole('searchbox', { name: 'Filter papers' });
    await box.click();
    await page.keyboard.type('study');
    await expect(box).toHaveValue('study');
  });
  const narrowSearchMs = await measure('narrow search to 1', async () => {
    const box = page.getByRole('searchbox', { name: 'Filter papers' });
    await box.fill('study 1499');
    await expect(page.locator('.paper-row')).toHaveCount(1);
  });
  const clearSearchMs = await measure('clear search back to 1500', async () => {
    const box = page.getByRole('searchbox', { name: 'Filter papers' });
    await box.fill('');
    await expect(page.locator('.paper-row-title').first()).toContainText('Invented study 599');
  });
  const limit = process.env['CI'] ? 1000 : 300;
  expect(openMs, 'open').toBeLessThan(limit);
  expect(sortMs, 'sort').toBeLessThan(limit);
  expect(broadSearchMs, 'broad search').toBeLessThan(limit);
  expect(narrowSearchMs, 'narrow search').toBeLessThan(limit);
  expect(clearSearchMs, 'clear search').toBeLessThan(limit);
  await page.getByRole('button', { name: /^Show more/ }).click();
  // At least those; the end of the list may come into view and bring the next ones too.
  const rows = page.locator('.paper-row');
  await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(200);
  await page.waitForTimeout(300);
  const listed = await rows.count();
  // A change on the desk reads the list again. What was scrolled to stays.
  // Its title is new too, which shows that the screen has the new list.
  await app.evaluate(({ ipcMain }, papers) => {
    ipcMain.removeHandler('desk:listZoteroPapers');
    ipcMain.handle('desk:listZoteroPapers', () => papers);
  }, many.map((p) => ({ ...p, title: p.title.replace('Invented', 'Renamed') })));
  await page.evaluate(`window.desk.addThought({ body: 'Any change' })`);
  await expect(page.locator('.paper-row-title').first()).toContainText('Renamed study 599');
  expect(await rows.count()).toBeGreaterThanOrEqual(listed);
});

test('tree: opens with the keyboard, remembers, opens in Zotero', async () => {
  const thesis = tree().getByRole('button', { name: /^Thesis \d/ });
  await expect(tree().getByRole('button', { name: /^Chapter 2/ })).toHaveCount(0);
  await thesis.focus();
  await page.keyboard.press('ArrowRight');
  await expect(tree().getByRole('button', { name: /^Chapter 2/ })).toBeVisible();
  await expect(tree().getByText('Field Lab (group)')).toBeVisible();

  await nav(/^Tasks/);
  await nav(/^Papers/);
  await expect(tree().getByRole('button', { name: /^Chapter 2/ })).toBeVisible();

  await thesis.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(tree().getByRole('button', { name: /^Chapter 2/ })).toHaveCount(0);

  await tree().getByRole('button', { name: 'Open Methods in Zotero' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(opened).toEqual(['zotero://select/library/collections/COLL0006']);
});

test('lists: one-click status, filter, import, check Zotero', async () => {
  await expect(row(UNREAD)).toHaveCount(0);
  await tree().getByRole('button', { name: /^Methods/ }).click();
  await expect(row(UNREAD).getByText('No notes')).toBeVisible();

  const reading = row(UNREAD).getByRole('button', { name: 'Reading' });
  await reading.click();
  await expect(reading).toHaveAttribute('aria-pressed', 'true');
  await row(UNREAD).getByRole('button', { name: 'Import notes' }).click();
  await expect(row(UNREAD).getByRole('button', { name: 'Update notes' })).toBeVisible();
  await row(UNREAD).getByRole('button', { name: `Open ${UNREAD} in Zotero` }).click();
  await expect.poll(opened).toEqual(['zotero://select/library/items/ITEM2005']);

  // It is on the desk now.
  await tree().getByRole('button', { name: /^My papers/ }).click();
  await page.getByRole('searchbox', { name: 'Filter papers' }).fill('field sensors');
  await expect(row(UNREAD)).toBeVisible();
  await expect(row(FIRST)).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Filter papers' }).fill('key paper');
  await expect(row(UNREAD)).toHaveCount(0);
  await expect(page.locator('.paper-row')).not.toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Filter papers' }).fill('');
  await page.getByRole('group', { name: 'Show by status' }).getByRole('button', { name: 'Read', exact: true }).click();
  await expect(row(FIRST)).toHaveCount(0);

  await page.getByRole('button', { name: 'Check Zotero' }).click();
  await expect(page.getByText('Checked just now')).toBeVisible();
});

test('paper page: highlights, my notes, tags, similar, explore', async () => {
  await row(FIRST).getByRole('button', { name: FIRST, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: FIRST })).toBeVisible();

  const highlight = page.locator('.hl-item').first();
  const actions = highlight.locator('.hl-actions');
  await page.mouse.move(0, 0);
  await expect(actions).toHaveCSS('opacity', '0');
  await highlight.getByRole('button', { name: 'Make task' }).focus();
  await expect(actions).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  const text = 'Probe readings drifted by several percent over one season without recalibration.';
  await expect.poll(async () => (await firstPaper())?.tasks.some((t) => t.text === text)).toBe(true);
  await highlight.hover();
  await highlight.getByRole('button', { name: 'Add to explore' }).click();
  await expect.poll(async () => (await firstPaper())?.toExplore.some((r) => r.text === text)).toBe(true);
  await highlight.getByRole('button', { name: 'Open p. 2 in Zotero' }).click();
  await expect.poll(async () => (await opened())[0]).toContain('zotero://open-pdf/');

  await page.getByRole('group', { name: 'Show by colour' }).getByRole('button', { name: 'definition' }).click();
  await expect(page.locator('.hl-item')).toHaveCount(2);
  await page.getByRole('button', { name: /^All \(10\)/ }).click();
  // The picture is asked for when it comes near.
  await page.locator('.hl-picture').scrollIntoViewIfNeeded();
  await expect(page.getByRole('img', { name: 'Picture from p. 10' })).toBeVisible();

  const notes = page.getByRole('textbox', { name: 'My notes' });
  await notes.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' Ask about the soil type.');
  await expect.poll(async () => (await firstPaper())?.myNotes).toContain('Ask about the soil type.');

  await page.getByRole('button', { name: '+ Tag' }).click();
  await page.keyboard.type('chapter 3');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await firstPaper())?.paper.tags).toContain('chapter 3');
  await page.getByRole('button', { name: 'Remove tag chapter 3' }).click();
  await expect.poll(async () => (await firstPaper())?.paper.tags).not.toContain('chapter 3');

  const before = (await firstPaper())!.similar.length;
  const fifth = (await desk((d) => d.getPaper({ id: 'paper-5' })))!.paper.title;
  await page.getByRole('searchbox', { name: 'Find a paper to link' }).fill(fifth);
  await page.locator('.link-choice').first().click();
  await expect.poll(async () => (await firstPaper())?.similar.length).toBe(before + 1);
  // Shown on the other paper too.
  await expect.poll(async () => (await desk((d) => d.getPaper({ id: 'paper-5' })))?.similar.map((p) => p.id)).toContain('paper-0');
});

test('800 highlights stay quick', async () => {
  const one = (await firstPaper()) as PaperPage;
  const all = one.imported!.annotations;
  one.imported!.annotations = Array.from({ length: 800 }, (_, i): ZoteroAnnotation => ({
    ...all[i % all.length]!,
    key: `BIG${i}`,
    sortIndex: String(i).padStart(5, '0'),
  }));
  await app.evaluate(({ ipcMain }, big) => {
    ipcMain.removeHandler('desk:getPaper');
    ipcMain.handle('desk:getPaper', () => big);
  }, one);

  const timed = async (name: string, limit: number, act: () => Promise<unknown>) => {
    const start = Date.now();
    await act();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const ms = Date.now() - start;
    console.log(`800 highlights, ${name}: ${ms} ms`);
    expect(ms, name).toBeLessThan(limit);
  };
  await timed('open', 3000, async () => {
    await row(FIRST).getByRole('button', { name: FIRST, exact: true }).click();
    await expect(page.locator('.hl-item')).toHaveCount(800);
  });
  await timed('scroll to the end', 1000, () => page.locator('.hl-item').last().scrollIntoViewIfNeeded());
  await timed('type in my notes', 1500, async () => {
    await page.getByRole('textbox', { name: 'My notes' }).click();
    await page.keyboard.type('quick words');
  });
  await timed('filter by colour', 1500, async () => {
    await page.getByRole('group', { name: 'Show by colour' }).getByRole('button', { name: 'heading' }).click();
    await expect(page.locator('.hl-item')).toHaveCount(80);
  });
});

test('axe finds nothing, in both themes', async () => {
  test.setTimeout(120_000);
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
    await page.evaluate((t) => (window as unknown as { desk: Desk }).desk.updateSettings({ theme: t }), theme);
    await nav(/^Papers/);
    await expect(row(FIRST)).toBeVisible();
    await check(`${theme} list`);
    await tree().getByRole('button', { name: /^Methods/ }).click();
    await expect(row(UNREAD)).toBeVisible();
    await check(`${theme} collection`);
    await tree().getByRole('button', { name: /^My papers/ }).click();
    await row(FIRST).getByRole('button', { name: FIRST, exact: true }).click();
    await expect(page.locator('.hl-item').first()).toBeVisible();
    await check(`${theme} paper`);
  }
  expect(found).toEqual([]);
});

test('Update notes reads Zotero first, in one press', async () => {
  await row('Modelling soil moisture with drones (2)').getByRole('button', { name: 'Modelling soil moisture with drones (2)', exact: true }).click();
  await expect(page.getByText('New highlights')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check Zotero' })).toBeVisible();
  await page.getByRole('button', { name: 'Update notes' }).click();
  await expect(page.getByText('Zotero checked. 1 new.')).toBeVisible();
  await expect(page.getByText('Checked just now')).toBeVisible();
  await expect(page.getByText('New highlights')).toHaveCount(0);
  await page.getByRole('button', { name: 'Update notes' }).click();
  await expect(page.getByText('Zotero checked. Nothing new.')).toBeVisible();
});

test('AI summary request can be set and cleared on a paper', async () => {
  await row(FIRST).getByRole('button', { name: FIRST, exact: true }).click();
  const request = page.getByRole('checkbox', { name: 'Summarise my notes' });
  await request.click();
  await expect(request).toBeChecked();
  await expect(page.getByRole('region', { name: 'For AI' }).getByText('Waiting')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [1280, 900]) {
    await page.setViewportSize({ width, height: 860 });
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(theme => (window as unknown as { desk: Desk }).desk.updateSettings({ theme }), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(request).toBeChecked();
    }
  }
  await page.getByRole('button', { name: 'Papers', exact: true }).click();
  await expect(row(FIRST).getByText('AI waiting')).toBeVisible();
  await row(FIRST).getByRole('button', { name: FIRST, exact: true }).click();
  await request.click();
  await expect(request).not.toBeChecked();
});

test('paper page shows Zotero tags, related papers, and BibTeX across widths', async () => {
  await row(FIRST).getByRole('button', { name: FIRST, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: FIRST })).toBeVisible();

  // Zotero tags: deduplicated against user's own tags ("methods"), quiet without ×, "+2 more" expands.
  const zoteroTags = page.getByRole('group', { name: 'From Zotero' });
  await expect(zoteroTags).toBeVisible();
  await expect(zoteroTags.locator('.tag-zotero')).toHaveCount(8);
  await expect(zoteroTags.getByText('methods', { exact: true })).toHaveCount(0);
  await expect(zoteroTags.locator('.tag-remove')).toHaveCount(0);
  await expect(zoteroTags.getByText('monitoring', { exact: true })).toHaveCount(0);
  const more = zoteroTags.getByRole('button', { name: /\+2 more/ });
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(zoteroTags.locator('.tag-zotero')).toHaveCount(10);
  await expect(zoteroTags.getByText('monitoring', { exact: true })).toBeVisible();

  // Related in Zotero: already-similar paper-1 is omitted; desk paper and unread Zotero paper show.
  const related = page.getByRole('group', { name: 'Related in Zotero' });
  await expect(related).toBeVisible();
  const secondTitle = (await desk((d) => d.getPaper({ id: 'paper-1' })))!.paper.title;
  const fifthTitle = (await desk((d) => d.getPaper({ id: 'paper-4' })))!.paper.title;
  const unreadRelated = 'An unread paper about field sensors, part 1';
  await expect(related.getByRole('button', { name: secondTitle, exact: true })).toHaveCount(0);
  await expect(related.getByRole('button', { name: fifthTitle, exact: true })).toBeVisible();
  await expect(related.getByRole('button', { name: unreadRelated, exact: true })).toBeVisible();

  // Opening a Zotero-only related paper opens it by its Zotero ref.
  await related.getByRole('button', { name: unreadRelated, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: unreadRelated })).toBeVisible();
  await expect(page.getByRole('region', { name: 'BibTeX' }).getByText('Press Check Zotero to get it.')).toBeVisible();

  // Return to FIRST and promote paper-4 to similar: it moves out of Related in Zotero.
  await page.getByRole('button', { name: 'Papers', exact: true }).click();
  await row(FIRST).getByRole('button', { name: FIRST, exact: true }).click();
  await related.getByRole('button', { name: `Add ${fifthTitle} to similar` }).click();
  await expect.poll(async () => (await firstPaper())?.similar.map((p) => p.id)).toContain('paper-4');
  await expect(related.getByRole('button', { name: fifthTitle, exact: true })).toHaveCount(0);

  // BibTeX block: mono, selectable, scrollable, Copy copies the text.
  const bibtexSection = page.getByRole('region', { name: 'BibTeX' });
  await expect(bibtexSection).toBeVisible();
  const bibCode = bibtexSection.locator('pre.bibtex-block');
  await expect(bibCode).toContainText('@article{okafor2012,');
  await expect(bibCode).toContainText(`title = {${FIRST}}`);
  await bibtexSection.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByText('Copied.')).toBeVisible();

  // Narrow tab layout (< 1200 px) holds Zotero tags, Related in Zotero, and BibTeX.
  await page.setViewportSize({ width: 900, height: 820 });
  await page.getByRole('group', { name: 'Part of the paper' }).getByRole('button', { name: 'My notes' }).click();
  await expect(zoteroTags).toBeVisible();
  await expect(related).toBeVisible();
  await expect(bibCode).toBeVisible();

  // Paper from Zotero without BibTeX shows the hint; paper not from Zotero shows no BibTeX section.
  await page.setViewportSize({ width: 1280, height: 820 });
  const zoteroNoBib = (await desk((d) => d.getPaper({ id: 'paper-12' })))!.paper.title;
  const nonZotero = (await desk((d) => d.getPaper({ id: 'paper-11' })))!.paper.title;
  await page.getByRole('button', { name: 'Papers', exact: true }).click();
  await row(zoteroNoBib).getByRole('button', { name: zoteroNoBib, exact: true }).click();
  await expect(page.getByRole('region', { name: 'BibTeX' }).getByText('Press Check Zotero to get it.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'BibTeX' }).getByRole('button', { name: 'Copy' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Papers', exact: true }).click();
  await row(nonZotero).getByRole('button', { name: nonZotero, exact: true }).click();
  await expect(page.getByRole('region', { name: 'BibTeX' })).toHaveCount(0);
});
