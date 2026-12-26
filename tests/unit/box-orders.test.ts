/** Orders of events that a second look at box.ts found (each went wrong once). */
import { afterEach, expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { ComputerBox, PhoneBox } from '../../src/node/box';
import { FolderRemote } from '../../src/node/remotes/folder';
import { SyncService } from '../../src/node/sync';
import { put } from './syncDesk';
import { a, b, conflicts, device, dir, drop, must, phone, phoneFiles, place, quiet, same, start, storage, text, trouble, type } from './boxDesks';

afterEach(() => { vi.useRealTimers(); });

const note = (id: string, words: string) => `---\nid: ${id}\ndate: 2030-01-01\n---\n${words}\n`;
const three = async () => { for (const name of ['here', 'there', 'both', 'gone']) await type(a, `Thoughts/${name}.md`, note(name, 'first')); };

test('two computers write the notes file with one number: the phone does not go back to the older one', async () => {
  await start(three);
  // B edits there.md, syncs with storage, and pauses right before storing notes.zip #N.
  await type(b, 'Thoughts/there.md', note('there', 'from b'));
  let paused = false;
  let resumeB!: () => void;
  const bWaiting = new Promise<void>(resolve => { resumeB = resolve; });
  trouble.step = async name => {
    if (name !== 'before store' || paused) return;
    paused = true;
    trouble.step = undefined;
    // While B is paused before writing its notes.zip, A edits here.md, syncs (taking B's there.md too),
    // writes notes.zip #N with the same number, and the phone syncs and gets A's edit.
    await type(a, 'Thoughts/here.md', note('here', 'from a'));
    await a.sync();
    await phone.sync();
    expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'from a'));
    // User on phone now builds on A's edit before B finishes storing its stale notes.zip #N.
    await type(phone, 'Thoughts/here.md', note('here', 'from a + phone'));
    b.use();
    resumeB();
  };
  await b.sync();
  await bWaiting;
  expect(paused).toBe(true);
  // B's file, without A's words, has taken the place of A's.
  await phone.sync();
  expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'from a + phone'));
  await quiet();
  expect((await same())['Thoughts/here.md']).toBe(note('here', 'from a + phone'));
  expect(await conflicts(phone)).toEqual([]);
});

test('a phone connected again to new files sends a note they do not have', async () => {
  await start(three);
  // Delete gone.md on computer A, remove phone sync, and set up phone sync anew on a fresh computer (lower number).
  await drop(a, 'Thoughts/gone.md');
  await a.sync();
  a.use();
  must(await a.box.remove(new FolderRemote(storage()).beside()!));
  // Remove B's computer.json so B starts from number 0 (like a fresh computer or new storage).
  await fs.rm(path.join(dir, 'state b', 'desks', 'invented-desk', 'box'), { recursive: true, force: true });
  await b.sync();
  await b.box.setUp(new FolderRemote(storage()).beside()!);
  await b.sync();
  // Phone still has gone.md locally and reconnects to the three files.
  // join() says: "What is not there now is sent, not removed here."
  phone.use();
  must(await new SyncService({ ...phone.ctx, why: 'sync' }, {
    deviceName: 'phone', manual: true,
    phoneFiles: () => new PhoneBox(phoneFiles()).remote(phone.ctx, 'phone'),
  }).connectStorage({ kind: 'box' }));
  await phone.sync();
  expect(await text(phone, 'Thoughts/gone.md')).toBe(note('gone', 'first'));
  await quiet();
  expect((await same())['Thoughts/gone.md']).toBe(note('gone', 'first'));
});

test('a phone connected again to new files does not bring back a note that both sides removed', async () => {
  await start(three);
  await drop(a, 'Thoughts/gone.md');
  await a.sync();
  a.use();
  must(await a.box.remove(new FolderRemote(storage()).beside()!));
  await fs.rm(path.join(dir, 'state b', 'desks', 'invented-desk', 'box'), { recursive: true, force: true });
  await b.sync();
  await b.box.setUp(new FolderRemote(storage()).beside()!);
  await b.sync();
  // Phone switched away from box (so held() is empty) and also deleted gone.md locally (so v1 is in phone history).
  await drop(phone, 'Thoughts/gone.md');
  await fs.rm(path.join(dir, 'state phone', 'desks', 'invented-desk', 'base.json'), { force: true });
  phone.use();
  must(await new SyncService({ ...phone.ctx, why: 'sync' }, {
    deviceName: 'phone', manual: true,
    phoneFiles: () => new PhoneBox(phoneFiles()).remote(phone.ctx, 'phone'),
  }).connectStorage({ kind: 'box' }));
  expect(await text(phone, 'Thoughts/gone.md')).toBeNull();
  await quiet();
  expect(Object.keys(await same())).not.toContain('Thoughts/gone.md');
});

