import * as fs from 'node:fs/promises';
import mutableFs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { tools } from '../../src/agent/tools';
import { sharedPdf, sharedPdfPath } from '../../src/core/draftPdf';
import { hashBytes, historyEntries } from '../../src/node/files';
import { findProgram } from '../../src/node/latex';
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
  return folder;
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
  expect(pageA.shared).toEqual({ at: t1.toISOString(), tooBig: false });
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
  expect(pageB.shared).toEqual({ at: newer.toISOString(), tooBig: false });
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
  expect((await a.use().getDraft(id))!.shared).toEqual({ at: t1.toISOString(), tooBig: true });

  // Back under the limit: shared.tooBig clears and the new PDF is shared.
  const second = pdfBytes('complete v2');
  await fs.writeFile(mainPdf, second);
  await fs.utimes(mainPdf, t4, t4);
  await a.sync();
  const shared2 = sharedPdfPath(id, t4, 'a', hashBytes(second));
  expect(await pdfFiles(a.ctx.root, id)).toEqual([shared2]);
  expect((await a.use().getDraft(id))!.shared).toEqual({ at: t4.toISOString(), tooBig: false });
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

  // Remove the older whole one: only the mismatched file remains -> null and not pdfOnly.
  await fs.rm(path.join(b.ctx.root, olderRel));
  const pageNone = (await b.use().getDraft(id))!;
  expect(pageNone.draft.pdfOnly).toBeUndefined();
  expect(pageNone.pdf).toBeNull();
  expect(await b.use().getDraftPdf(id, null, null)).toBeNull();
  expect((await b.use().listDrafts())[0]!.pdfOnly).toBeUndefined();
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
  expect((await a.use().getDraft(id))!.shared).toEqual({ at: t1.toISOString(), tooBig: false });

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
