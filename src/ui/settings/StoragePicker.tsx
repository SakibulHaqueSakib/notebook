/** Choose where to sync: look first (counts), then confirm. Also used to fetch a desk on first run. */
import { useEffect, useState } from 'react';
import type { Desk, StoragePreview, StorageTarget, WorkspaceSettings } from '../../shared/types';
import { Button, ErrorLine, plural, report, useApp, useData } from '../parts';

function OneDrive({ account, choose }: { account: string | null; choose: (target: StorageTarget) => void }) {
  const { desk } = useApp();
  const [path, setPath] = useState('');
  const [folders, setFolders] = useState<string[] | null>(null);
  const open = async (next: string) => {
    const result = await desk.listOneDriveFolders(next);
    if (!report(result)) return;
    setPath(next);
    setFolders(result.value);
  };
  if (!account) {
    return (
      <Button
        onClick={() =>
          void desk.signInOneDrive().then(async (r) => {
            if (report(r)) await open('');
          })
        }
      >
        Sign in to OneDrive
      </Button>
    );
  }
  return (
    <div className="onedrive">
      <p className="section-meta">
        Signed in as {account}{' '}
        <button type="button" className="link" onClick={() => void desk.signOutOneDrive().then(report)}>
          Sign out
        </button>
      </p>
      {folders === null ? (
        <Button onClick={() => void open('')}>Choose a OneDrive folder</Button>
      ) : (
        <>
          <p className="section-meta">{path ? `In ${path}` : 'Top of OneDrive'}</p>
          <ul className="folder-list">
            {folders.map((name) => (
              <li key={name}>
                <Button small icon="folder" onClick={() => void open(path ? `${path}/${name}` : name)}>
                  {name}
                </Button>
              </li>
            ))}
          </ul>
          <div className="empty-actions">
            {path && (
              <Button small onClick={() => void open(path.split('/').slice(0, -1).join('/'))}>
                Up
              </Button>
            )}
            <Button small variant="primary" disabled={!path} onClick={() => choose({ kind: 'onedrive', path })}>
              Use this folder
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function GoogleDrive({ account, choose, mode }: { account: string | null; choose: (target: StorageTarget) => void; mode: 'connect' | 'open' }) {
  const { desk } = useApp();
  const [folders, setFolders] = useState<{ id: string; name: string }[] | null>(null);
  const load = async () => {
    const result = await desk.listGoogleDriveFolders();
    if (report(result)) setFolders(result.value);
  };
  if (!account) return <Button onClick={() => void desk.signInGoogleDrive().then(async r => { if (report(r)) await load(); })}>Sign in to Google Drive</Button>;
  return <div className="onedrive">
    <p className="section-meta">{account} · <button type="button" className="link" onClick={() => void desk.signOutGoogleDrive().then(report)}>Sign out</button></p>
    {folders === null ? <Button onClick={() => void load()}>Find Google Drive desks</Button> : <ul className="folder-list">
      {folders.map(folder => <li key={folder.id}><Button icon="folder" small onClick={() => choose({ kind: 'googledrive', path: folder.id })}>{folder.name} · {folder.id.slice(-6)}</Button></li>)}
    </ul>}
    {mode === 'connect' && <Button onClick={() => void desk.createGoogleDriveFolder().then(r => { if (report(r)) choose({ kind: 'googledrive', path: r.value }); })}>New Google Drive folder</Button>}
  </div>;
}

/** The place for a new desk: the suggested folder (made if it is not there), or another one. */
export function Place({ disabled, onChoose }: { disabled?: boolean; onChoose: (folder: string) => void }) {
  const { shell } = useApp();
  const [suggested, setSuggested] = useState('');
  useEffect(() => {
    void shell.suggestedFolder().then(setSuggested);
  }, [shell]);
  return (
    <div className="place">
      <p className="mono">{suggested}</p>
      <div className="empty-actions">
        <Button variant="primary" disabled={disabled || !suggested} onClick={() => onChoose(suggested)}>
          Use this folder
        </Button>
        <Button disabled={disabled} onClick={() => void shell.pickFolder().then((folder) => folder && onChoose(folder))}>
          Choose another folder
        </Button>
      </div>
    </div>
  );
}

const loadSync = (desk: Desk) => desk.getSyncState();

/** `connect`: the open desk. `open`: bring the desk found there down to this computer. */
export function StoragePicker({
  settings,
  mode,
  onDone,
}: {
  settings: WorkspaceSettings;
  mode: 'connect' | 'open';
  onDone?: () => void;
}) {
  const { desk, shell } = useApp();
  const [found, setFound] = useState<{ target: StorageTarget; preview: StoragePreview } | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const { data: sync } = useData(loadSync);

  const look = async (target: StorageTarget) => {
    setProblem('');
    setBusy(true);
    const result = await desk.previewStorage(target).finally(() => setBusy(false));
    if (!result.ok) return setProblem(result.problem.message);
    setFound({ target, preview: result.value });
  };
  const pick = async () => {
    const path = await shell.pickFolder();
    if (path) await look({ kind: 'folder', path });
  };
  /** `folder`: where the copy goes on this computer, for `open`. */
  const confirm = async (folder?: string) => {
    const { target } = found!;
    setProblem('');
    setBusy(true);
    const result = await (mode === 'open' ? desk.openSyncedDesk(target, folder!) : desk.connectStorage(target)).finally(() =>
      setBusy(false),
    );
    if (!result.ok) return setProblem(result.problem.message);
    setFound(null);
    onDone?.();
  };

  return (
    <div className="storage-picker">
      {problem && <ErrorLine>{problem}</ErrorLine>}
      {found ? (
        <div className="import-preview">
          <strong>{found.target.path}</strong>
          {mode === 'open' ? (
            <>
              <p>
                {found.preview.remoteIsNew
                  ? 'There is no desk in this folder.'
                  : `${plural(found.preview.download, 'file')} to bring to this computer. Where should your copy go? It is kept in step with the one above.`}
              </p>
              {!found.preview.remoteIsNew && <Place disabled={busy} onChoose={(folder) => void confirm(folder)} />}
            </>
          ) : (
            <p>
              {plural(found.preview.upload, 'file')} to send, {found.preview.download} to get, {found.preview.differ} different
              on both sides (both versions are kept). Nothing is removed.
            </p>
          )}
          <div className="empty-actions">
            {mode === 'connect' && (
              <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
                Connect
              </Button>
            )}
            <Button disabled={busy} onClick={() => setFound(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="empty-actions">
          <Button disabled={busy} icon="folder" onClick={() => void pick()}>
            Choose a synced folder
          </Button>
          {settings.googleDriveAvailable && <GoogleDrive account={settings.googleDriveAccount ?? null} mode={mode} choose={t => void look(t)} />}
          {settings.oneDriveAvailable && <OneDrive account={settings.oneDriveAccount} choose={(t) => void look(t)} />}
        </div>
      )}
      {busy && <p className="section-meta" role="status">
        {sync?.status === 'syncing' ? sync.progress?.text ?? 'Syncing…' : 'Working…'}
        {mode === 'connect' && found && ' You can keep working while this runs.'}
      </p>}
    </div>
  );
}
