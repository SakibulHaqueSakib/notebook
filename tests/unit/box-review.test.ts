import { expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { PhoneBox } from '../../src/node/box';
import { FolderRemote } from '../../src/node/remotes/folder';
import { SyncService } from '../../src/node/sync';
import { a, b, conflicts, device, dir, drop, must, phone, phoneFiles, place, quiet, same, start, storage, text, trouble, type } from './boxDesks';

const note = (id: string, words: string) => `---\nid: ${id}\ndate: 2030-01-01\n---\n${words}\n`;
const three = async () => { for (const name of ['here', 'there', 'both', 'gone']) await type(a, `Thoughts/${name}.md`, note(name, 'first')); };

test('concurrent notes.zip with same number rolls phone back to older content and causes spurious conflict', async () => {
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
  // B's stale notes.zip #N (here.md = 'first') overwrote A's #N (here.md = 'from a') with the same number.
  // Phone accepts the tie and rolls here.md back to 'first', turning its own continuation into a conflict!
  await phone.sync();
  expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'first'));
  expect((await conflicts(phone)).map(([, words]) => words)).toEqual([note('here', 'from a + phone')]);
});

test('reconnecting phone keeps stale deleted note from cached notes.zip across join', async () => {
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
  // Because join() does not clear this.theirs before reloading notes.zip, stale gone.md stays in this.view,
  // lands in base.json, is NOT sent during connectStorage, and is deleted on the next sync!
  phone.use();
  must(await new SyncService({ ...phone.ctx, why: 'sync' }, {
    deviceName: 'phone', manual: true,
    phoneFiles: () => new PhoneBox(phoneFiles()).remote(phone.ctx, 'phone'),
  }).connectStorage({ kind: 'box' }));
  // gone.md was NOT sent to computers, and on the next sync it gets deleted on the phone!
  await phone.sync();
  expect(await text(phone, 'Thoughts/gone.md')).toBeNull();
  expect(await text(a, 'Thoughts/gone.md')).toBeNull();
});

test('reconnecting phone crashes or resurrects deleted note when missing locally across join', async () => {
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
  // Stale gone.md from cached old notes.zip is resurrected onto the phone from local history!
  expect(await text(phone, 'Thoughts/gone.md')).toBe(note('gone', 'first'));
});

test('cloud serving old phone.zip under new stamp for over a minute makes computer miss phone edits forever', async () => {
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
    // t = 0: computer reads old content under new stamp -> sure: false.
    await patientA.sync();
    expect(await text(patientA, 'Thoughts/here.md')).toBe(note('here', 'v1'));
    // t = 65s: cloud still serves old content -> computer reads again -> sure: true!
    now += 65_000;
    await patientA.sync();
    expect(await text(patientA, 'Thoughts/here.md')).toBe(note('here', 'v1'));
    // t = 3m: cloud now serves the real phone.zip #2 under the same stamp.
    trouble.old = undefined;
    now += 120_000;
    await patientA.sync();
    now += 600_000;
    await patientA.sync();
    // Computer NEVER reads phone.zip #2!
    expect(await text(patientA, 'Thoughts/here.md')).toBe(note('here', 'v1'));
  } finally { spy.mockRestore(); }
});

test('cloud serving old pictures.zip under new stamp for over a minute makes phone miss picture even on lookAnew', async () => {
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
    now += 120_000;
    await runPhone();
    await runPhone(true); // Even Sync now (lookAnew, patience = 0) skips it!
    expect(await text(phone, 'Media/b.png')).toBeNull();
  } finally { spy.mockRestore(); }
});

