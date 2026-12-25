import { expect, test, vi } from 'vitest';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { sharedPdfPath } from '../../src/core/draftPdf';
import { bringCopy, previewCopy, saveCopy, withCopy } from '../../src/node/copies';
import { createDesk } from '../../src/node/desk';
import { saveSettings } from '../../src/node/settings';
import { ctx, del, dir, marker, put, remoteRoot, service, setup, target } from './syncDesk';
import { hashBytes, deskStateDir, readBytes, type FileContext } from '../../src/node/files';
import { listFolder } from '../../src/node/remotes/folder';

test('manual mode waits, counts edits and only sends when asked', async () => {
  await setup();
  await put(ctx, 'Tasks.md', 'local words');
  const manual = service({ target: target(), manual: true });
  const syncNow = vi.spyOn(manual, 'syncNow');
  manual.start(); manual.localChanged();
  expect(syncNow).not.toHaveBeenCalled();
  await saveSettings({ folder: ctx.root, storage: target(), syncMode: 'manual', agentAccess: 'write' });
  expect(await createDesk({ who: 'agent' }).syncNow()).toMatchObject({ ok: false, problem: { code: 'notAllowed', message: 'Only the user can press Sync in manual mode.' } });
  expect((await manual.getSyncState()).waiting).toBe(1);
  const signedOut = service({ target: { kind: 'onedrive', path: 'Notebook' }, manual: true });
  expect((await signedOut.getSyncState()).waiting).toBe(1);
  expect(await readBytes(remoteRoot, 'Tasks.md')).toBeNull();
  expect((await manual.syncNow()).ok).toBe(true);
  expect((await manual.getSyncState()).waiting).toBe(0);
  expect((await readBytes(remoteRoot, 'Tasks.md'))?.bytes.toString()).toBe('local words');
});

test('a shared PDF travels in a copy and repairs damaged bytes without a conflict', async () => {
  const computer = on('computer');
  const version = hashBytes(Buffer.from('whole'));
  const rel = sharedPdfPath('report', new Date('2031-01-01'), 'desk', version);
  await put(computer, rel, 'whole');
  await saveCopy(computer, zip());
  const phone = on('phone');
  expect(await bringCopy(null, zip(), phone.root)).toMatchObject({ ok: true });
  expect((await readBytes(phone.root, rel))?.version).toBe(version);
  await put(phone, rel, 'damaged');
  expect(await bring(phone)).toEqual([1, 0]);
  expect(await contents(phone)).toEqual(await contents(computer));
});

const zip = () => join(dir, 'copy.zip');
const note = (id: string, text: string) => `---\nid: ${id}\ndate: 2026-01-01\n---\n${text}\n`;
async function contents({ root }: FileContext): Promise<Record<string, string>> {
  return Object.fromEntries(await Promise.all((await listFolder(root)).map(async rel => [rel, (await readBytes(root, rel))!.bytes.toString()] as const)));
}
/** This computer's state, or the other device's. */
const on = (device: 'computer' | 'phone') => {
  vi.stubEnv('NOTEBOOK_STATE', join(dir, 'state-' + device));
  return { root: device === 'computer' ? ctx.root : join(dir, 'phone'), deskId: ctx.deskId };
};
/** What the preview says is what happens: so many files get new words or appear. */
async function bring(to: FileContext, file = zip()): Promise<[brought: number, conflicts: number]> {
  const before = await contents(to), preview = await previewCopy(to, file);
  expect(await bringCopy(to, file, null)).toMatchObject({ ok: true });
  const after = await contents(to);
  const touched = Object.keys(after).filter(rel => after[rel] !== before[rel]);
  const { download, differ } = preview.ok ? preview.value : { download: -1, differ: -1 };
  expect(touched).toHaveLength(download + differ);
  return [touched.length, differ];
}

