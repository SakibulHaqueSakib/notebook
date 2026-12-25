import { expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { sharedPdfPath } from '../../src/core/draftPdf';
import { Zip } from '../../src/node/zip';
import { boxPart, ComputerBox, PhoneBox } from '../../src/node/box';
import { bringCopy } from '../../src/node/copies';
import { hashBytes, historyEntries } from '../../src/node/files';
import { FolderRemote } from '../../src/node/remotes/folder';
import { SyncService } from '../../src/node/sync';
import { a, b, conflicts, contents, device, dir, drop, must, phone, phoneFiles, place, quiet, same, start, storage, text, trouble, type } from './boxDesks';

const note = (id: string, words: string) => `---\nid: ${id}\ndate: 2030-01-01\n---\n${words}\n`;
test('the phone gets the newest shared PDF and the pictures file drops even the last one', async () => {
  const pdf = (content: string) => sharedPdfPath('draft', new Date('2031-01-01'), 'desk', hashBytes(Buffer.from(content)));
  const first = pdf('first'), next = pdf('next');
  const packed = async () => {
    const zip = await Zip.open(place('pictures'));
    try { return [...zip.entries.keys()].filter(name => name.endsWith('.pdf')); }
    finally { await zip.close(); }
  };
  await start(async () => type(a, first, 'first'));
  expect(await text(phone, first)).toBe('first');
  expect(await packed()).toHaveLength(1);
  await type(a, next, 'next');
  await drop(a, first);
  await a.sync();
  expect(await packed()).toEqual([expect.stringContaining(next)]);
  await quiet();
  expect((await same())[next]).toBe('next');
  expect(await text(phone, first)).toBeNull();
  await drop(a, next);
  await a.sync();
  expect(await packed()).toEqual([]);
  await quiet();
  expect(await text(phone, next)).toBeNull();
});

const three = async () => { for (const name of ['here', 'there', 'both', 'gone']) await type(a, `Thoughts/${name}.md`, note(name, 'first')); };

test('changes, renames and removals go both ways, and nothing is read or written when nothing changed', async () => {
  await start(three);
  await same();
  await type(a, 'Thoughts/here.md', note('here', 'from a'));
  await type(phone, 'Thoughts/there.md', note('there', 'from the phone'));
  await type(phone, 'Thoughts/other name.md', note('both', 'named anew'));
  await drop(phone, 'Thoughts/both.md');
  await drop(b, 'Thoughts/gone.md');
  for (const one of [phone, b, a, phone]) await one.sync();
  await quiet();
  expect(await same()).toMatchObject({ 'Thoughts/here.md': note('here', 'from a'), 'Thoughts/there.md': note('there', 'from the phone'), 'Thoughts/other name.md': note('both', 'named anew') });
  expect(Object.keys(await contents(phone))).toHaveLength(4);
  // What the phone removed is in Older versions here, like any removal.
  a.use(); const inA = await historyEntries(a.ctx);
  b.use(); const inB = await historyEntries(b.ctx);
  expect([...inA, ...inB].some(e => e.path === 'Thoughts/both.md' && e.why === 'removed')).toBe(true);
  trouble.log = [];
  await quiet();
  // The phone asks the small notes file itself: a cloud may show an old size and time.
  expect(trouble.log).toEqual(['phone reads notes', 'phone reads notes', 'phone reads notes']);
});

test('both changed: each words once, the computer keeps the name, also when two computers settle it at once', async () => {
  await start(three);
  await type(a, 'Thoughts/both.md', note('both', 'from a'));
  await a.sync();
  await type(phone, 'Thoughts/both.md', note('both', 'from the phone'));
  // Written before the phone saw the change of a.
  const notes = await fs.readFile(place('notes'));
  trouble.old = (part, who) => part === 'notes' && who === 'phone' ? path.join(dir, 'old.zip') : undefined;
  await fs.writeFile(path.join(dir, 'old.zip'), notes.subarray(0, 100));
  await phone.sync();
  trouble.old = undefined;
  let nested = false;
  trouble.step = async name => {
    if (name !== 'box taken' || nested) return;
    nested = true;
    await b.sync();
    a.use();
  };
  await a.sync();
  expect(nested).toBe(true);
  await quiet();
  const desk = await same();
  expect(desk['Thoughts/both.md']).toBe(note('both', 'from a'));
  expect((await conflicts(a)).map(([, words]) => words)).toEqual([note('both', 'from the phone')]);
});

test('a note removed on one side and changed on the other comes back', async () => {
  await start(three);
  await drop(phone, 'Thoughts/here.md');
  await type(a, 'Thoughts/here.md', note('here', 'changed by a'));
  await drop(b, 'Thoughts/there.md');
  await type(phone, 'Thoughts/there.md', note('there', 'changed on the phone'));
  await a.sync();
  await b.sync();
  await phone.sync();
  await quiet();
  const desk = await same();
  expect(desk['Thoughts/here.md']).toBe(note('here', 'changed by a'));
  expect(desk['Thoughts/there.md']).toBe(note('there', 'changed on the phone'));
  expect(await conflicts(a)).toEqual([]);
});

test('many removals from the phone wait for a yes on the computer', async () => {
  await start(async () => { for (let i = 0; i < 12; i++) await type(a, `Thoughts/n${i}.md`, note('n' + i, 'first')); });
  for (let i = 0; i < 9; i++) await drop(phone, `Thoughts/n${i}.md`);
  await phone.sync();
  const state = await a.sync(true);
  expect(state.status).toBe('needsApproval');
  expect(state.removals?.paths).toHaveLength(9);
  expect(Object.keys(await contents(a))).toHaveLength(13);
  await a.sync();
  expect(Object.keys(await contents(a))).toHaveLength(4);
  await quiet();
  await same();
});

test('a paper changed on a computer and removed on the phone keeps what belongs to it', async () => {
  await start(async () => {
    await type(a, 'Papers/p.md', '---\nid: p\ntitle: P\n---\n## My notes\n');
    await type(a, 'Highlights/p.json', '{"paperId":"p","importedAt":"2026-01-01T00:00:00Z","annotations":[]}');
  });
  await drop(phone, 'Papers/p.md');
  await drop(phone, 'Highlights/p.json');
  await phone.sync();
  await type(a, 'Papers/p.md', '---\nid: p\ntitle: P\n---\n## My notes\nmore\n');
  await a.sync();
  await quiet();
  expect(Object.keys(await same())).toEqual(['Highlights/p.json', 'Papers/p.md', 'desk.json']);
});

test('pictures travel in their own file, which is only written when one is new', async () => {
  await start(three);
  const picture = randomBytes(300_000);
  a.use();
  await fs.mkdir(path.join(a.ctx.root, 'Media'));
  await fs.writeFile(path.join(a.ctx.root, 'Media', 'x.png'), picture);
  await type(a, 'Thoughts/here.md', note('here', '![](../Media/x.png)'));
  // The phone comes between the two files: the picture is missing, and nothing is removed for it.
  trouble.step = async name => { if (name === 'box noted') { trouble.step = undefined; await phone.sync(); a.use(); } };
  await a.sync();
  expect(await text(phone, 'Media/x.png')).toBeNull();
  await quiet();
  await same();
  expect((await fs.readFile(path.join(phone.ctx.root, 'Media', 'x.png'))).equals(picture)).toBe(true);
  expect((await fs.stat(place('notes'))).size).toBeLessThan(20_000);
  trouble.log = [];
  await type(a, 'Thoughts/here.md', note('here', '![](../Media/x.png) more'));
  await quiet();
  expect(trouble.log.filter(line => line.endsWith('pictures'))).toEqual([]);
  // A new picture that the phone cannot fetch now does not keep the notes back, in or out.
  await fs.writeFile(path.join(a.ctx.root, 'Media', 'y.png'), randomBytes(300_000));
  await type(a, 'Thoughts/here.md', note('here', '![](../Media/x.png) ![](../Media/y.png)'));
  await a.sync();
  await type(phone, 'Thoughts/there.md', note('there', 'on the way'));
  let asked = 0;
  trouble.step = name => { if (name === 'phone fetch' && ++asked === 2) throw Object.assign(new Error('offline'), { code: 'ENETDOWN' }); };
  await expect(phone.sync()).rejects.toThrow('offline');
  trouble.step = undefined;
  expect(await text(phone, 'Thoughts/here.md')).toContain('y.png');
  await a.sync();
  expect(await text(a, 'Thoughts/there.md')).toBe(note('there', 'on the way'));
  await quiet();
  await same();
  trouble.log = [];
  await type(a, 'Thoughts/here.md', note('here', '![](../Media/x.png) more'));
  await quiet();
  expect(trouble.log.filter(line => line.startsWith('a writes'))).toEqual(['a writes notes']);
});

test('a file that is half written, emptied or missing is left for later, then made anew in its place', async () => {
  await start(three);
  const patient = device('a', 60_000), { ino } = await fs.stat(place('notes'));
  await type(a, 'Thoughts/here.md', note('here', 'more'));
  for (const broken of [Buffer.alloc(0), (await fs.readFile(place('notes'))).subarray(0, 200)]) {
    await fs.writeFile(place('notes'), broken);
    trouble.log = [];
    // Another computer may be writing it.
    await patient.sync();
    expect(trouble.log).not.toContain('a writes notes');
    await phone.sync();
    expect((await contents(phone))['Thoughts/here.md']).toBeDefined();
    await a.sync();
    expect(await boxPart(place('notes'))).toEqual({ part: 'notes', deskId: 'invented-desk' });
  }
  expect((await fs.stat(place('notes'))).ino).toBe(ino);
  await fs.rm(place('notes'));
  await expect(phone.sync()).rejects.toThrow('cannot be reached');
  await quiet();
  expect((await same())['Thoughts/here.md']).toBe(note('here', 'more'));
  // The phone's own file emptied before a computer read it: it is sent again.
  await type(phone, 'Thoughts/there.md', note('there', 'sent twice'));
  await phone.sync();
  await fs.writeFile(place('phone'), '');
  await a.sync();
  expect(await text(a, 'Thoughts/there.md')).toBe(note('there', 'first'));
  await quiet();
  expect((await same())['Thoughts/there.md']).toBe(note('there', 'sent twice'));
});

test('back in the app, or a change, while the run from leaving it is still at work: another comes after it', async () => {
  await start(three);
  const files = new PhoneBox(phoneFiles(), 0);
  phone.use();
  const service = new SyncService({ ...phone.ctx, why: 'sync' }, { deviceName: 'phone', changeDelay: 20, backgroundTimer: false, target: { kind: 'box' }, phoneFiles: () => files.remote(phone.ctx, 'phone') });
  service.start(true);
  let back: Promise<unknown> | undefined;
  trouble.step = async name => {
    if (name !== 'phone fetch' || back) return;
    // It has the old one in its hands, and the user comes back to a newer one.
    back = service.trigger('resume');
    await back;
  };
  const older = path.join(dir, 'older.zip');
  await fs.copyFile(place('notes'), older);
  await type(a, 'Thoughts/here.md', note('here', 'newer'));
  await a.sync();
  let asked = 0;
  trouble.old = (part, who) => part === 'notes' && who === 'phone' && ++asked <= 3 ? older : undefined;
  phone.use();
  await service.trigger('leave');
  expect(back).toBeDefined();
  await vi.waitFor(async () => expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'newer')), { timeout: 3000 });
  service.stop();
});

