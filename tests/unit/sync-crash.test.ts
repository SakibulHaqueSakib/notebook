import { sharedPdfPath } from '../../src/core/draftPdf';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { deskStateDir, hashBytes, readBytes, readHistory } from '../../src/node/files';
import { bytes, ctx, del, dir, marker, put, remoteRoot, service, setup, target, equalFolders } from './syncDesk';

test('real process kills after each durable sync step converge and retain each version', async () => {
  async function run(stop: number): Promise<number> {
    await fs.rm(ctx.root, { recursive: true, force: true });
    await fs.rm(remoteRoot, { recursive: true, force: true });
    await fs.rm(path.join(dir, 'state'), { recursive: true, force: true });
    await fs.mkdir(ctx.root);
    await fs.mkdir(remoteRoot);
    await fs.writeFile(path.join(ctx.root, 'desk.json'), marker);
    const pdf = (text: string) => sharedPdfPath('draft', new Date('2031-01-01'), 'desk', hashBytes(bytes(text)));
    await put(ctx, pdf('first'), 'first');
    await put(ctx, 'a.md', 'base');
    await put(ctx, 'b.md', 'obsolete');
    await put(ctx, 'c.md', 'original');
    await put(ctx, 'd.md', 'before download');
    await put(ctx, 'e.md', 'before remote removal');
    await put(ctx, 'Highlights/f.json', '{"importedAt":"2026-01-01"}');
    await setup();
    const peer = { ...ctx, root: path.join(dir, 'peer') };
    const peerState = path.join(dir, 'peer-state');
    await fs.rm(peer.root, { recursive: true, force: true });
    await fs.rm(peerState, { recursive: true, force: true });
    await fs.cp(ctx.root, peer.root, { recursive: true });
    await fs.mkdir(path.join(peerState, 'desks'), { recursive: true });
    const peerDeskState = path.join(peerState, 'desks', ctx.deskId);
    await fs.mkdir(peerDeskState);
    await fs.copyFile(path.join(deskStateDir(ctx.deskId), 'base.json'), path.join(peerDeskState, 'base.json'));
    await put(ctx, pdf('second'), 'second');
    await fs.unlink(path.join(ctx.root, pdf('first')));
    await put(ctx, 'a.md', 'local edit');
    await fs.writeFile(path.join(remoteRoot, 'a.md'), 'remote edit');
    await del(ctx, 'b.md');
    await put(ctx, 'c.md', 'local upload');
    await fs.writeFile(path.join(remoteRoot, 'd.md'), 'remote download');
    await fs.unlink(path.join(remoteRoot, 'e.md'));
    await put(ctx, 'Highlights/f.json', '{"importedAt":"2026-03-01"}');
    await fs.writeFile(path.join(remoteRoot, 'Highlights/f.json'), '{"importedAt":"2026-02-01"}');
    const syncUrl = new URL('../../src/node/sync.ts', import.meta.url).href;
    const folderUrl = new URL('../../src/node/remotes/folder.ts', import.meta.url).href;
    const countFile = path.join(dir, 'steps');
    const script = `
      import { registerHooks } from 'node:module';
      import { writeFileSync } from 'node:fs';
      registerHooks({ resolve(specifier, context, next) {
        try { return next(specifier, context); }
        catch (error) {
          if (specifier.startsWith('.') && error.code === 'ERR_MODULE_NOT_FOUND') return next(specifier + '.ts', context);
          throw error;
        }
      } });
      const { SyncService } = await import(${JSON.stringify(syncUrl)});
      const { FolderRemote } = await import(${JSON.stringify(folderUrl)});
      let steps = 0;
      const afterStep = () => {
        writeFileSync(${JSON.stringify(countFile)}, String(++steps));
        if (steps === ${stop}) process.kill(process.pid, 'SIGKILL');
      };
      const sync = new SyncService(${JSON.stringify(ctx)}, {
        deviceName: 'test', target: ${JSON.stringify(target())}, afterStep,
        remote: () => new FolderRemote(${JSON.stringify(remoteRoot)}, afterStep)
      });
      const result = await sync.syncNow();
      if (!result.ok) { console.error(result); process.exitCode = 1; }
    `;
    const child = spawn(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', script], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const [code, signal] = await once(child, 'exit') as [number | null, NodeJS.Signals | null];
    if (stop === Infinity) expect(code, stderr).toBe(0);
    // Windows has no signals: a killed process just ends with 1.
    else expect(process.platform === 'win32' ? code : signal, stderr).toBe(process.platform === 'win32' ? 1 : 'SIGKILL');
    const steps = Number(await fs.readFile(countFile, 'utf8'));
    if (stop !== Infinity) expect(steps, stderr).toBe(stop);
    const state = process.env.NOTEBOOK_STATE;
    process.env.NOTEBOOK_STATE = peerState;
    try {
      const { SyncService } = await import('../../src/node/sync');
      const second = new SyncService(peer, { deviceName: 'peer', target: target() });
      expect(await second.syncNow()).toMatchObject({ ok: true });
      if (!await readBytes(remoteRoot, pdf('first'))) expect(await readBytes(peer.root, pdf('second'))).toBeTruthy();
      for (const rel of ['a.md', 'c.md', 'd.md', 'Highlights/f.json']) {
        expect(await readBytes(peer.root, rel), rel).not.toBeNull();
        expect(await readBytes(remoteRoot, rel), rel).not.toBeNull();
      }
    } finally { process.env.NOTEBOOK_STATE = state; }
    const resumed = service({ target: target() });
    expect((await resumed.syncNow()).ok).toBe(true);
    await equalFolders(ctx.root, remoteRoot);
    expect(await readBytes(remoteRoot, pdf('first'))).toBeNull();
    expect(await readBytes(remoteRoot, pdf('second'))).toBeTruthy();
    expect(await readHistory(ctx, hashBytes(bytes('first')))).toBeNull();
    expect(await readBytes(remoteRoot, '.notebook-trash/' + hashBytes(bytes('first')))).toBeNull();
    const conflicts = await resumed.listConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ text: 'remote edit', copyText: 'local edit' });
    for (const [rel, text] of [['c.md', 'local upload'], ['d.md', 'remote download'], ['Highlights/f.json', '{"importedAt":"2026-03-01"}']]) {
      expect((await readBytes(ctx.root, rel!))?.bytes.toString()).toBe(text);
    }
    for (const rel of ['b.md', 'e.md']) expect(await readBytes(ctx.root, rel)).toBeNull();
    const trash = path.join(remoteRoot, '.notebook-trash');
    for (const name of await fs.readdir(trash)) {
      expect(name).not.toMatch(/^\.notebook-tmp-/);
      if (name.startsWith('replace-')) {
        expect(await readBytes(trash, name + '/data')).toBeNull();
        continue;
      }
      if (name.startsWith('pending-')) {
        expect(await readBytes(trash, name + '/data')).toBeNull();
      } else expect(hashBytes(await fs.readFile(path.join(trash, name)))).toBe(name);
    }
    for (const text of ['obsolete', 'original', '{"importedAt":"2026-02-01"}']) {
      expect(await fs.readFile(path.join(trash, hashBytes(bytes(text))), 'utf8')).toBe(text);
    }
    expect(await readHistory(ctx, hashBytes(bytes('base')))).toEqual(bytes('base'));
    expect(await readHistory(ctx, hashBytes(bytes('obsolete')))).toEqual(bytes('obsolete'));
    expect(await readHistory(ctx, hashBytes(bytes('original')))).toEqual(bytes('original'));
    expect(await readHistory(ctx, hashBytes(bytes('before download')))).toEqual(bytes('before download'));
    expect(await readHistory(ctx, hashBytes(bytes('before remote removal')))).toEqual(bytes('before remote removal'));
    expect(await readHistory(ctx, hashBytes(bytes('{"importedAt":"2026-02-01"}')))).toEqual(bytes('{"importedAt":"2026-02-01"}'));
    return steps;
  }
  const steps = await run(Infinity);
  expect(steps).toBeGreaterThan(10);
  for (let step = 1; step <= steps; step++) await run(step);
}, 300_000);