test('trips both ways: one side\'s change comes over, both keep both once, and nothing comes twice', async () => {
  const computer = on('computer');
  for (const name of ['here', 'there', 'both', 'old name', 'gone']) await put(computer, `Thoughts/${name}.md`, note(name.replace(' ', '-'), 'first'));
  await saveCopy(computer, zip());
  const phone = on('phone');
  expect(await bringCopy(null, zip(), phone.root)).toMatchObject({ ok: true });
  expect(await contents(phone)).toEqual(await contents(computer));
  await put(phone, 'Thoughts/there.md', note('there', 'from the phone'));
  await put(phone, 'Thoughts/both.md', note('both', 'phone words'));
  await put(phone, 'Thoughts/new name.md', note('old-name', 'named and changed'));
  await del(phone, 'Thoughts/old name.md');
  await saveCopy(phone, zip());

  on('computer');
  await put(computer, 'Thoughts/here.md', note('here', 'from the computer'));
  await put(computer, 'Thoughts/both.md', note('both', 'computer words'));
  await del(computer, 'Thoughts/gone.md');
  expect(await bring(computer)).toEqual([3, 1]);
  const joined = await contents(computer);
  const copy = Object.keys(joined).find(rel => rel.includes('(conflict '))!;
  expect(joined).toEqual({
    'desk.json': marker.toString(), 'Thoughts/here.md': note('here', 'from the computer'), 'Thoughts/there.md': note('there', 'from the phone'),
    'Thoughts/both.md': note('both', 'computer words'), [copy]: note('both', 'phone words'), 'Thoughts/new name.md': note('old-name', 'named and changed'),
  });
  expect((await service().getSyncState()).conflicts).toBe(1);
  // The same copy again, a late one: nothing new.
  expect(await bring(computer)).toEqual([0, 0]);
  await saveCopy(computer, zip());

  on('phone');
  expect(await bring(phone)).toEqual([3, 0]);
  expect(await contents(phone)).toEqual({ ...joined, 'Thoughts/gone.md': note('gone', 'first') });
  // Settled here: what the other side still has does not bring it back.
  await del(phone, copy);
  expect(await bring(phone)).toEqual([0, 0]);
  for (let trip = 0; trip < 2; trip++) {
    await saveCopy(on('phone'), zip());
    expect(await bring(on('computer'))).toEqual([0, 0]);
    await saveCopy(computer, zip());
    expect(await bring(on('phone'))).toEqual([0, 0]);
  }
  // Back to the very words of before is a change like any other.
  await put(phone, 'Thoughts/there.md', note('there', 'first'));
  await saveCopy(phone, zip());
  expect(await bring(on('computer'))).toEqual([1, 0]);
});

test('an old copy undoes nothing, also one made before copies counted changes', async () => {
  const computer = on('computer');
  for (const name of ['a', 'b', 'gone']) await put(computer, `Thoughts/${name}.md`, note(name, 'first'));
  await saveCopy(computer, zip());
  const plain = join(dir, 'plain.zip');
  await writeFile(plain, zipSync(Object.fromEntries(Object.entries(await contents(computer)).map(([rel, text]) => [rel, Buffer.from(text)]))));
  for (let day = 1; day <= 7; day++) await put(computer, 'Thoughts/a.md', note('a', 'day ' + day));
  await put(computer, 'Thoughts/better name.md', note('b', 'first'));
  await del(computer, 'Thoughts/b.md');
  await del(computer, 'Thoughts/gone.md');
  const now = await contents(computer);
  for (const file of [zip(), plain]) {
    expect(await bring(computer, file)).toEqual([0, 0]);
    expect(await contents(computer)).toEqual(now);
  }
});

