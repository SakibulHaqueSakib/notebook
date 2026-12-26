/** From a word in the PDF to its LaTeX, and changing it there: the built app, a real LaTeX, an invented paper. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, pick } from './launch';
import type {} from '../../src/ui/window';

const MAIN = [
  '\\documentclass[twocolumn]{article}', '\\hyphenpenalty=10000 \\sloppy \\pdfpagewidth=612bp \\pdfpageheight=792bp', '\\begin{document}', '\\section{Beginnings}', 'Opening words.', '', 'A note\\footnote{Footprobe in the margin.}', '',
  '\\begin{figure}[t]', '\\centering Floatingprobe', '\\caption{Captionprobe}', '\\end{figure}', '', '\\input{chapters/first part}',
  // The third page is turned, and not all of its paper is shown.
  '\\newpage\\onecolumn\\pdfpageattr{/Rotate 90 /CropBox [40 80 572 782]}', 'Turned words stand here.', '', 'A second line.', '', 'A third line.', '', 'The last line.', '\\include{chapters/end}', '\\end{document}', '',
].join('\n');
const chapter = Array.from({ length: 80 }, (_, i) => `The probe marker${i + 1}x was put beside another probe, and the probe number${i + 1}x under glass.\r\n\r\n`).join('');

/** Where a word of the drawn PDF is in the window. */
async function placeOf(page: Page, word: string) {
  const find = (scroll: boolean) => page.evaluate(([word, scroll]) => {
    for (const span of document.querySelectorAll('.textLayer span')) {
      const text = span.firstChild;
      const at = text instanceof Text ? text.data.indexOf(word) : -1;
      if (at < 0) continue;
      if (scroll) span.scrollIntoView({ block: 'center' });
      const range = new Range();
      range.setStart(text!, at);
      range.setEnd(text!, at + word.length);
      const box = range.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }
    return null;
  }, [word, scroll] as const);
  await expect.poll(() => find(true)).not.toBeNull();
  await page.waitForTimeout(100);
  return (await find(false))!;
}
async function click(page: Page, word: string, options: { button?: 'right'; ctrl?: boolean } = { ctrl: true }) {
  const { x, y } = await placeOf(page, word);
  if (options.ctrl) await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(x, y);
  await page.mouse.click(x, y, { button: options.button });
  if (options.ctrl) await page.keyboard.up('ControlOrMeta');
}
const marked = (page: Page) => page.evaluate(() => [...(CSS.highlights.get('draft-quote') ?? [])].map(String));
const shown = (page: Page) => page.locator('.draft-lines li.is-shown');
const tab = (page: Page, name: string) => page.getByRole('group', { name: 'Show' }).getByRole('button', { name });

async function start(files: Record<string, string>): Promise<{ app: ElectronApplication; page: Page; paper: string; end: () => Promise<void> }> {
  const fake = process.env['NOTEBOOK_FAKE'];
  delete process.env['NOTEBOOK_FAKE'];
  const { app, close } = await launch();
  if (fake !== undefined) process.env['NOTEBOOK_FAKE'] = fake;
  const folder = mkdtempSync(join(tmpdir(), 'notebook-latex-'));
  const paper = join(folder, 'My paper');
  mkdirSync(join(paper, 'chapters'), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(paper, name), text);
  const page = await app.firstWindow();
  await pick(app, page, join(folder, 'desk'));
  await page.evaluate(async (path) => {
    await window.desk!.createDesk(path);
    await window.desk!.updateSettings({ setupDone: true });
  }, join(folder, 'desk'));
  await pick(app, page, paper);
  await page.evaluate(async (path) => {
    const draft = await window.desk!.addDraft({ title: 'Probe paper' });
    if (draft.ok) await window.desk!.linkDraftFolder(draft.value.id, path);
  }, paper);
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Drafts' }).click();
  await page.getByRole('button', { name: /^Probe paper/ }).click();
  return { app, page, paper, end: async () => { await close(); rmSync(folder, { recursive: true, force: true }); } };
}

