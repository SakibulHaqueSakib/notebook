import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkLinked, readLinked, rememberFound } from './linkedFiles';

let temp: string;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'links-test-'));
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  vi.stubEnv('HOME', temp);
  vi.stubEnv('USERPROFILE', temp);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(temp, { recursive: true, force: true }); });

const make = async (name: string, text = 'x') => {
  const file = join(temp, name);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, text);
  return file;
};

it('opens documents, shows code in the app, and only points at the rest', async () => {
  for (const [name, open] of [['a.pdf', 'document'], ['a.py', 'text'], ['run.bat', 'text'], ['Makefile', 'text'],
    ['a.exe', null], ['a.desktop', null], ['a.lnk', null], ['a.docm', null], ['a.unknown', null], ['pdf', null]] as const) {
    await make(name);
    expect((await checkLinked('~/' + name)).open, name).toBe(open);
  }
  expect((await checkLinked('~/')).open).toBeNull();
});

it.runIf(process.platform !== 'win32')('judges a symlink by what it leads to', async () => {
  await symlink(await make('evil.desktop'), join(temp, 'paper.pdf'));
  expect((await checkLinked('~/paper.pdf')).open).toBeNull();
});

it('reads only small text files', async () => {
  await make('a.py', 'print(1)\n');
  await make('b.txt', 'a\0b');
  await make('c.pdf');
  expect(await readLinked('~/a.py')).toBe('print(1)\n');
  await expect(readLinked('~/b.txt')).rejects.toThrow('not text');
  await expect(readLinked('~/c.pdf')).rejects.toThrow('cannot be shown');
  await expect(readLinked('~/gone.py')).rejects.toThrow('not on this computer');
});

it('remembers where a file was found, and offers its folder for the next one', async () => {
  const a = await make('new/a.py');
  await make('new/b.py');
  expect(await checkLinked('~/old/a.py')).toEqual({ path: null, open: null, offer: null });
  await rememberFound('~/old/a.py', a);
  expect((await checkLinked('~/old/a.py')).path).toBe(a);
  expect(await checkLinked('~/old/b.py')).toEqual({ path: null, open: null, offer: join(temp, 'new', 'b.py') });
  expect((await checkLinked('~/old/c.py')).offer).toBeNull();
  expect((await checkLinked('~/other/b.py')).offer).toBeNull();
});
