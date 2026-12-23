import { vi, test, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FolderRemote } from '../../src/node/remotes/folder';

const counts = vi.hoisted(() => new Map<string, number>());
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const count = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  const operations = ['mkdir', 'lstat', 'stat', 'rename', 'rm', 'readdir'] as const;
  const wrapped = Object.fromEntries(operations.map(name => [name, (...args: unknown[]) => {
    count(name); return Reflect.apply(actual[name], actual, args) as Promise<unknown>;
  }]));
  return {
    ...actual, ...wrapped,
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
