/** Ctrl+F in the built app: a draft's files, its PDF, notes, and everywhere else. Invented files only. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, pick } from './launch';
import type {} from '../../src/ui/window';

const MAIN = ['\\documentclass{article}', '\\begin{document}', 'Probe one. \\newline A probe two.', ...Array.from({ length: 80 }, (_, i) => `Filler ${i}.`), 'The last probe, a PROBE.', '\\end{document}', ''].join('\n');
const BIG = 'A line about glass and other invented things.\n'.repeat(21_000) + 'Here is the needle.\n';
/** A UTF-8 marker, line ends of two kinds, signs that mean something elsewhere, letters made of two. */
const MARKS = '\ufeff\\section{Sample}\r\nA sample, a Sample and a SAMPLE.\r\nCost $5 & 10^2 {x} \\\\ \\sample.\nCafé, cafe\u0301 and cafe; ﬁt.\r\n中文的中文\r\n';

/** A PDF of plain lines. `\u0001` is drawn, and read, as the one letter "fi". */
function pdfOf(pages: string[][]): Buffer {
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}]>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Times-Roman/Encoding<</Type/Encoding/BaseEncoding/WinAnsiEncoding/Differences[1/fi]>>>>'];
  pages.forEach((lines, i) => {
    const text = `BT /F 14 Tf 20 TL 72 720 Td ${lines.map((line) => `(${line}) Tj T*`).join(' ')} ET`;
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F 3 0 R>>>>/Contents ${5 + 2 * i} 0 R>>`, `<</Length ${text.length}>>stream\n${text}\nendstream`);
  });
  let file = '%PDF-1.4\n';
  const at = objects.map((object, i) => {
    const start = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(file, 'latin1');
}

let app: ElectronApplication;
let page: Page;
let close: () => Promise<void>;
let folder: string;
let paper: string;

test.beforeAll(async () => {
  const fake = process.env['NOTEBOOK_FAKE'];
  delete process.env['NOTEBOOK_FAKE'];
  ({ app, close } = await launch());
  if (fake !== undefined) process.env['NOTEBOOK_FAKE'] = fake;
  folder = mkdtempSync(join(tmpdir(), 'notebook-find-'));
  paper = join(folder, 'Paper');
  mkdirSync(join(paper, 'chapters'), { recursive: true });
  writeFileSync(join(paper, 'main.tex'), MAIN);
  writeFileSync(join(paper, 'chapters/intro.tex'), 'An introduction.\nNo probe here but one.\n');
  writeFileSync(join(paper, 'big.txt'), BIG);
  writeFileSync(join(paper, 'marks.tex'), MARKS);
  writeFileSync(join(paper, 'main.pdf'), pdfOf(Array.from({ length: 200 }, (_, i) => [
    ...(i === 149 ? ['ment is over.', 'A self-', 'made instru-', 'ment.'] : []),
    `Page number ${i + 1} of the invented report.`,
    ...(i === 149 ? ['A long measure-', 'ment of the \u0001eld, with an ef\u0001gy.'] : ['Nothing of note.']),
    ...(i === 148 ? ['A cross-page experi-'] : []),
    ...(i % 50 === 0 ? ['A marker stands here.'] : []),
  ])));
  page = await app.firstWindow();
  page.setDefaultTimeout(process.env['CI'] ? 30_000 : 10_000);
  await pick(app, page, join(folder, 'desk'));
  await page.evaluate(async (path) => {
    await window.desk!.createDesk(path);
    await window.desk!.updateSettings({ setupDone: true });
  }, join(folder, 'desk'));
  await pick(app, page, paper);
  await page.evaluate(async (path) => {
    const draft = await window.desk!.addDraft({ title: 'Probe paper' });
    if (draft.ok) await window.desk!.linkDraftFolder(draft.value.id, path);
    await window.desk!.addTask({ text: 'Water the reference plants' });
    await window.desk!.addMeeting({ title: 'Lab hour', body: '## Notes\n\nA sensor and **a sensor** at [the place](https://example.invalid/sensor).\n\n' + 'More words.\n\n'.repeat(60) + 'The last sensor.\n' });
  }, paper);
});
test.afterAll(async () => {
  await close();
  rmSync(folder, { recursive: true, force: true });
});

const goTo = (name: string) => page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
async function openDraft(tab: string) {
  await goTo('Drafts');
  await page.getByRole('button', { name: /^Probe paper/ }).click();
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: tab }).click();
}
const bar = (where: Page = page) => where.getByRole('search', { name: 'Find in this text' });
const words = (where: Page = page) => bar(where).getByRole('textbox', { name: 'Find' });
const says = (text: string | RegExp, where: Page = page) => expect(bar(where).locator('.find-count')).toHaveText(text);
const marked = (name: string, where: Page = page) =>
  where.evaluate((name) => [...(CSS.highlights.get(name) ?? [])].map((r) => {
    const range = new Range();
    range.setStart(r.startContainer, r.startOffset);
    range.setEnd(r.endContainer, r.endOffset);
    return range.toString();
  }), name);
/** The marked match is on the screen and not under the bar. */
const inSight = (selector: string, where: Page = page) =>
  expect.poll(() => where.evaluate((selector) => {
    const [r] = CSS.highlights.get('find-now') ?? [];
    const editor = document.querySelector('.cm-searchMatch-selected');
    const range = new Range();
    if (r) range.setStart(r.startContainer, r.startOffset);
    const at = editor?.getBoundingClientRect() ?? (r && range.getBoundingClientRect());
    const box = document.querySelector(selector)!.getBoundingClientRect();
    const bar = document.querySelector('.find-bar')!.getBoundingClientRect();
    return !!at && at.top >= Math.max(box.top, bar.bottom) - 1 && at.bottom <= Math.min(box.bottom, innerHeight) + 1;
  }, selector)).toBe(true);
async function shots(name: string, where: Page = page) {
  for (const theme of ['dark', 'light'] as const) {
    await where.evaluate((t) => window.desk!.updateSettings({ theme: t }), theme);
    await expect(where.locator('html')).toHaveAttribute('data-theme', theme);
    await where.waitForTimeout(250);
    await where.screenshot({ path: `/tmp/notebook-find-${name}-${theme}.png` });
  }
}

test('a file of a draft: reading, changing, all files', async () => {
  await openDraft('Files');
  const lines = page.locator('.draft-lines');
  await expect(lines).toContainText('Probe one.');

  // The selected words are in it, and that one is the first.
  await lines.focus();
  await page.evaluate(() => {
    const text = document.querySelector('.draft-lines li[data-line="84"] code')!.firstChild!;
    getSelection()!.setBaseAndExtent(text, 9, text, 14);
  });
  await page.keyboard.press('ControlOrMeta+f');
  await expect(words()).toBeFocused();
  await expect(words()).toHaveValue('probe');
  await says('3 of 4');
  expect(await marked('find')).toEqual(['Probe', 'probe', 'probe', 'PROBE']);
  expect(await marked('find-now')).toEqual(['probe']);
  await page.keyboard.press('Enter');
  await says('4 of 4');
  await page.keyboard.press('F3');
  await says('1 of 4');
  await inSight('.draft-lines');
  await page.keyboard.press('Shift+F3');
  await says('4 of 4');
  await inSight('.draft-lines');
  // A change elsewhere on the desk does not take the place away.
  await page.evaluate(() => window.desk!.addThought({ body: 'Meanwhile' }));
  await page.waitForTimeout(300);
  await says('4 of 4');
  await bar().getByRole('button', { name: 'Match capitals' }).click();
  await says(/of 2$/);
  await shots('file');

  // Not there: nothing jumps.
  const before = await lines.evaluate((list) => list.scrollTop);
  await words().fill('\\newpage');
  await says('Not found');
  expect(await lines.evaluate((list) => list.scrollTop)).toBe(before);
  await words().fill('\\newline');
  await says('1 of 1');
  await inSight('.draft-lines');
  await bar().getByRole('button', { name: 'Match capitals' }).click();
  await words().fill('probe');
  await says(/of 4$/);

  // Every file: a click goes to the line.
  await bar().getByRole('button', { name: 'All files' }).click();
  const list = bar().getByRole('group', { name: 'Found in all files' });
  await expect(list.getByRole('button')).toHaveText([/main.tex:3/, /main.tex:84/, /chapters\/intro.tex:2/]);
  await shots('all');
  await list.getByRole('button', { name: /intro/ }).click();
  await expect(page.getByRole('combobox', { name: 'File', exact: true })).toHaveValue('chapters/intro.tex');
  await expect(page.locator('.draft-lines li.is-shown')).toHaveText(/No probe here/);
  await list.getByRole('button', { name: /main.tex:84/ }).click();
  await expect(page.locator('.draft-lines li.is-shown')).toHaveText(/The last probe/);
  await bar().getByRole('button', { name: 'All files' }).click();

  // The same bar and words in the editor.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Edit main.tex' });
  await expect(editor).toBeFocused();
  await expect(words()).toHaveValue('probe');
  await says('4 found');
  await page.keyboard.press('F3');
  await says('3 of 4');
  await inSight('.draft-file-text');
  await bar().getByRole('textbox', { name: 'Replace with' }).fill('\\sensor{$1}');
  await shots('editor');
  await bar().getByRole('button', { name: 'Replace', exact: true }).click();
  await says('3 of 3');
  await expect(editor).toContainText('The last \\sensor{$1}, a PROBE.');
  await bar().getByRole('button', { name: 'Replace all' }).click();
  await says('Not found');
  await expect(editor).toContainText('a \\sensor{$1}.');
  // One step back; nothing was saved by itself.
  await page.keyboard.press('ControlOrMeta+z');
  await says(/^3 found|of 3$/);
  await page.keyboard.press('ControlOrMeta+z');
  await says(/^4 found|of 4$/);
  expect(readFileSync(join(paper, 'main.tex'), 'utf8')).toBe(MAIN);

  // Esc leaves the cursor at the match.
  await words().fill('PROBE two');
  await says('1 of 1');
  await page.keyboard.press('Escape');
  await expect(bar()).toHaveCount(0);
  await expect(editor).toBeFocused();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('probe two');
  await page.locator('.draft-file-tools').getByRole('button', { name: /^(Close|Cancel)$/ }).click();
  await expect(lines).toBeVisible();

  // To and fro: the keys go to what is shown.
  await lines.focus();
  await page.keyboard.press('ControlOrMeta+f');
  await words().fill('probe');
  await says(/of 4$/);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(editor).toBeFocused();
  await says(/^4 found|of 4$/);
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('F3');
  await says('1 of 4');
  await page.locator('.draft-file-tools').getByRole('button', { name: /^(Close|Cancel)$/ }).click();
  await expect(lines).toBeVisible();
  await says('4 found');
  await words().press('Enter');
  await says(/of 4$/);
});

test('Replace changes only what is marked: signs, capitals, accents, line ends, while saving', async () => {
  await openDraft('Files');
  await page.getByRole('combobox', { name: 'File', exact: true }).selectOption('marks.tex');
  await expect(page.locator('.draft-lines')).toContainText('SAMPLE');
  await page.locator('.draft-file-bar').getByRole('button', { name: 'Find', exact: true }).click();
  // Not the "cafe" in "café", written as one letter or two.
  await words().fill('cafe');
  await says('1 of 1');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Edit marks.tex' });
  await expect(editor).toBeFocused();
  await says(/^1 found|1 of 1$/);
  const lines = () => page.locator('.draft-file-text .cm-line').allTextContents();
  const instead = bar().getByRole('textbox', { name: 'Replace with' });
  const all = bar().getByRole('button', { name: 'Replace all' });
  const first = await lines();
  await instead.fill('tea');
  await all.click();
  await says('Not found');
  expect((await lines())[3]).toBe('Café, cafe\u0301 and tea; ﬁt.');

  // Going backwards must select the same non-overlapping matches as Replace all.
  await words().fill('中文');
  await says(/of 2$/);
  await instead.fill('aaaaa');
  await all.click();
  await words().fill('aaa');
  await says('1 of 2');
  await words().press('Shift+Enter');
  await says('2 of 2');
  await instead.fill('!');
  await instead.press('Enter');
  expect((await lines())[4]).toBe('aaaaa的!aa');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+f');

  // Without capitals, with the word in what replaces it; back in one step.
  await words().fill('sample');
  await says(/^5 found|of 5$/);
  await instead.fill('samples');
  await all.click();
  await says(/^5 found|of 5$/);
  expect((await lines()).slice(0, 3)).toEqual(['\\section{samples}', 'A samples, a samples and a samples.', 'Cost $5 & 10^2 {x} \\\\ \\samples.']);
  await page.keyboard.press('ControlOrMeta+z');
  expect((await lines()).slice(0, 3)).toEqual(first.slice(0, 3));

  // With capitals; signs are only letters, in both fields.
  await bar().getByRole('button', { name: 'Match capitals' }).click();
  await words().fill('Sample');
  await says(/^2 found|of 2$/);
  await instead.fill('$&\\1^{}');
  await all.click();
  expect((await lines()).slice(0, 2)).toEqual(['\\section{$&\\1^{}}', 'A sample, a $&\\1^{} and a SAMPLE.']);
  await page.keyboard.press('ControlOrMeta+z');
  await words().fill('Cost $5 & 10^2 {x} \\\\ ');
  await says(/^1 found|1 of 1$/);
  await instead.fill('');
  await all.click();
  expect((await lines()).slice(0, 3)).toEqual([...first.slice(0, 2), '\\sample.']);

  // Replace all while Save runs: the save has the words from before, the rest waits for the next Save.
  await words().fill('中文');
  await says(/^2 found|of 2$/);
  await instead.fill('汉语');
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.draft-file-edit button')];
    buttons.find((b) => b.textContent === 'Save')!.click();
    buttons.find((b) => b.textContent === 'Replace all')!.click();
  });
  const before = '\ufeff\\section{Sample}\r\nA sample, a Sample and a SAMPLE.\r\n\\sample.\nCafé, cafe\u0301 and tea; ﬁt.\r\n';
  await expect.poll(() => readFileSync(join(paper, 'marks.tex'), 'utf8')).toBe(`${before}中文的中文\r\n`);
  await expect(page.locator('.draft-file-tools [role="status"]')).toHaveText('Not saved yet');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => readFileSync(join(paper, 'marks.tex'), 'utf8')).toBe(`${before}汉语的汉语\r\n`);
  await bar().getByRole('button', { name: 'Match capitals' }).click();
  await page.keyboard.press('Escape');
  await page.locator('.draft-file-tools').getByRole('button', { name: 'Close' }).click();
});

test('a note: what is hidden is shown where it is found', async () => {
  await page.evaluate(() => window.desk!.addMeeting({ title: 'Hidden marks', body: 'First sensor here.\n\nSee [a page](https://example.invalid/sensor) and $sensor^2$.\n' }));
  await goTo('Meetings');
  await page.getByRole('button', { name: /^Hidden marks/ }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ControlOrMeta+f');
  await words().fill('sensor');
  await says('1 of 3');
  await expect(page.locator('.cm-content .cm-searchMatch')).toHaveCount(3);
  await bar().getByRole('textbox', { name: 'Replace with' }).fill('probe');
  await bar().getByRole('button', { name: 'Replace all' }).click();
  await expect.poll(() => page.evaluate(async () => (await window.desk!.listMeetings()).find((m) => m.title === 'Hidden marks')?.body))
    .toContain('First probe here.\n\nSee [a page](https://example.invalid/probe) and $probe^2$.');
  await page.keyboard.press('Escape');
});

test('a file of 1 MB: the first match in under half a second', async () => {
  await openDraft('Files');
  await page.getByRole('combobox', { name: 'File', exact: true }).selectOption('big.txt');
  await expect(page.locator('.draft-lines li')).toHaveCount(21_001, { timeout: 20_000 });
  await page.locator('.draft-file-bar').getByRole('button', { name: 'Find', exact: true }).click();
  await expect(words()).toBeFocused();
  const time = (text: string, wanted: string) => page.evaluate(async ([text, wanted]) => {
    const input = document.querySelector<HTMLInputElement>('.find-bar input')!;
    const start = performance.now();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    while (document.querySelector('.find-count')!.textContent !== wanted) await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return performance.now() - start;
  }, [text, wanted] as const);
  const took = { needle: await time('needle', '1 of 1'), glass: await time('glass', '1 of 21,000') };
  console.log('1 MB, reading:', took);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Edit big.txt' })).toBeVisible();
  await says(/21,000/);
  const changing = { needle: await time('needle', '1 of 1'), glass: await time('glass', '1 of 21,000') };
  console.log('1 MB, changing:', changing);
  const most = process.env['CI'] ? 3000 : 500;
  expect(Math.max(took.needle, changing.needle)).toBeLessThan(most);
  await page.keyboard.press('Escape');
  await page.locator('.draft-file-tools').getByRole('button', { name: 'Close' }).click();
});

test('a PDF of 200 pages, full screen and in its own window', async () => {
  await openDraft('PDF');
  const pages = page.getByRole('region', { name: 'PDF pages' });
  await expect(page.locator('.pdf-page-box canvas').first()).toBeVisible({ timeout: 20_000 });
  await pages.focus();
  await page.keyboard.press('ControlOrMeta+f');
  await words().pressSequentially('field');
  await says('1 of 1');
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('150');
  await expect.poll(() => marked('find-now')).toEqual(['field']);
  await inSight('.pdf-pages');
  // A word cut at the end of a line.
  await words().fill('long measurement of');
  await says('1 of 1');
  await expect.poll(() => marked('find-now')).toEqual(['long measure-ment of']);
  await inSight('.pdf-pages');
  await shots('pdf');
  await words().fill('self-made instrument');
  await says('1 of 1');
  await words().fill('cross-page experiment');
  await says('1 of 1');
  // The rest is on the next page, which is drawn once it is nearly in view: in a low window not yet.
  await expect.poll(() => marked('find-now')).toContain('cross-page experi-');
  await inSight('.pdf-pages');
  await page.locator('[data-page="150"]').scrollIntoViewIfNeeded();
  await expect.poll(() => marked('find-now')).toContain('ment');

  await words().fill('marker');
  await says('4 of 4');
  await page.keyboard.press('Enter');
  await says('1 of 4');
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('1');
  await inSight('.pdf-pages');
  await words().fill('no such words');
  await says('Not found');
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('1');

  // F stays full screen; there the bar closes first.
  await page.keyboard.press('Escape');
  await expect(bar()).toHaveCount(0);
  await expect(pages).toBeFocused();
  // The notes were used last; the PDF fills the screen.
  await page.locator('.draft-notes .cm-content').click();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press('f');
  await expect(page.locator('.pdf-view--full')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.locator('.pdf-view--full').getByRole('textbox', { name: 'Find' })).toBeFocused();
  await words().fill('field');
  await says('1 of 1');
  await page.keyboard.press('Escape');
  await expect(bar()).toHaveCount(0);
  await expect(page.locator('.pdf-view--full')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.pdf-view--full')).toHaveCount(0);

  const opened = app.waitForEvent('window');
  await page.getByRole('button', { name: 'New window' }).click();
  const own = await opened;
  await expect(own.locator('.pdf-page-box canvas').first()).toBeVisible({ timeout: 20_000 });
  await own.keyboard.press('ControlOrMeta+f');
  await words(own).fill('field');
  await says('1 of 1', own);
  await expect.poll(() => marked('find-now', own)).toEqual(['field']);
  await own.close();
});

test('a note: writing and reading', async () => {
  await goTo('Meetings');
  await page.getByRole('button', { name: /^Lab hour/ }).click();
  const note = page.locator('.cm-content');
  await note.click();
  await page.keyboard.press('ControlOrMeta+f');
  await words().fill('sensor');
  await says(/of 4$/);
  // The one inside a link's address, which is hidden away from the cursor.
  await words().fill('invalid/sensor');
  await says('1 of 1');
  await inSight('.editor-pane');
  await words().fill('last sensor');
  await says('1 of 1');
  await inSight('.editor-pane');
  await shots('note');
  await bar().getByRole('textbox', { name: 'Replace with' }).fill('last probe');
  await bar().getByRole('button', { name: 'Replace all' }).click();
  await expect.poll(() => page.evaluate(async () => (await window.desk!.listMeetings()).find((m) => m.title === 'Lab hour')?.body)).toContain('The last probe.');

  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await words().fill('sensor');
  await says('1 of 2');
  await words().fill('last probe');
  await says('1 of 1');
  await inSight('.editor-pane');
  await shots('read');
  await page.getByRole('button', { name: 'Write', exact: true }).click();
  await words().fill('sensor');
  // With the one in the link's address.
  await says('1 of 3');
  await page.keyboard.press('F3');
  await says('2 of 3');
  await page.keyboard.press('Escape');
  await expect(note).toBeFocused();
});

test('where there is nothing to find in, it is the search of the app', async () => {
  // A second time, from the bar: the same words.
  await goTo('Meetings');
  await page.getByRole('button', { name: /^Lab hour/ }).click();
  await page.getByRole('button', { name: 'Write', exact: true }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+f');
  await words().fill('more words');
  await says(/of 60$/);
  await page.keyboard.press('ControlOrMeta+f');
  const search = page.getByRole('combobox', { name: /Search notes/ });
  await expect(search).toHaveValue('more words');
  await expect(page.getByRole('option', { name: /Lab hour/ })).toBeVisible();
  await page.keyboard.press('Escape');

  for (const screen of ['Today', 'Tasks', 'Papers', 'Work', 'Drafts']) {
    await goTo(screen);
    await page.keyboard.press('ControlOrMeta+f');
    await expect(search, screen).toBeFocused();
    await expect(search).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(search).toHaveCount(0);
  }
  await page.keyboard.press('ControlOrMeta+f');
  await search.fill('reference PLANTS');
  await expect(page.getByRole('option', { name: /Water the reference plants/ })).toBeVisible();
  await search.fill('intro');
  await expect(page.getByRole('option').first()).toHaveText(/chapters\/intro\.tex\s*Probe paper/);
  await shots('search');
  await page.keyboard.press('Enter');
  await expect(page.locator('.draft-lines')).toContainText('An introduction.');
  await expect(page.getByRole('combobox', { name: 'File', exact: true })).toHaveValue('chapters/intro.tex');
});

test('focus moves between a draft file, notes, a field, a menu and a dialog', async () => {
  await openDraft('Files');
  const file = page.locator('.draft-file');
  const notes = page.locator('.draft-notes');
  await page.locator('.draft-lines').focus();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(file.locator('.find-bar input').first()).toBeFocused();
  await words().fill('probe');
  await notes.locator('.cm-content').focus();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(bar()).toHaveCount(1);
  await expect(notes.locator('.find-bar input').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await page.locator('.edit-text').focus();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(notes.locator('.find-bar input').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await notes.getByRole('button', { name: 'Add reference' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(bar()).toHaveCount(0);
  await page.keyboard.press('Escape');
  await goTo('Meetings');
  await page.getByRole('button', { name: /^Lab hour/ }).click({ button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(bar()).toHaveCount(0);
  await page.keyboard.press('Escape');
  await goTo('Tasks');
  await page.locator('.task-row').first().locator('button').first().focus();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.getByRole('combobox', { name: /Search notes/ })).toBeFocused();
  await page.keyboard.press('Escape');
});

test('the first marked word stays below the bar at phone width', async () => {
  await goTo('Meetings');
  await page.getByRole('button', { name: /^Lab hour/ }).click();
  await page.locator('.cm-content').focus();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ControlOrMeta+f');
  await words().fill('sensor');
  await says(/^1 of /);
  const style = await page.addStyleTag({ content: readFileSync('src/ui/phone.css', 'utf8') });
  await page.evaluate(() => document.documentElement.classList.add('phone'));
  await page.setViewportSize({ width: 360, height: 760 });
  await inSight('.editor-pane');
  await expect.poll(() => bar().evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(172);
  await style.evaluate((node) => (node as Element).remove());
  await page.evaluate(() => document.documentElement.classList.remove('phone'));
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.keyboard.press('Escape');
});

test('typing in a large note with thousands of matches and formulae', async () => {
  await page.evaluate((body) => window.desk!.addMeeting({ title: 'Large example', body }), BIG + '$glass$.\n\n'.repeat(100));
  await goTo('Meetings');
  await page.getByRole('button', { name: /^Large example/ }).click();
  await page.locator('.cm-content').focus();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ControlOrMeta+f');
  const start = Date.now();
  await words().fill('glass');
  await says('1 of 21,100');
  const found = Date.now();
  await page.locator('.cm-content').focus();
  await page.keyboard.type('x');
  await says('21,099 found');
  console.log('Large note, find and type (ms)', found - start, Date.now() - found);
});

test('the closest result comes first on a large desk, once', async () => {
  test.setTimeout(60_000);
  const desk = join(folder, 'desk');
  await goTo('Tasks');
  for (let i = 0; i < 500; i++) {
    writeFileSync(join(desk, 'Papers', 'sample-' + i + '.md'), '---\nid: sample-' + i + '\ntitle: Paper ' + i + '\n---\nA reading of amber.tex\n');
  }
  mkdirSync(join(folder, 'code'), { recursive: true });
  const sensor = join(folder, 'code', 'sensor.py');
  const sensorLink = sensor.replaceAll('\\', '/');
  writeFileSync(sensor, 'print("sensor ok")\n');
  writeFileSync(
    join(desk, 'Tasks.md'),
    Array.from({ length: 400 }, (_, i) => '- [ ] Test amber.tex sample ' + i + '\n').join('')
      + `- [ ] Check the probe link:${sensorLink}:1\n`
      + `- [ ] Check the readout link:${sensorLink}:2\n`,
  );
  for (let d = 0; d < 5; d++) {
    const path = join(folder, 'Project' + d);
    mkdirSync(path);
    for (let n = 0; n < 300; n++) {
      const file = d === 4 && n === 299 ? 'amber.tex' : 'amber-' + n + '.tex';
      writeFileSync(join(path, file), 'Invented text.\n');
    }
    await pick(app, page, path);
    await page.evaluate(async ({ path, d }) => {
      const draft = await window.desk!.addDraft({ title: 'Project ' + d });
      if (!draft.ok) throw new Error('Cannot create draft');
      await window.desk!.linkDraftFolder(draft.value.id, path);
    }, { path, d });
  }
  await expect.poll(() => page.evaluate(async () => (await window.desk!.search('amber.tex')).length)).toBeGreaterThanOrEqual(500);
  await page.evaluate(() => window.desk!.addMeeting({ title: 'Trial title', body: '## Notes\n- [ ] Check the spectrometer\n' }));
  const start = Date.now();
  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByRole('combobox', { name: /Search notes/ });
  await input.pressSequentially('amber.tex');
  const options = page.getByRole('option');
  await expect(options.first()).toHaveText(/amber\.tex\s*Project 4/);
  const typed = Date.now() - start;
  console.log('Large desk, open and type (ms)', typed);
  expect(typed).toBeLessThan(5000);
  await input.fill('amber-299.tex');
  await expect(options).toHaveCount(4);
  await input.fill('amber.tex sample 399');
  await expect(options).toHaveText([/sample 399/]);
  // A task and the note it stands in are two things, task first.
  await input.fill('Check the spectrometer');
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toHaveText(/Check the spectrometer.*Trial title/);
  await expect(options.nth(1)).toHaveText(/Trial title\s*Meeting/);
  // The same file through two tasks appears once and opens.
  await input.fill('sensor.py');
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveText(/sensor\.py.*code\/sensor\.py/);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'sensor.py' })).toContainText('sensor ok');
  await page.keyboard.press('Escape');
});