test('a phone that was away for long, with a clock that is wrong', async () => {
  await start(three);
  await type(phone, 'Thoughts/both.md', note('both', 'on the plane'));
  await type(phone, 'Thoughts/here.md', note('here', 'on the plane'));
  for (let day = 0; day < 6; day++) {
    await type(a, 'Thoughts/both.md', note('both', 'day ' + day));
    await a.sync();
    await b.sync();
  }
  const { Date: Real } = globalThis;
  globalThis.Date = class extends Real { constructor(...args: []) { super(...(args.length ? args : [0] as unknown as [])); } static override now() { return 0; } } as DateConstructor;
  try { await phone.sync(); } finally { globalThis.Date = Real; }
  await quiet();
  const desk = await same();
  expect(desk['Thoughts/both.md']).toBe(note('both', 'day 5'));
  expect(desk['Thoughts/here.md']).toBe(note('here', 'on the plane'));
  expect((await conflicts(a)).map(([, words]) => words)).toEqual([note('both', 'on the plane')]);
});

test('one phone at a time: the second says so, and the first can be connected again', async () => {
  await start(three);
  const second = device('second phone');
  await type(phone, 'Thoughts/here.md', note('here', 'not in yet'));
  await phone.sync();
  second.use();
  expect(await new PhoneBox(phoneFiles('second phone')).first(second.ctx.root)).toMatchObject({ ok: false, problem: { message: 'Another phone sent changes that no computer has taken in yet. Sync on a computer first.' } });
  await quiet();
  second.use();
  must(await new PhoneBox(phoneFiles('second phone')).first(second.ctx.root));
  await type(second, 'Thoughts/there.md', note('there', 'from the second'));
  await second.sync();
  await type(phone, 'Thoughts/both.md', note('both', 'from the first'));
  await expect(phone.sync()).rejects.toThrow('Only one phone can sync this way');
  await a.sync();
  expect(await text(a, 'Thoughts/there.md')).toBe(note('there', 'from the second'));
  // Connected again, it takes over, and its words arrive.
  const { SyncService } = await import('../../src/node/sync');
  phone.use();
  must(await new SyncService({ ...phone.ctx, why: 'sync' }, { deviceName: 'phone', manual: true, phoneFiles: () => new PhoneBox(phoneFiles()).remote(phone.ctx, 'phone') }).connectStorage({ kind: 'box' }));
  await quiet();
  expect(await same()).toMatchObject({ 'Thoughts/both.md': note('both', 'from the first'), 'Thoughts/there.md': note('there', 'from the second') });
  await expect(second.sync()).rejects.toThrow('Only one phone can sync this way');
});

