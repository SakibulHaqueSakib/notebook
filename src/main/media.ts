import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rm, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { protocol, shell } from 'electron';
import { publishStagedFile, readVersion, safePath, withLock } from '../node/files';
import { mediaDestination, mediaFile, unusedMedia, UPLOAD } from '../node/media';
import { openWorkspace } from '../node/workspace';
import { isMediaPath, mediaLimit, mediaMime } from '../shared/media';
import type { Desk, Problem, Result, Shell } from '../shared/types';

const scheme = 'notebook-media';
const origin = scheme + '://files/';
export function registerMediaScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, stream: true } }]);
}

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (message: string, code: Problem['code'] = 'storage'): Result<never> => ({ ok: false, problem: { code, message } });
const errorWords = (error: unknown) => error instanceof Error ? error.message : 'Could not add the file.';
const readHandle = (file: string) => open(file, constants.O_RDONLY |
  (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));

export function mediaShell(desk: Desk): Pick<Shell, 'startMedia' | 'writeMedia' | 'finishMedia' | 'mediaUrl' | 'openMedia' | 'unusedMedia' | 'trashMedia'> {
  async function context() {
    const { folder } = await desk.getSettings();
    return folder ? openWorkspace(folder) : null;
  }
  async function locate(path: string) {
    const ctx = await context();
    return ctx ? mediaFile(ctx.root, path) : null;
  }
  protocol.handle(scheme, async request => {
    let handle: FileHandle | undefined;
    try {
      if (!['GET', 'HEAD'].includes(request.method) || !request.url.startsWith(origin)) return new Response(null, { status: 404 });
      const path = 'Media/' + decodeURIComponent(new URL(request.url).pathname.slice(1));
      const mime = isMediaPath(path) && mediaMime(path);
      const info = mime && await locate(path);
      if (!info) return new Response(null, { status: 404 });
      handle = await readHandle(info.file);
      const stat = await handle.stat();
      if (!stat.isFile()) return new Response(null, { status: 404 });
      const { size } = stat;
      const headers = new Headers({ 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      let start = 0;
      let end = size - 1;
      const range = request.headers.get('range');
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (match) {
          start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
          end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
        }
        if (!match || start > end || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
        headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
      }
      headers.set('Content-Length', String(end - start + 1));
      const status = range ? 206 : 200;
      if (request.method === 'HEAD' || !size) return new Response(null, { status, headers });
      const stream = handle.createReadStream({ start, end });
      handle = undefined; // The response stream now owns the handle.
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers });
    } catch { return new Response(null, { status: 404 }); }
    finally { await handle?.close(); }
  });

  type Upload = { ctx: NonNullable<Awaited<ReturnType<typeof context>>>; name: string; size: number; file: string; staging: string; hash: ReturnType<typeof createHash>; handle: FileHandle; written: number; busy: boolean };
  const uploads = new Map<string, Upload>();
  const discard = async (upload: Upload) => {
    await upload.handle.close();
    await rm(upload.file, { force: true });
    // The desk may have moved meanwhile, and the unfinished file with it.
    const now = await context();
    if (now?.deskId === upload.ctx.deskId && now.root !== upload.ctx.root) await rm(await safePath(now.root, upload.staging), { force: true });
  };

  return {
    async startMedia(name, size, type) {
      const limit = mediaLimit(name, size, type);
      if (limit) return fail(limit, 'invalid');
      if (uploads.size >= 4) return fail('Wait for the other files to finish.', 'busy');
      const id = randomUUID();
      try {
        const ctx = await context();
        if (!ctx) return fail('Open a desk first.', 'notFound');
        await mkdir(await safePath(ctx.root, 'Media'), { recursive: true });
        const staging = 'Media/' + UPLOAD + id;
        const file = await safePath(ctx.root, staging);
        const handle = await open(file, 'wx', 0o600);
        uploads.set(id, { ctx, name, size, file, staging, hash: createHash('sha256'), handle, written: 0, busy: false });
        return ok(id);
      } catch (error) { return fail(errorWords(error)); }
    },
    async writeMedia(id, chunk) {
      const upload = uploads.get(id);
      if (!upload || upload.busy || chunk.length + upload.written > upload.size) return fail('Could not add the file.', 'invalid');
      upload.busy = true;
      try {
        await upload.handle.writeFile(chunk);
        upload.hash.update(chunk);
        upload.written += chunk.length;
        return ok(null);
      } catch (error) { return fail(errorWords(error)); }
      finally { upload.busy = false; }
    },
    async finishMedia(id, cancel) {
      const upload = uploads.get(id);
      if (!upload || upload.busy) return fail('Could not add the file.', 'invalid');
      uploads.delete(id);
      try {
        if (cancel) return ok(null);
        const ctx = await context();
        if (!ctx || ctx.deskId !== upload.ctx.deskId || ctx.root !== upload.ctx.root) return fail('The desk changed.', 'changed');
        if (upload.written !== upload.size) return fail('The file was not completely read.', 'invalid');
        const hash = upload.hash.digest('hex');
        await upload.handle.sync();
        await upload.handle.close();
        return ok(await withLock(ctx.deskId, async () => {
          const path = await mediaDestination(ctx, upload.name, hash, new Date());
          if (await readVersion(ctx.root, path) !== hash) await publishStagedFile(ctx, path, upload.staging, hash);
          return path;
        }));
      } catch (error) { return fail(errorWords(error)); }
      finally { await discard(upload).catch(() => undefined); }
    },
    async mediaUrl(path) {
      return await locate(path) && mediaMime(path) ? origin + encodeURIComponent(path.slice(6)) : null;
    },
    async openMedia(path, show) {
      const info = await locate(path);
      if (!info) return fail('This file is missing.', 'notFound');
      if (show) {
        shell.showItemInFolder(info.file);
        return ok(null);
      }
      if (!/\.pdf$/i.test(path)) return fail('Use Show in folder for this file.', 'notAllowed');
      try {
        const handle = await readHandle(info.file);
        const magic = Buffer.alloc(5);
        try { await handle.read(magic); } finally { await handle.close(); }
        if (magic.toString() !== '%PDF-') return fail('This file is not a PDF.', 'notAllowed');
        const problem = await shell.openPath(info.file);
        return problem ? fail('Could not open the PDF.') : ok(null);
      } catch { return fail('Could not open the PDF.'); }
    },
    async unusedMedia() {
      try {
        const ctx = await context();
        const unused = ctx ? await unusedMedia(ctx.root) : [];
        return ok({ count: unused.length, bytes: unused.reduce((sum, entry) => sum + entry.size, 0) });
      } catch { return fail('Could not check for unused files.'); }
    },
    async trashMedia(pending) {
      try {
        const ctx = await context();
        if (!ctx) return ok(0);
        return await withLock(ctx.deskId, async () => {
          const unused = await unusedMedia(ctx.root, pending);
          let moved = 0;
          for (const entry of unused) {
            const info = await mediaFile(ctx.root, entry.path);
            if (!info) continue;
            await shell.trashItem(info.file);
            moved++;
          }
          return ok(moved);
        });
      } catch { return fail('Could not move all unused files to the bin.'); }
    },
  };
}
