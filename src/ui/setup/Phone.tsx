/** First run on a phone. The desk is always in the app's own folder, so there is nothing to choose but how to start. */
import { useState } from 'react';
import { APP_NAME } from '../../shared/app';
import type { Result } from '../../shared/types';
import { Button, ErrorLine, Icon, useApp } from '../parts';

/** `start` gives the desk that was opened. Without it the way is shown, but cannot be taken yet. */
interface Way {
  title: string;
  about: string;
  start?: () => Promise<Result<unknown>>;
}

export function PhoneSetup() {
  const { desk, shell } = useApp();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const ways: Way[] = [
    {
      title: 'Start a new desk',
      about: 'An empty desk, kept on this phone. It cannot be joined with a desk on your computer later.',
      start: async () => {
        const folder = await shell.suggestedFolder();
        // A first run that was cut short has made it already.
        const there = await desk.openDesk(folder);
        return there.ok ? there : desk.createDesk(folder);
      },
    },
    // The other two ways in: give each a `start`.
    { title: 'Bring in a copy', about: 'A .zip saved on your computer. Not in this version yet.' },
    { title: 'Open your synced desk', about: 'From OneDrive or Google Drive. Not in this version yet.' },
  ];

  const begin = async (start: NonNullable<Way['start']>) => {
    setProblem('');
    setBusy(true);
    const opened = await start().finally(() => setBusy(false));
    const result = opened.ok ? await desk.updateSettings({ setupDone: true }) : opened;
    if (!result.ok) setProblem(result.problem.message);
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
        {ways.map(({ title, about, start }, i) => (
          <li key={title}>
            <h2 className="choice-title">{title}</h2>
            <p className="choice-desc">{about}</p>
            {start && (
              <Button variant={i ? undefined : 'primary'} disabled={busy} onClick={() => void begin(start)}>
                {title}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}