test('a cloud that gives the old phone file for minutes, but the new time: the change still arrives', async () => {
  await start(three);
  const patientA = device('a', 60_000);
  await type(phone, 'Thoughts/here.md', note('here', 'v1'));
  await phone.sync();
  await patientA.sync();
  expect(await text(patientA, 'Thoughts/here.md')).toBe(note('here', 'v1'));
  const oldPhone = path.join(dir, 'old-phone.zip');
  await fs.copyFile(place('phone'), oldPhone);
  await type(phone, 'Thoughts/here.md', note('here', 'v2'));
  await phone.sync();
  // Cloud serves old phone.zip content on fetch while returning the new stamp on stamps().
  let calls = 0;
  trouble.old = (part, who) => part === 'phone' && who === 'a' && (++calls % 3 === 2) ? oldPhone : undefined;
  let now = Date.now();
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    // t = 0: computer reads old content under the new stamp.
    await patientA.sync();
    expect(await text(patientA, 'Thoughts/here.md')).toBe(note('here', 'v1'));
    // t = 65s: still the old content.
    now += 65_000;
    await patientA.sync();
    expect(await text(patientA, 'Thoughts/here.md')).toBe(note('here', 'v1'));
    // t = 3m: cloud now serves the real phone.zip #2 under the same stamp.
    trouble.old = undefined;
    now += 120_000;
    await patientA.sync();
    expect(await text(patientA, 'Thoughts/here.md')).toBe(note('here', 'v2'));
  } finally { spy.mockRestore(); }
});

test('the same with the pictures, and Sync now looks at once', async () => {
  await start(three);
  a.use();
  await fs.mkdir(path.join(a.ctx.root, 'Media'));
  await fs.writeFile(path.join(a.ctx.root, 'Media', 'a.png'), randomBytes(300_000));
  await a.sync();
  await phone.sync();
  const oldPics = path.join(dir, 'old-pics.zip');
  await fs.copyFile(place('pictures'), oldPics);
  const picB = randomBytes(300_000);
  await fs.writeFile(path.join(a.ctx.root, 'Media', 'b.png'), picB);
  await a.sync();
  // Phone with patience = 60_000; cloud serves old pictures.zip on fetch while returning new stamp on stamp().
  let stale = true;
  const realFiles = phoneFiles();
  const files = {
    ...realFiles,
    pictures: {
      ...realFiles.pictures,
      async fetch(to: string) { await fs.copyFile(stale ? oldPics : place('pictures'), to); },
    },
  };
  const box = new PhoneBox(files, 60_000);
  const runPhone = async (lookAnew = false) => {
    phone.use();
    if (lookAnew) box.lookAnew();
    const svc = new SyncService({ ...phone.ctx, why: 'sync' }, {
      deviceName: 'phone', manual: true, target: { kind: 'box' },
      phoneFiles: () => box.remote(phone.ctx, 'phone'),
    });
    must(await svc.syncNow());
  };
  let now = Date.now();
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    await runPhone();
    expect(await text(phone, 'Media/b.png')).toBeNull();
    now += 65_000;
    await runPhone();
    expect(await text(phone, 'Media/b.png')).toBeNull();
    // Cloud now serves real pictures.zip under the same stamp.
    stale = false;
    await runPhone();
    expect(await text(phone, 'Media/b.png')).toBeNull();
    await runPhone(true);
    expect((await fs.readFile(path.join(phone.ctx.root, 'Media', 'b.png'))).equals(picB)).toBe(true);
  } finally { spy.mockRestore(); }
});

test('a phone whose cloud leaves the end of the longer file before: its changes arrive', async () => {
  await start(three);
  trouble.uncut = true;
  const long = 'from phone\n' + Array.from({ length: 300 }, (_, i) => `line ${i * 7919}`).join('\n');
  await type(phone, 'Thoughts/here.md', note('here', long));
  await type(phone, 'Thoughts/there.md', note('there', long));
  await phone.sync();
  await a.sync();
  await phone.sync();
  const whole = (await fs.stat(place('phone'))).size;
  await type(phone, 'Thoughts/here.md', note('here', 'a task from the phone'));
  await phone.sync();
  expect((await fs.stat(place('phone'))).size).toBe(whole);
  await a.sync();
  expect(await text(a, 'Thoughts/here.md')).toBe(note('here', 'a task from the phone'));
  await quiet();
  expect((await same())['Thoughts/here.md']).toBe(note('here', 'a task from the phone'));
  expect(await conflicts(a)).toEqual([]);
});