test('another desk\'s files, a copy by hand, and removing it all', async () => {
  await start(three);
  expect(await boxPart(place('phone'))).toEqual({ part: 'phone', deskId: 'invented-desk' });
  expect(await boxPart(path.join(a.ctx.root, 'desk.json'))).toBeNull();
  await expect(bringCopy(a.use(), place('notes'), null)).rejects.toThrow('belongs to phone sync');
  const beside = new FolderRemote(storage()).beside()!;
  a.use();
  await expect(new ComputerBox({ ...a.ctx, deskId: 'other-desk' }).setUp(beside)).rejects.toThrow('another desk');
  await type(phone, 'Thoughts/here.md', note('here', 'not in yet'));
  await phone.sync();
  a.use();
  expect(await a.box.remove(beside)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  await a.sync();
  expect(await a.box.status()).toMatchObject({ on: true, folder: storage() + ' phone' });
  must(await a.box.remove(beside));
  await expect(fs.stat(storage() + ' phone')).rejects.toThrow('ENOENT');
  expect(await a.box.status()).toEqual({ on: false, folder: null, lastFromPhone: null });
  await a.sync();
  await b.sync();
  expect((await b.box.status()).on).toBe(false);
});

test('the phone writes on before it knows that a computer took the first words: no conflict', async () => {
  await start(three);
  const before = await fs.readFile(place('notes'));
  await type(phone, 'Thoughts/here.md', note('here', 'one'));
  await phone.sync();
  await a.sync();
  // It is still given the notes file from before.
  await fs.writeFile(path.join(dir, 'before.zip'), before);
  trouble.old = (part, who) => part === 'notes' && who === 'phone' ? path.join(dir, 'before.zip') : undefined;
  await type(phone, 'Thoughts/here.md', note('here', 'one two'));
  await phone.sync();
  await a.sync();
  expect(await text(a, 'Thoughts/here.md')).toBe(note('here', 'one two'));
  await quiet();
  expect((await same())['Thoughts/here.md']).toBe(note('here', 'one two'));
  expect(await conflicts(a)).toEqual([]);
});

test('an old notes file that is served after a newer one changes nothing', async () => {
  await start(three);
  await fs.copyFile(place('notes'), path.join(dir, 'before.zip'));
  await type(a, 'Thoughts/here.md', note('here', 'newer'));
  await a.sync();
  await b.sync();
  await phone.sync();
  trouble.old = part => part === 'notes' ? path.join(dir, 'before.zip') : undefined;
  await phone.sync();
  expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'newer'));
  // Nor does a computer take it for the last one at once.
  trouble.log = [];
  await device('b', 60_000).sync();
  expect(trouble.log).not.toContain('b writes notes');
  await quiet();
  await same();
});

