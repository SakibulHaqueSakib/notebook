import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { PARTS, type Selection } from '../../shared/phoneSync';
import type { Desk, StorageTarget } from '../../shared/types';
import { ago, Button, ErrorLine, notify, PHONE_UNREAD, report, useApp, useData } from '../parts';

const status = (desk: Desk) => desk.phoneStatus();
const syncState = (desk: Desk) => desk.getSyncState();

export function ComputerPhone({ busy, storage }: { busy: boolean; storage: StorageTarget }) {
  const { desk } = useApp();
  const { data } = useData(status);
  const driveRoot = storage.kind === 'folder' && /(?:^|[\\/])(?:OneDrive(?: - [^\\/]+)?|Dropbox|Google Drive|Nextcloud|iCloud Drive|Syncthing)[\\/]*$/i.test(storage.path);
  const [working, setWorking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [problem, setProblem] = useState('');
  async function change(stop: boolean) {
    setWorking(true);
    setProblem('');
    const result = await (stop ? desk.removePhone() : desk.setUpPhone()).finally(() => setWorking(false));
    if (!result.ok) setProblem(result.problem.message);
    else {
      setConfirm(false);
      if (stop) notify('Phone sync stopped.');
      else if (result.value) notify('Phone files are in ' + result.value.folder);
    }
  }
  if (!data) return null;
  return (
    <div className="setting-row setting-row--stack">
      <div>
        <div className="setting-label">Phone</div>
        {data.on ? (
          <>
            <p className="setting-help">Last from the phone: {data.lastFromPhone ? ago(data.lastFromPhone) : 'Waiting for the first sync.'}</p>
            {data.unread && <p role="status" className="setting-help">{PHONE_UNREAD}</p>}
            {driveRoot && <p role="alert" className="setting-help">
              This folder may be outside your synced storage. Check that you can see it on the phone.
              If it is missing, use a folder inside your synced storage for the desk.
            </p>}
            <ol className="phone-steps">
              <li>On your phone, open Notebook and tap <b>Open your synced desk</b>.</li>
              <li>Tap <b>Choose the files</b>. In your storage app, open <span className="mono">{data.folder}</span>.</li>
              <li>Choose all three Notebook files, then tap <b>Open desk</b>.</li>
            </ol>
          </>
        ) : <p className="setting-help">Make three files beside your synced folder. Open Notebook on a computer now and then to pass changes along.</p>}
      </div>
      {problem && <ErrorLine>{problem}</ErrorLine>}
      {confirm ? (
        <>
          <p>Stop syncing with the phone? The desk stays on the phone.</p>
          <div className="setting-actions">
            <Button disabled={working} onClick={() => setConfirm(false)}>Cancel</Button>
            <Button variant="danger" disabled={busy || working} onClick={() => void change(true)}>Stop syncing</Button>
          </div>
        </>
      ) : (
        <div className="setting-actions">
          <Button disabled={busy || working} onClick={() => data.on ? setConfirm(true) : void change(false)}>
            {working ? 'Setting up…' : data.on ? 'Stop syncing with the phone' : 'Set up a phone'}
          </Button>
        </div>
      )}
    </div>
  );
}

const names = { notes: 'Notebook 1 notes.zip', pictures: 'Notebook 2 pictures.zip', phone: 'Notebook 3 from phone.zip' };
const and = (words: string[]) => words.join(' and ');

/** On the phone: choosing the three files. `repair`: shown only when one of them is lost. */
export function PhoneFiles({ firstRun, repair, onDone }: { firstRun?: boolean; repair?: boolean; onDone?: () => void }) {
  const { desk, shell } = useApp();
  const picker = window.phoneSync;
  const { data: sync } = useData(syncState);
  const [selection, setSelection] = useState<Selection | null>(picker ? null : { sizes: {} });
  const [busy, setBusy] = useState<'pick' | 'open' | null>(null);
  const [transfer, setTransfer] = useState('');
  const [problem, setProblem] = useState('');
  const stopped = useRef(false);
  const runs = sync?.status === 'syncing';
  async function pick() {
    if (!picker) return setProblem('Choose files in the Android app.');
    setBusy('pick');
    setProblem('');
    try {
      const found = await picker.choose(setSelection);
      setSelection(found);
      setProblem(found.problem ?? '');
      if (repair && PARTS.every((part) => found.sizes[part] !== undefined)) {
        const done = await desk.syncNow();
        if (!done.ok && done.problem.code !== 'busy') setProblem(done.problem.message);
      }
    } catch (error) { setProblem((error as Error).message); }
    finally { setBusy(null); }
  }
  // Also after each sync: Android can take a permission back at any time.
  useEffect(() => { if (!runs) void picker?.selected().then(setSelection); }, [picker, runs]);
  const goOn = useEffectEvent(() => {
    if (picker?.waiting()) void pick();
    else void picker?.selected().then(setSelection);
  });
  useEffect(() => {
    const start = setTimeout(goOn);
    addEventListener('documentschosen', goOn);
    const quiet = picker?.progress(setTransfer);
    return () => {
      clearTimeout(start);
      removeEventListener('documentschosen', goOn);
      quiet?.();
    };
  }, [picker]);
  async function open() {
    stopped.current = false;
    setBusy('open');
    setProblem('');
    try {
      const target = { kind: 'box' } as const;
      const result = firstRun ? await desk.openSyncedDesk(target, await shell.suggestedFolder()) : await desk.connectStorage(target);
      if (result.ok) onDone?.();
      else if (stopped.current) setProblem('Stopped. Tap Open desk to go on from there.');
      else setProblem(result.problem.code === 'otherDesk' ? 'These files are for another desk. Choose the files for this desk.' : result.problem.message);
    } catch (error) { setProblem((error as Error).message); }
    finally { setBusy(null); }
  }
  function cancel() {
    stopped.current = true;
    picker?.cancel();
    if (busy === 'open') void desk.cancelDownload().then(report);
  }

  if (!selection) return null;
  const { sizes } = selection;
  const missing = PARTS.filter((part) => sizes[part] === undefined);
  if (repair && !missing.length && !busy && !problem) return null;
  const total = Object.values(sizes).reduce((sum, bytes) => sum + bytes, 0);
  const progress = busy === 'open' ? sync?.progress : undefined;
  return (
    <div className="phone-files">
      {repair ? missing.length > 0 && <ErrorLine>Notebook cannot open {and(missing.map((part) => names[part]))} any more. Choose {missing.length === 1 ? 'it' : 'them'} again.</ErrorLine>
        : <p className="setting-help">On your computer: Settings → Sync → Set up a phone. Then choose the three files here.</p>}
      <ul aria-label="Files for sync" aria-live="polite">
        {PARTS.map((part) => (
          <li key={part}>
            <span aria-hidden="true">{sizes[part] === undefined ? '○' : '✓'}</span>
            <span className="sr-only">{sizes[part] === undefined ? 'Missing' : 'Chosen'}</span>
            {names[part]}
          </li>
        ))}
      </ul>
      {!repair && !busy && missing.length > 0 && missing.length < PARTS.length && <p>Still needed: {and(missing.map((part) => names[part]))}</p>}
      {problem && <ErrorLine>{problem}</ErrorLine>}
      {busy ? (
        <>
          <p role="status">{transfer || progress?.text || (busy === 'pick' ? 'Reading the files…' : 'Opening your desk…')}</p>
          {progress && progress.total > 0 && <progress className="sync-progress" aria-label="Download progress" max={progress.total} value={progress.completed} />}
          {(busy === 'pick' || firstRun) && <Button onClick={cancel}>Cancel</Button>}
        </>
      ) : (
        <>
          {!missing.length && !repair && (
            <>
              <p>{(total / 1048576).toFixed(1)} MB in three files.</p>
              <Button variant="primary" onClick={() => void open()}>{firstRun ? 'Open desk' : 'Connect'}</Button>
            </>
          )}
          <Button variant={missing.length ? 'primary' : undefined} disabled={runs} onClick={() => void pick()}>
            {missing.length === 1 ? 'Choose the missing file' : missing.length === 2 ? 'Choose the missing files' : 'Choose the files'}
          </Button>
        </>
      )}
    </div>
  );
}
