/**
 * What each highlight colour means to the user. Kept in the desk, so it syncs. It sits under
 * `Highlights/` for sync's rule there: never a conflict copy, the later `importedAt` wins and
 * the other goes to history.
 */
import { readBytes, replaceFile, withLock } from './files';
import type { FileContext } from './files';
import { defaultSettings } from './settings';
import type { Legend, Result } from '../shared/types';

export const LEGEND_FILE = 'Highlights/legend.json';

interface Stored { importedAt?: unknown; legend?: unknown; paperId?: unknown }
function parse(bytes: Buffer): Stored | null {
  try {
    const value = JSON.parse(bytes.toString('utf8')) as unknown;
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}
function meanings(stored: Stored | null): Legend {
  const legend = defaultSettings().legend;
  const own = (stored?.legend ?? {}) as Record<string, unknown>;
  for (const color of Object.keys(legend) as (keyof Legend)[]) {
    if (typeof own[color] === 'string') legend[color] = own[color];
  }
  return legend;
}
const same = (a: Legend, b: Legend) => (Object.keys(b) as (keyof Legend)[]).every(color => a[color] === b[color]);

/** Call inside `withLock`. `at` defaults to now, and never before what it replaces. */
export async function writeLegend(ctx: FileContext, legend: Legend, at?: string): Promise<Result> {
  const old = await readBytes(ctx.root, LEGEND_FILE);
  const stored = old && parse(old.bytes);
  if (stored?.paperId !== undefined) return { ok: false, problem: { code: 'exists', message: 'A paper’s highlights are in ' + LEGEND_FILE + '. Rename that paper’s files first.' } };
  if (stored && same(meanings(stored), legend)) return { ok: true, value: null };
  // A computer with a slow clock must still be able to have the last word.
  const importedAt = at ?? new Date(Math.max(Date.now(), Date.parse(String(stored?.importedAt)) + 1 || 0)).toISOString();
  const saved = await replaceFile(ctx, LEGEND_FILE, Buffer.from(JSON.stringify({ importedAt, legend }, null, 2)), old?.version ?? null);
  return saved.ok ? { ok: true, value: null } : saved;
}

/** The desk's meanings, without writing or locking: for work that already holds the lock. */
export async function currentLegend(ctx: FileContext, local: Legend): Promise<Legend> {
  const data = await readBytes(ctx.root, LEGEND_FILE);
  return data ? meanings(parse(data.bytes)) : local;
}

/**
 * The desk's meanings. `local` is what this computer's settings held before they moved here: a desk
 * without the file takes it over, dated so that any change made since wins over it.
 */
export async function readLegend(ctx: FileContext, local: Legend): Promise<Legend> {
  let data = await readBytes(ctx.root, LEGEND_FILE);
  if (!data && !same(local, defaultSettings().legend)) {
    await withLock(ctx.deskId, async () => {
      if (!await readBytes(ctx.root, LEGEND_FILE)) await writeLegend(ctx, local, new Date(0).toISOString());
    });
    data = await readBytes(ctx.root, LEGEND_FILE);
  }
  return meanings(data && parse(data.bytes));
}