test('a computer that looked at the storage before another wrote looks again, and never writes something older', async () => {
  await start(three);
  let between = false;
  trouble.step = async name => {
    // b has read the storage, and is about to look at the notes file.
    if (name !== 'base' || between) return;
    between = true;
    await type(a, 'Thoughts/here.md', note('here', 'from a'));
    await a.sync();
    b.use();
  };
  trouble.log = [];
  await b.sync();
  expect(between).toBe(true);
  expect(trouble.log).not.toContain('b writes notes');
  await phone.sync();
  expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'from a'));
});

test('one conflict copy of the same words is enough, and none of the words that kept the name', async () => {
  await start(three);
  const copy = (who: string, hash: string) => `Thoughts/both (conflict ${who} 2030-01-01 1000 ${hash}).md`;
  await type(a, copy('a', 'aaaaaa'), note('both', 'other words'));
  await type(a, copy('b', 'aaaaaa'), note('both', 'other words'));
  await type(a, copy('phone', 'bbbbbb'), note('both', 'first'));
  await quiet();
  await same();
  expect((await conflicts(phone)).map(([rel]) => rel)).toEqual([copy('a', 'aaaaaa')]);
});

test('a file with a part of another writing in its middle is not brought in', async () => {
  await start(three);
  await type(a, 'Thoughts/here.md', note('here', 'newer'));
  await a.sync();
  const whole = await fs.readFile(place('notes')), mixed = Buffer.from(whole);
  const at = mixed.indexOf('desk/Thoughts/here.md') + 'desk/Thoughts/here.md'.length;
  mixed[at + 20]! ^= 255;
  await fs.writeFile(place('notes'), mixed);
  await phone.sync();
  expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'first'));
  await fs.writeFile(place('notes'), whole);
  await phone.sync();
  expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'newer'));
});

