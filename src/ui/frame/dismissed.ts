import type { SyncState } from '../../shared/types';

/** Banners closed with ×, by their text. A changed text shows again, and so does the same problem once it was solved. */
export const dismissedBanners = new Map<string, string>();
/** Not while a sync is running: a try that fails again is the same problem. */
export function forgetSolved({ status, conflicts }: SyncState): void {
  if (!conflicts) dismissedBanners.delete('conflict');
  if (status === 'syncing') return;
  if (status !== 'needsApproval') dismissedBanners.delete('needsApproval');
  if (status === 'idle' || status === 'off') for (const key of ['offline', 'error']) dismissedBanners.delete(key);
}
