import { expect, test } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { BoxPart } from '../../src/node/box';
import { readBytes } from '../../src/node/files';
import { listFolder } from '../../src/node/remotes/folder';
import { a, b, conflicts, contents, dir, drop, phone, quiet, same, start, Stopped, text, trouble, type, type Device } from './boxDesks';

const NOTE = /^Thoughts\/(?!.*\(conflict ).*\.md$/;

/**
 * One phone and two computers with one storage. They write, rename and remove notes, sync in each other's
 * middle, are stopped at any step (also half way through a file), and get old files for a while.
 * After some quiet runs the three desks are equal, and all that was typed is in a note or a conflict copy.
 */
export const randomBox = (first: number, seeds: number) => test.each(Array.from({ length: seeds }, (_, i) => first + i))('one phone and two computers, seed %i', async start_ => {
  let seed = start_ * 7919;
  const random = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % max;
  };
  await start(async ctx => {
    await type(a, 'Thoughts/a.md', '---\nid: a\ndate: 2030-01-01\n---\n');
    await type(a, 'Thoughts/b.md', '---\nid: b\ndate: 2030-01-01\n---\n');
    await fs.mkdir(path.join(ctx.root, 'Media'));
  });
  // Every second run with a cloud that leaves the end of a longer file (OneDrive on Android).
  trouble.uncut = start_ % 2 === 1;
  const all = [a, b, phone], story: string[] = [];
  /** Words that must be there, and those that went with a note that somebody removed. */
  const typed = new Set<string>(), gone = new Set<string>();
  let counter = 0;
  const words = (bytes: string) => bytes.match(/typed-\d+!/g) ?? [];
  const token = () => { const word = `typed-${++counter}!`; typed.add(word); return word; };
  const notes = async (one: Device) => (await listFolder(one.ctx.root)).filter(rel => NOTE.test(rel));

  async function act(one: Device): Promise<void> {
    const rels = await notes(one), rel = rels[random(rels.length || 1)], choice = random(12);
    if (!rel || choice === 0) {
      const to = `Thoughts/n${random(4)}.md`;
      if (await text(one, to) !== null) return;
      const id = token();
      story.push(`${one.name} adds ${to} ${id}`);
      return type(one, to, `---\nid: ${id.slice(0, -1)}\ndate: 2030-01-01\n---\n${id}\n`);
    }
    const old = (await text(one, rel))!;
    if (choice === 1) {
      for (const word of words(old)) gone.add(word);
      story.push(`${one.name} removes ${rel}`);
      return drop(one, rel);
    }
    if (choice === 2) {
      const to = `Thoughts/r${random(4)}.md`;
      if (await text(one, to) !== null) return;
      story.push(`${one.name} renames ${rel} ${to}`);
      await type(one, to, old);
      return drop(one, rel);
    }
    if (choice === 3 && !one.name.includes('phone')) {
      const name = `Media/p${++counter}.png`;
      story.push(`${one.name} adds ${name}`);
      await type(one, name, 'invented picture ' + counter);
      return type(one, rel, old + `![](../${name})\n`);
    }
    const word = token();
    story.push(`${one.name} types ${word} in ${rel}`);
    return type(one, rel, old + word + '\n');
  }

  let depth = 0, stopIn = 0, busy: Device | null = null, alone: Device | null = null;
  const older: Record<BoxPart, string[]> = { notes: [], pictures: [], phone: [] };
  const served: Record<string, { file: string; left: number }> = {};
  trouble.written = async (part, file) => {
    const kept = path.join(dir, `old-${part}-${older[part].length}`);
    await fs.copyFile(file, kept);
    older[part].push(kept);
  };
  trouble.old = (part, who) => {
    const key = part + who, now = served[key];
    if (now && now.left-- > 0) return now.file;
    delete served[key];
    if (older[part].length > 1 && random(25) === 0) {
      story.push(`${who} is given an old ${part}`);
      served[key] = { file: older[part].at(-2)!, left: 1 + random(8) };
    }
    return served[key]?.file;
  };
  trouble.cut = part => { const cut = random(20) === 0; if (cut) story.push('cut in ' + part); return cut; };
  trouble.step = async name => {
    if (stopIn && --stopIn === 0) { story.push('stopped at ' + name); throw new Stopped(); }
    // Only where nothing else of this device is on its way: its state folder is one for the whole test.
    if (depth || !/^(base|box|before store|phone fetch)/.test(name) || random(8)) return;
    // Another device does something in the middle of this run.
    depth++;
    const me = busy!, left = stopIn;
    stopIn = 0;
    const other = all.filter(one => one !== me)[random(2)]!;
    if (!alone || alone === other) await act(other);
    if (random(2)) await sync(other);
    busy = me;
    me.use();
    stopIn = left;
    depth--;
  };
  async function sync(one: Device): Promise<void> {
    busy = one;
    story.push(one.name + ' syncs');
    if (!depth) stopIn = random(5) ? 0 : 1 + random(30);
    // Stopped, or a file that is not whole: the next run goes on from there.
    try { await one.sync(); }
    catch (error) { story.push(`${one.name}: ${String(error)}`); }
    stopIn = depth ? stopIn : 0;
    if (process.env['BOX_STORY'] && one === phone) {
      const state = JSON.parse(await fs.readFile(path.join(dir, 'state phone/desks/invented-desk/box/phone.json'), 'utf8')) as { number: number; written: number; seen: { number: number; taken: number }; out: Record<string, { n: number }> };
      story.push(`    #${state.number} written ${state.written} seen ${JSON.stringify(state.seen?.number)} taken ${state.seen?.taken} out ${Object.entries(state.out).map(([rel, { n }]) => rel.slice(9) + '=' + n).join(' ')}`);
    }
    if (process.env['BOX_STORY']) story.push(`    ${one.name} has ` + Object.entries(await contents(one)).map(([rel, body]) => `${rel.replace('Thoughts/', '')}: ${words(body).map(w => w.slice(6, -1)).join(' ')}`).join(' | '));
  }
  const settle = async () => {
    const { old, cut, step } = trouble;
    await quiet();
    for (const key of Object.keys(served)) delete served[key];
    Object.assign(trouble, { old, cut, step });
    const desk = await same();
    const there = new Set(Object.values(desk).flatMap(words));
    expect([...typed].filter(word => !there.has(word) && !gone.has(word)), 'missing').toEqual([]);
    const pairs = (await conflicts(a)).map(([rel, body]) => rel.replace(/ \(conflict .*\)/, '') + '\n' + body);
    expect(new Set(pairs).size, 'twice').toBe(pairs.length);
  };
  try {
    for (let round = 0; round < 12; round++) {
      for (const one of all) if (random(2)) await act(one);
      for (let i = 0; i < 3; i++) await sync(all[random(3)]!);
    }
    await settle();
    // Now only one of them writes: nothing may conflict.
    for (const [rel, body] of await conflicts(a)) {
      for (const word of words(body)) gone.add(word);
      await drop(a, rel);
    }
    await settle();
    expect(await conflicts(phone)).toEqual([]);
    alone = all[random(3)]!;
    story.push(alone.name + ' alone');
    for (let round = 0; round < 8; round++) {
      await act(alone);
      for (let i = 0; i < 2; i++) await sync(all[random(3)]!);
    }
    await settle();
    for (const one of all) expect(await conflicts(one), one.name).toEqual([]);
    expect(Object.keys(await contents(phone)).length).toBeGreaterThan(1);
    expect(await readBytes(phone.ctx.root, 'desk.json')).not.toBeNull();
  } catch (error) {
    if (process.env['BOX_STORY']) await fs.writeFile(path.join(process.env['BOX_STORY'], start_ + '.txt'), story.join('\n') + '\n' + String(error));
    throw error;
  }
}, 240_000);