test('Ctrl+click a word of the PDF: its file, line and word', async () => {
  test.skip(spawnSync('latexmk', ['-v']).status !== 0 || spawnSync('synctex', ['help']).error !== undefined, 'LaTeX is not installed');
  const { app, page, end } = await start({ 'main.tex': MAIN, 'chapters/first part.tex': chapter, 'chapters/end.tex': 'Pair/Target.\n' });
  try {
    await page.getByRole('button', { name: 'Make PDF' }).click();
    await expect(page.locator('.pdf-page-box canvas').first()).toBeVisible({ timeout: 40_000 });

    // The hand is there only while Ctrl is held; a plain click does nothing.
    await click(page, 'marker3x', {});
    const pages = page.locator('.pdf-pages');
    await page.keyboard.down('ControlOrMeta');
    await expect(pages).toHaveClass(/is-latex/);
    const zoom = page.locator('.pdf-zoom-value');
    const before = await zoom.textContent();
    await page.mouse.wheel(0, -100);
    await expect(zoom).not.toHaveText(before!);
    await page.keyboard.up('ControlOrMeta');
    await expect(pages).not.toHaveClass(/is-latex/);
    await expect(pages).toBeVisible();

    // Second column, zoomed. "probe" is there three times: the right one is marked.
    await click(page, 'marker40x');
    await expect(page.getByRole('combobox', { name: 'File', exact: true })).toHaveValue('chapters/first part.tex');
    await expect(shown(page)).toContainText('marker40x');
    await expect(shown(page)).toBeInViewport();
    expect(await marked(page)).toEqual(['marker40x']);
    const middle = await page.evaluate(() => {
      const list = document.querySelector('.draft-lines')!.getBoundingClientRect();
      const row = document.querySelector('.draft-lines .is-shown')!.getBoundingClientRect();
      return ((row.top + row.bottom) / 2 - list.top) / list.height;
    });
    expect(Math.abs(middle - 0.5)).toBeLessThan(0.1);
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => window.desk!.updateSettings({ theme: t }), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `/tmp/notebook-latex-files-${theme}.png` });
    }

    for (const word of ['Footprobe', 'Floatingprobe', 'Captionprobe']) {
      await tab(page, 'PDF').click();
      await click(page, word);
      await expect(shown(page)).toContainText(word);
    }
    // The other file; and a page that is turned and cut.
    await tab(page, 'PDF').click();
    await click(page, 'Opening');
    await expect(shown(page)).toContainText('Opening words.');
    await tab(page, 'PDF').click();
    await expect(page.locator('.pdf-page-box canvas').first()).toBeVisible();
    await page.getByRole('textbox', { name: 'Page number' }).fill('3');
    await page.keyboard.press('Enter');
    await placeOf(page, 'last');
    await expect.poll(() => pages.evaluate(box => box.scrollWidth - box.clientWidth)).toBeLessThanOrEqual(1);
    await click(page, 'last');
    await expect(shown(page)).toContainText('The last line.');
    await tab(page, 'PDF').click();
    await click(page, 'stand');
    await expect(shown(page)).toContainText('Turned words stand here.');
    expect(await marked(page)).toEqual(['stand']);

    await tab(page, 'PDF').click();
    await expect(page.locator('.pdf-page-box canvas').first()).toBeVisible();
    await page.getByRole('textbox', { name: 'Page number' }).fill('4');
    await page.keyboard.press('Enter');
    await click(page, 'Target');
    await expect(shown(page)).toContainText('Pair/Target.');
    expect(await marked(page)).toEqual(['Target']);

    // By the menu, and from the keyboard with selected words.
    await tab(page, 'PDF').click();
    await expect(page.locator('.pdf-page-box canvas').first()).toBeVisible();
    await page.getByRole('textbox', { name: 'Page number' }).fill('1');
    await page.keyboard.press('Enter');
    await click(page, 'marker5x', { button: 'right' });
    await page.screenshot({ path: '/tmp/notebook-latex-menu.png' });
    await page.getByRole('menuitem', { name: 'Show LaTeX' }).click();
    await expect(shown(page)).toContainText('marker5x');
    await tab(page, 'PDF').click();
    await placeOf(page, 'Opening');
    await page.evaluate(() => {
      const text = [...document.querySelectorAll('.textLayer span')].find((s) => s.textContent.includes('Opening'))!.firstChild!;
      getSelection()!.setBaseAndExtent(text, 0, text, 7);
      document.querySelector<HTMLElement>('.pdf-pages')!.focus();
    });
    await expect(page.getByRole('group', { name: 'Selected text' })).toBeVisible();
    await page.screenshot({ path: '/tmp/notebook-latex-bar.png' });
    await page.keyboard.press('Shift+F10');
    const latex = page.getByRole('group', { name: 'Selected text' }).getByRole('button', { name: 'Show LaTeX' });
    for (let i = 0; i < 4 && !(await latex.evaluate((b) => b === document.activeElement)); i++) await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(shown(page)).toContainText('Opening words.');

    // Full screen ends.
    await tab(page, 'PDF').click();
    await page.getByRole('button', { name: 'Full screen' }).click();
    await click(page, 'marker4x');
    await expect(shown(page)).toContainText('marker4x');
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isFullScreen()))).toBe(false);

    // From a window of its own, the main one comes forward and goes there, from any screen, twice too.
    await tab(page, 'PDF').click();
    const opening = app.waitForEvent('window');
    await page.getByRole('button', { name: 'New window' }).click();
    const own = await opening;
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('view=pdf'))!;
      const show = main.show.bind(main);
      main.show = () => { (globalThis as { came?: number }).came = ((globalThis as { came?: number }).came ?? 0) + 1; show(); };
    });
    for (const time of [1, 2]) {
      await page.keyboard.press('ControlOrMeta+2');
      await expect(shown(page)).toHaveCount(0);
      await click(own, 'marker7x');
      await expect(shown(page)).toContainText('marker7x');
      expect(await marked(page)).toEqual(['marker7x']);
      await expect.poll(() => app.evaluate(() => (globalThis as { came?: number }).came)).toBe(time);
    }
    // A click on the displayed PDF during a build still uses its own map.
    await tab(page, 'PDF').click();
    await page.getByRole('button', { name: 'Make PDF' }).click();
    // The line that says so comes and goes above the page, and moves it: as a person does, look and click again.
    await expect(async () => {
      await click(own, 'marker6x');
      await expect(shown(page)).toContainText('marker6x', { timeout: 2000 });
    }).toPass({ timeout: 20_000 });
    await own.close();

    // A kept version is what it was: no way to the text of now.
    await page.getByRole('button', { name: 'Keep a version' }).click();
    await page.getByRole('textbox', { name: 'Name of this version' }).fill('Kept');
    await page.keyboard.press('Enter');
    await tab(page, 'Versions (1)').click();
    await page.getByRole('button', { name: 'PDF of Kept' }).click();
    await click(page, 'marker5x');
    await click(page, 'marker5x', { button: 'right' });
    await expect(page.getByRole('menuitem')).toHaveCount(0);
    await expect(pages).toBeVisible();
    await tab(page, 'Versions (1)').click();
    await page.getByRole('button', { name: 'Files of Kept' }).click();
    await expect(page.locator('.draft-lines')).toBeVisible();
    await page.locator('.draft-lines').press('Enter');
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect(page.locator('.draft-file-text')).toHaveCount(0);

    // A separate PDF closes with the main window.
    await page.getByRole('button', { name: 'Back to now' }).click();
    await tab(page, 'PDF').click();
    const separate = app.waitForEvent('window');
    await page.getByRole('button', { name: 'New window' }).click();
    const pdf = await separate;
    await placeOf(pdf, 'marker3x');
    const closed = pdf.waitForEvent('close');
    await page.close();
    await closed;
  } finally {
    await end();
  }
});

