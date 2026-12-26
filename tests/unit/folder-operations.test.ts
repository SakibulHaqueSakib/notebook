import { vi, test, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FolderRemote } from '../../src/node/remotes/folder';

const counts = vi.hoisted(() => new Map<string, number>());
/** How often the mount lists a file that it does not have. */
const ghost = vi.hoisted(() => ({ times: 0, name: 'gone.md' }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const count = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  const operations = ['mkdir', 'lstat', 'stat', 'rename', 'rm', 'readdir'] as const;
  const wrapped = Object.fromEntries(operations.map(name => [name, (...args: unknown[]) => {
    count(name); return Reflect.apply(actual[name], actual, args) as Promise<unknown>;
  }]));
  const readdir = wrapped['readdir']!;
  return {
    ...actual, ...wrapped,
    readdir: async (...args: unknown[]) => {
      const names = await readdir(...args);
      return ghost.times && String(args[0]).endsWith('Work') && ghost.times-- ? [...names as string[], ghost.name] : names;
    },
    link: () => { count('link'); return Promise.reject(Object.assign(new Error('Mock mount refuses hard links'), { code: 'EPERM' })); },
    open: async (...args: Parameters<typeof actual.open>) => {
      count('open');
      const handle = await actual.open(...args);
      for (const name of ['readFile', 'writeFile', 'sync', 'close', 'stat'] as const) {
        const original = handle[name].bind(handle);
        Object.defineProperty(handle, name, { value: (...args: unknown[]) => {
          count('handle.' + name); return Reflect.apply(original, undefined, args) as Promise<unknown>;
        } });
      }
      return handle;
    },
  };
});

test('remote calls per new, changed and removed file on a mount without hard links', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'folder-operations-'));
  try {
    await fs.mkdir(join(root, 'Notes'));
    const remote = new FolderRemote(root);
    const rel = 'Notes/note.md';
    const measure = async (label: string, max: number, operation: () => Promise<boolean>) => {
      counts.clear();
      expect(await operation()).toBe(true);
      const result = Object.fromEntries([...counts].sort());
      const total = [...counts.values()].reduce((a,b) => a+b, 0);
      console.log(label, JSON.stringify(result), 'total', total);
      expect(total).toBeLessThanOrEqual(max);
    };
    await measure('new', 27, () => remote.replace(rel, Buffer.from('first words'), null));
    const first = (await remote.read(rel))!;
    await measure('changed', 78, () => remote.replace(rel, Buffer.from('second words'), first));
    const second = (await remote.read(rel))!;
    await measure('removed', 56, () => remote.remove(rel, second));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('an old version that went to the trash and stays in the list of its folder is not looked for', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'folder-ghost-'));
  try {
    await fs.mkdir(join(root, 'Work'));
    await fs.writeFile(join(root, 'Work/note.md'), 'x');
    // For as long as the mount is there (user's OneDrive folder, 26 Dec 2026).
    Object.assign(ghost, { times: Infinity, name: '4'.repeat(64) });
    expect(await new FolderRemote(root, undefined, 60_000).list()).toEqual(['Work/note.md']);
  } finally {
    Object.assign(ghost, { times: 0, name: 'gone.md' });
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a name that the mount lists and does not have: it looks again, then goes on without it, and it is no removal', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'folder-ghost-'));
  try {
    await fs.mkdir(join(root, 'Work'));
    await fs.writeFile(join(root, 'Work/note.md'), 'x');
    const remote = new FolderRemote(root, undefined, 1);
    for (const times of [2, Infinity]) {
      Object.assign(ghost, { times, name: 'data' });
      expect(await remote.list()).toEqual(['Work/note.md']);
    }
    // A note of the desk that is listed and cannot be reached: the sync stops, nothing is removed.
    ghost.name = 'other.md';
    expect(await remote.list()).toEqual(['Work/note.md']);
    expect(await remote.confirmMissing('Work/other.md')).toBe(false);
    ghost.times = 0;
    await remote.list();
    expect(await remote.confirmMissing('Work/other.md')).toBe(true);
    // The folder itself is not there: as before, and at once.
    await expect(new FolderRemote(join(root, 'none'), undefined, 60_000).list()).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    Object.assign(ghost, { times: 0, name: 'gone.md' });
    await fs.rm(root, { recursive: true, force: true });
  }
});
