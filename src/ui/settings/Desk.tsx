/** Where the desk is: moving it, opening another, and what to do when its folder is not there. */
import { useState } from 'react';
import type { WorkspaceSettings } from '../../shared/types';
import { Button, Dialog, ErrorLine, flushAll, Icon, notify, report, Screen, useApp } from '../parts';
import { APP_NAME } from '../../shared/app';
import { Choices, Row, Section } from './parts';
import { PickDesk, Place, StoragePicker, useWarned } from './StoragePicker';

const UNSAVED = 'Some words are not saved yet. Save them first.';

/** The first section of Settings. */
export function YourDesk({ folder }: { folder: string }) {
  const { desk, shell, go } = useApp();
  const [move, setMove] = useState<{ to: string; warnings: string[] } | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const pick = async () => {
    setProblem('');
    const to = await shell.pickDeskPlace();
    if (!to) return;
    const result = await desk.checkPlace(to, true);
    if (result.ok) setMove({ to, warnings: result.value });
    else setProblem(result.problem.message);
  };
  const run = async () => {
    const { to } = move!;
    setBusy(true);
    try {
      // What is still being typed goes into the desk before it moves.
      if (!(await flushAll().then(() => true, () => false))) return setProblem(UNSAVED);
      const result = await desk.moveDesk(to);
      if (!result.ok) return setProblem(result.problem.message);
      notify(result.value.kept ? `Desk moved. The old folder was kept: ${result.value.kept}` : 'Desk moved.');
    } finally {
      setBusy(false);
      setMove(null);
    }
  };

  return (
    <Section title="Your desk" icon="desk">
      <Row label="Desk folder" help={<span className="mono">{folder}</span>}>
        <Button icon="folder" onClick={() => void shell.openDeskFolder().then(report)}>
          Open folder
        </Button>
        <Button onClick={() => void pick()}>Move desk…</Button>
        <Button onClick={() => go({ screen: 'settings', section: 'desk' })}>Open another desk…</Button>
      </Row>
      {problem && <ErrorLine>{problem}</ErrorLine>}
      {move && (
        <Dialog label="Move your desk" onClose={() => !busy && setMove(null)}>
          <div className="modal-header">
            <h2 className="modal-title">Move your desk</h2>
          </div>
          <div className="modal-body desk-move">
            <p>Your desk will be in:</p>
            <p className="mono">{move.to}</p>
            {move.warnings.map((warning) => (
              <p key={warning} className="conflict-box">{warning}</p>
            ))}
            {busy && <p role="status">Moving your desk. Keep {APP_NAME} open.</p>}
            <div className="empty-actions">
              <Button variant="primary" disabled={busy} onClick={() => void run()}>
                {move.warnings.length ? 'Move here anyway' : 'Move here'}
              </Button>
              <Button disabled={busy} onClick={() => setMove(null)}>
                Cancel
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </Section>
  );
}

type Start = 'open' | 'synced' | 'new';
const STARTS: [Start, string, string][] = [
  ['open', 'Open a desk on this computer', 'You already have a desk folder here.'],
  ['synced', 'Open a synced desk', 'Your desk is in cloud storage or a synced folder.'],
  ['new', 'Start a new desk', 'An empty desk for your notes, on this computer.'],
];

/** The steps of the first run that say which desk. Every other setting stays. */
export function AnotherDesk({ settings, onDone }: { settings: WorkspaceSettings; onDone: () => void }) {
  const { desk } = useApp();
  const [start, setStart] = useState<Start>('open');
  const [problem, setProblem] = useState('');

  const use = async (act: 'createDesk' | 'openDesk', folder: string) => {
    setProblem('');
    if (!(await flushAll().then(() => true, () => false))) return setProblem(UNSAVED);
    const result = await desk[act](folder);
    if (!result.ok) return setProblem(result.problem.message);
    onDone();
  };

  return (
    <>
      <p className="settings-desc">
        The folder of the desk you have now is not touched, and nothing in it changes. Your other settings stay.
      </p>
      <Choices label="Which desk" choices={STARTS} value={start} onChange={(to) => { setProblem(''); setStart(to); }} />
      {problem && <ErrorLine>{problem}</ErrorLine>}
      <div className="firstrun-or-actions">
        {start === 'open' && <PickDesk onChoose={(folder) => void use('openDesk', folder)} />}
        {start === 'new' && <Place onChoose={(folder) => void use('createDesk', folder)} />}
        {start === 'synced' && <StoragePicker settings={settings} mode="open" onDone={onDone} />}
      </div>
    </>
  );
}

export function AnotherDeskScreen({ settings }: { settings: WorkspaceSettings }) {
  const { go } = useApp();
  return (
    <Screen
      title="Open another desk"
      back={<Button variant="ghost" icon="back" onClick={() => go({ screen: 'settings' })}>Settings</Button>}
    >
      <div className="settings-wrap">
        <AnotherDesk
          settings={settings}
          onDone={() => {
            notify('Desk opened.');
            go({ screen: 'today' });
          }}
        />
      </div>
    </Screen>
  );
}

/** The desk folder was moved by hand, or its disk is not there. Not an empty desk, not a first run. */
export function DeskMissing({ settings }: { settings: WorkspaceSettings }) {
  const { desk, shell } = useApp();
  const [problem, setProblem] = useState('');
  const [other, setOther] = useState(false);
  const open = async (folder: string) => {
    setProblem('');
    const result = await desk.openDesk(folder);
    if (!result.ok) setProblem(folder === settings.folder ? 'It is still not there.' : result.problem.message);
  };
  const found = useWarned((folder) => void open(folder));
  return (
    <div className="firstrun-shell is-active">
      <main className="firstrun-box">
        <div className="firstrun-head">
          <span className="brand-mark">
            <span className="brand-glyph">
              <Icon name="desk" />
            </span>
            {APP_NAME}
          </span>
        </div>
        <h1 className="settings-heading">Your desk is not there</h1>
        <p className="settings-desc">Its folder was moved or renamed, or the disk it is on is not connected.</p>
        <p className="mono desk-gone">{settings.folder}</p>
        {problem && <ErrorLine>{problem}</ErrorLine>}
        {found.box}
        <div className="empty-actions firstrun-or-actions">
          <Button variant="primary" icon="folder" onClick={() => void shell.pickFolder().then((folder) => (folder ? found.choose(folder) : undefined))}>
            Find it…
          </Button>
          <Button onClick={() => void open(settings.folder!)}>Try again</Button>
          {!other && <Button onClick={() => setOther(true)}>Open another desk…</Button>}
        </div>
        {other && <AnotherDesk settings={settings} onDone={() => setOther(false)} />}
      </main>
    </div>
  );
}
