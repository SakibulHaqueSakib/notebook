import type { Version } from '../shared/types';

export type SyncAction = 'equal' | 'upload' | 'download' | 'removeLocal' | 'removeRemote' | 'conflict' | 'highlights';

export function syncPlan(path: string, base: Version | null, local: Version | null, remote: Version | null): SyncAction {
  if (local === remote) return 'equal';
  if (local === base) return remote === null ? 'removeLocal' : 'download';
  if (remote === base) return local === null ? 'removeRemote' : 'upload';
  if (local === null) return 'download';
  if (remote === null) return 'upload';
  return /^Highlights\/[^/]+\.json$/.test(path) ? 'highlights' : 'conflict';
}

export function ignoredPath(rel: string): boolean {
  return rel.split('/').some(part => ['.git', 'node_modules', '__pycache__', '.trash', '.notebook-trash'].includes(part) ||
    part.startsWith('.notebook-tmp-') || part.endsWith('.tmp') || part === '.DS_Store');
}

export function removalLimit(fileCount: number): number {
  return Math.max(5, Math.min(20, fileCount * 0.1));
}
