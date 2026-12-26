import { expect, test } from 'vitest';
import type { SyncState } from '../../shared/types';
import { dismissedBanners, forgetSolved } from './dismissed';

const state = (status: SyncState['status'], conflicts = 0): SyncState => ({ status, conflicts, lastSyncAt: null, problem: null, removals: null });

test('a banner closed with × comes back when its problem was solved and comes again, not at each new try', () => {
  const closed = () => [...dismissedBanners.keys()].sort();
  for (const key of ['offline', 'error', 'needsApproval', 'conflict']) dismissedBanners.set(key, 'x');
  forgetSolved(state('syncing', 1));
  expect(closed()).toEqual(['conflict', 'error', 'needsApproval', 'offline']);
  forgetSolved(state('error', 1));
  expect(closed()).toEqual(['conflict', 'error', 'offline']);
  forgetSolved(state('idle', 1));
  expect(closed()).toEqual(['conflict']);
  forgetSolved(state('syncing'));
  expect(closed()).toEqual([]);
});
