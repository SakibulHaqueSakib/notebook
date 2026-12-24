/** Drafts in the built app with the real desk and a real LaTeX: the main path. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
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
    await page.getByRole('button', { name: 'New draft' }).click();
    const title = page.getByRole('textbox', { name: 'Title' });
    await title.fill('Probe drift');
    await title.press('Enter');
    await expect(page.getByText('No LaTeX folder yet')).toBeVisible();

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
