import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { atomicWrite, isMissing, readBytes, stateDir, withLock } from './files';
import { DEFAULT_REMINDERS } from '../core/reminders';
import type { WorkspaceSettings } from '../shared/types';

export function defaultSettings(): WorkspaceSettings {
  return { folder: null, setupDone: false, deviceName: hostname(), theme: 'system', agentAccess: 'off', zoteroFolder: null, storage: null, syncMode: 'automatic', oneDriveAvailable: false, oneDriveAccount: null, reminders: { ...DEFAULT_REMINDERS }, background: false, startWithComputer: false, legend: { yellow: 'Regular', orange: 'Definition', gray: 'Heading', red: 'Contradicting', green: 'Positive', blue: 'Interesting', purple: 'Negative/confusing', magenta: 'Positive/confusing' } };
}
export async function readSettings(): Promise<WorkspaceSettings> {
  try { return { ...defaultSettings(), ...JSON.parse(await readFile(join(stateDir(), 'settings.json'), 'utf8')) as Partial<WorkspaceSettings> }; }
  catch (error) { if (isMissing(error)) return defaultSettings(); throw error; }
}
export async function saveSettings(patch: Partial<WorkspaceSettings>, expected?: WorkspaceSettings): Promise<WorkspaceSettings | null> {
  return withLock('__settings__', async () => {
    const current = await readSettings();
    if (expected && (current.folder !== expected.folder || JSON.stringify(current.storage) !== JSON.stringify(expected.storage) || ('zoteroFolder' in patch && current.zoteroFolder !== expected.zoteroFolder))) return null;
    if (expected?.deskId && current.folder) {
      const marker = await readBytes(current.folder, 'desk.json');
      if (!marker || (JSON.parse(marker.bytes.toString()) as { id: string }).id !== expected.deskId) return null;
    }
    const settings = { ...current, ...patch };
    await atomicWrite(join(stateDir(), 'settings.json'), Buffer.from(JSON.stringify(settings, null, 2)));
    return settings;
  });
}
