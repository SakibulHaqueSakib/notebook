import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { hashBytes, readBytes, readHistory, removeFile, replaceFile, safePath, withLock } from '../../src/node/files';

let dir: string;
let ctx: { root: string; deskId: string };
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'desk-files-'));
  ctx = { root: path.join(dir, 'desk'), deskId: 'test' };
  await fs.mkdir(ctx.root);
  vi.stubEnv('THESIS_DESK_STATE', path.join(dir, 'state'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});
test('version checks and history preserve replaced and removed bytes', async () => {
  const a = Buffer.from('first');
  const b = Buffer.from('second');
  await withLock(ctx.deskId, async () => {
    expect(await replaceFile(ctx, 'a.md', a, null)).toEqual({ ok: true, value: hashBytes(a) });
    expect((await replaceFile(ctx, 'a.md', b, null)).ok).toBe(false);
    expect((await replaceFile(ctx, 'a.md', b, hashBytes(a))).ok).toBe(true);
    expect(await readHistory(ctx, hashBytes(a))).toEqual(a);
    expect((await removeFile(ctx, 'a.md', hashBytes(b))).ok).toBe(true);
    expect(await readHistory(ctx, hashBytes(b))).toEqual(b);
    expect(await readBytes(ctx.root, 'a.md')).toBeNull();
  });
});
test('unsafe paths fail', async () => {
  await fs.symlink(dir, path.join(ctx.root, 'link'));
  for (const name of ['../escape', '/absolute', 'link/file', 'CON.md', 'a\\b', 'a.']) {
    await expect(safePath(ctx.root, name)).rejects.toThrow();
  }
});
test('locks serialize independent callers', async () => {
  let count = 0;
  await Promise.all(Array.from({ length: 8 }, () => withLock(ctx.deskId, async () => {
    const previous = count;
    await new Promise(resolve => setTimeout(resolve, 2));
    count = previous + 1;
  })));
  expect(count).toBe(8);
});
test('a stale lock with a reused PID is reclaimed', async () => {
  const lock = path.join(dir, 'state', 'desks', ctx.deskId, 'lock');
  await fs.mkdir(lock, { recursive: true });
  await fs.writeFile(path.join(lock, process.pid + '-old-start-stale-owner'), '');
  await expect(withLock(ctx.deskId, async () => 'acquired')).resolves.toBe('acquired');
});

test('a crashed process releases its lock for the next caller', async () => {
  const moduleUrl = new URL('../../src/node/files.ts', import.meta.url).href;
  const signal = path.join(dir, 'child-locked');
  const script = `import { withLock } from ${JSON.stringify(moduleUrl)};
    import { writeFile } from 'node:fs/promises';
    await withLock('test', async () => {
      await writeFile(${JSON.stringify(signal)}, 'locked');
      await new Promise(resolve => setInterval(resolve, 60_000));
    });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, THESIS_DESK_STATE: path.join(dir, 'state') },
    stdio: 'ignore',
  });
  const exited = once(child, 'exit');
  try {
    let locked = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      locked = await fs.stat(signal).then(() => true, () => false);
      if (locked) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    expect(locked).toBe(true);
    child.kill('SIGKILL');
    await exited;
    expect(await withLock(ctx.deskId, async () => 'recovered')).toBe('recovered');
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
});
