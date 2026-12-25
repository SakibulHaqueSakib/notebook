import * as fs from 'node:fs/promises';
import mutableFs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { tools } from '../../src/agent/tools';
import { sharedPdf, sharedPdfPath } from '../../src/core/draftPdf';
import { hashBytes, historyEntries } from '../../src/node/files';
import { findProgram, realpath } from '../../src/node/latex';
import { listFolder } from '../../src/node/remotes/folder';
import { dir, files, must, pair, store } from './computers';

const MAIN = '\\documentclass{article}\n\\begin{document}\nInvented draft text.\n\\end{document}\n';
const pdfBytes = (body: string) => Buffer.from(`%PDF-1.4\n% ${body}\n%%EOF\n`);

async function makeFolder(name: string, pdf?: Buffer, at?: Date): Promise<string> {
  const folder = path.join(dir, name);
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'main.tex'), MAIN);
  if (pdf) {
    const file = path.join(folder, 'main.pdf');
    await fs.writeFile(file, pdf);
    if (at) await fs.utimes(file, at, at);
  }
  // By its real name, as the app keeps it: a Mac's temporary folder is behind a link, and Windows may give a short name.
  return realpath(folder);
}

const pdfFiles = async (root: string, id: string) =>
  (await listFolder(root)).filter(rel => rel.startsWith(`Drafts/pdf/${id}/`));

