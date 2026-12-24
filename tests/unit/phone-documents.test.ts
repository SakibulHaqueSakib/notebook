import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { documentDone, documentFile, documentProgress } from '../../src/android/documents';

afterEach(() => vi.unstubAllGlobals());

test('the provider streams a file and reports progress without passing bytes through the page', async () => {
  const transfers: string[] = [];
  vi.stubGlobal('phone', {
    document(id: number, op: string, uri: string, path: string) {
      transfers.push([op, uri, path].join(' '));
      if (op === 'fetch') documentProgress(id, 80 * 1048576);
      documentDone(id, op === 'stamp' ? '83886080:123' : '', '');
    },
  });
  const progress = vi.fn();
  const pictures = documentFile('pictures', () => 'content://test/2', progress);
  expect(await pictures.stamp()).toEqual('83886080:123');
  await pictures.fetch('/input');
  expect(progress).toHaveBeenCalledWith(80 * 1048576);
  await expect(pictures.store('/desk')).rejects.toThrow(/computer/);
  await documentFile('phone', () => 'content://test/3', progress).store('/output');
  expect(transfers).toEqual(['stamp content://test/2 /', 'fetch content://test/2 /input', 'store content://test/3 /output']);
});

test('a lost grant names the missing file, including after a restart', async () => {
  vi.stubGlobal('phone', {
    document(id: number) { documentDone(id, '', 'Access lost'); },
  });
  const notes = documentFile('notes', () => 'content://test/1', undefined);
  expect(await notes.stamp()).toBeNull();
  await expect(notes.fetch('/input')).rejects.toThrow(/1 .*zip/);
  await expect(documentFile('phone', () => undefined, undefined).store('/output')).rejects.toThrow(/3 .*zip/);
});

test('recognition uses the content, keeps completed choices, and releases foreign files', async () => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { phoneSync } = await import('../../src/android/phoneSync');
  const root = await mkdtemp(join(tmpdir(), 'chosen-files-'));
  vi.stubEnv('NOTEBOOK_STATE', root);
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) } as unknown as Storage;
  const dropped: string[] = [];
  const files = ['odd', 'other', 'unknown', 'third'];
  const selected = ['notes', 'phone'] as const;
  const identify = vi.fn(async (path: string) => {
    const { readFile } = await import('node:fs/promises');
    const body = await readFile(path, 'utf8');
    if (body === 'unknown') return null;
    return { deskId: body === 'other' ? 'wrong' : 'demo', part: body === 'third' ? selected[1] : selected[0] };
  });
  vi.stubGlobal('phone', {
    chooseDocuments(id: number) { documentDone(id, JSON.stringify(files), ''); },
    document(id: number, op: string, uri: string, path: string) {
      if (op === 'release') dropped.push(uri);
      if (op === 'fetch') void writeFile(path, uri).then(() => documentDone(id, '', ''));
      else documentDone(id, op === 'stamp' ? '10:22' : '', '');
    },
  });
  try {
    const update = vi.fn();
    const chosen = await phoneSync(storage, identify).picker.choose(update);
    expect(chosen.problem).toMatch(/another desk/);
    expect(chosen.sizes).toEqual({ notes: 10, phone: 10 });
    expect(update).toHaveBeenCalledWith({ sizes: { notes: 10 } });
    expect(dropped).toEqual(['other', 'unknown']);
    expect(await phoneSync(storage, identify).picker.selected()).toEqual({ sizes: chosen.sizes });
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