test('a computer stopped after it brought in the phone\'s words, and the phone wrote on: no conflict', async () => {
  await start(three);
  await type(phone, 'Thoughts/here.md', note('here', 'one'));
  await phone.sync();
  trouble.step = name => { if (name === 'box taken') throw new Error('stopped'); };
  await expect(a.sync()).rejects.toThrow('stopped');
  trouble.step = undefined;
  expect(await text(a, 'Thoughts/here.md')).toBe(note('here', 'one'));
  await type(phone, 'Thoughts/here.md', note('here', 'one two'));
  await phone.sync();
  await b.sync();
  await quiet();
  expect((await same())['Thoughts/here.md']).toBe(note('here', 'one two'));
  expect(await conflicts(a)).toEqual([]);
});

test('words of the phone that it did not write further stay beside the note', async () => {
  await start(three);
  await type(phone, 'Thoughts/both.md', note('both', 'from the phone'));
  await type(a, 'Thoughts/both.md', note('both', 'from a'));
  await phone.sync();
  await quiet();
  // Now the phone goes on from the computer's words, not from its own.
  await type(phone, 'Thoughts/both.md', note('both', 'from a, and more'));
  await quiet();
  const desk = await same();
  expect(desk['Thoughts/both.md']).toBe(note('both', 'from a, and more'));
  expect((await conflicts(a)).map(([, words]) => words)).toEqual([note('both', 'from the phone')]);
});

test('old content under the new time stamp: the new one is still brought in', async () => {
  await start(three);
  await fs.copyFile(place('notes'), path.join(dir, 'before.zip'));
  await type(a, 'Thoughts/here.md', note('here', 'newer'));
  await a.sync();
  // The stamp is asked for first: it is the new one, and the content is not.
  let asked = 0;
  trouble.old = (part, who) => part === 'notes' && who === 'phone' && ++asked === 2 ? path.join(dir, 'before.zip') : undefined;
  await phone.sync();
  expect(asked).toBeGreaterThan(1);
  expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'first'));
  await phone.sync();
  expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'newer'));
});