test('two desks share the newest PDF, sync edits with page and quote, replace cleanly, and skip unchanged reads', async () => {
  const t1 = new Date('2030-01-02T10:00:00.000Z');
  const t2 = new Date('2030-01-02T10:05:00.000Z');
  const first = pdfBytes('first invented PDF');
  const second = pdfBytes('second invented PDF');
  const folderA = await makeFolder('paper-a', first, t1);
  let id = '';

  const [a, b] = await pair(async desk => {
    id = must(await desk.addDraft({ title: 'Field study' })).id;
    must(await desk.linkDraftFolder(id, folderA));
    must(await desk.updateSettings({ agentAccess: 'read' }));
  });
  // First connect already ran beforeRun and shared the PDF.
  const firstShared = await pdfFiles(a.ctx.root, id);
  expect(firstShared).toHaveLength(1);
  expect(sharedPdf(firstShared[0]!)).toEqual({
    draft: id, at: t1.toISOString(), device: 'a', hash: hashBytes(first).slice(0, 12),
  });

  // Device A has the folder: local PDF, shared info, no pdfOnly.
  const pageA = (await a.use().getDraft(id))!;
  expect(pageA.found).toBe(true);
  expect(pageA.draft.pdfOnly).toBeUndefined();
  expect(pageA.pdf?.from).toBeUndefined();
  expect(pageA.shared).toEqual({ at: t1.toISOString(), from: 'a', tooBig: false, state: 'same' });
  const agentA = must(await tools.get_draft.call({ id })) as Record<string, unknown>;
  expect(agentA).toMatchObject({ folderOnThisComputer: true });
  expect(agentA.pdfOnly).toBeUndefined();

  // Device B has no folder: sees the shared PDF and pdfOnly everywhere.
  must(await b.use().updateSettings({ agentAccess: 'read' }));
  const listB = await b.use().listDrafts();
  expect(listB).toMatchObject([{ id, pdfOnly: true }]);
  const pageB = (await b.use().getDraft(id))!;
  expect(pageB.found).toBe(false);
  expect(pageB.draft.pdfOnly).toBe(true);
  expect(pageB.shared).toBeUndefined();
  expect(pageB.pdf).toEqual({ version: hashBytes(first).slice(0, 12), at: t1.toISOString(), made: false, from: 'a' });
  expect(Buffer.from((await b.use().getDraftPdf(id, null, null))!)).toEqual(first);
  // Updating the draft on B keeps pdfOnly true.
  expect(must(await b.use().updateDraft(id, { status: 'review' })).pdfOnly).toBe(true);

  // Agent get_draft on B reports pdfOnly and that files cannot be changed on this device.
  const agentB = must(await tools.get_draft.call({ id })) as { howToWork: string; folderOnThisComputer: boolean; pdfOnly?: { device: string; at: string } };
  expect(agentB.folderOnThisComputer).toBe(false);
  expect(agentB.pdfOnly).toEqual({ device: 'a', at: t1.toISOString() });
  expect(agentB.howToWork).toContain('cannot be changed on this device');

  // B adds an edit on the shared PDF with page and quote; it syncs back to A.
  must(await b.use().addTask({
    noteId: id, text: 'Clarify probe count',
    at: { kind: 'pdf', page: 2, heading: 'Methods' },
    quote: 'Twelve probes were placed across two sites.',
  }));
  await b.sync();
  await a.sync();
  expect((await a.use().getDraft(id))!.edits).toMatchObject([{
    text: 'Clarify probe count',
    at: { kind: 'pdf', page: 2, heading: 'Methods' },
    quote: 'Twelve probes were placed across two sites.',
  }]);

  // Unchanged PDF is not read again on the next sync.
  const mainPdfA = path.join(folderA, 'main.pdf');
  const open = fs.open;
  let reads = 0;
  const openSpy = vi.spyOn(mutableFs, 'open').mockImplementation((...args: Parameters<typeof fs.open>) => {
    if (args[0] === mainPdfA) reads++;
    return open(...args);
  });
  syncBuiltinESMExports();
  try {
    await a.sync();
    expect(reads).toBe(0);
  } finally { openSpy.mockRestore(); syncBuiltinESMExports(); }

  // A second PDF replaces the first: only one shared PDF remains on A, B and storage; A keeps no history of the dropped one.
  await fs.writeFile(mainPdfA, second);
  await fs.utimes(mainPdfA, t2, t2);
  await a.sync();
  await b.sync();
  const expectedSecond = sharedPdfPath(id, t2, 'a', hashBytes(second));
  expect(await pdfFiles(a.ctx.root, id)).toEqual([expectedSecond]);
  expect(await pdfFiles(b.ctx.root, id)).toEqual([expectedSecond]);
  expect(await pdfFiles(store().path, id)).toEqual([expectedSecond]);
  a.use();
  expect((await historyEntries(a.ctx)).some(e => e.path.startsWith('Drafts/pdf/'))).toBe(false);
  expect((await b.use().getDraft(id))!.pdf).toEqual({ version: hashBytes(second).slice(0, 12), at: t2.toISOString(), made: false, from: 'a' });
  expect(Buffer.from((await b.use().getDraftPdf(id, null, null))!)).toEqual(second);
});

test('older PDF on a second computer with the folder is never shared over a newer one', async () => {
  const newer = new Date('2030-02-01T12:00:00.000Z');
  const older = new Date('2030-02-01T11:00:00.000Z');
  const pdfA = pdfBytes('newer from A');
  const pdfB = pdfBytes('older from B');
  const folderA = await makeFolder('both-a', pdfA, newer);
  const folderB = await makeFolder('both-b', pdfB, older);
  let id = '';

  const [a, b] = await pair(async desk => {
    id = must(await desk.addDraft({ title: 'Shared project' })).id;
    must(await desk.linkDraftFolder(id, folderA));
  });
  const sharedA = sharedPdfPath(id, newer, 'a', hashBytes(pdfA));
  expect(await pdfFiles(a.ctx.root, id)).toEqual([sharedA]);

  must(await b.use().linkDraftFolder(id, folderB));
  await b.sync();
  await a.sync();
  // B's older PDF did not replace A's newer shared PDF.
  expect(await pdfFiles(b.ctx.root, id)).toEqual([sharedA]);
  expect(await pdfFiles(a.ctx.root, id)).toEqual([sharedA]);
  // B sees its own local PDF, no pdfOnly, and shared.at reflects A's shared PDF.
  const pageB = (await b.use().getDraft(id))!;
  expect(pageB.draft.pdfOnly).toBeUndefined();
  expect(pageB.pdf?.from).toBeUndefined();
  expect(pageB.shared).toEqual({ at: newer.toISOString(), from: 'a', tooBig: false, state: 'other' });
  expect(Buffer.from((await b.use().getDraftPdf(id, null, null))!)).toEqual(pdfB);
});