test('killed between the merged note and the removal of the copy: the conflict is still there, nothing lost', async () => {
  await fs.writeFile(path.join(ctx.root, 'desk.json'), marker);
  await put(ctx, 'Tasks.md', '- [ ] here\n');
  await fs.writeFile(path.join(remoteRoot, 'desk.json'), marker);
  await fs.writeFile(path.join(remoteRoot, 'Tasks.md'), '- [ ] there\n');
  await setup();
  const [found] = await service().listConflicts();
  const merged = '- [ ] there\n- [ ] here\n';
  const script = `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      try { return next(specifier, context); }
      catch (error) {
        if (specifier.startsWith('.') && error.code === 'ERR_MODULE_NOT_FOUND') return next(specifier + '.ts', context);
        throw error;
      }
    } });
    const { SyncService } = await import(${JSON.stringify(new URL('../../src/node/sync.ts', import.meta.url).href)});
    const sync = new SyncService(${JSON.stringify(ctx)}, { deviceName: 'test', afterStep: name => { if (name === 'merged') process.kill(process.pid, 'SIGKILL'); } });
    console.error(await sync.resolveConflict(...${JSON.stringify([found!.id, 'merge', found!.version, found!.copyVersion, merged])}));
  `;
  const child = spawn(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', script], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  const [code, signal] = await once(child, 'exit') as [number | null, NodeJS.Signals | null];
  expect(process.platform === 'win32' ? code : signal, stderr).toBe(process.platform === 'win32' ? 1 : 'SIGKILL');
  const resumed = service();
  const [left] = await resumed.listConflicts();
  expect(left).toMatchObject({ text: merged, copyText: '- [ ] here\n' });
  expect((await readHistory(ctx, hashBytes(bytes('- [ ] there\n'))))?.toString()).toBe('- [ ] there\n');
  expect(await resumed.resolveConflict(left!.id, 'merge', left!.version, left!.copyVersion, merged)).toEqual({ ok: true, value: null });
  expect(await resumed.listConflicts()).toEqual([]);
  expect((await readBytes(ctx.root, 'Tasks.md'))?.bytes.toString()).toBe(merged);
});
