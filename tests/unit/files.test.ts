import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import mutableFs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { ignoredPath } from '../../src/core/syncPlan';
import { emptyFolder, hashBytes, readBytes, historyEntries, pruneHistory, readHistory, removeFile, replaceFile, safePath, withLock } from '../../src/node/files';

let dir: string;
let ctx: { root: string; deskId: string };
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'desk-files-'));
  ctx = { root: path.join(dir, 'desk'), deskId: 'test' };
  await fs.mkdir(ctx.root);
  vi.stubEnv('NOTEBOOK_STATE', path.join(dir, 'state'));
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
  await fs.symlink(dir, path.join(ctx.root, 'link'), 'junction');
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

// Only Windows stops a rename because someone has the file open.
test.runIf(process.platform === 'win32')('a file another program holds is saved once it lets go, or refused in plain words', async () => {
  const file = path.join(ctx.root, 'a.md');
  await fs.writeFile(file, 'before');
  const hold = async () => {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command',
      `$f = [IO.File]::Open('${file}', 'Open', 'Read', 'Read'); 'held'; Start-Sleep -Seconds 60; $f.Close()`], { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(child.stdout, 'data');
    return child;
  };
  let child = await hold();
  // Its end lets go of the file for certain; on ARM a PowerShell that should do so by itself did not.
  setTimeout(() => child.kill(), 700);
  const save = async () => (await replaceFile(ctx, 'a.md', Buffer.from('after'), hashBytes(Buffer.from('before')))).ok;
  // GitHub's computers can take seconds to end a program: there it may be the next save that gets through.
  if (process.env['CI']) await expect.poll(save, { timeout: 30_000 }).toBe(true);
  else expect(await save()).toBe(true);
  child = await hold();
  try {
    expect(await replaceFile(ctx, 'a.md', Buffer.from('later'), hashBytes(Buffer.from('after'))))
      .toMatchObject({ ok: false, problem: { message: 'Another program has this file open. Close it there and try again.' } });
    expect(await fs.readdir(ctx.root)).toEqual(['a.md']);
    expect(await fs.readFile(file, 'utf8')).toBe('after');
  } finally {
    const gone = once(child, 'exit');
    child.kill();
    await gone;
  }
}, 60_000);

test('separate processes take the lock one at a time', async () => {
  const moduleUrl = new URL('../../src/node/files.ts', import.meta.url).href;
  const counter = path.join(dir, 'counter');
  await fs.writeFile(counter, '0');
  const script = `import { withLock } from ${JSON.stringify(moduleUrl)};
    import { readFile, writeFile } from 'node:fs/promises';
    for (let i = 0; i < 25; i++) await withLock('test', async () => {
      const n = Number(await readFile(${JSON.stringify(counter)}, 'utf8'));
      await writeFile(${JSON.stringify(counter)}, String(n + 1));
    });`;
  const exits = Array.from({ length: 4 }, () => once(spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, NOTEBOOK_STATE: path.join(dir, 'state') }, stdio: ['ignore', 'ignore', 'inherit'],
  }), 'exit'));
  expect((await Promise.all(exits)).map(([code]) => code as number)).toEqual([0, 0, 0, 0]);
  expect(await fs.readFile(counter, 'utf8')).toBe('100');
}, 60_000);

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
    env: { ...process.env, NOTEBOOK_STATE: path.join(dir, 'state') },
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