test('half-written, over 50 MB, and same-bytes PDFs are handled safely', async () => {
  const t1 = new Date('2030-03-01T10:00:00.000Z');
  const t2 = new Date('2030-03-01T10:05:00.000Z');
  const t3 = new Date('2030-03-01T10:10:00.000Z');
  const t4 = new Date('2030-03-01T10:15:00.000Z');
  const folderA = await makeFolder('checks-a');
  const mainPdf = path.join(folderA, 'main.pdf');
  let id = '';

  const [a] = await pair(async desk => {
    id = must(await desk.addDraft({ title: 'Checks draft' })).id;
    must(await desk.linkDraftFolder(id, folderA));
  });

  // Missing %PDF- header.
  await fs.writeFile(mainPdf, Buffer.from('not a pdf\n%%EOF\n'));
  await fs.utimes(mainPdf, t1, t1);
  await a.sync();
  expect(await pdfFiles(a.ctx.root, id)).toEqual([]);

  // Missing %%EOF in the last 2 KB.
  await fs.writeFile(mainPdf, Buffer.concat([Buffer.from('%PDF-1.4\n%%EOF\n'), Buffer.alloc(2100, 0x20)]));
  await fs.utimes(mainPdf, t1, t1);
  await a.sync();
  expect(await pdfFiles(a.ctx.root, id)).toEqual([]);

  // File still changing while being read (mtime changes mid-read).
  const first = pdfBytes('complete v1');
  await fs.writeFile(mainPdf, first);
  await fs.utimes(mainPdf, t1, t1);
  const realOpen = fs.open;
  const openSpy = vi.spyOn(mutableFs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    const handle = await realOpen(...args);
    if (args[0] === mainPdf) {
      const bumped = new Date(t1.getTime() + 1000);
      await fs.utimes(mainPdf, bumped, bumped);
    }
    return handle;
  });
  syncBuiltinESMExports();
  try {
    await a.sync();
    expect(await pdfFiles(a.ctx.root, id)).toEqual([]);
  } finally { openSpy.mockRestore(); syncBuiltinESMExports(); }

  // Stable and whole now: gets shared on the next run.
  await fs.utimes(mainPdf, t1, t1);
  await a.sync();
  const shared1 = sharedPdfPath(id, t1, 'a', hashBytes(first));
  expect(await pdfFiles(a.ctx.root, id)).toEqual([shared1]);

  // Same bytes with a newer time: not re-shared.
  await fs.utimes(mainPdf, t2, t2);
  await a.sync();
  expect(await pdfFiles(a.ctx.root, id)).toEqual([shared1]);

  // Over 50 MB (sparse): nothing shared, former one stays, shared.tooBig is true.
  await fs.writeFile(mainPdf, '%PDF-1.4\n');
  await fs.truncate(mainPdf, 51 * 1024 * 1024);
  await fs.utimes(mainPdf, t3, t3);
  await a.sync();
  expect(await pdfFiles(a.ctx.root, id)).toEqual([shared1]);
  expect((await a.use().getDraft(id))!.shared).toEqual({ at: t1.toISOString(), from: 'a', tooBig: true, state: 'other' });

  // Back under the limit: shared.tooBig clears and the new PDF is shared.
  const second = pdfBytes('complete v2');
  await fs.writeFile(mainPdf, second);
  await fs.utimes(mainPdf, t4, t4);
  await a.sync();
  const shared2 = sharedPdfPath(id, t4, 'a', hashBytes(second));
  expect(await pdfFiles(a.ctx.root, id)).toEqual([shared2]);
  expect((await a.use().getDraft(id))!.shared).toEqual({ at: t4.toISOString(), from: 'a', tooBig: false, state: 'same' });
});

