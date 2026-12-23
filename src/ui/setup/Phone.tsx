/** First run on a phone. The desk is always in the app's own folder, so there is nothing to choose but how to start. */
import { useState } from 'react';
import { APP_NAME } from '../../shared/app';
import { Button, ErrorLine, Icon, useApp } from '../parts';
import { CopyPicker } from '../settings/CopyPicker';

export function PhoneSetup() {
  const { desk, shell } = useApp();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const done = async () => {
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
        <li>
          <h2 className="choice-title">Start a new desk</h2>
          <p className="choice-desc">An empty desk, kept on this phone. Two desks cannot be joined: if you have one on your computer, bring in a copy of it.</p>
          <Button variant="primary" disabled={busy} onClick={() => void begin()}>
            Start a new desk
          </Button>
        </li>
        <li>
          <h2 className="choice-title">Bring in a copy</h2>
          <p className="choice-desc">The desk from your computer. There: Settings, Save a copy. Then send the .zip file to this phone.</p>
          <CopyPicker firstRun onDone={() => void done()} />
        </li>
        <li>
          <h2 className="choice-title">Open your synced desk</h2>
          <p className="choice-desc">From OneDrive or Google Drive. Not in this version yet.</p>
        </li>
      </ul>
    </main>
  );
}