test('change a file in the app: nothing typed is lost, and nothing of another program', async () => {
  const big = Array.from({ length: 20_000 }, (_, i) => `Line ${i + 1} of a long invented appendix, up to here.`).join('\n').slice(0, 1024 * 1024 - 10);
  const { app, page, paper, end } = await start({ 'main.tex': MAIN, 'chapters/first part.tex': chapter, 'big.tex': big, 'plot.py': 'x = 1\n' });
  const file = join(paper, 'chapters/first part.tex');
  try {
    await tab(page, 'Files').click();
    const choose = page.getByRole('combobox', { name: 'File', exact: true });
    await choose.selectOption('chapters/first part.tex');
    const row = page.locator('.draft-lines li[data-line="61"]');
    await row.scrollIntoViewIfNeeded();
    await row.locator('code').dblclick({ position: { x: 5, y: 5 } });
    const editor = page.getByRole('textbox', { name: 'Edit chapters/first part.tex' });
    await expect(editor).toBeFocused();
    await expect(page.locator('.draft-file-text .cm-activeLine')).toContainText('marker31x');
    await expect(page.locator('.draft-file-text .cm-activeLine')).toBeInViewport();
    await page.keyboard.press('Home');
    await page.keyboard.type('New words. ');
    const state = page.locator('.draft-file-tools .editor-state');
    await expect(state).toHaveText('Not saved yet');
    // It waits for Save, however long that takes.
    await page.waitForTimeout(1200);
    expect(readFileSync(file, 'utf8')).toBe(chapter);

    // Away and back: another file, the PDF, another screen, and the window loaded anew.
    await choose.selectOption('plot.py');
    await expect(page.getByText('Only LaTeX and plain text files can be changed.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect(page.getByText('Some words are not saved yet.')).toBeVisible();
    await tab(page, 'PDF').click();
    await page.keyboard.press('ControlOrMeta+1');
    await page.reload();
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(editor).toContainText('New words. The probe marker');
    await expect(page.getByText('Some words are not saved yet.')).toHaveCount(0);

    // Saving other notes goes on, whatever waits here.
    await page.getByRole('textbox', { name: 'What to change' }).fill('Shorter');
    await page.getByRole('button', { name: 'Add edit' }).click();
    await expect(page.getByRole('checkbox', { name: 'Shorter' })).toBeVisible();

    // Another program changes the file: that stays, and so do the words.
    const theirs = chapter.replace('marker31x', 'elsewhere31x');
    writeFileSync(file, theirs);
    await expect(page.getByRole('alert').filter({ hasText: 'file or its folder changed' })).toBeVisible();
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+s');
    await page.waitForTimeout(300);
    expect(readFileSync(file, 'utf8')).toBe(theirs);
    await expect(editor).toContainText('New words.');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 600));
    // On macOS the letters are larger and there is less room: it may have to be scrolled to, but it is there.
    const text = page.locator('.draft-file-text');
    await text.scrollIntoViewIfNeeded();
    await expect(text).toBeInViewport();
    expect((await text.boundingBox())!.height).toBeGreaterThan(100);
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => window.desk!.updateSettings({ theme: t }), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `/tmp/notebook-latex-conflict-${theme}.png` });
    }
    await page.getByRole('button', { name: 'Copy my text' }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('New words. The probe marker31x');
    await page.getByRole('button', { name: 'Load the file again' }).click();
    await page.getByRole('button', { name: 'Yes, drop my words' }).click();
    await expect(editor).toContainText('elsewhere31x');
    await expect(state).toHaveText('Saved');
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(editor).toContainText('elsewhere31x');
    await expect(state).toHaveText('Saved');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 820));

    // Save: only that line differs, with its line ends as they were.
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.type('Really. ');
    await page.evaluate(readFileSync(join(__dirname, '../../node_modules/axe-core/axe.min.js'), 'utf8'));
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => window.desk!.updateSettings({ theme: t }), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.waitForTimeout(300);
      await editor.press('ControlOrMeta+a');
      // axe misses the selection: CodeMirror draws it on a layer under the text.
      const selection = page.locator('.draft-file-text .cm-selectionBackground').first();
      await expect(selection).toBeVisible();
      expect(await selection.evaluate(el => {
        const pen = document.createElement('canvas').getContext('2d')!;
        const light = (colour: string) => {
          pen.fillStyle = colour;
          pen.fillRect(0, 0, 1, 1);
          const values = Array.from(pen.getImageData(0, 0, 1, 1).data.slice(0, 3), c => c / 255);
          return values.reduce((sum, c, i) => sum + (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i]!, 0);
        };
        const background = light(getComputedStyle(el).backgroundColor);
        const ink = light(getComputedStyle(document.querySelector('.draft-file-text .cm-content')!).color);
        return (Math.max(background, ink) + 0.05) / (Math.min(background, ink) + 0.05);
      }), theme).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: `/tmp/notebook-latex-edit-${theme}.png` });
      expect(await page.evaluate(async () => {
        const { axe } = window as unknown as { axe: typeof import('axe-core') };
        const result = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
        return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
      }), theme).toEqual([]);
    }
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.press('ControlOrMeta+s');
    await expect(state).toHaveText('Saved');
    expect(readFileSync(file, 'utf8')).toBe('Really. ' + theirs);
    await expect(page.getByRole('button', { name: 'Make PDF' })).toBeEnabled();
    await page.locator('.draft-view').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(shown(page)).toContainText('Really. The probe marker1x');

    // Enter on the marked line; Cancel asks before it drops words.
    await page.locator('.draft-lines').focus();
    await page.keyboard.press('Enter');
    await expect(editor).toBeFocused();
    await page.keyboard.type('Oops');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(editor).toContainText('Oops');
    await page.getByRole('button', { name: 'Yes, drop my words' }).click();
    await expect(shown(page)).toContainText('Really.');
    expect(readFileSync(file, 'utf8')).toBe('Really. ' + theirs);

    // The system's own program gets the LaTeX file, and no other kind.
    await app.evaluate(({ shell }) => { shell.openPath = async (path) => { (globalThis as { opened?: string }).opened = path; return ''; }; });
    await page.getByRole('button', { name: 'Open in my editor' }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as { opened?: string }).opened)).toMatch(/My paper[\\/]chapters[\\/]first part\.tex$/);
    const refused = await page.evaluate(async () => {
      const [draft] = await window.desk!.listDrafts();
      return Promise.all(['plot.py', '../desk/desk.json', 'gone.tex'].map((f) => window.shell!.openDraftFile(draft!.id, f)));
    });
    expect(refused.map((r) => r.ok)).toEqual([false, false, false]);

    // 1 MB.
    let from = Date.now();
    await choose.selectOption('big.tex');
    await expect(page.locator('.draft-lines li').first()).toBeVisible({ timeout: 20_000 });
    console.log('big file shown after', Date.now() - from, 'ms');
    from = Date.now();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const large = page.getByRole('textbox', { name: 'Edit big.tex' });
    await expect(large).toBeFocused({ timeout: 20_000 });
    console.log('and to edit after', Date.now() - from, 'ms');
    from = Date.now();
    await page.keyboard.type('Twenty letters here.');
    await expect(large).toContainText('Twenty letters here.Line 1 of');
    console.log('20 letters in', Date.now() - from, 'ms');
    await page.keyboard.press('ControlOrMeta+s');
    await expect(state).toHaveText('Saved');
    expect(readFileSync(join(paper, 'big.tex'), 'utf8')).toBe('Twenty letters here.' + big);

    await large.focus();
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.type('X');
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some(k => k.endsWith(':big.tex')))).toBe(true);
    await page.keyboard.press('ControlOrMeta+s');
    await expect(state).toHaveText('Saved');
    // The last recovery copy must go as soon as the large file is saved.
    expect(await page.evaluate(() => Object.keys(localStorage).some(k => k.endsWith(':big.tex')))).toBe(false);

    // An external save before typing, including a change to just line endings.
    await choose.selectOption('main.tex');
    await expect(page.locator('.draft-lines')).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const main = page.getByRole('textbox', { name: 'Edit main.tex' });
    await expect(main).toBeFocused();
    const source = join(paper, 'main.tex');
    const external = '\ufeff' + MAIN.replace(/\n/g, '\r\n');
    writeFileSync(source, external);
    await page.keyboard.type('Mine');
    await page.keyboard.press('ControlOrMeta+s');
    await expect(page.getByRole('button', { name: 'Copy my text' })).toBeVisible();
    expect(readFileSync(source, 'utf8')).toBe(external);
    await page.getByRole('button', { name: 'Load the file again' }).click();
    await page.getByRole('button', { name: 'Yes, drop my words' }).click();
    await main.focus();
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.type('A');
    await page.keyboard.press('ControlOrMeta+s');
    await page.keyboard.type('B');
    await page.keyboard.press('ControlOrMeta+s');
    const saved = '\ufeffAB' + external.slice(1);
    await expect.poll(() => readFileSync(source, 'utf8')).toBe(saved);
    await expect(state).toHaveText('Saved');

    // An identical name and original in a second project cannot inherit a pending save.
    await main.focus();
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.type('Unsaved');
    const other = join(paper, '..', 'Other');
    mkdirSync(other);
    writeFileSync(join(other, 'main.tex'), saved);
    await pick(app, page, other);
    await page.evaluate(async path => {
      const [first] = await window.desk!.listDrafts();
      await window.desk!.linkDraftFolder(first!.id, path);
    }, other);
    await expect(page.getByRole('button', { name: 'Copy my text' })).toBeVisible();
    await expect(main).toContainText('UnsavedAB');
    await main.press('ControlOrMeta+s');
    expect(readFileSync(join(other, 'main.tex'), 'utf8')).toBe(saved);
    expect(readFileSync(source, 'utf8')).toBe(saved);

    // Another draft in the same desk with its own main.tex.
    await pick(app, page, other);
    await page.evaluate(async path => {
      const added = await window.desk!.addDraft({ title: 'Second study' });
      if (added.ok) await window.desk!.linkDraftFolder(added.value.id, path);
    }, other);
    await page.getByRole('button', { name: 'All drafts' }).click();
    await page.getByRole('button', { name: /^Second study/ }).click();
    await tab(page, 'Files').click();
    await expect(page.locator('.draft-lines')).toBeVisible();
    await page.locator('.draft-lines').press('Enter');
    await expect(main).toBeFocused();
    await expect(main).not.toContainText('Unsaved');
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.type('Second');
    await page.keyboard.press('ControlOrMeta+s');
    await expect(state).toHaveText('Saved');
    expect(readFileSync(source, 'utf8')).toBe(saved);
    expect(readFileSync(join(other, 'main.tex'), 'utf8')).toBe(saved.replace('AB', 'SecondAB'));
    await page.getByRole('button', { name: 'All drafts' }).click();
    await page.getByRole('button', { name: /^Probe paper/ }).click();
    await tab(page, 'Files').click();
    await expect(main).toContainText('UnsavedAB');
  } finally {
    await end();
  }
});