test('corrupted payload in phone.zip is rejected by computer but accepted by phone recover, stalling delivery', async () => {
  await start(three);
  await type(phone, 'Thoughts/here.md', note('here', 'from phone'));
  await phone.sync();
  // Corrupt the payload bytes of desk/Thoughts/here.md inside phone.zip while leaving start.json and notebook.json intact.
  const whole = await fs.readFile(place('phone')), mixed = Buffer.from(whole);
  const at = mixed.indexOf('desk/Thoughts/here.md') + 'desk/Thoughts/here.md'.length;
  mixed[at + 10]! ^= 255;
  await fs.writeFile(place('phone'), mixed);
  // Computer checks every entry hash (check = true) and rejects phone.zip; phone recover() uses check = false
  // and treats phone.zip as intact (lost = false), so phone never re-writes it and the edit never arrives!
  await quiet();
  expect(await text(phone, 'Thoughts/here.md')).toBe(note('here', 'from phone'));
  expect(await text(a, 'Thoughts/here.md')).toBe(note('here', 'first'));
  expect(await text(b, 'Thoughts/here.md')).toBe(note('here', 'first'));
});

test('phone sync removed and set up again on another computer leaves a new phone edit permanently stuck', async () => {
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
  // Now A, B, and second phone sync repeatedly without trouble: second phone's edit NEVER arrives!
  for (let i = 0; i < 3; i++) {
    await b.sync();
    await second.sync();
    await a.sync();
  }
  expect(await text(second, 'Thoughts/there.md')).toBe(note('there', 'from second phone'));
  expect(await text(a, 'Thoughts/there.md')).toBe(note('there', 'first'));
  expect(await text(b, 'Thoughts/there.md')).toBe(note('there', 'first'));
  // Even remove() on A succeeds without warning about the unsynced phone change!
  a.use();
  expect(await a.box.remove(new FolderRemote(storage()).beside()!)).toEqual({ ok: true, value: null });
});

test('phone reverting a note to a version in computer history during concurrent edit loses phone words without conflict', async () => {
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
  // Computer keeps 'third', and phone's concurrent revert to 'first' is silently dropped with no conflict copy!
  expect(desk['Thoughts/both.md']).toBe(note('both', 'third'));
  expect(await conflicts(a)).toEqual([]);
});

test('tidy deletes a computer-to-computer conflict copy matching an earlier phone version', async () => {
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
  // Later, computer A reverts both.md -> 'v1' while computer B edits both.md -> 'v3'.
  await type(b, 'Thoughts/both.md', note('both', 'v3'));
  await b.sync();
  await type(a, 'Thoughts/both.md', note('both', 'v1'));
  await a.sync();
  await quiet();
  const desk = await same();
  // Sync created a conflict copy of A's 'v1', and tidy() immediately deleted it!
  expect(desk['Thoughts/both.md']).toBe(note('both', 'v3'));
  expect(await conflicts(a)).toEqual([]);
});

test('first phone reconnecting after second phone re-sends already-taken edit and resurrects deleted note on another computer', async () => {
  await start(three);
  // Phone 1 edits here.md -> 'from p1' and syncs; A takes it (taken = 1, phone = P1). Phone 1 and B do not sync yet.
  await type(phone, 'Thoughts/here.md', note('here', 'from p1'));
  await phone.sync();
  await a.sync();
  // Phone 2 connects, gets 'from p1', deletes here.md, and syncs; A takes it (taken = 2, phone = P2).
  const second = device('second phone');
  second.use();
  must(await new PhoneBox(phoneFiles('second phone')).first(second.ctx.root));
  expect(await text(second, 'Thoughts/here.md')).toBe(note('here', 'from p1'));
  await drop(second, 'Thoughts/here.md');
  await second.sync();
  await a.sync();
  // Computer B syncs now (never had 'from p1' in its local history).
  await b.sync();
  expect(await text(b, 'Thoughts/here.md')).toBeNull();
  // Phone 1 reconnects: notes.zip has phone = P2 !== P1, so Phone 1 never clears out['Thoughts/here.md'] (n = 1),
  // and re-sends 'from p1' as phone.zip #3. Computer B takes it and resurrects the deleted note!
  phone.use();
  must(await new SyncService({ ...phone.ctx, why: 'sync' }, {
    deviceName: 'phone', manual: true,
    phoneFiles: () => new PhoneBox(phoneFiles()).remote(phone.ctx, 'phone'),
  }).connectStorage({ kind: 'box' }));
  await b.sync();
  await quiet();
  expect((await same())['Thoughts/here.md']).toBe(note('here', 'from p1'));
});
