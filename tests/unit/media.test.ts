import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mediaShell } from '../../src/main/media';
import { createDesk } from '../../src/node/desk';

vi.mock('electron', () => ({ protocol: { handle: vi.fn() }, shell: {} }));

let dir: string;
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'desk-media-')));
  vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('a file that is being added when the desk moves leaves nothing behind', async () => {
  const desk = createDesk({ who: 'user' });
  expect((await desk.createDesk(path.join(dir, 'a'))).ok).toBe(true);
  const shell = mediaShell(desk);
  const start = await shell.startMedia('clip.mp4', 6, 'video/mp4');
  if (!start.ok) throw new Error(start.problem.message);
  expect((await shell.writeMedia(start.value, new Uint8Array([1, 2, 3]))).ok).toBe(true);
  // Windows does not move a folder with an open file; the desk then stays where it is.
  const moved = await desk.moveDesk(path.join(dir, 'b'));
  await shell.writeMedia(start.value, new Uint8Array([4, 5, 6]));
  const finished = await shell.finishMedia(start.value, false);
  if (moved.ok) expect(finished).toMatchObject({ ok: false, problem: { code: 'changed' } });
  const { folder } = await desk.getSettings();
  expect((await fs.readdir(path.join(folder!, 'Media'))).filter(name => name.startsWith('.'))).toEqual([]);
});
