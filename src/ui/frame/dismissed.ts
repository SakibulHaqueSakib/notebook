import type { SyncState } from '../../shared/types';
import { ago, plural } from '../parts/format';

/** Banners closed with ×, by their text. A changed text shows again, and so does the same problem once it was solved. */
export const dismissedBanners = new Map<string, string>();
/** Not while a sync is running: a try that fails again is the same problem. */
export function forgetSolved({ status, conflicts }: SyncState): void {
  if (!conflicts) dismissedBanners.delete('conflict');
  if (status === 'syncing') return;
  if (status !== 'needsApproval') dismissedBanners.delete('needsApproval');
  if (status === 'idle' || status === 'off') for (const key of ['offline', 'error']) dismissedBanners.delete(key);
}

export function syncLabel({ status, conflicts, lastSyncAt, waiting, progress }: SyncState): [look: string, text: string] {
  if (status === 'off') return ['offline', 'Not synced'];
  if (status === 'error') return ['error', 'Sync stopped'];
  if (status === 'needsApproval') return ['conflict', 'Sync needs you'];
  // Said first: a conflict needs the user, changes only wait for Sync.
  if (conflicts && waiting && status === 'idle') return ['conflict', `${plural(conflicts, 'conflict')} · ${waiting} waiting`];
  if (waiting !== undefined && !conflicts && status === 'idle') return ['ok', plural(waiting, 'change') + ' waiting'];
  if (conflicts) return ['conflict', plural(conflicts, 'sync conflict')];
  if (status === 'offline') return ['offline', 'Offline'];
  if (status === 'syncing') return ['ok', progress?.text ?? 'Syncing…'];
  return ['ok', lastSyncAt ? `Synced · ${ago(lastSyncAt)}` : 'Not synced yet'];
}

/** Before and after large files: the cloud needs its own time for them. */
export const largeWords = (bytes: number) =>
  `Large files (${Math.round(bytes / 1048576)} MB) can take a few minutes, or another Sync, to reach your other devices.`;

export function syncNote({ status, problem, large }: SyncState): string | null {
  if (large && (status === 'syncing' || status === 'idle' && !problem)) return largeWords(large);
  if (status !== 'idle' || !problem?.message) return null;
  return problem.message.replace(/^(\d+ files?) (?:is|are) (not here yet).*/, '$1 $2');
}
