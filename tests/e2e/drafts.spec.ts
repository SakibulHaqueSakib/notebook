/** Drafts in the built app with the real desk and a real LaTeX: the main path. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createServer } from 'vite';
import { launch, pick } from './launch';
import type {} from '../../src/ui/window';

const MAIN = ['\\documentclass{article}', '\\begin{document}', '\\input{chapters/intro}', '\\newpage Two.', '\\newpage Three.', '\\newpage Four.', '\\end{document}', ''].join('\n');

test('write an edit about a line, make the PDF, tick it and keep a version', async () => {
  test.skip(spawnSync('latexmk', ['-v']).status !== 0, 'latexmk is not installed');
  // Another file may have asked for the fake desk in this same process: this test needs the real one.
  const fake = process.env['NOTEBOOK_FAKE'];
  delete process.env['NOTEBOOK_FAKE'];
  const { app, close } = await launch();
  if (fake !== undefined) process.env['NOTEBOOK_FAKE'] = fake;
  const folder = mkdtempSync(join(tmpdir(), 'notebook-drafts-'));
  try {
    const paper = join(folder, 'Paper');
    mkdirSync(join(paper, 'chapters'), { recursive: true });
    writeFileSync(join(paper, 'main.tex'), MAIN);
    writeFileSync(join(paper, 'chapters/intro.tex'), 'Probes drift.\nHow many probes?\n');

    const page = await app.firstWindow();
    const complaints: string[] = [];
    page.on('console', (message) => {
      if (/fake worker|Content Security Policy/i.test(message.text())) complaints.push(message.text());
    });
    await pick(app, page, join(folder, 'desk'));
    await page.evaluate(async (path) => {
      await window.desk!.createDesk(path);
      await window.desk!.updateSettings({ setupDone: true });
    }, join(folder, 'desk'));

    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Drafts' }).click();
    await page.getByRole('region', { name: 'Drafts' }).getByRole('button', { name: 'New draft' }).click();
    const title = page.getByRole('textbox', { name: 'Title' });
    await title.fill('Probe drift');
    await title.press('Enter');
    await expect(page.getByText('No LaTeX folder yet')).toBeVisible();
    await expect(page.getByText('No PDF yet. Make it on the computer that has the LaTeX folder, then sync both.')).toBeVisible();

    // The page may not name a folder that was not picked.
    const refused = await page.evaluate(() => window.desk!.linkDraftFolder('any', '/usr/share'));
    expect(refused).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });

    await app.evaluate(({ dialog, shell }, picked) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
      shell.openPath = async (path) => {
        (globalThis as { opened?: string }).opened = path;
        return '';
      };
    }, paper);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await expect(page.getByRole('combobox', { name: 'Main file' })).toHaveValue('main.tex');
    await page.getByRole('button', { name: 'Open folder' }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as { opened?: string }).opened)).toContain('Paper');

    // PDF: drawn by pdf.js in a worker, under the app's own content policy.
    await page.getByRole('button', { name: 'Make PDF' }).click();
    await expect(page.locator('.pdf-page-box canvas').first()).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText('of 4')).toBeVisible();
    await expect(page.locator('.textLayer').first()).toContainText('Probes drift');
    expect(page.workers()).toHaveLength(1);
    expect(complaints).toEqual([]);

    // The place in the PDF stays when it is made again.
    const number = page.getByRole('textbox', { name: 'Page number' });
    await number.fill('3');
    await number.press('Enter');
    await expect(number).toHaveValue('3');
    writeFileSync(join(paper, 'main.tex'), MAIN.replace('Three.', 'Three, again.'));
    await page.getByRole('button', { name: 'Make PDF' }).click();
    await expect(page.locator('[data-page="3"] .textLayer')).toContainText('again', { timeout: 40_000 });
    await expect(number).toHaveValue('3');

    // A line becomes an edit.
    await page.getByRole('button', { name: 'Files' }).click();
    await page.getByRole('combobox', { name: 'File', exact: true }).selectOption('chapters/intro.tex');
    await page.getByRole('button', { name: 'Write an edit about line 2' }).click();
    await page.getByRole('textbox', { name: 'What to change' }).fill('Say how many');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('checkbox', { name: 'Say how many' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'intro.tex, line 2' })).toBeVisible();
    expect(readFileSync(join(folder, 'desk/Drafts/Probe drift.md'), 'utf8')).toContain('- [ ] Say how many at:chapters/intro.tex:2');

    // Notes are only the notes.
    const notes = page.getByRole('textbox', { name: 'Notes' });
    await notes.click();
    await page.keyboard.type('Ask Sam first.');
    await expect.poll(() => readFileSync(join(folder, 'desk/Drafts/Probe drift.md'), 'utf8')).toMatch(/## Notes\nAsk Sam first\.[\s\S]*## Edits\n- \[ \] Say how many/);

    // The page with all its parts, and the list, pass the same accessibility rules as the other screens.
    await page.evaluate(readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8'));
    const axe = () =>
      page.evaluate(async () => {
        const { axe } = window as unknown as { axe: typeof import('axe-core') };
        await new Promise((done) => setTimeout(done, 300));
        const result = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
        return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
      });
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => window.desk!.updateSettings({ theme: t }), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const tab of ['PDF', 'Versions', 'Files']) {
        await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: tab }).click();
        if (tab === 'PDF') await expect(page.locator('.pdf-page-box canvas').first()).toBeVisible();
        expect(await axe(), `${theme} ${tab}`).toEqual([]);
      }
      await page.getByRole('button', { name: 'All drafts' }).click();
      expect(await axe(), `${theme} list`).toEqual([]);
      await page.getByRole('button', { name: /^Probe drift/ }).click();
    }

    // In a separate window the PDF selection can become an edit with its own instruction.
    await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'PDF' }).click();
    const opening = app.waitForEvent('window');
    await page.getByRole('button', { name: 'New window' }).click();
    const pdfWindow = await opening;
    // It has the look of the main window, and follows it.
    await expect(pdfWindow.locator('html')).toHaveAttribute('data-look', 'clear');
    await page.evaluate(() => localStorage.setItem('notebook:look', 'calm'));
    await expect(pdfWindow.locator('html')).toHaveAttribute('data-look', 'calm');
    const pdfPage = pdfWindow.getByRole('textbox', { name: 'Page number' });
    await expect(pdfWindow.getByText('of 4')).toBeVisible();
    await pdfPage.fill('1');
    await pdfPage.press('Enter');
    await expect(pdfWindow.locator('[data-page="1"] .textLayer')).toContainText('Probes drift');
    await pdfWindow.getByRole('button', { name: 'Zoom out' }).click();
    await pdfWindow.getByRole('button', { name: 'Full screen' }).click();
    await expect(pdfWindow.getByRole('button', { name: 'Exit full screen' })).toBeVisible();
    await selectWords(pdfWindow, '[data-page="1"] .textLayer span', 'Probes drift');
    await pdfWindow.getByRole('group', { name: 'Selected text' }).getByRole('button', { name: 'Add edit' }).click();
    const edit = pdfWindow.getByRole('textbox', { name: 'What to change' });
    await expect(edit).toBeFocused();
    await edit.fill('Check the probe model');
    await edit.press('Enter');
    await expect(pdfWindow.getByRole('dialog', { name: 'Add edit' })).toHaveCount(0);
    await pdfWindow.close();
    await expect(page.getByText('“Probes drift”', { exact: true })).toBeVisible();
    const pdfEdit = page.getByRole('listitem').filter({ has: page.getByRole('checkbox', { name: 'Check the probe model' }) });
    await pdfEdit.getByRole('button', { name: 'Page 1' }).click();
    await expect.poll(() => page.evaluate(() => CSS.highlights.get('draft-quote')?.size)).toBe(1);

    // Under Tasks the place is a link, not text, and leads back to the line.
    await page.keyboard.press('ControlOrMeta+2');
    await expect(page.getByRole('checkbox', { name: 'Say how many' })).toBeVisible();
    await expect(page.getByText('at:chapters')).toHaveCount(0);
    await page.getByRole('button', { name: 'intro.tex, line 2' }).click();
    await expect(page.locator('.draft-lines li.is-shown')).toContainText('How many probes?');

    await page.getByRole('checkbox', { name: 'Say how many' }).click();
    await expect(page.getByText('Done (1)')).toBeVisible();

    await page.getByRole('button', { name: 'Keep a version' }).click();
    await page.getByRole('textbox', { name: 'Name of this version' }).fill('Sent to Sam');
    await page.getByRole('button', { name: 'Keep', exact: true }).click();
    await page.getByRole('button', { name: 'Versions (1)' }).click();
    await page.getByRole('button', { name: 'PDF of Sent to Sam' }).click();
    await expect(page.getByText('Kept version “Sent to Sam”')).toBeVisible();
    await expect(page.locator('.pdf-page-box canvas').first()).toBeVisible();

    renameSync(paper, paper + ' elsewhere');
    await page.getByRole('button', { name: 'Back to now' }).click();
    await expect(page.getByText('Not on this computer')).toBeVisible();
    await expect(notes).toContainText('Ask Sam first.');
  } finally {
    await close();
    rmSync(folder, { recursive: true, force: true });
  }
});

async function selectWords(page: Page, selector: string, words: string) {
  const target = page.locator(selector).filter({ hasText: words }).first();
  await expect(target).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  await target.evaluate((node, quote) => {
    const text = node.firstChild!;
    const from = text.textContent!.indexOf(quote);
    const range = new Range();
    range.setStart(text, from);
    range.setEnd(text, from + quote.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }, words);
}

/** One invented page and one ordinary PDF highlight, with a supervisor's comment. */
function markedPdf(): Buffer {
  const words = 'BT /F1 18 Tf 40 150 Td (Probes drift under glass.) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 210] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R /Annots [6 0 R] >>',
    `<< /Length ${words.length} >>\nstream\n${words}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Annot /Subtype /Highlight /Rect [39 145 237 170] /QuadPoints [39 170 237 170 39 145 237 145] /T (A Reviewer) /Contents (Add the range.) /C [1 1 0] >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((obj, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return offset;
  });
  return Buffer.from(pdf + `xref\n0 7\n0000000000 65535 f \n${offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Root 1 0 R /Size 7 >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

test('capture file text, take PDF comments in once, and cite a desk highlight', async () => {
  const previousFake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '1';
  const { app, close } = await launch().finally(() => {
    if (previousFake === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = previousFake;
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Drafts' }).click();
    await page.getByRole('button', { name: /^Probe drift over a season/ }).click();
    await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Files' }).click();
    await selectWords(page, '.draft-lines code', 'The probes drifted');
    const bar = page.getByRole('group', { name: 'Selected text' });
    await expect(bar).toBeVisible();
    await bar.getByRole('button', { name: 'Add to notes' }).click();
    const notes = page.getByRole('region', { name: 'Notes' });
    await notes.getByRole('button', { name: 'Read', exact: true }).click();
    await expect(notes.getByText('The probes drifted')).toBeVisible();
    await notes.getByRole('link', { name: 'main.tex, line 4' }).click();
    await expect(page.locator('.draft-lines .is-shown')).toContainText('The probes drifted');
    await expect.poll(() => page.evaluate(() => CSS.highlights.get('draft-quote')?.size)).toBe(1);

    await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'PDF' }).click();
    await page.locator('input[type=file]').setInputFiles({ name: 'review.pdf', mimeType: 'application/pdf', buffer: markedPdf() });
    const comments = page.getByRole('dialog', { name: 'Take in comments from this PDF' });
    await expect(comments.getByText('Page 1 · A Reviewer')).toBeVisible();
    await expect(comments.getByText('Colour #ffff00')).toBeVisible();
    await expect(comments.getByText('Probes drift under glass.')).toBeVisible();
    await expect(comments.getByText('Add the range.')).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(t => window.desk!.updateSettings({ theme: t }), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.screenshot({ path: `/tmp/notebook-draft-comments-${theme}.png` });
    }
    const importBoth = async () => {
      await comments.getByRole('checkbox', { name: 'Add edit' }).check();
      await comments.getByRole('checkbox', { name: 'Add to notes' }).check();
      await comments.getByRole('button', { name: 'Take in selected' }).click();
      await expect(comments).toHaveCount(0);
    };
    await importBoth();
    await page.getByRole('button', { name: 'Take in comments from this PDF' }).click();
    await importBoth();
    await expect(page.getByRole('checkbox', { name: 'Review PDF comment' })).toHaveCount(1);
    await expect(notes.getByText('Comment: Add the range.', { exact: false })).toHaveCount(1);

    await notes.getByRole('button', { name: 'Add reference' }).click();
    const reference = page.getByRole('dialog', { name: 'Add reference' });
    await reference.getByRole('textbox', { name: 'Find a paper' }).fill('Sensing soil moisture');
    await reference.getByRole('combobox', { name: 'Paper', exact: true }).selectOption('paper-0');
    await reference.getByRole('combobox', { name: 'Highlight' }).selectOption('1');
    await reference.getByRole('button', { name: 'Add reference' }).click();
    await expect(notes.getByText(/A\. Okafor.*2012.*@okafor2012/)).toBeVisible();
    await notes.getByRole('link', { name: 'Paper, page 2' }).click();
    await expect(page.getByRole('heading', { name: /Sensing soil moisture with cheap probes/ })).toBeVisible();
  } finally {
    await close();
  }
});

const SHOTS = process.env['SHOTS'];

async function shots(page: Page, name: string) {
  if (!SHOTS) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, `${name}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: null });
}

async function violations(page: Page) {
  await page.evaluate(readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8'));
  return page.evaluate(async () => {
    const { axe } = window as unknown as { axe: typeof import('axe-core') };
    await new Promise((done) => setTimeout(done, 300));
    const result = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
    return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
  });
}

const marked = (page: Page) => page.evaluate(() => [...(CSS.highlights.get('draft-quote') ?? [])].map(String));

test('a draft without the folder here: its PDF is said to be all there is, and can be marked', async () => {
  const previousFake = process.env['NOTEBOOK_FAKE'];
  process.env['NOTEBOOK_FAKE'] = '1';
  const { app, close } = await launch().finally(() => {
    if (previousFake === undefined) delete process.env['NOTEBOOK_FAKE'];
    else process.env['NOTEBOOK_FAKE'] = previousFake;
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Drafts' }).click();
    const row = page.getByRole('button', { name: /^Grant report/ });
    await expect(row).toContainText('PDF only');
    await expect(page.getByRole('button', { name: /^Thesis chapter 3/ })).not.toContainText('PDF only');
    await shots(page, '1280-list');

    // With the folder here: one quiet line.
    await page.getByRole('button', { name: /^Probe drift over a season/ }).click();
    await expect(page.getByText(/^Other devices get this PDF · /)).toBeVisible();
    await expect(page.locator('.pdf-page-box canvas')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add edit on this page' })).toHaveCount(0);
    await shots(page, '1280-shared');
    await page.getByRole('button', { name: 'All drafts' }).click();

    await row.click();
    const right = page.getByRole('region', { name: 'PDF and files' });
    await expect(right.getByText('PDF only on this device')).toBeVisible();
    await expect(right.getByText(/The LaTeX files stay on Lab computer\. You see its PDF of .*it goes back with the next sync\./)).toBeVisible();
    await expect(right.getByRole('button', { name: 'Choose folder' })).toBeVisible();
    await expect(right.getByText(/^From Lab computer · /)).toBeVisible();
    const tabs = page.getByRole('group', { name: 'Show' });
    await expect(tabs.getByRole('button')).toHaveText(['PDF', 'Versions']);
    for (const name of ['Make PDF', 'Keep a version', 'Show LaTeX']) await expect(page.getByRole('button', { name })).toHaveCount(0);
    await expect(page.locator('[data-page="1"] .textLayer')).toContainText('The budget covers');

    // Selected words become an edit, by keyboard too.
    await selectWords(page, '[data-page="1"] .textLayer span', 'two seasons');
    const bar = page.getByRole('group', { name: 'Selected text' });
    await expect(bar.getByRole('button', { name: 'Show LaTeX' })).toHaveCount(0);
    await bar.getByRole('button', { name: 'Add edit' }).click();
    const box = page.getByRole('textbox', { name: 'What to change' });
    await expect(box).toBeFocused();
    await box.fill('Say which seasons');
    await box.press('Enter');
    await expect(page.getByRole('checkbox', { name: 'Say which seasons' })).toBeVisible();

    await page.getByRole('button', { name: 'Add edit on this page' }).press('Enter');
    await expect(box).toBeFocused();
    await box.fill('Shorten this page');
    await box.press('Enter');
    await expect(page.getByRole('checkbox', { name: 'Shorten this page' })).toBeVisible();

    // Edits from another device open at their page; words that have moved are found on theirs.
    await page.evaluate(async () => {
      const { draft } = (await window.desk!.getDraft('draft-2'))!;
      await window.desk!.addDraftSources(draft.id, [
        { edit: 'Name the funder', at: { kind: 'pdf', page: 1 }, quote: 'The budget covers two seasons' },
        // Written when these words were on page 1.
        { edit: 'Check the probe count', at: { kind: 'pdf', page: 1 }, quote: 'Twelve probes were placed' },
        { edit: 'Cut the old claim', at: { kind: 'pdf', page: 2 }, quote: 'No probe ever failed' },
      ], draft.version);
    });
    const place = (edit: string) => page.getByRole('listitem').filter({ has: page.getByRole('checkbox', { name: edit }) }).getByRole('button', { name: /^Page/ });
    await place('Name the funder').click();
    await expect.poll(() => marked(page)).toEqual(['The budget covers two seasons']);
    await place('Check the probe count').click();
    await expect.poll(() => marked(page)).toEqual(['Twelve probes were placed']);
    await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('2');
    await expect(page.getByText('These words have changed since.')).toHaveCount(0);
    await place('Cut the old claim').click();
    await expect(page.getByText('These words have changed since.')).toBeVisible();

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      expect(await violations(page), colorScheme).toEqual([]);
    }
    await shots(page, '1280-only');
    await page.setViewportSize({ width: 900, height: 700 });
    await shots(page, '900-only');
    await tabs.getByRole('button', { name: 'Versions' }).click();
    await expect(page.getByText('Keep one on the computer with the LaTeX folder', { exact: false })).toBeVisible();
  } finally {
    await close();
  }
});

test('under the PDF: what other devices get', async () => {
  // Another test here may have asked for the fake desk: this one needs the real one.
  const fake = process.env['NOTEBOOK_FAKE'];
  delete process.env['NOTEBOOK_FAKE'];
  const { app, close } = await launch();
  if (fake !== undefined) process.env['NOTEBOOK_FAKE'] = fake;
  const root = mkdtempSync(join(tmpdir(), 'notebook-drafts-words-'));
  try {
    const paper = join(root, 'Paper'), local = join(root, 'desk'), remote = join(root, 'remote');
    mkdirSync(paper);
    mkdirSync(remote);
    const put = (file: string, text: string, at: string, size?: number) => {
      writeFileSync(join(paper, file), text);
      if (size) truncateSync(join(paper, file), size);
      utimesSync(join(paper, file), new Date(at), new Date(at));
    };
    writeFileSync(join(paper, 'main.tex'), MAIN);
    put('old.pdf', '%PDF-1.4\nold\n%%EOF\n', '2026-01-01T10:00:00Z');
    put('main.pdf', '%PDF-1.4\nfirst\n%%EOF\n', '2026-01-02T10:00:00Z');
    const page = await app.firstWindow();
    for (const folder of [local, remote, paper]) await pick(app, page, folder);
    await page.evaluate(async ({ local, remote }) => {
      const desk = window.desk!;
      await desk.createDesk(local);
      await desk.updateSettings({ setupDone: true, syncMode: 'manual' });
      await desk.connectStorage({ kind: 'folder', path: remote });
      await desk.addDraft({ title: 'Invented words' });
    }, { local, remote });
    await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Drafts' }).click();
    await page.getByRole('button', { name: /^Invented words/ }).click();
    await page.getByRole('button', { name: 'Choose folder' }).click();
    const says = (words: string | RegExp) => expect(page.getByText(words, { exact: true })).toBeVisible();
    const sync = () => page.evaluate(() => window.desk!.syncNow().then(() => undefined));
    const choose = (pdf: string | null) => page.evaluate(async (pdf) => {
      const [draft] = await window.desk!.listDrafts();
      await window.desk!.setDraftFiles(draft!.id, { pdf });
    }, pdf);

    await says('Other devices get this PDF with the next sync.');
    await sync();
    await says(/^Other devices get this PDF · .+/);
    await choose('old.pdf');
    await says(/^Other devices have a newer PDF, from .+, of .+\.$/);
    await choose(null);
    put('main.pdf', '%PDF-1.4\nhalf', '2026-01-03T10:00:00Z');
    await says('Other devices do not get this PDF: the file is not complete.');
    put('main.pdf', '%PDF-1.4\n', '2026-01-04T10:00:00Z', 51 * 1024 * 1024);
    await says('Other devices do not get this PDF: it is over 50 MB.');
  } finally {
    await close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the phone at 360 px: read the PDF of a draft and add edits by touch', async () => {
  const vite = await createServer({ configFile: join(__dirname, '../../vite.web.config.mts'), server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  await vite.listen();
  const address = vite.httpServer!.address();
  const { app, close } = await launch();
  try {
    await app.firstWindow();
    const opening = app.waitForEvent('window');
    await app.evaluate(({ BrowserWindow }, url) => {
      const win = new BrowserWindow({ width: 360, height: 730, useContentSize: true, webPreferences: { sandbox: true, partition: 'phone' } });
      void win.loadURL(url);
    }, `http://127.0.0.1:${typeof address === 'object' && address!.port}/?phone`);
    const page = await opening;
    await page.setViewportSize({ width: 360, height: 730 });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    const tap = async (name: string | RegExp, within = page.locator('body')) => {
      const button = within.getByRole('button', { name }).first();
      await expect(button).toBeVisible();
      await button.scrollIntoViewIfNeeded();
      const at = (await button.boundingBox())!;
      expect(at.height).toBeGreaterThanOrEqual(44);
      expect(at.x).toBeGreaterThanOrEqual(0);
      expect(at.x + at.width).toBeLessThanOrEqual(361);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x + at.width / 2, y: at.y + at.height / 2 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

    await tap('More');
    await tap('Drafts');
    await expect(page.getByRole('button', { name: /^Grant report/ })).toContainText('PDF only');
    await shots(page, '360-list');
    await tap(/^Grant report/);
    await expect(page.getByRole('region', { name: 'Edits' })).toBeInViewport();
    await fits();
    await shots(page, '360-draft');

    await tap('Read PDF');
    await expect(page.getByText('PDF only on this device')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose folder' })).toHaveCount(0);
    await expect(page.locator('[data-page="1"] .textLayer')).toContainText('The budget covers');
    await expect(page.getByRole('button', { name: 'Zoom in' })).toBeVisible();
    await fits();
    await selectWords(page, '[data-page="1"] .textLayer span', 'two seasons');
    const bar = page.getByRole('group', { name: 'Selected text' });
    await expect(bar.getByRole('button', { name: 'Add to notes' })).toBeVisible();
    await shots(page, '360-selected');
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      expect(await violations(page), colorScheme).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: null });
    await tap('Add edit', bar);
    const dialog = page.getByRole('dialog', { name: 'Add edit' });
    await expect(dialog.getByText('two seasons')).toBeVisible();
    await dialog.getByRole('textbox', { name: 'What to change' }).fill('Say which seasons');
    await tap('Add edit', dialog);
    await expect(dialog).toHaveCount(0);

    await selectWords(page, '[data-page="1"] .textLayer span', 'field work');
    await tap('Add to notes', bar);
    await expect(page.getByText('Saved to the draft.')).toBeVisible();

    await tap('Add edit on this page');
    await expect(dialog.getByText('Page 1')).toBeVisible();
    await dialog.getByRole('textbox', { name: 'What to change' }).fill('Shorten this page');
    await tap('Add edit', dialog);
    await expect(dialog).toHaveCount(0);

    await tap('Back to the draft');
    await expect(page.getByRole('checkbox', { name: 'Say which seasons' })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Shorten this page' })).toBeVisible();
    // An edit's place opens the PDF there.
    await tap('Page 1', page.getByRole('listitem').filter({ has: page.getByRole('checkbox', { name: 'Say which seasons' }) }));
    await expect.poll(() => marked(page)).toEqual(['two seasons']);
    await shots(page, '360-read');
  } finally {
    await close();
    await vite.close();
  }
});
