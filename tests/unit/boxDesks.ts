/** One phone and two computers with one storage, for the three files of phone sync. */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { BOX_NAMES, ComputerBox, PhoneBox, type BoxFile, type BoxPart } from '../../src/node/box';
import { fileHint, readBytes, type FileContext } from '../../src/node/files';
import { FolderRemote, listFolder, type Beside } from '../../src/node/remotes/folder';
import { SyncService } from '../../src/node/sync';
import type { Result, SyncState } from '../../src/shared/types';
import { del, put } from './syncDesk';

export let dir: string;
export const storage = () => path.join(dir, 'store', 'Desk');
export const place = (part: BoxPart) => path.join(storage() + ' phone', BOX_NAMES[part]);
const deskId = 'invented-desk';

/** What may go wrong on the way; a test sets what it needs. */
export const trouble: {
  /** Called at every step of every device, and may throw: the app is stopped there. */
  step?: (name: string) => void | Promise<void>;
  /** The storage gives this older file instead (undefined: the real one). */
  old?: (part: BoxPart, reader: Device['name']) => string | undefined;
  /** Give up part way through writing this file. */
  cut?: (part: BoxPart) => boolean;
  /** As OneDrive on Android: a shorter file is written over a longer one, whose end stays behind it. */
  uncut?: boolean;
  /** Every file that was written, for `old`. */
  written?: (part: BoxPart, file: string) => Promise<void>;
  /** Contents fetched or written, by device. */
  log: string[];
} = { log: [] };
export class Stopped extends Error {}

async function store(part: BoxPart, from: string, who: string): Promise<void> {
  trouble.log.push(who + ' writes ' + part);
  await trouble.step?.('before store');
  const bytes = await fs.readFile(from);
  if (trouble.cut?.(part)) {
    await fs.writeFile(place(part), bytes.subarray(0, Math.floor(bytes.length * 0.6)));
    throw new Stopped();
  }
  const before = trouble.uncut && part === 'phone' ? await fs.readFile(place(part)) : Buffer.alloc(0);
  await fs.writeFile(place(part), Buffer.concat([bytes, before.subarray(bytes.length)]));
  await trouble.written?.(part, from);
}
const source = (part: BoxPart, who: Device['name']) => trouble.old?.(part, who) ?? place(part);
const stampOf = async (file: string) => {
  const stat = await fs.stat(file).catch(() => null);
  return stat && fileHint(stat) + ':' + path.basename(file);
};
export const partOf = (name: string) => (Object.keys(BOX_NAMES) as BoxPart[]).find(part => BOX_NAMES[part] === name)!;
const phoneFile = (part: BoxPart, who: Device['name']): BoxFile => ({
  stamp: () => stampOf(source(part, who)),
  async fetch(to) { trouble.log.push(who + ' reads ' + part); await trouble.step?.('phone fetch'); await fs.copyFile(source(part, who), to); },
  store: from => store(part, from, who),
});
export const phoneFiles = (who: Device['name'] = 'phone') => ({ notes: phoneFile('notes', who), pictures: phoneFile('pictures', who), phone: phoneFile('phone', who) });

const step = (name: string) => trouble.step?.(name);
class Storage extends FolderRemote {
  constructor(private readonly who: Device['name']) { super(storage(), step); }
  override beside(): Beside {
    const real = super.beside()!, { who } = this;
    return {
      folder: real.folder,
      async stamps() {
        const names = await real.stamps();
        for (const name of names?.keys() ?? []) names!.set(name, (await stampOf(source(partOf(name), who)))!);
        return names;
      },
      async fetch(name, to) { trouble.log.push(who + ' reads ' + partOf(name)); await fs.copyFile(source(partOf(name), who), to); },
      async store(name, from) {
        await fs.mkdir(real.folder, { recursive: true });
        await store(partOf(name), from, who);
        return stampOf(place(partOf(name)));
      },
      remove: names => real.remove(names),
    };
  }
}

export interface Device {
  name: 'a' | 'b' | 'phone' | 'second phone';
  ctx: FileContext;
  use(): FileContext;
  /** One run, like an app that was just started. Removals are agreed to, unless `ask`. */
  sync(ask?: boolean): Promise<SyncState>;
  box: ComputerBox;
}
export function must<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
}
export function device(name: Device['name'], patience = 0): Device {
  const ctx = { root: path.join(dir, name), deskId };
  const phone = name.includes('phone');
  const use = () => { vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state ' + name)); return ctx; };
  let service: SyncService | undefined;
  const self: Device = {
    name, ctx, use, box: new ComputerBox(ctx, { patience, afterStep: step }),
    async sync(ask) {
      use();
      const files = new PhoneBox(phoneFiles(name), patience);
      service = new SyncService({ ...ctx, why: 'sync' }, {
        deviceName: name.replace(' ', '-'), manual: true, afterStep: step,
        target: phone ? { kind: 'box' } : { kind: 'folder', path: storage() },
        remote: phone ? undefined : () => new Storage(name), box: phone ? undefined : self.box, phoneFiles: () => files.remote(ctx, name.replace(' ', '-')),
      });
      let state = must(await service.syncNow());
      for (let i = 0; !ask && state.removals && i < 3; i++) state = must(await service.approveRemovals(state.removals.runId));
      return state;
    },
  };
  return self;
}

export let a: Device, b: Device, phone: Device;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'desk-box-'));
  Object.assign(trouble, { step: undefined, old: undefined, cut: undefined, uncut: undefined, written: undefined, log: [] });
  [a, b, phone] = [device('a'), device('b'), device('phone')];
  await fs.mkdir(storage(), { recursive: true });
  await fs.mkdir(a.ctx.root);
  await fs.writeFile(path.join(a.ctx.root, 'desk.json'), JSON.stringify({ version: 1, id: deskId }));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  // A run may still be putting its last note away.
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The desk that `fill` makes, on all three. */
export async function start(fill: (ctx: FileContext) => Promise<void>): Promise<void> {
  await fill(a.use());
  must(await new SyncService(a.ctx, { deviceName: 'a', manual: true }).connectStorage({ kind: 'folder', path: storage() }));
  await a.box.setUp(new Storage('a').beside());
  await a.sync();
  const { downloadDesk } = await import('../../src/node/sync');
  b.use();
  must(await downloadDesk(new FolderRemote(storage()), b.ctx.root));
  phone.use();
  must(await new PhoneBox(phoneFiles()).first(phone.ctx.root));
  for (const one of [b, phone, a, b, phone]) await one.sync();
}
export const type = async (one: Device, rel: string, text: string) => put(one.use(), rel, text);
export const drop = async (one: Device, rel: string) => del(one.use(), rel);
export const text = async (one: Device, rel: string) => (await readBytes(one.ctx.root, rel))?.bytes.toString() ?? null;
export async function contents(one: Device): Promise<Record<string, string>> {
  return Object.fromEntries(await Promise.all((await listFolder(one.ctx.root)).map(async rel => [rel, (await text(one, rel))!] as const)));
}
export const conflicts = async (one: Device) => Object.entries(await contents(one)).filter(([rel]) => rel.includes('(conflict '));
/** Runs without trouble until nothing is written any more. */
export async function quiet(): Promise<void> {
  Object.assign(trouble, { step: undefined, old: undefined, cut: undefined });
  for (let i = 0; i < 3; i++) for (const one of [a, b, phone]) await one.sync();
}
export async function same(): Promise<Record<string, string>> {
  const desk = await contents(a);
  expect(await contents(b)).toEqual(desk);
  expect(await contents(phone)).toEqual(desk);
  return desk;
}
