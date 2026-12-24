/** The stand-in for Microsoft is good enough for the real sync, on a computer: the phone's tests build on it. */
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { OneDriveRemote } from '../../src/node/remotes/onedrive';
import { SyncService } from '../../src/node/sync';
import { fakeGraph, type FakeGraph } from './graph';

let temp: string;
let graph: FakeGraph;
beforeEach(async () => { temp = await mkdtemp(join(tmpdir(), 'phone-graph-')); vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state')); });
afterEach(async () => { vi.unstubAllEnvs(); await graph.close(); await rm(temp, { recursive: true, force: true }); });

test.each(['work', 'personal'] as const)('a desk syncs both ways with a %s account', async (kind) => {
  graph = await fakeGraph(kind);
  const root = join(temp, 'desk');
  const large = Buffer.alloc(6 * 1024 * 1024, 'x');
  const target = { kind: 'onedrive' as const, path: 'Study/My desk' };
  graph.put('Study/My desk/desk.json', JSON.stringify({ version: 1, id: 'invented-desk' }));
  graph.put('Other/not ours.md', 'no');
  for (let n = 0; n < 60; n++) graph.put(`Study/My desk/Thoughts/Thought ${n}.md`, `words ${n}`);
  await mkdir(join(root, 'Media'), { recursive: true });
  await writeFile(join(root, 'desk.json'), JSON.stringify({ version: 1, id: 'invented-desk' }));
  await writeFile(join(root, 'Media', 'clip é.mp4'), large);
  const sync = new SyncService({ root, deskId: 'invented-desk' }, { deviceName: 'test', target,
    oneDrive: () => new OneDriveRemote(target.path, 'account', async () => 'fake', `http://127.0.0.1:${graph.port}/v1.0`, join(temp, 'cache')) });
  const run = async () => { const done = await sync.syncNow(false); expect(done, JSON.stringify(done)).toMatchObject({ ok: true }); };
  const joined = await sync.connectStorage(target);
  expect(joined, JSON.stringify([joined, graph.log.slice(-6)])).toMatchObject({ ok: true });
  await run();
  expect(await readFile(join(root, 'Thoughts', 'Thought 59.md'), 'utf8')).toBe('words 59');
  expect(graph.read('Study/My desk/Media/clip é.mp4')?.equals(large)).toBe(true);

  await writeFile(join(root, 'Thoughts', 'Thought 1.md'), 'changed here');
  await rm(join(root, 'Thoughts', 'Thought 2.md'));
  graph.put('Study/My desk/Thoughts/Thought 3.md', 'changed there');
  graph.remove('Study/My desk/Thoughts/Thought 4.md');
  await run();
  expect(graph.files('Study/My desk')).toMatchObject({ 'Thoughts/Thought 1.md': 'changed here' });
  expect(graph.read('Study/My desk/Thoughts/Thought 2.md')).toBeNull();
  expect(await readFile(join(root, 'Thoughts', 'Thought 3.md'), 'utf8')).toBe('changed there');
  await expect(readFile(join(root, 'Thoughts', 'Thought 4.md'))).rejects.toThrow();
});