test('a note damaged inside the phone file: the phone writes it again', async () => {
  await start(three);
  await type(phone, 'Thoughts/here.md', note('here', 'from phone'));
  await phone.sync();
  // Corrupt the payload bytes of desk/Thoughts/here.md inside phone.zip while leaving start.json and notebook.json intact.
  const whole = await fs.readFile(place('phone')), mixed = Buffer.from(whole);
  const at = mixed.indexOf('desk/Thoughts/here.md') + 'desk/Thoughts/here.md'.length;
  mixed[at + 10]! ^= 255;
  await fs.writeFile(place('phone'), mixed);
  // A new version has a new time. Windows' clock can stand still between the two writes.
  const later = new Date(Date.now() + 2000);
  await fs.utimes(place('phone'), later, later);
  await quiet();
  expect((await same())['Thoughts/here.md']).toBe(note('here', 'from phone'));
});

test('phone sync set up again on a computer that knows less: a new phone’s change arrives all the same', async () => {
  await start(three);
  // Phone sends 2 edits; only computer A takes them (A.taken = 2, B.taken = 0).
  await type(phone, 'Thoughts/here.md', note('here', 'p1'));
  await phone.sync();
  await a.sync();
  await type(phone, 'Thoughts/here.md', note('here', 'p2'));
  await phone.sync();
  await a.sync();
  // A removes phone sync (retaining A.taken = 2, A.phone = P1).
  a.use();
  must(await a.box.remove(new FolderRemote(storage()).beside()!));
  // B syncs with storage (gets 'p2') and sets up phone sync anew (B.taken = 0).
  await b.sync();
  await b.box.setUp(new FolderRemote(storage()).beside()!);
  await b.sync();
  // A new phone connects with first(), edits there.md, and syncs (phone.zip #1, written = 1).
  const second = device('second phone');
  second.use();
  must(await new PhoneBox(phoneFiles('second phone')).first(second.ctx.root));
  await type(second, 'Thoughts/there.md', note('there', 'from second phone'));
  await second.sync();
  // Computer A syncs: ignores phone.zip #1 (1 <= A.taken 2) and writes notes.zip with taken: 2, phone: P1.
  await a.sync();
  for (let i = 0; i < 3; i++) for (const one of [b, second, a]) await one.sync();
  for (const one of [a, b, second]) expect(await text(one, 'Thoughts/there.md')).toBe(note('there', 'from second phone'));
});

test('the phone goes back to older words while a computer writes on: a conflict, as with any words', async () => {
  await start(three);
  // Move both.md from 'first' to 'second' so 'first' is in A's local history.
  await type(a, 'Thoughts/both.md', note('both', 'second'));
  await a.sync();
  await phone.sync();
  const before = path.join(dir, 'before.zip');
  await fs.copyFile(place('notes'), before);
  // Computer A edits both.md to 'third', while phone (still on 'second') reverts both.md back to 'first'.
  await type(a, 'Thoughts/both.md', note('both', 'third'));
  await a.sync();
  trouble.old = (part, who) => part === 'notes' && who === 'phone' ? before : undefined;
  await type(phone, 'Thoughts/both.md', note('both', 'first'));
  await phone.sync();
  trouble.old = undefined;
  await quiet();
  const desk = await same();
  expect(desk['Thoughts/both.md']).toBe(note('both', 'third'));
  expect((await conflicts(a)).map(([, words]) => words)).toEqual([note('both', 'first')]);
});

test('a conflict between computers over words the phone once had is kept', async () => {
  await start(three);
  // Phone edits both.md -> 'v1', then -> 'v2', so A.sent['Thoughts/both.md'].past contains hash('v1').
  await type(phone, 'Thoughts/both.md', note('both', 'v1'));
  await phone.sync();
  await a.sync();
  await phone.sync();
  await type(phone, 'Thoughts/both.md', note('both', 'v2'));
  await phone.sync();
  await quiet();
  await same();
  // The day after, A goes back to 'v1' while B writes 'v3'.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 86_400_000 });
  await type(b, 'Thoughts/both.md', note('both', 'v3'));
  await b.sync();
  await type(a, 'Thoughts/both.md', note('both', 'v1'));
  await a.sync();
  await quiet();
  const desk = await same();
  expect(desk['Thoughts/both.md']).toBe(note('both', 'v3'));
  expect((await conflicts(a)).map(([, words]) => words)).toEqual([note('both', 'v1')]);
});

