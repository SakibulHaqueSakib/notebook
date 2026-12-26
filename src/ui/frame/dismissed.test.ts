import { expect, test } from 'vitest';
import type { SyncState } from '../../shared/types';
import { dismissedBanners, forgetSolved, syncLabel, syncNote } from './dismissed';

const state = (status: SyncState['status'], conflicts = 0, problem: SyncState['problem'] = null): SyncState =>
  ({ status, conflicts, lastSyncAt: null, problem, removals: null });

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

test('sidebar and phone sheet show unreadable files and phone trouble without turning sync into an error', () => {
  const one = state('idle', 0, { code: 'storage', message: '1 file is not here yet: Work/x.md. It comes with the next sync.' });
  expect(syncLabel(one)[0]).toBe('ok');
  expect(syncNote(one)).toBe('1 file not here yet');
  const many = state('idle', 0, { code: 'storage', message: '3 files are not here yet: a.md and 2 more. They come with the next sync.' });
  expect(syncNote(many)).toBe('3 files not here yet');
  const phone = state('idle', 0, { code: 'storage', message: 'The phone files cannot be reached now. Try again in a minute.' });
  expect(syncLabel(phone)[0]).toBe('ok');
  expect(syncNote(phone)).toBe('The phone files cannot be reached now. Try again in a minute.');
  expect(syncNote(state('error', 0, { code: 'storage', message: 'Sync stopped' }))).toBeNull();
});

test('large files are said, before a problem is', () => {
  const large = { ...state('syncing'), large: 87 * 1048576 };
  expect(syncNote(large)).toBe('Large files (87 MB) can take a few minutes, or another Sync, to reach your other devices.');
  expect(syncNote({ ...large, status: 'idle' })).toMatch(/^Large files/);
  expect(syncNote({ ...large, status: 'idle', problem: { code: 'storage', message: '1 file is not here yet: a.md. It comes with the next sync.' } })).toBe('1 file not here yet');
  expect(syncNote(state('idle'))).toBeNull();
});