test('arriving shared PDF with mismatched hash falls back to older whole one or null', async () => {
  const t1 = new Date('2030-04-01T10:00:00.000Z');
  const t2 = new Date('2030-04-01T10:05:00.000Z');
  const first = pdfBytes('whole older pdf');
  const folderA = await makeFolder('arrive-a', first, t1);
  let id = '';

  const [, b] = await pair(async desk => {
    id = must(await desk.addDraft({ title: 'Arriving draft' })).id;
    must(await desk.linkDraftFolder(id, folderA));
  });
  const olderRel = sharedPdfPath(id, t1, 'a', hashBytes(first));
  const newerRel = sharedPdfPath(id, t2, 'a', 'deadbeefcafe'.repeat(6));
  // Write a newer-named file whose bytes do not match its hash (simulating a still-arriving file).
  await fs.writeFile(path.join(b.ctx.root, newerRel), pdfBytes('different bytes'));

  const pageWithFallback = (await b.use().getDraft(id))!;
  expect(pageWithFallback.draft.pdfOnly).toBe(true);
  expect(pageWithFallback.pdf).toEqual({ version: hashBytes(first).slice(0, 12), at: t1.toISOString(), made: false, from: 'a' });
  expect(Buffer.from((await b.use().getDraftPdf(id, null, null))!)).toEqual(first);

  // Remove the older whole one: only the mismatched file remains -> no PDF, and the page can say it is not all here.
  await fs.rm(path.join(b.ctx.root, olderRel));
  const pageNone = (await b.use().getDraft(id))!;
  expect(pageNone.draft.pdfOnly).toBe(true);
  expect(pageNone.pdf).toBeNull();
  expect(await b.use().getDraftPdf(id, null, null)).toBeNull();
  expect((await b.use().listDrafts())[0]!.pdfOnly).toBe(true);
  // The damaged file was hashed once: it is not read again, and a list reads no PDF at all.
  expect(await opened(path.join(b.ctx.root, newerRel), () => b.use().getDraft(id))).toBe(0);
  await fs.writeFile(path.join(b.ctx.root, newerRel), pdfBytes('yet other bytes, longer'));
  expect(await opened(path.join(b.ctx.root, newerRel), () => b.use().listDrafts())).toBe(0);
});

