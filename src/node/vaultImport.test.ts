import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { newWorkspace, indexWorkspace } from './workspace';
import { previewVaultImport, runVaultImport } from './vaultImport';
import { paperSection } from '../core/notes';
import { withLock } from './files';

let temp = '';
afterEach(async () => { vi.unstubAllEnvs(); if (temp) await rm(temp, { recursive: true, force: true }); });
test('copies vault once and reports changed source', async () => {
  temp = await mkdtemp(join(tmpdir(), 'desk-vault-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  const ctx = await newWorkspace(join(temp, 'desk'));
  const source = join(temp, 'vault');
  await mkdir(join(source, 'PhD/Work'), { recursive: true });
  await mkdir(join(source, 'PhD/Papers'), { recursive: true });
  await mkdir(join(source, 'literature_notes'), { recursive: true });
  const work = join(source, 'PhD/Work/Example.md');
  const raw = '---\ntype: work\nstatus: Now\nabout: A project\narea: Test\nstarted: 2025-01-01\nfinished:\n---\n- [ ] Read 📅 2025-02-01\n';
  await writeFile(work, raw);
  await writeFile(join(source, 'PhD/Papers/Example.md'), '---\ntype: paper\ntitle: Example study\nauthors: A, B\nyear: 2025\ncitekey: example\nzotero_note: "[[literature_notes/example]]"\nstatus: Reading\n---\n## My notes\nMy text\n');
  await writeFile(join(source, 'literature_notes/example.md'), '### Persistent Notes\n%% begin notes %%\nA persistent thought\n%% end notes %%\n### In-text annotations\n<mark class="hltr-yellow">"Example highlight"</mark> [Page 1](zotero://open-pdf/library/items/ABCDEFGH?page=1&annotation=12345678)\n');
  const preview = await previewVaultImport(ctx, source);
  expect(preview.toAdd.work).toBe(1);
  expect(preview.toAdd.papers).toBe(1);
  expect((await indexWorkspace(ctx)).notes).toHaveLength(1);
  const run = () => withLock(ctx.deskId, () => runVaultImport(ctx, source));
  expect((await run()).problems).toEqual([]);
  const notes = (await indexWorkspace(ctx)).notes;
  expect(notes.find(n => n.kind === 'work')?.body).toContain('due:2025-02-01');
  expect(notes.find(n => n.kind === 'paper')?.body).toContain('A persistent thought');
  expect((await run()).alreadyThere.highlights).toBe(1);
  await writeFile(work, raw + 'Changed');
  expect((await run()).leftOut).toContainEqual({ path: 'PhD/Work/Example.md', message: 'Source changed since import.' });
  expect(await readFile(work, 'utf8')).toBe(raw + 'Changed');
  expect((await indexWorkspace(ctx)).notes).toHaveLength(3);
  await expect(previewVaultImport(ctx, temp)).rejects.toThrow('Choose separate folders.');
});
test.runIf(!!process.env['VAULT_IMPORT_STAGING'])('staging counts', async () => {
  temp = await mkdtemp(join(tmpdir(), 'desk-vault-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  const ctx = await newWorkspace(join(temp, 'desk'));
  const result = await previewVaultImport(ctx, process.env['VAULT_IMPORT_STAGING']!);
  console.log(JSON.stringify({ counts: result.toAdd, problems: Object.fromEntries([...new Set(result.problems.map(p => p.message))].map(message => [message, result.problems.filter(p => p.message === message).length])) }));
});

test('merges papers and reports skipped cards together', async () => {
  temp = await mkdtemp(join(tmpdir(), 'desk-vault-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  const ctx = await newWorkspace(join(temp, 'desk'));
  const source = join(temp, 'vault');
  await mkdir(join(source, 'PhD/Papers'), { recursive: true });
  await mkdir(join(source, 'literature_notes/code'), { recursive: true });
  for (const [name, doi, key] of [['One', '10.1000/example', 'ABCDEFGH'], ['Two', 'https://doi.org/10.1000/example', 'IJKLMNOP']]) {
    await writeFile(join(source, 'PhD/Papers', name + '.md'), '---\ntitle: Example\nyear: 2025\ndoi: ' + doi + '\nzotero_key: ' + key + '\nstatus: Reading\n---\n## My notes\n' + name + '\n');
  }
  for (const name of ['Unused 1', 'Unused 2']) {
    await writeFile(join(source, 'PhD/Papers', name + '.md'), '---\ntitle: ' + name + '\n---\n');
  }
  const run = () => withLock(ctx.deskId, () => runVaultImport(ctx, source));
  const result = await run();
  expect(result.problems.filter(p => p.message !== 'Folder not brought in.')).toEqual([]);
  expect(result.leftOut).toContainEqual({ path: 'Papers', message: '2 papers without notes were not brought in.' });
  const papers = (await indexWorkspace(ctx)).notes.filter(n => n.kind === 'paper');
  expect(papers).toHaveLength(1);
  expect(papers[0]?.body).toContain('One');
  expect(papers[0]?.body).toContain('Two');
  expect(papers[0]?.properties['zoteroKeys']).toEqual(['ABCDEFGH', 'IJKLMNOP']);
  expect((await run()).added.papers).toBe(0);
});

test('imports multiline highlights, comments, tags and related pictures', async () => {
  temp = await mkdtemp(join(tmpdir(), 'desk-vault-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  const ctx = await newWorkspace(join(temp, 'desk'));
  const source = join(temp, 'vault');
  await mkdir(join(source, 'literature_notes/assets'), { recursive: true });
  const image = Buffer.from([1, 2, 3, 4]);
  await writeFile(join(source, 'literature_notes/assets/diagram.png'), image);
  await writeFile(join(source, 'literature_notes/example.md'), [
    'Title: Example study',
    '%% begin notes %%',
    'Handwritten note',
    '%% end notes %%',
    '### In-text annotations',
    '<mark class="hltr-blue">"First line',
    'second line"</mark> [Page 3](zotero://open-pdf/library/items/ABCDEFGH?page=3&annotation=12345678) A comment',
    'Tags: sample, example',
    '![[assets/diagram.png]] [Page 4](zotero://open-pdf/library/items/ABCDEFGH?page=4&annotation=87654321)',
  ].join('\n'));
  const result = await withLock(ctx.deskId, () => runVaultImport(ctx, source));
  expect(result.problems).toEqual([]);
  expect(result.added.pictures).toBe(1);
  const paper = (await indexWorkspace(ctx)).notes.find(n => n.kind === 'paper')!;
  const data = JSON.parse(await readFile(join(ctx.root, 'Highlights', paper.path.split('/')[1]!.replace(/\.md$/, '.json')), 'utf8')) as import('../shared/types').ImportedNote;
  expect(data.annotations[0]).toMatchObject({ text: 'First line\nsecond line', color: 'blue', comment: 'A comment', pageLabel: '3', tags: ['sample', 'example'] });
  expect(data.annotations[1]).toMatchObject({ type: 'image', comment: '', pageLabel: '4' });
  expect(await readFile(join(ctx.root, 'Highlights/pictures', data.annotations[1]!.picture!))).toEqual(image);
  expect(paper.body).toContain('Handwritten note');
});

test('keeps multi-paragraph comments and pictures without links, and drops template lines', async () => {
  temp = await mkdtemp(join(tmpdir(), 'desk-vault-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  const ctx = await newWorkspace(join(temp, 'desk'));
  const source = join(temp, 'vault');
  await mkdir(join(source, 'PhD/Papers'), { recursive: true });
  await mkdir(join(source, 'literature_notes/images'), { recursive: true });
  for (const n of [1, 2, 3]) await writeFile(join(source, 'literature_notes/images/image-' + n + '-x1-y1.png'), Buffer.from([n]));
  await writeFile(join(source, 'PhD/Papers/example.md'), '---\ntitle: Example\ncitekey: example\n---\n![[Example.base#Some view]]\n\n## My notes\n\n## Similar papers\n![[Example.base#Other view]]\n\n## To do\n');
  const at = (page: string, key: string) => '[Page ' + page + '](zotero://open-pdf/library/items/ABCDEFGH?page=' + page + '&annotation=' + key + ')';
  await writeFile(join(source, 'PhD/Start page.md'), 'Invented dashboard\n');
  const picture = (n: number) => '![[literature_notes/images/image-' + n + '-x1-y1.png]]';
  await writeFile(join(source, 'literature_notes/example.md'), [
    'Zotero PDF Link: [PDF](zotero://select/library/items/ABCDEFGH)',
    'Related::',
    '### Persistent Notes',
    '%% begin notes %%',
    '%% end notes %%',
    '### Highlighter legends',
    '',
    'yellow- plain',
    'blue-  other',
    '### In-text annotations',
    '',
    picture(1), // before the first link: the file comes from the PDF link
    '',
    '',
    '<mark class="hltr-yellow">"Invented words [12"</mark> ' + at('iv', 'AAAAAAA2'),
    '',
    'First paragraph',
    '',
    'Second paragraph ' + at('2', 'AAAAAAA2'),
    '',
    '',
    picture(2),
    '',
    'Typed by hand after a picture',
    '',
    '',
    'About the next figure ' + at('3', 'BBBBBBB2'),
    ' ',
    picture(3),
    '',
  ].join('\n'));
  const result = await withLock(ctx.deskId, () => runVaultImport(ctx, source));
  expect(result.problems).toEqual([]);
  expect(result.added.pictures).toBe(3);
  expect(result.leftOut).toContainEqual({ path: 'literature_notes/images', message: 'Only the pictures your notes use were brought in.' });
  expect(result.leftOut).toContainEqual({ path: 'PhD/Start page.md', message: 'Non-paper file not brought in.' });
  expect(result.leftOut).toContainEqual({ path: 'Notes', message: 'Template lines not brought in (1 note).' });
  expect(result.leftOut).toContainEqual({ path: 'Notes', message: 'Dashboard views not brought in (1 note).' });
  const paper = (await indexWorkspace(ctx)).notes.find(n => n.kind === 'paper')!;
  const data = JSON.parse(await readFile(join(ctx.root, 'Highlights', paper.path.split('/')[1]!.replace(/\.md$/, '.json')), 'utf8')) as import('../shared/types').ImportedNote;
  expect(data.annotations.map(a => [a.type, a.text, a.comment, a.pageLabel, a.picture !== null])).toEqual([
    ['image', '', '', '1', true],
    ['highlight', 'Invented words [12', 'First paragraph\n\nSecond paragraph', 'iv', false],
    ['image', '', '', '2', true],
    ['image', '', 'About the next figure', '3', true],
  ]);
  expect(data.annotations[2]!.link).toMatch(/items\/ABCDEFGH\?page=2&annotation=0[A-Z0-9]{7}$/);
  expect(paper.body).toContain('Typed by hand after a picture');
  const later = await withLock(ctx.deskId, () => runVaultImport(ctx, source));
  expect(later.leftOut).toContainEqual({ path: 'literature_notes/images', message: 'Only the pictures your notes use were brought in.' });
  for (const gone of ['.base', 'Similar papers', 'yellow-', 'blue-', '###', 'Related::', 'Zotero PDF Link']) expect(paper.body).not.toContain(gone);
});

test('names files after their title, keeps the date in its field and starts old notes quietly', async () => {
  temp = await mkdtemp(join(tmpdir(), 'desk-vault-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  const ctx = await newWorkspace(join(temp, 'desk'));
  const source = join(temp, 'vault');
  for (const folder of ['PhD/Meetings', 'PhD/Thoughts/old', 'PhD/AI log', 'PhD/Papers', 'literature_notes']) await mkdir(join(source, folder), { recursive: true });
  await writeFile(join(source, 'PhD/Meetings/2026-03-02 Meeting with Robin.md'), '---\ntype: meeting\n---\nTalk\n');
  await writeFile(join(source, 'PhD/Thoughts/2026-03-03 Same name.md'), 'One\n');
  await writeFile(join(source, 'PhD/Thoughts/old/2026-03-04 Same name.md'), 'Two\n');
  await writeFile(join(source, 'PhD/AI log/2026-03-05 093000 Sorted things.md'), '---\ndone: Sorted\n---\n');
  await writeFile(join(source, 'PhD/Papers/card.md'), '---\ntitle: Card study\ncitekey: card\nstatus: Reading\n---\n## My notes\n\n\n## To do\n');
  await writeFile(join(source, 'literature_notes/card.md'), '%% begin notes %%\nWords from before\n%% end notes %%\n');
  await writeFile(join(source, 'literature_notes/alone.md'), 'Title: Alone study\n%% begin notes %%\nMore words\n%% end notes %%\n');
  const run = () => withLock(ctx.deskId, () => runVaultImport(ctx, source));
  expect((await run()).problems).toEqual([]);
  const notes = (await indexWorkspace(ctx)).notes;
  const of = (kind: string) => notes.filter(n => n.kind === kind);
  expect(of('meeting')[0]).toMatchObject({ path: 'Meetings/Meeting with Robin.md', title: 'Meeting with Robin', properties: { date: '2026-03-02' } });
  expect(of('thought').map(n => n.title)).toEqual(['Same name', 'Same name']);
  expect(of('thought').map(n => n.path).sort()).toEqual(['Thoughts/Same name ' + of('thought').find(n => n.path !== 'Thoughts/Same name.md')!.id.slice(0, 8) + '.md', 'Thoughts/Same name.md']);
  expect(of('aiLog')[0]).toMatchObject({ title: 'Sorted things', properties: { when: '2026-03-05T09:30:00' } });
  expect(of('paper').map(n => [n.path, n.body.slice(0, n.body.indexOf('## To do'))]).sort()).toEqual([
    ['Papers/alone.md', '## My notes\n*From your old notes*\n\nMore words\n\n'],
    ['Papers/card.md', '## My notes\n*From your old notes*\n\nWords from before\n\n'],
  ]);
  // A second run adds nothing, also when the record of the first is lost.
  expect((await run()).added).toMatchObject({ meetings: 0, thoughts: 0, papers: 0 });
  await rm(join(temp, 'state'), { recursive: true });
  await run();
  expect((await indexWorkspace(ctx)).notes.filter(n => n.kind === 'meeting')).toHaveLength(1);
});

async function vault(files: Record<string, string>) {
  temp = await mkdtemp(join(tmpdir(), 'desk-vault-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  const ctx = await newWorkspace(join(temp, 'desk'));
  const source = join(temp, 'vault');
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(source, path, '..'), { recursive: true });
    await writeFile(join(source, path), text);
  }
  const result = await withLock(ctx.deskId, () => runVaultImport(ctx, source));
  expect(result.problems).toEqual([]);
  const notes = (await indexWorkspace(ctx)).notes;
  const paper = (title: string) => notes.find(n => n.kind === 'paper' && n.title === title)!;
  const shown = (title: string, heading: string) => { const body = paper(title).body, at = paperSection(body, heading)!; return body.slice(at.start, at.end); };
  return { ctx, notes, paper, shown };
}
const quote = (words: string) => '### In-text annotations\n<mark class="hltr-yellow">"' + words + '"</mark> [Page 1](zotero://open-pdf/library/items/ABCDEFGH?page=1&annotation=12345678)\n';

test('words on a paper card are in a part of the page that shows them', async () => {
  const { shown } = await vault({
    'PhD/Papers/Loose.md': '---\ntitle: Loose\nstatus: Reading\n---\nHandwritten summary.\n## Summary\nEquation 4 is key.\n',
    'PhD/Papers/After.md': '---\ntitle: After\nstatus: Reading\n---\n## My notes\nFirst.\n## To do\n- [ ] A task\nAsk about the seals.\n## Later thoughts\nStill here.\n```\nunclosed code\n',
  });
  expect(shown('Loose', 'My notes')).toContain('Handwritten summary.\n## Summary\nEquation 4 is key.');
  for (const words of ['First.', 'Ask about the seals.', '## Later thoughts', 'Still here.', 'unclosed code']) expect(shown('After', 'My notes')).toContain(words);
  expect(shown('After', 'To do').trim()).toBe('- [ ] A task');
});

test('headings inside old notes stay inside My notes', async () => {
  const { shown } = await vault({
    'literature_notes/clean.md': 'Title: Clean\n%% begin notes %%\nBefore.\n## To do\nHidden prose.\n## To explore\nMore prose.\n```\nopen\n%% end notes %%\n',
    'PhD/Papers/card.md': '---\ntitle: Card\ncitekey: card\nstatus: Reading\n---\n## My notes\nMine.\n',
    'literature_notes/card.md': '%% begin notes %%\n## To do\nAlso kept.\n%% end notes %%\n',
  });
  for (const words of ['Before.', '### To do\nHidden prose.', '### To explore\nMore prose.', 'open']) expect(shown('Clean', 'My notes')).toContain(words);
  expect(shown('Card', 'My notes')).toContain('Also kept.');
  expect(shown('Clean', 'To do').trim()).toBe('');
});

test('the named literature note wins over one that only matches the citekey', async () => {
  const { ctx, paper } = await vault({
    'PhD/Papers/Card1.md': '---\ntitle: One\ncitekey: alpha\nzotero_note: "[[literature_notes/z_card1]]"\n---\n',
    'literature_notes/alpha.md': 'Title: Alpha\n' + quote('Quote for Alpha Paper'),
    'literature_notes/z_card1.md': quote('Quote for card one').replace('12345678', '87654321'),
  });
  const data = JSON.parse(await readFile(join(ctx.root, 'Highlights', paper('One').path.slice('Papers/'.length).replace(/\.md$/, '.json')), 'utf8')) as import('../shared/types').ImportedNote;
  expect(data.annotations.map(a => a.text)).toEqual(['Quote for card one']);
});

test('short wikilinks find the paper', async () => {
  const { notes, paper, shown } = await vault({
    'PhD/Papers/Card1.md': '---\ntitle: One\nstatus: Reading\nsimilar: ["[[Card2]]"]\n---\n',
    'PhD/Papers/Card2.md': '---\ntitle: Two\nstatus: Reading\nzotero_note: "[[card2_lit]]"\n---\n',
    'literature_notes/card2_lit.md': quote('Words of two'),
    'PhD/To explore/Check.md': '---\nfrom: "[[Card1]]"\ntext: Check calibration\n---\n- Check calibration\n',
  });
  expect(notes.filter(n => n.kind === 'paper')).toHaveLength(2);
  expect(paper('One').properties['similar']).toEqual([paper('Two').id]);
  expect(shown('One', 'To explore')).toContain('Check calibration');
  expect(notes.find(n => n.kind === 'tasks')!.body).not.toContain('Check calibration');
});

test('imports note pictures with relative links and leaves outside and complicated embeds alone', async () => {
  temp = await mkdtemp(join(tmpdir(), 'desk-vault-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  const ctx = await newWorkspace(join(temp, 'desk'));
  const source = join(temp, 'vault');
  await mkdir(join(source, 'Thoughts'), { recursive: true });
  const image = Buffer.from([1, 2, 3, 4]);
  await writeFile(join(source, 'Picture one.png'), image);
  await writeFile(join(temp, 'outside.png'), image);
  await writeFile(join(source, 'Thoughts/Sketch.md'), [
    '---\ndate: 2030-01-02\n---', '![[Picture one.png]]', '![Same](../Picture%20one.png)',
    '![Outside](../../outside.png)', '![[Picture one.png|200]]', '`![[example.png]]`',
  ].join('\n\n'));
  const result = await withLock(ctx.deskId, () => runVaultImport(ctx, source));
  expect(result.added.pictures).toBe(1);
  expect(result.leftOut.filter(p => p.message.startsWith('Picture not brought in:')).map(p => p.message)).toEqual([
    'Picture not brought in: ../../outside.png', 'Picture not brought in: Picture one.png|200',
  ]);
  const note = (await indexWorkspace(ctx)).notes.find(n => n.kind === 'thought')!;
  const { mediaInNote } = await import('../core/media');
  const files = mediaInNote(note.body, note.path);
  expect(files).toHaveLength(1);
  expect(await readFile(join(ctx.root, files[0]!))).toEqual(image);
  expect(note.body).toContain('![Same](../Media/');
  expect(note.body).toContain('![Outside](../../outside.png)');
  expect((await withLock(ctx.deskId, () => runVaultImport(ctx, source))).added.pictures).toBe(0);
});