test('a process started in another time zone and language keeps its lock', async () => {
  const moduleUrl = new URL('../../src/node/files.ts', import.meta.url).href;
  const signal = path.join(dir, 'child-locked');
  const script = `import { withLock } from ${JSON.stringify(moduleUrl)};
    import { writeFile } from 'node:fs/promises';
    await withLock('test', async () => {
      await writeFile(${JSON.stringify(signal)}, 'locked');
      await new Promise(resolve => setInterval(resolve, 60_000));
    });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, NOTEBOOK_STATE: path.join(dir, 'state'), TZ: 'Pacific/Kiritimati', LC_ALL: 'de_DE.UTF-8' },
    stdio: 'ignore',
  });
  const exited = once(child, 'exit');
  try {
    await expect.poll(() => fs.stat(signal).then(() => true, () => false), { timeout: 5000 }).toBe(true);
    let entered = false;
    const waiting = withLock(ctx.deskId, async () => { entered = true; });
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(entered).toBe(false);
    child.kill('SIGKILL');
    await waiting;
    expect(entered).toBe(true);
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
});

test('what the Mac Finder leaves behind is not synced and does not fill a folder', async () => {
  await fs.writeFile(path.join(ctx.root, '.DS_Store'), 'view settings');
  expect(ignoredPath('Work/.DS_Store')).toBe(true);
  expect(await emptyFolder(ctx.root)).toBe(true);
  expect(await fs.readdir(ctx.root)).toEqual([]);
  await fs.writeFile(path.join(ctx.root, 'a.md'), 'words');
  expect(await emptyFolder(ctx.root)).toBe(false);
});

test('remove checks the actual displaced bytes and restores an outside edit', async () => {
  const file = path.join(ctx.root, 'a.md');
  await fs.writeFile(file, 'before');
  const rename = fs.rename;
  const spy = vi.spyOn(mutableFs, 'rename').mockImplementation(async (from, to) => {
    if (from === file) await fs.writeFile(file, 'outside edit');
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    expect(await removeFile(ctx, 'a.md', hashBytes(Buffer.from('before')))).toMatchObject({ ok: false, problem: { code: 'changed' } });
    expect(await fs.readFile(file, 'utf8')).toBe('outside edit');
    expect(await readHistory(ctx, hashBytes(Buffer.from('outside edit')))).toEqual(Buffer.from('outside edit'));
  } finally { spy.mockRestore(); syncBuiltinESMExports(); }
});

test('replace refuses an identical file with a different identity', async () => {
  const file = path.join(ctx.root, 'a.md');
  await fs.writeFile(file, 'before');
  const lstat = fs.lstat;
  let count = 0;
  const spy = vi.spyOn(mutableFs, 'lstat').mockImplementation(async (...args: Parameters<typeof fs.lstat>) => {
    if (args[0] === file && ++count === 4) {
      await fs.rename(file, file + '.old');
      await fs.writeFile(file, 'before');
    }
    return lstat(...args);
  });
  syncBuiltinESMExports();
  try {
    expect(await replaceFile(ctx, 'a.md', Buffer.from('new'), hashBytes(Buffer.from('before')))).toMatchObject({ ok: false, problem: { code: 'changed' } });
    expect(await fs.readFile(file, 'utf8')).toBe('before');
  } finally { spy.mockRestore(); syncBuiltinESMExports(); }
});

test('create verifies an ambiguous link and drops only the first part of a failed one', async () => {
  const link = fs.link;
  const spy = vi.spyOn(mutableFs, 'link').mockImplementation(async (from, to) => {
    await link(from, to);
    throw Object.assign(new Error('ambiguous'), { code: 'EIO' });
  });
  syncBuiltinESMExports();
  const partial = (text: string) => spy.mockImplementation(async (_from, to) => {
    await fs.writeFile(to, text);
    throw Object.assign(new Error('partial'), { code: 'EIO' });
  });
  try {
    expect((await replaceFile(ctx, 'a.md', Buffer.from('good'), null)).ok).toBe(true);
    partial('compl');
    expect((await replaceFile(ctx, 'b.md', Buffer.from('complete'), null)).ok).toBe(false);
    expect(await readBytes(ctx.root, 'b.md')).toBeNull();
    // Anything else under that name is somebody's: it stays where it can be seen.
    partial('somebody else');
    expect((await replaceFile(ctx, 'c.md', Buffer.from('complete'), null)).ok).toBe(false);
    expect(await fs.readFile(path.join(ctx.root, 'c.md'), 'utf8')).toBe('somebody else');
    expect((await fs.readdir(ctx.root)).sort()).toEqual(['a.md', 'c.md']);
  } finally { spy.mockRestore(); syncBuiltinESMExports(); }
});

test('Electron launcher overrides a sentinel state directory', async () => {
  const sentinel = path.join(dir, 'sentinel');
  vi.stubEnv('NOTEBOOK_STATE', sentinel);
  const { _electron } = await import('@playwright/test');
  const launch = vi.spyOn(_electron, 'launch').mockImplementation(async options => {
    expect(options?.env?.['NOTEBOOK_STATE']).not.toBe(sentinel);
    expect(options?.env?.['NOTEBOOK_STATE']).toBe(path.join(options?.env?.['HOME'] ?? '', 'deskState'));
    throw new Error('launch verified');
  });
  try {
    const { launch: launchApp } = await import('../e2e/launch');
    await expect(launchApp()).rejects.toThrow('launch verified');
    expect(launch).toHaveBeenCalledOnce();
  } finally { launch.mockRestore(); }
});

test('replace verifies a rename that reports a failure after publishing', async () => {
  const file = path.join(ctx.root, 'a.md');
  await fs.writeFile(file, 'before');
  const rename = fs.rename;
  const spy = vi.spyOn(mutableFs, 'rename').mockImplementation(async (from, to) => {
    await rename(from, to);
    if (to === file) throw Object.assign(new Error('ambiguous rename'), { code: 'EIO' });
  });
  syncBuiltinESMExports();
  try {
    expect((await replaceFile(ctx, 'a.md', Buffer.from('new'), hashBytes(Buffer.from('before')))).ok).toBe(true);
    expect(await fs.readFile(file, 'utf8')).toBe('new');
  } finally { spy.mockRestore(); syncBuiltinESMExports(); }
});

test('history forgets after 90 days or over the size limit, but keeps a removed file', async () => {
  const write = async (name: string, text: string, expected: string | null) => {
    const bytes = Buffer.from(text);
    expect((await replaceFile(ctx, name, bytes, expected)).ok).toBe(true);
    return hashBytes(bytes);
  };
  await withLock(ctx.deskId, async () => {
    const gone = await write('gone.md', 'removed words', null);
    expect((await removeFile(ctx, 'gone.md', gone)).ok).toBe(true);
    let version = await write('a.md', 'one', null);
    version = await write('a.md', 'two', version);
    await write('a.md', 'three', version);
    expect((await historyEntries(ctx)).map(e => [e.path, e.why])).toEqual([['gone.md', 'removed'], ['a.md', 'changed'], ['a.md', 'changed']]);

    // Too big: oldest first, but the removed file stays.
    await pruneHistory(ctx, 'removed words'.length + 3);
    expect((await historyEntries(ctx)).map(e => e.version)).toEqual([gone, hashBytes(Buffer.from('two'))]);
    expect(await readHistory(ctx, hashBytes(Buffer.from('one')))).toBeNull();

    await pruneHistory(ctx, 1e9, Date.now() + 91 * 86_400_000);
    expect(await historyEntries(ctx)).toEqual([]);
    expect(await readHistory(ctx, gone)).toBeNull();
  });
});

/** An outside program writes the same name in the instant after `method` put ours there. */
async function outsideRightAfter<T>(method: 'rename' | 'link', file: string, run: () => Promise<T>): Promise<T> {
  const real = fs[method];
  let done = false;
  const spy = vi.spyOn(mutableFs, method).mockImplementation(async (from, to) => {
    await real(from, to);
    if (to === file && !done) { done = true; await fs.writeFile(file, 'outside latest words'); }
  });
  syncBuiltinESMExports();
  try { return await run(); }
  finally { spy.mockRestore(); syncBuiltinESMExports(); }
}

test.each(['rename', 'link'] as const)('a write that lands right after our %s stays on the desk, and both are kept', async method => {
  const file = path.join(ctx.root, 'a.md');
  if (method === 'rename') await fs.writeFile(file, 'initial words');
  const expected = method === 'rename' ? hashBytes(Buffer.from('initial words')) : null;
  const result = await outsideRightAfter(method, file, () => replaceFile(ctx, 'a.md', Buffer.from('app edit'), expected));
  expect(result).toMatchObject({ ok: false, problem: { code: 'changed' } });
  expect(await fs.readdir(ctx.root)).toEqual(['a.md']);
  expect(await fs.readFile(file, 'utf8')).toBe('outside latest words');
  const listed = await Promise.all((await historyEntries(ctx)).map(async e => String(await readHistory(ctx, e.version))));
  expect(listed).toEqual(expect.arrayContaining(['app edit', 'outside latest words']));
});

test('a removed note is not pruned for size when a later one reuses its name', async () => {
  const write = async (text: string, expected: string | null) => {
    expect((await replaceFile(ctx, 'Weekly.md', Buffer.from(text), expected)).ok).toBe(true);
    return hashBytes(Buffer.from(text));
  };
  const gone = await write('last week', null);
  expect((await removeFile(ctx, 'Weekly.md', gone)).ok).toBe(true);
  await write('next week, edited once', await write('next week', null));
  await pruneHistory(ctx, 1);
  expect(await readHistory(ctx, gone)).toEqual(Buffer.from('last week'));
});