test('user files in Drafts/pdf/<id>/ are ignored and kept; deleting, undo/restore, relinking, and crash tidy work', async () => {
  const t1 = new Date('2030-05-01T10:00:00.000Z');
  const t2 = new Date('2030-05-01T10:05:00.000Z');
  const first = pdfBytes('first kept');
  const second = pdfBytes('second kept');
  const folderA = await makeFolder('keep-a', first, t1);
  const otherFolder = await makeFolder('keep-other');
  let id = '';

  const [a, b] = await pair(async desk => {
    id = must(await desk.addDraft({ title: 'Lifecycle draft' })).id;
    must(await desk.linkDraftFolder(id, folderA));
  });

  // Put a user's own file beside the shared PDF; also simulate a leftover older shared PDF from a crash.
  const notesPdf = `Drafts/pdf/${id}/notes.pdf`;
  const leftoverRel = sharedPdfPath(id, new Date('2030-05-01T09:00:00.000Z'), 'a', hashBytes(pdfBytes('leftover')));
  await fs.writeFile(path.join(a.ctx.root, notesPdf), pdfBytes('my own notes'));
  await fs.writeFile(path.join(a.ctx.root, leftoverRel), pdfBytes('leftover'));
  await a.sync();
  const shared1 = sharedPdfPath(id, t1, 'a', hashBytes(first));
  // Leftover older shared PDF was tidied, while notes.pdf stayed.
  expect((await pdfFiles(a.ctx.root, id)).sort()).toEqual([shared1, notesPdf].sort());

  // Changing the folder keeps the shared PDF until a newer one comes.
  must(await a.use().linkDraftFolder(id, otherFolder));
  await a.sync();
  expect((await pdfFiles(a.ctx.root, id)).sort()).toEqual([shared1, notesPdf].sort());
  expect((await a.use().getDraft(id))!.shared).toEqual({ at: t1.toISOString(), from: 'a', tooBig: false, state: 'other' });

  // Relink back and replace PDF -> notes.pdf stays untouched.
  must(await a.use().linkDraftFolder(id, folderA));
  await fs.writeFile(path.join(folderA, 'main.pdf'), second);
  await fs.utimes(path.join(folderA, 'main.pdf'), t2, t2);
  await a.sync();
  const shared2 = sharedPdfPath(id, t2, 'a', hashBytes(second));
  expect((await pdfFiles(a.ctx.root, id)).sort()).toEqual([shared2, notesPdf].sort());

  // Deleting the draft removes its shared PDFs (without history), while notes.pdf stays untouched.
  const draft = (await a.use().getDraft(id))!.draft;
  must(await a.use().removeNote(id, draft.version));
  expect(await pdfFiles(a.ctx.root, id)).toEqual([notesPdf]);
  expect((await historyEntries(a.ctx)).some(e => e.path.startsWith('Drafts/pdf/'))).toBe(false);

  // On B, if only notes.pdf exists for a draft, it is ignored (not treated as a shared PDF).
  await a.sync();
  await b.sync();
  expect(await files(b, `Drafts/pdf/${id}`)).toEqual([notesPdf]);

  // Undo brings the draft note back, and the next sync on A shares the PDF again.
  must(await a.use().undo(null));
  expect(await pdfFiles(a.ctx.root, id)).toEqual([notesPdf]);
  await a.sync();
  expect((await pdfFiles(a.ctx.root, id)).sort()).toEqual([shared2, notesPdf].sort());
});

/** How often `file` is opened, or listed if it is a folder, while `run` runs. */
async function opened(file: string, run: () => Promise<unknown>): Promise<number> {
  const { open, readdir } = fs;
  let count = 0;
  const seen = (target: unknown) => { if (target === file) count++; };
  const spies = [
    vi.spyOn(mutableFs, 'open').mockImplementation((...args: Parameters<typeof fs.open>) => { seen(args[0]); return open(...args); }),
    vi.spyOn(mutableFs, 'readdir').mockImplementation(((...args: Parameters<typeof fs.readdir>) => { seen(args[0]); return readdir(...args); })),
  ];
  syncBuiltinESMExports();
  try {
    await run();
    return count;
  } finally { for (const spy of spies) spy.mockRestore(); syncBuiltinESMExports(); }
}

/** A desk with one draft whose folder has a shared main.pdf. */
async function oneDraft(name: string, at = new Date('2030-06-01T10:00:00.000Z')) {
  const first = pdfBytes(name);
  const folder = await makeFolder(name, first, at);
  let id = '';
  const [a, b] = await pair(async desk => {
    id = must(await desk.addDraft({ title: name })).id;
    must(await desk.linkDraftFolder(id, folder));
  });
  const put = async (file: string, bytes: Buffer, time: Date) => {
    await fs.writeFile(path.join(folder, file), bytes);
    await fs.utimes(path.join(folder, file), time, time);
  };
  return { a, b, id, folder, first, at, put };
}

