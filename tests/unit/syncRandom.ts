import { expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { historyEntries, readBytes, readHistory } from '../../src/node/files';
import type { FileContext } from '../../src/node/files';
import { FolderRemote, listFolder, type Remote } from '../../src/node/remotes/folder';
import { createDesk } from '../../src/node/desk';
import { saveSettings } from '../../src/node/settings';
import { SyncService } from '../../src/node/sync';
import type { ConflictChoice } from '../../src/shared/types';
import { ctx, del, dir, equalFolders, marker, put, remoteRoot, target } from './syncDesk';

const ROUNDS = 100;

/**
 * 500 seeded rounds in all: `sync-random-1` to `-5` each run 100 of them side by side.
 * Both computers save Tasks.md, papers and meetings, also while files travel; conflicts are decided at random.
 * After every round each version ever saved is on a desk, in a conflict, in Older versions or in the storage trash.
 */
export const randomRounds = (start: number, alternative?: { remote: () => Remote; bytes: () => Buffer[] }) => test('two computers, seeded rounds with typing during transfers: every version stays findable (seed ' + start + ')', async () => {
  const other: FileContext = { deskId: ctx.deskId, root: path.join(dir, 'other') };
  await fs.mkdir(other.root);
  await fs.writeFile(path.join(other.root, 'desk.json'), marker);
  const contexts = [ctx, other];
  const states = [path.join(dir, 'state'), path.join(dir, 'other-state')];
  const use = (index: number) => { vi.stubEnv('NOTEBOOK_STATE', states[index]); };

  let seed = start;
  const random = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % max;
  };

  const typed = new Set<string>();
  let counter = 0;
  /** One save of new words into Tasks.md, a paper or a meeting. */
  async function type(index: number): Promise<void> {
    const context = contexts[index]!;
    const n = ++counter;
    const token = 'typed-' + n + '-' + index + '!';
    const kind = random(3);
    const rel = kind === 0 ? 'Tasks.md' : (kind === 1 ? 'Papers/' : 'Meetings/') + ['a', 'b'][random(2)] + '.md';
    const old = (await readBytes(context.root, rel))?.bytes.toString();
    const id = /^id: (.+)$/m.exec(old ?? '')?.[1] ?? 'note-' + n;
    await put(context, rel, kind === 0 ? '- [ ] shared\n- [ ] ' + token + '\n'
      : '---\nid: ' + id + '\n' + (kind === 1 ? 'title: Invented paper' : 'date: 2030-01-01') + '\n---\n## My notes\n' + token + '\n');
    typed.add(token);
  }

  /** The computer whose person keeps typing while its files travel. */
  let typing: number | null = null;
  const syncs: SyncService[] = [];
  const desks: ReturnType<typeof createDesk>[] = [];
  for (const [index, context] of contexts.entries()) {
    use(index);
    const remote = alternative?.remote() ?? new FolderRemote(remoteRoot);
    const read = remote.read.bind(remote);
    const replace = remote.replace.bind(remote);
    const interrupt = async () => { if (typing === index && random(5) === 0) await type(index); };
    remote.read = async rel => { await interrupt(); return read(rel); };
    remote.replace = async (...args) => { await interrupt(); const done = await replace(...args); await interrupt(); return done; };
    const sync = new SyncService({ ...context, why: 'sync' }, { deviceName: 'computer-' + index, target: target(), remote: () => remote });
    expect((await sync.connectStorage(target())).ok).toBe(true);
    syncs.push(sync);
    await saveSettings({ folder: context.root });
    desks.push(createDesk({ who: 'user' }));
  }

  async function syncComputer(index: number, force = random(4) === 0): Promise<void> {
    use(index);
    const result = await syncs[index]!.syncNow(force);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (result.ok && result.value.removals) {
      expect((await syncs[index]!.approveRemovals(result.value.removals.runId)).ok).toBe(true);
    }
  }
  const chosen: Record<ConflictChoice, number> = { original: 0, copy: 0, both: 0 };
  async function resolve(index: number): Promise<boolean> {
    use(index);
    const found = await syncs[index]!.listConflicts();
    const one = found[random(found.length || 1)];
    if (!one) return false;
    const choice = (['original', 'copy', 'both'] as const)[random(3)]!;
    const result = await syncs[index]!.resolveConflict(one.id, choice, one.version, one.copyVersion);
    expect(result.ok, one.id + ' ' + choice + ' ' + JSON.stringify(result)).toBe(true);
    chosen[choice]++;
    return true;
  }
  async function remove(index: number): Promise<void> {
    use(index);
    const context = contexts[index]!;
    const notes = (await listFolder(context.root)).filter(rel => /^(Papers|Meetings)\/(?!.*\(conflict ).*\.md$/.test(rel));
    const rel = notes[random(notes.length || 1)];
    if (!rel) return;
    // Now and then a rename in place of a removal.
    const to = rel.slice(0, rel.indexOf('/') + 1) + 'r' + random(2) + '.md';
    if (random(3) === 0 && !await readBytes(context.root, to)) await put(context, to, (await readBytes(context.root, rel))!.bytes.toString());
    await del(context, rel);
  }

  const words = new Map<string, string[]>();
  const tokens = (bytes: Buffer) => bytes.toString().match(/typed-\d+-\d!/g) ?? [];
  async function findable(round: number): Promise<void> {
    const found = new Set<string>();
    const add = (list: string[]) => { for (const token of list) found.add(token); };
    for (const root of [...contexts.map(c => c.root), ...(alternative ? [] : [remoteRoot])]) {
      for (const entry of await fs.readdir(root, { recursive: true })) {
        if (entry.startsWith('.notebook-trash')) continue;
        expect(path.basename(entry), 'round ' + round).not.toMatch(/^\.notebook-tmp-|\.tmp$/);
      }
      for (const rel of await listFolder(root)) add(tokens((await readBytes(root, rel))!.bytes));
    }
    if (alternative) for (const bytes of alternative.bytes()) add(tokens(bytes));
    const trash = path.join(remoteRoot, '.notebook-trash');
    for (const name of await fs.readdir(trash).catch(() => [])) {
      if (/^[a-f0-9]{64}$/.test(name)) add(words.get(name) ?? words.set(name, tokens(await fs.readFile(path.join(trash, name)))).get(name)!);
    }
    // Exactly what "Older versions" lists on either computer.
    for (const [index, context] of contexts.entries()) {
      use(index);
      const listed = new Set((await desks[index]!.listHistory(null)).map(v => v.id));
      for (const entry of await historyEntries(context)) {
        if (!listed.has(entry.id)) continue;
        add(words.get(entry.version) ?? words.set(entry.version, tokens((await readHistory(context, entry.version))!)).get(entry.version)!);
      }
    }
    expect([...typed].filter(token => !found.has(token)), 'lost in round ' + round).toEqual([]);
  }

  /** Both computers agree and nothing is waiting to be decided. */
  async function settle(): Promise<void> {
    typing = null;
    for (const index of [0, 1, 0]) await syncComputer(index, true);
    while (await resolve(0)) { /* until none are left */ }
    for (const index of [0, 1, 0]) await syncComputer(index, true);
    if (alternative) {
      const remote = alternative.remote();
      const names = await remote.list();
      for (const context of contexts) {
        expect(await listFolder(context.root)).toEqual(names);
        for (const rel of names) expect((await readBytes(context.root, rel))?.version).toBe((await remote.read(rel))?.version);
      }
    } else {
      await equalFolders(ctx.root, remoteRoot);
      await equalFolders(other.root, remoteRoot);
    }
  }

  for (let round = 0; round < ROUNDS; round++) {
    // The last rounds of every fifty: one computer types, so nothing may conflict.
    const alone = round % 50 >= 40 ? Math.floor(round / 50) % 2 : null;
    if (round % 50 === 40) await settle();
    for (const index of alone === null ? [0, 1] : [alone]) {
      use(index);
      const choice = random(10);
      if (choice < 7) await type(index);
      else if (choice < 9) await remove(index);
    }
    const first = alone ?? random(2);
    typing = first;
    await syncComputer(first);
    if (random(3) !== 0) {
      typing = alone === null ? 1 - first : null;
      await syncComputer(1 - first);
    }
    typing = null;
    if (alone === null) {
      if (random(3) === 0) await resolve(random(2));
    } else {
      for (const [index, sync] of syncs.entries()) {
        use(index);
        expect(await sync.listConflicts(), 'conflict from one computer alone, round ' + round).toEqual([]);
      }
    }
    await findable(round);
  }
  await settle();
  await findable(ROUNDS);
  expect(Math.min(chosen.original, chosen.copy, chosen.both)).toBeGreaterThan(0);
}, process.platform === 'win32' ? 240_000 : 120_000);