test('a note renamed there and changed here keeps our name and words; a paper changed there comes back whole', async () => {
  const computer = on('computer');
  await put(computer, 'Thoughts/a.md', note('a', 'first'));
  const paper = { 'Papers/p.md': '---\nid: p\ntitle: P\n---\n## My notes\n', 'Highlights/p.json': '{"paperId":"p","importedAt":"2026-01-01T00:00:00Z","annotations":[]}' };
  for (const [rel, text] of Object.entries(paper)) await put(computer, rel, text);
  await saveCopy(computer, zip());
  const phone = on('phone');
  await bringCopy(null, zip(), phone.root);
  await put(phone, 'Thoughts/z.md', note('a', 'first'));
  await del(phone, 'Thoughts/a.md');
  await put(phone, 'Papers/p.md', paper['Papers/p.md'] + 'More.\n');
  await saveCopy(phone, zip());
  on('computer');
  await put(computer, 'Thoughts/a.md', note('a', 'changed'));
  for (const rel of Object.keys(paper)) await del(computer, rel);
  expect(await bring(computer)).toEqual([3, 1]);
  const now = await contents(computer);
  expect(now['Thoughts/a.md']).toBe(note('a', 'changed'));
  expect(Object.keys(now)).toEqual(expect.arrayContaining(Object.keys(paper)));
  expect(Object.keys(now)).not.toContain('Thoughts/z.md');
  expect(await bring(computer)).toEqual([0, 0]);
});

test('a new copy takes the place of an old one, and leaves the storage\'s own memory alone', async () => {
  await put(ctx, 'Tasks.md', 'first version');
  await setup();
  const baseFile = join(deskStateDir(ctx.deskId), 'base.json'), base = await readFile(baseFile);
  await writeFile(zip(), 'an old copy');
  await saveCopy(ctx, zip());
  expect((await readdir(dir)).filter(name => name.includes('tmp'))).toEqual([]);
  await withCopy(zip(), async copy => expect((await copy.read('Tasks.md'))?.bytes.toString()).toBe('first version'));
  expect(unzipSync(await readFile(zip()))['Tasks.md']).toEqual(new Uint8Array(Buffer.from('first version')));
  await bringCopy(ctx, zip(), null);
  expect(await readFile(baseFile)).toEqual(base);
  // A folder is in the way: the copy is not made, and nothing is left behind.
  await rename(zip(), zip() + '.old');
  await mkdir(join(zip(), 'x'), { recursive: true });
  await expect(saveCopy(ctx, zip())).rejects.toThrow();
  expect((await readdir(dir)).filter(name => name.includes('tmp'))).toEqual([]);
});

test('rejects cut-off, escaping, clashing, changed and foreign copies', async () => {
  const good = Buffer.from(zipSync({ 'desk.json': marker, 'Tasks.md': Buffer.from('words') }));
  const directory = good.readUInt32LE(good.length - 6);
  const refused = async (bytes: Uint8Array) => {
    await writeFile(zip(), bytes);
    await expect(withCopy(zip(), async copy => { for (const rel of await copy.list()) await copy.read(rel); })).rejects.toThrow();
  };
  const changed = (at: number, value: number, size: 1 | 2 | 4 = 4) => {
    const bytes = Buffer.from(good);
    bytes.writeUIntLE(value, at, size);
    return bytes;
  };
  await refused(good.subarray(0, -1));
  await refused(changed(directory + 38, 0xa0000000)); // a link
  await refused(changed(directory + 24, 0xffffffff)); // a bomb
  await refused(changed(good.length - 12, 10001, 2)); // too many files
  await refused(changed(directory - 3, 0x21, 1)); // other words than were saved
  await refused(zipSync({ 'desk.json': marker, '../escape': marker }));
  await refused(zipSync({ 'desk.json': marker, 'Tasks.md': marker, 'tasks.md': marker }));
  await writeFile(zip(), zipSync({ 'desk.json': Buffer.from('{"version":1,"id":"other-desk"}') }));
  for (const act of [previewCopy, bringCopy]) expect(await act(ctx, zip(), null)).toMatchObject({ ok: false, problem: { message: 'This is a copy of another desk.' } });
});