test('a phone connected again after another one does not send again what was taken from it', async () => {
  await start(three);
  await type(phone, 'Thoughts/here.md', note('here', 'from p1'));
  await phone.sync();
  await a.sync();
  const second = device('second phone');
  second.use();
  must(await new PhoneBox(phoneFiles('second phone')).first(second.ctx.root));
  await type(second, 'Thoughts/here.md', note('here', 'from p2'));
  await second.sync();
  await a.sync();
  // B never had the first phone's words.
  await b.sync();
  phone.use();
  must(await new SyncService({ ...phone.ctx, why: 'sync' }, {
    deviceName: 'phone', manual: true,
    phoneFiles: () => new PhoneBox(phoneFiles()).remote(phone.ctx, 'phone'),
  }).connectStorage({ kind: 'box' }));
  await b.sync();
  await quiet();
  expect((await same())['Thoughts/here.md']).toBe(note('here', 'from p2'));
  expect(await conflicts(a)).toEqual([]);
});

test('Sync was pressed before the phone’s file had come: it is taken in as soon as it is there, without another press', async () => {
  await start(three);
  await type(phone, 'Thoughts/here.md', note('here', 'from the phone'));
  const before = await fs.readFile(place('phone'));
  await phone.sync();
  const after = await fs.readFile(place('phone'));
  // OneDrive on this computer has not brought it yet.
  await fs.writeFile(place('phone'), before);
  a.use();
  const service = new SyncService({ ...a.ctx, why: 'sync' }, { deviceName: 'a', manual: true, target: { kind: 'folder', path: storage() }, box: a.box, watchPhone: { every: 5, during: 2000 } });
  must(await service.pressed());
  expect(await text(a, 'Thoughts/here.md')).toBe(note('here', 'first'));
  await fs.writeFile(place('phone'), after);
  const later = new Date(Date.now() + 2000);
  await fs.utimes(place('phone'), later, later);
  await vi.waitFor(async () => { expect(await text(a, 'Thoughts/here.md')).toBe(note('here', 'from the phone')); }, 5000);
  service.stop();
});

test('Sync pressed again within a minute reads a phone file that was old under its new time', async () => {
  await start(three);
  await type(phone, 'Thoughts/here.md', note('here', 'from the phone'));
  const before = await fs.readFile(place('phone'));
  await phone.sync();
  const after = await fs.readFile(place('phone')), stat = await fs.stat(place('phone'));
  // The new size and time, and still the old content.
  const old = path.join(dir, 'old.zip');
  await fs.writeFile(old, before);
  const box = new ComputerBox(a.ctx, { patience: 60_000 });
  let stale = true;
  const beside = () => {
    const real = new FolderRemote(storage()).beside()!;
    return { ...real, folder: real.folder, stamps: () => real.stamps(), store: real.store.bind(real), remove: real.remove.bind(real),
      fetch: (name: string, to: string) => stale && name.includes('from phone') ? fs.copyFile(old, to) : real.fetch(name, to) };
  };
  class Late extends FolderRemote { override beside() { return beside(); } }
  a.use();
  const service = new SyncService({ ...a.ctx, why: 'sync' }, { deviceName: 'a', manual: true, target: { kind: 'folder', path: storage() }, remote: () => new Late(storage()), box, watchPhone: { every: 5, during: 0 } });
  must(await service.pressed());
  stale = false;
  must(await service.syncNow());
  expect(await text(a, 'Thoughts/here.md')).toBe(note('here', 'first'));
  must(await service.pressed());
  expect(await text(a, 'Thoughts/here.md')).toBe(note('here', 'from the phone'));
  expect([after.length > 0, stat.size > 0]).toEqual([true, true]);
  service.stop();
});

test('large files are said before they are written for the phone, and before the phone reads them', async () => {
  await start(three);
  await put(a.use(), 'Media/film.mp4', 'x'.repeat(300_000));
  const said: (number | undefined)[] = [];
  const run = async (one: typeof a, options: object) => {
    one.use();
    said.length = 0;
    const service = new SyncService({ ...one.ctx, why: 'sync' }, { deviceName: one.name, manual: true, large: 200_000, onChange: state => { said.push(state.large); }, ...options });
    must(await service.syncNow());
    return said.findLast(bytes => bytes) ?? 0;
  };
  expect(await run(a, { target: { kind: 'folder', path: storage() }, box: a.box })).toBe(300_000);
  const box = new PhoneBox(phoneFiles());
  expect(await run(phone, { target: { kind: 'box' }, phoneFiles: () => box.remote(phone.ctx, 'phone') })).toBeGreaterThan(300_000);
  expect(await run(a, { target: { kind: 'folder', path: storage() }, box: a.box })).toBe(0);
});
