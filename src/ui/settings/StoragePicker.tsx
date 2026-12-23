/** Choose where to sync: look first (counts), then confirm. Also used to fetch a desk on first run. */
import { useState } from 'react';
import type { StoragePreview, StorageTarget, WorkspaceSettings } from '../../shared/types';
import { Button, ErrorLine, plural, report, useApp } from '../parts';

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
  const confirm = async () => {
    const { target } = found!;
    const folder = mode === 'open' ? await shell.pickFolder() : null;
    if (mode === 'open' && !folder) return;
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
            <p>
              {found.preview.remoteIsNew
                ? 'There is no desk in this folder.'
                : `${plural(found.preview.download, 'file')} to bring to this computer. Next, choose an empty folder for them.`}
            </p>
          ) : (
            <p>
              {plural(found.preview.upload, 'file')} to send, {found.preview.download} to get, {found.preview.differ} different
              on both sides (both versions are kept). Nothing is removed.
            </p>
          )}
          <div className="empty-actions">
            {!(mode === 'open' && found.preview.remoteIsNew) && (
              <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
                {mode === 'open' ? 'Choose folder and open' : 'Connect'}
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
          {settings.oneDriveAvailable && <OneDrive account={settings.oneDriveAccount} choose={(t) => void look(t)} />}
        </div>
      )}
      {busy && <p className="section-meta" role="status">Working…</p>}
    </div>
  );
}