test('a second Ctrl+S while the first save runs saves the newest words once', async () => {
  const { app, page, paper, end } = await start({ 'main.tex': MAIN });
  const source = join(paper, 'main.tex');
  try {
    await tab(page, 'Files').click();
    await expect(page.locator('.draft-lines')).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const main = page.getByRole('textbox', { name: 'Edit main.tex' });
    await expect(main).toBeFocused();
    const state = page.locator('.draft-file-tools .editor-state');

    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
      const origEdit = handlers.get('desk:editDraftFile')!;
      const origRead = handlers.get('desk:readDraftFile')!;
      const g = globalThis as unknown as {
        __dsEdits?: string[];
        __dsEditHeld?: boolean;
        __dsStaleReady?: boolean;
        __dsStartEdit?: () => void;
        __dsReleaseRead?: () => void;
      };
      g.__dsEdits = [];
      g.__dsEditHeld = false;
      g.__dsStaleReady = false;
      handlers.set('desk:readDraftFile', async (...args: unknown[]) => {
        const result = await origRead(...args) as { ok: boolean; value?: { file: string; text: string; version: string } };
        if (g.__dsEditHeld && !g.__dsStaleReady && result.ok && result.value) {
          g.__dsStaleReady = true;
          await new Promise<void>((resolve) => { g.__dsReleaseRead = resolve; });
          // Return a pre-save snapshot whose version differs from what `useFile` last held so React runs `arrived`.
          return { ok: true, value: { ...result.value, version: 'stale-before-save-1' } };
        }
        return result;
      });
      handlers.set('desk:editDraftFile', async (...args: unknown[]) => {
        g.__dsEdits!.push((args[2] as { newText: string }).newText);
        if (g.__dsEdits!.length === 1) {
          g.__dsEditHeld = true;
          await new Promise<void>((resolve) => { g.__dsStartEdit = resolve; });
          g.__dsEditHeld = false;
          const out = await origEdit(...args);
          // Release the stale read right after save #1 returns so React delivers it while `saving` flips false.
          const release = g.__dsReleaseRead;
          setImmediate(() => release?.());
          return out;
        }
        return origEdit(...args);
      });
    });

    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.type('A');
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => app.evaluate(() => Boolean((globalThis as unknown as { __dsEditHeld?: boolean }).__dsEditHeld))).toBe(true);

    // Trigger a concurrent `useFile` read while save #1 is held.
    await page.evaluate(async () => {
      const [draft] = await window.desk!.listDrafts();
      await window.desk!.addTask({ text: 'Notify watcher', noteId: draft!.id });
    });
    await expect.poll(() => app.evaluate(() => Boolean((globalThis as unknown as { __dsStaleReady?: boolean }).__dsStaleReady))).toBe(true);

    await page.keyboard.type('B');
    await page.keyboard.press('ControlOrMeta+s');
    await page.waitForTimeout(50);

    await app.evaluate(() => (globalThis as unknown as { __dsStartEdit?: () => void }).__dsStartEdit?.());
    await expect.poll(() => readFileSync(source, 'utf8')).toBe('AB' + MAIN);
    await expect(state).toHaveText('Saved');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await app.evaluate(() => (globalThis as unknown as { __dsEdits: string[] }).__dsEdits)).toEqual(['A' + MAIN, 'AB' + MAIN]);
  } finally {
    await end();
  }
});