test('a clash refuses the whole copy before changing other notes', async () => {
  const computer = on('computer');
  await put(computer, 'Thoughts/Alpha.md', note('a', 'first'));
  await put(computer, 'Thoughts/other.md', note('b', 'first'));
  await saveCopy(computer, zip());
  const phone = on('phone');
  await bringCopy(null, zip(), phone.root);
  await rename(join(phone.root, 'Thoughts/Alpha.md'), join(phone.root, 'Thoughts/alpha.md'));
  await put(phone, 'Thoughts/other.md', note('b', 'second'));
  await saveCopy(phone, zip());
  on('computer');
  const before = await contents(computer);
  expect(await previewCopy(computer, zip())).toMatchObject({ ok: false });
  expect(await bringCopy(computer, zip(), null)).toMatchObject({ ok: false });
  expect(await contents(computer)).toEqual(before);
});

test('copy directory rejects overlapping entries and implausible sizes before reading payloads', async () => {
  const good = Buffer.from(zipSync({ 'desk.json': marker, 'Tasks.md': Buffer.from('words') }));
  const first = good.readUInt32LE(good.length - 6);
  const second = first + 46 + good.readUInt16LE(first + 28) + good.readUInt16LE(first + 30) + good.readUInt16LE(first + 32);
  for (const [offset, value] of [[second + 42, 0], [second + 24, 513 * 1024 * 1024], [second + 24, 10 * 1024 * 1024]]) {
    const bytes = Buffer.from(good);
    bytes.writeUInt32LE(value!, offset);
    await writeFile(zip(), bytes);
    await expect(withCopy(zip(), async () => undefined)).rejects.toThrow();
  }
  const oversizedDirectory = Buffer.alloc(200_000 + 22);
  const end = oversizedDirectory.length - 22;
  oversizedDirectory.writeUInt32LE(0x06054b50, end);
  oversizedDirectory.writeUInt16LE(1, end + 8);
  oversizedDirectory.writeUInt16LE(1, end + 10);
  oversizedDirectory.writeUInt32LE(end, end + 12);
  await writeFile(zip(), oversizedDirectory);
  await expect(withCopy(zip(), async () => undefined)).rejects.toThrow();
  await put(ctx, 'Thoughts/repeated.md', note('repeat', 'a'.repeat(300_000)));
  await put(ctx, 'Drafts/versions/d1/example.pdf', '%PDF-1.7\n' + 'a'.repeat(300_000));
  await saveCopy(ctx, zip());
  await withCopy(zip(), async copy => {
    expect((await copy.read('Thoughts/repeated.md'))?.bytes.length).toBeGreaterThan(300_000);
    expect((await copy.read('Drafts/versions/d1/example.pdf'))?.bytes.length).toBeGreaterThan(300_000);
  });
});

test('a version received through storage and removed stays removed', async () => {
  const computer = on('computer');
  const rel = 'Thoughts/a.md';
  await put(computer, rel, note('a', 'first'));
  await saveCopy(computer, zip());
  const phone = on('phone');
  await bringCopy(null, zip(), phone.root);
  await put(phone, rel, note('a', 'second'));
  await saveCopy(phone, zip());
  on('computer');
  await put(computer, rel, note('a', 'second')); // arrived through storage
  await del(computer, rel);
  expect(await bring(computer)).toEqual([0, 0]);
  on('phone');
  await put(phone, rel, note('a', 'third'));
  await saveCopy(phone, zip());
  expect(await bring(on('computer'))).toEqual([1, 0]);
});

test('a deliberate restore travels even when the overwritten version arrived through storage', async () => {
  const computer = on('computer');
  await saveSettings({ folder: computer.root });
  const desk = createDesk({ who: 'user' });
  const created = await desk.addThought({ title: 'idea', body: 'first' });
  if (!created.ok) throw new Error(created.problem.message);
  await saveCopy(computer, zip());
  const phone = on('phone');
  await mkdir(phone.root, { recursive: true });
  // The phone obtained its own counts after receiving the note through storage.
  await put(phone, 'desk.json', marker.toString());
  await put(phone, 'Thoughts/idea.md', note(created.value.id, 'second'));
  await saveCopy(phone, zip());
  on('computer');
  await put(computer, 'Thoughts/idea.md', note(created.value.id, 'second'));
  const history = await desk.listHistory(created.value.id);
  expect((await desk.restoreVersion(history[0]!.id)).ok).toBe(true);
  await saveCopy(computer, zip());
  on('phone');
  expect(await bring(phone)).toEqual([1, 0]);
  expect((await readBytes(phone.root, 'Thoughts/idea.md'))?.bytes.toString()).toContain('first');
});