test('the page says what other devices have: the same, the next sync, a newer one, or not complete', async () => {
  const { a, b, id, at, put } = await oneDraft('states');
  const later = new Date('2030-06-01T11:00:00.000Z');
  const state = async () => (await a.use().getDraft(id))!.shared;
  const first = { at: at.toISOString(), from: 'a', tooBig: false };
  expect(await state()).toEqual({ ...first, state: 'same' });

  await put('main.pdf', pdfBytes('second state'), later);
  expect(await state()).toEqual({ ...first, state: 'waiting' });
  await a.sync();
  const second = { at: later.toISOString(), from: 'a', tooBig: false };
  expect(await state()).toEqual({ ...second, state: 'same' });

  // An older PDF chosen here never goes out.
  await put('old.pdf', pdfBytes('an old one'), at);
  must(await a.use().setDraftFiles(id, { pdf: 'old.pdf' }));
  expect(await state()).toEqual({ ...second, state: 'other' });
  await a.sync();
  expect(await state()).toEqual({ ...second, state: 'other' });
  must(await a.use().setDraftFiles(id, { pdf: null }));

  await put('main.pdf', Buffer.from('%PDF-1.4\nhalf'), new Date('2030-06-01T12:00:00.000Z'));
  expect(await state()).toEqual({ ...second, notWhole: true, state: 'other' });

  // A newer one from a second computer.
  const newest = new Date('2030-06-01T13:00:00.000Z');
  const folderB = await makeFolder('states-b', pdfBytes('from b'), newest);
  must(await b.use().linkDraftFolder(id, folderB));
  await b.sync();
  await a.sync();
  await put('main.pdf', pdfBytes('second state'), later);
  expect(await state()).toEqual({ at: newest.toISOString(), from: 'b', tooBig: false, state: 'other' });
});

test('a shared PDF whose draft is gone leaves every device, but not while a draft note cannot be read', async () => {
  const { a, b, id, first, at, put } = await oneDraft('orphan');
  await b.sync();
  const later = new Date('2030-06-01T11:00:00.000Z');
  const second = pdfBytes('made after the draft was deleted');
  must(await b.use().removeNote(id, (await b.use().getDraft(id))!.draft.version));
  await b.sync();
  // A makes a newer PDF before it hears of it: the sync shares it, removes the note, and then the PDF as well.
  await put('main.pdf', second, later);
  await a.sync();
  await b.sync();
  for (const root of [a.ctx.root, b.ctx.root, store().path]) expect(await pdfFiles(root, id)).toEqual([]);

  const rel = sharedPdfPath('nobody', at, 'a', hashBytes(first));
  const mine = 'Drafts/pdf/nobody/notes.pdf';
  await fs.mkdir(path.join(a.ctx.root, 'Drafts/pdf/nobody'), { recursive: true });
  await fs.writeFile(path.join(a.ctx.root, rel), first);
  await fs.writeFile(path.join(a.ctx.root, mine), first);
  await fs.writeFile(path.join(a.ctx.root, 'Drafts/Unreadable.md'), '---\nid: [\n---\n');
  await a.sync();
  expect((await pdfFiles(a.ctx.root, 'nobody')).sort()).toEqual([rel, mine].sort());
  await fs.rm(path.join(a.ctx.root, 'Drafts/Unreadable.md'));
  await a.sync();
  expect(await pdfFiles(a.ctx.root, 'nobody')).toEqual([mine]);
});

test('a draft that is not on this computer for a moment keeps its shared PDF everywhere', async () => {
  const { a, b, id } = await oneDraft('coming');
  await b.sync();
  const [shared] = await pdfFiles(b.ctx.root, id);
  // Gone here by an outside hand, changed there: the sync brings the draft back. Its PDF must still be there.
  must(await a.use().updateDraft(id, { status: 'review' }));
  await a.sync();
  const note = (await listFolder(b.ctx.root)).find(rel => /^Drafts\/[^/]+\.md$/.test(rel))!;
  await fs.rm(path.join(b.ctx.root, note));
  await b.sync();
  expect(await b.use().getDraft(id)).toMatchObject({ draft: { status: 'review', pdfOnly: true } });
  for (const root of [b.ctx.root, store().path]) expect(await pdfFiles(root, id)).toEqual([shared]);
  await a.sync();
  expect(await pdfFiles(a.ctx.root, id)).toEqual([shared]);
});

