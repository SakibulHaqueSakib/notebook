/** Two computers with one desk, through the desk service as in the app. */
import { afterEach, beforeEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createDesk } from '../../src/node/desk';
import type { FileContext } from '../../src/node/files';
import { listFolder } from '../../src/node/remotes/folder';
import { saveSettings } from '../../src/node/settings';
import { SyncService } from '../../src/node/sync';
import { newWorkspace, openWorkspace } from '../../src/node/workspace';
import type { Desk, Result, SyncState } from '../../src/shared/types';

export let dir: string;
export const store = () => ({ kind: 'folder' as const, path: path.join(dir, 'store') });
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'desk-renames-'));
  await fs.mkdir(store().path);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

export interface Computer { ctx: FileContext; use: () => Desk; sync: () => Promise<void>;
  /** One run in which `act` happens after both sides were read and before the first change. */
  syncWhile: (act: () => void) => Promise<SyncState>;
}
export function must<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
}
function computer(name: string, ctx: FileContext, desk: Desk): Computer {
  const use = () => { vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state-' + name)); return desk; };
  return { ctx, use, sync: async () => { must(await use().syncNow()); }, syncWhile: async act => {
    use();
    let acted = false;
    return must(await new SyncService(ctx, { deviceName: name, manual: true, target: store(), onProgress: (_done, _total, phase) => {
      if (phase === 'apply' && !acted) { acted = true; act(); }
    } }).syncNow());
  } };
}
/** Two computers with one desk that `fill` made; both synced. */
export async function pair(fill: (desk: Desk, ctx: FileContext) => Promise<void>): Promise<[Computer, Computer]> {
  vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state-a'));
  const ctx = await newWorkspace(path.join(dir, 'a'));
  // By hand, so that a run only comes when the test asks for one.
  await saveSettings({ folder: ctx.root, deviceName: 'a', syncMode: 'manual' });
  const desk = createDesk({ who: 'user' });
  await fill(desk, ctx);
  must(await desk.connectStorage(store()));
  vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state-b'));
  await saveSettings({ deviceName: 'b', syncMode: 'manual' });
  const other = createDesk({ who: 'user' });
  must(await other.openSyncedDesk(store(), path.join(dir, 'b')));
  return [computer('a', ctx, desk), computer('b', await openWorkspace(path.join(dir, 'b')), other)];
}
export const write = (c: { ctx: FileContext }, rel: string, text: string) => fs.writeFile(path.join(c.ctx.root, rel), text);
export const read = (c: Computer, rel: string) => fs.readFile(path.join(c.ctx.root, rel), 'utf8');
export const files = async (c: Computer, folder: string) => (await listFolder(c.ctx.root)).filter(rel => rel.startsWith(folder + '/'));
export const thought = (id: string, body: string, extra = '') => `---\nid: ${id}\ndate: 2030-01-01\n${extra}---\n${body}\n`;
export const paper = (body: string, extra = '') => `---\nid: p1\ntitle: Invented paper\n${extra}---\n## My notes\n${body}\n`;
export const highlights = JSON.stringify({ paperId: 'p1', importedAt: '2030-01-01T00:00:00Z', tags: [], annotations: [] });
export const summary = '---\nid: s1\npaper: p1\nof: notes\nat: "2030-01-01"\nsource: test\n---\nInvented summary';

export async function withPaper(_desk: Desk, ctx: FileContext) {
  await write({ ctx }, 'Papers/old.md', paper('first'));
  await write({ ctx }, 'Highlights/old.json', highlights);
  await write({ ctx }, 'Summaries/old (notes).md', summary);
}