test('unsafe note titles retain the typed name and use portable file names', async () => {
  await saveSettings({ folder: ctx.root });
  const desk = createDesk({ who: 'user' });
  for (const title of ['Con', 'Aux', 'Nul.txt', 'word\u0001word']) {
    const created = await desk.addThought({ title, body: 'test' });
    expect(created).toMatchObject({ ok: true, value: { title } });
  }
  const first = (await desk.listThoughts()).find(t => t.title === 'Con')!;
  expect(await desk.updateThought(first.id, { title: 'Lpt1' })).toMatchObject({ ok: true, value: { title: 'Lpt1' } });
  expect(await listFolder(ctx.root)).toEqual(expect.arrayContaining(['Thoughts/Lpt1_.md', 'Thoughts/Aux_.md', 'Thoughts/Nul_.txt.md', 'Thoughts/word word.md']));
});

test.each([false, true])('retry after a crash during a copied rename or write (rename: %s)', async renamed => {
  const computer = on('computer');
  const from = 'Thoughts/old.md', to = renamed ? 'Thoughts/new.md' : from;
  await put(computer, from, note('a', 'first'));
  await saveCopy(computer, zip());
  const phone = on('phone');
  await bringCopy(null, zip(), phone.root);
  await put(phone, to, note('a', 'second'));
  if (renamed) await del(phone, from);
  await saveCopy(phone, zip());
  // Stop at the journaled write, after bytes reach the desk but before the record is finalized.
  type Journal = { files: Record<string, { hash: string; clock: Record<string, number>; id?: string }>; pending?: unknown };
  const theirRecords = JSON.parse(await readFile(join(deskStateDir(phone.deskId), 'copies.json'), 'utf8')) as Journal;
  on('computer');
  const recordsPath = join(deskStateDir(computer.deskId), 'copies.json');
  const records = JSON.parse(await readFile(recordsPath, 'utf8')) as Journal;
  records.pending = renamed ? { rel: to, known: records.files[from], from } : { rel: to, known: theirRecords.files[to] };
  await writeFile(recordsPath, JSON.stringify(records));
  await put(computer, to, note('a', renamed ? 'first' : 'second'));
  // A newer copy can arrive in place of the interrupted one.
  on('phone');
  await put(phone, to, note('a', 'third'));
  await saveCopy(phone, zip());
  on('computer');
  expect(await bringCopy(computer, zip(), null)).toMatchObject({ ok: true });
  expect((await readBytes(computer.root, to))?.bytes.toString()).toBe(note('a', 'third'));
  expect(await listFolder(computer.root)).toEqual(['desk.json', to].sort());
});

test('a desk copy carries media bytes and attaches them at the same path', async () => {
  const path = 'Media/Example clip.webm';
  const attachment = Buffer.from([26, 69, 223, 163, 0, 255]);
  await mkdir(join(ctx.root, 'Media'));
  await writeFile(join(ctx.root, path), attachment);
  await put(ctx, 'Thoughts/demo.md', note('demo', '[Clip](../Media/Example%20clip.webm)'));
  await saveCopy(ctx, zip());
  const phone = on('phone');
  expect(await bringCopy(null, zip(), phone.root)).toMatchObject({ ok: true });
  expect(await readFile(join(phone.root, path))).toEqual(attachment);
  expect(await readFile(join(phone.root, 'Thoughts/demo.md'), 'utf8')).toContain('../Media/Example%20clip.webm');
});