test('a sync walks the LaTeX folder only when it must, and reads a PDF that is not whole once', async () => {
  const { a, folder, put } = await oneDraft('walks');
  const main = path.join(folder, 'main.pdf');
  expect(await opened(folder, a.sync)).toBe(0);

  const now = Date.now.bind(Date);
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 11 * 60_000);
  try {
    expect(await opened(folder, a.sync)).toBeGreaterThan(0);
  } finally { clock.mockRestore(); }

  await fs.rm(main);
  expect(await opened(folder, a.sync)).toBeGreaterThan(0);

  await put('main.pdf', Buffer.from('%PDF-1.4\nno end'), new Date('2030-06-01T11:00:00.000Z'));
  expect(await opened(main, a.sync)).toBeGreaterThan(0);
  expect(await opened(main, a.sync)).toBe(0);
  await put('main.pdf', Buffer.from('%PDF-1.4\nno end still'), new Date('2030-06-01T12:00:00.000Z'));
  expect(await opened(main, a.sync)).toBeGreaterThan(0);
});

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder that cannot be read: the shared PDF opens', async () => {
  const { a, id, folder, first } = await oneDraft('locked');
  await fs.chmod(folder, 0);
  try {
    const page = (await a.use().getDraft(id))!;
    expect(page.pdf?.from).toBe('a');
    expect(Buffer.from((await a.use().getDraftPdf(id, null, null))!)).toEqual(first);
  } finally { await fs.chmod(folder, 0o755); }
});

test('a copy by hand holds a PDF made outside the app', async () => {
  const { a, id, put } = await oneDraft('by-hand');
  const later = new Date('2030-06-01T11:00:00.000Z');
  const second = pdfBytes('made in another program');
  await put('main.pdf', second, later);
  const copy = path.join(dir, 'copy.zip');
  must(await a.use().saveCopy(copy));
  expect((await fs.readFile(copy)).includes(sharedPdfPath(id, later, 'a', hashBytes(second)))).toBe(true);
});

const latex = await findProgram('latexmk') && await findProgram('pdflatex');
test.skipIf(!latex)('Make PDF shares the built PDF immediately', async () => {
  const folderA = await makeFolder('build-a');
  let id = '';
  const [a] = await pair(async desk => {
    id = must(await desk.addDraft({ title: 'Built draft' })).id;
    must(await desk.linkDraftFolder(id, folderA));
  });
  expect(await pdfFiles(a.ctx.root, id)).toEqual([]);
  expect(must(await a.use().makeDraftPdf(id)).ok).toBe(true);
  const shared = await pdfFiles(a.ctx.root, id);
  expect(shared).toHaveLength(1);
  expect(sharedPdf(shared[0]!)).toMatchObject({ draft: id, device: 'a' });
  expect((await a.use().getDraft(id))!.shared?.at).toBe(sharedPdf(shared[0]!)!.at);
}, 120_000);

test.skipIf(!latex)('Make PDF counts as the newest, although the other computer’s clock is ahead', async () => {
  const ahead = new Date('2040-01-01T13:00:00.000Z');
  const { a, b, id } = await oneDraft('skew', ahead);
  const folderB = await makeFolder('skew-b');
  must(await b.use().linkDraftFolder(id, folderB));
  expect(must(await b.use().makeDraftPdf(id)).ok).toBe(true);
  const shared = await pdfFiles(b.ctx.root, id);
  expect(shared).toHaveLength(1);
  expect(sharedPdf(shared[0]!)).toMatchObject({ device: 'b', at: new Date(ahead.getTime() + 1000).toISOString() });
  expect((await b.use().getDraft(id))!.shared?.state).toBe('same');
  // It settles: A's older one does not come back.
  await b.sync();
  await a.sync();
  await b.sync();
  for (const root of [a.ctx.root, b.ctx.root, store().path]) expect(await pdfFiles(root, id)).toEqual(shared);
}, 120_000);
