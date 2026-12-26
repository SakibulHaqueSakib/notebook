import { calendarIdOf } from './calendarFile.ts';
import { sharedPdf } from './draftPdf.ts';
import type { Version } from '../shared/types';

export type SyncAction = 'equal' | 'upload' | 'download' | 'removeLocal' | 'removeRemote' | 'conflict' | 'highlights';

export function matchesPdf(path: string, version: Version): boolean {
  const pdf = sharedPdf(path);
  return !!pdf && version.startsWith(pdf.hash);
}

export function syncPlan(path: string, base: Version | null, local: Version | null, remote: Version | null): SyncAction {
  if (local === remote) return 'equal';
  if (local && remote) {
    if (matchesPdf(path, local)) return 'upload';
    if (matchesPdf(path, remote)) return 'download';
  }
  if (local === base) return remote === null ? 'removeLocal' : 'download';
  if (remote === base) return local === null ? 'removeRemote' : 'upload';
  // A calendar that was removed stays removed, also when its file was read anew or renamed elsewhere.
  if (base !== null && calendarIdOf(path) && (local === null || remote === null)) return local === null ? 'removeRemote' : 'removeLocal';
  if (local === null) return 'download';
  if (remote === null) return 'upload';
  // A calendar brought in is read again by itself: no conflict to show, the other side's file wins (as for highlights).
  return /^(Highlights|Calendar)\/[^/]+\.json$/.test(path) ? 'highlights' : 'conflict';
}

export function ignoredPath(rel: string): boolean {
  return rel.split('/').some(part => ['.git', 'node_modules', '__pycache__', '.trash', '.notebook-trash'].includes(part) ||
    part.startsWith('.notebook-tmp-') || part.endsWith('.tmp') || part === '.DS_Store');
}

export function removalLimit(fileCount: number): number {
  return Math.max(5, Math.min(20, fileCount * 0.1));
}
