import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { atomicWrite, isMissing, stateDir } from './files';
import type { WorkspaceSettings } from '../shared/types';

export function defaultSettings(): WorkspaceSettings {
  return { folder: null, setupDone: false, deviceName: hostname(), theme: 'system', agentAccess: 'off', zoteroFolder: null, storage: null, oneDriveAvailable: false, oneDriveAccount: null, legend: { yellow: 'Regular', orange: 'Definition', gray: 'Heading', red: 'Contradicting', green: 'Positive', blue: 'Interesting', purple: 'Negative/confusing', magenta: 'Positive/confusing' } };
}
export async function readSettings(): Promise<WorkspaceSettings> {
  try { return { ...defaultSettings(), ...JSON.parse(await readFile(join(stateDir(), 'settings.json'), 'utf8')) as Partial<WorkspaceSettings> }; }
  catch (error) { if (isMissing(error)) return defaultSettings(); throw error; }
}
export async function saveSettings(settings: WorkspaceSettings): Promise<void> {
  await atomicWrite(join(stateDir(), 'settings.json'), Buffer.from(JSON.stringify(settings, null, 2)));
}
