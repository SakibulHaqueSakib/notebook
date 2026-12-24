/** First run on a phone. The desk is always in the app's own folder, so there is nothing to choose but how to start. */
import { useState } from 'react';
import { APP_NAME } from '../../shared/app';
import type { Desk } from '../../shared/types';
import { Button, ErrorLine, Icon, useApp, useData } from '../parts';
import { CopyPicker } from '../settings/CopyPicker';
import { StoragePicker } from '../settings/StoragePicker';

const loadSettings = (desk: Desk) => desk.getSettings();
const SYNC_STEP_KEY = 'notebook:phone-setup-synced';

function readSyncStep(): boolean {
  try { return localStorage.getItem(SYNC_STEP_KEY) === '1'; } catch { return false; }
}
function writeSyncStep(open: boolean): void {
  try {
    if (open) localStorage.setItem(SYNC_STEP_KEY, '1');
    else localStorage.removeItem(SYNC_STEP_KEY);
  } catch { /* Ignore storage errors. */ }
}

export function PhoneSetup() {
  const { desk, shell } = useApp();
  const { data: settings } = useData(loadSettings);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [synced, setSynced] = useState(readSyncStep);
  const cloudAvailable = !!(settings?.oneDriveAvailable || settings?.googleDriveAvailable);

  const showSynced = (open: boolean) => {
    writeSyncStep(open);
    setSynced(open);
  };
  const done = async () => {
    writeSyncStep(false);
    const result = await desk.updateSettings({ setupDone: true });
    if (!result.ok) setProblem(result.problem.message);
  };
  const begin = async () => {
    setProblem('');
    setBusy(true);
    const folder = await shell.suggestedFolder();
    // A first run that was cut short has made it already.
    const there = await desk.openDesk(folder);
    const opened = there.ok ? there : await desk.createDesk(folder);
    setBusy(false);
    if (opened.ok) await done();
    else setProblem(opened.problem.message);
  };

  if (synced && cloudAvailable && settings) {
    return (
      <main className="phone-setup">
        <div className="phone-setup-head">
          <Button variant="ghost" icon="back" data-back onClick={() => showSynced(false)}>
            Back
          </Button>
          <span className="brand-mark">
            <span className="brand-glyph">
              <Icon name="desk" />
            </span>
            {APP_NAME}
          </span>
        </div>
        <h1 className="settings-heading">Open your synced desk</h1>
        <p className="settings-desc">Sign in to choose your desk folder. You see its size before anything downloads.</p>
        {problem && <ErrorLine>{problem}</ErrorLine>}
        <StoragePicker settings={settings} mode="open" onDone={() => void done()} />
      </main>
    );
  }

  return (
    <main className="phone-setup">
      <span className="brand-mark">
        <span className="brand-glyph">
          <Icon name="desk" />
        </span>
        {APP_NAME}
      </span>
      <h1 className="settings-heading">Choose how to start</h1>
      <p className="settings-desc">Your notes are plain text files. They stay on this phone.</p>
      {problem && <ErrorLine>{problem}</ErrorLine>}
      <ul className="rows">
        {cloudAvailable && (
          <li>
            <h2 className="choice-title">Open your synced desk</h2>
            <p className="choice-desc">Sign in to OneDrive to bring your desk to this phone and keep it in step.</p>
            <Button variant="primary" disabled={busy} onClick={() => showSynced(true)}>
              Open your synced desk
            </Button>
          </li>
        )}
        <li>
          <h2 className="choice-title">Start a new desk</h2>
          <p className="choice-desc">An empty desk, kept on this phone. Two desks cannot be joined: if you have one on your computer, open your synced desk or bring in a copy of it.</p>
          <Button variant={cloudAvailable ? undefined : 'primary'} disabled={busy} onClick={() => void begin()}>
            Start a new desk
          </Button>
        </li>
        <li>
          <h2 className="choice-title">Bring in a copy</h2>
          <p className="choice-desc">The desk from your computer. There: Settings, Save a copy. Then send the .zip file to this phone.</p>
          <CopyPicker firstRun onDone={() => void done()} />
        </li>
        {!cloudAvailable && (
          <li>
            <h2 className="choice-title">Open your synced desk</h2>
            <p className="choice-desc">From OneDrive or Google Drive. Not in this version yet. Use Bring in a copy above.</p>
          </li>
        )}
      </ul>
    </main>
  );
}
