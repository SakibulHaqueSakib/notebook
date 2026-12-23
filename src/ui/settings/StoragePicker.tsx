/** Choose where to sync: look first (counts), then confirm. Also used to fetch a desk on first run. */
import { useEffect, useState } from 'react';
import type { Desk, StoragePreview, StorageTarget, WorkspaceSettings } from '../../shared/types';
import { Button, ErrorLine, plural, report, useApp, useData } from '../parts';

type ChooseTarget = (target: StorageTarget, label: string) => void;

function OneDrivePanel({
  account,
  folders,
  path,
  open,
  choose,
}: {
  account: string;
  folders: string[] | null;
  path: string;
  open: (next: string) => Promise<void>;
  choose: ChooseTarget;
}) {
  const { desk } = useApp();
  return (
    <div className="storage-provider">
      <div className="storage-provider-head">
        <span className="storage-provider-title">
          <strong>OneDrive</strong>
          <span className="section-meta">{account}</span>
        </span>
        <button type="button" className="link" onClick={() => void desk.signOutOneDrive().then(report)}>
          Sign out
        </button>
      </div>
      {folders === null ? (
        <div className="empty-actions">
          <Button small onClick={() => void open('')}>
            Choose a OneDrive folder
          </Button>
        </div>
      ) : (
        <>
          <p className="section-meta storage-note">
            {path ? `In ${path}` : 'Top of OneDrive — open a folder to use it.'}
          </p>
          {folders.length === 0 ? (
            <p className="section-meta storage-note">No subfolders here.</p>
          ) : (
            <ul className="folder-list">
              {folders.map((name) => (
                <li key={name}>
                  <Button small icon="folder" onClick={() => void open(path ? `${path}/${name}` : name)}>
                    {name}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {path && (
            <div className="empty-actions">
              <Button small onClick={() => void open(path.split('/').slice(0, -1).join('/'))}>
                Up
              </Button>
              <Button small variant="primary" onClick={() => choose({ kind: 'onedrive', path }, `OneDrive · ${path}`)}>
                Use this folder
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function GoogleDrivePanel({
  account,
  folders,
  load,
  choose,
  mode,
}: {
  account: string;
  folders: { id: string; name: string }[] | null;
  load: () => Promise<void>;
  choose: ChooseTarget;
  mode: 'connect' | 'open';
}) {
  const { desk } = useApp();
  const duplicateNames = new Set(
    (folders ?? []).filter((f, i, all) => all.some((other, j) => i !== j && other.name === f.name)).map((f) => f.name),
  );
  const create = () =>
    void desk.createGoogleDriveFolder().then((r) => {
      if (report(r)) choose({ kind: 'googledrive', path: r.value }, 'Google Drive · Notebook');
    });

  return (
    <div className="storage-provider">
      <div className="storage-provider-head">
        <span className="storage-provider-title">
          <strong>Google Drive</strong>
          <span className="section-meta">{account}</span>
        </span>
        <button type="button" className="link" onClick={() => void desk.signOutGoogleDrive().then(report)}>
          Sign out
        </button>
      </div>
      {folders === null ? (
        <div className="empty-actions">
          <Button small onClick={() => void load()}>
            Find Google Drive desks
          </Button>
          {mode === 'connect' && (
            <Button small onClick={create}>
              New Google Drive folder
            </Button>
          )}
        </div>
      ) : (
        <>
          {folders.length === 0 ? (
            <p className="section-meta storage-note">No Notebook folders found in Google Drive yet.</p>
          ) : (
            <>
              <p className="section-meta storage-note">Choose a folder:</p>
              <ul className="folder-list">
                {folders.map((folder) => {
                  const text = duplicateNames.has(folder.name) ? `${folder.name} · ${folder.id.slice(-6)}` : folder.name;
                  return (
                    <li key={folder.id}>
                      <Button
                        icon="folder"
                        small
                        onClick={() => choose({ kind: 'googledrive', path: folder.id }, `Google Drive · ${text}`)}
                      >
                        {text}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {mode === 'connect' && (
            <div className="empty-actions">
              <Button small onClick={create}>
                New Google Drive folder
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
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
  const [found, setFound] = useState<{ target: StorageTarget; label: string; preview: StoragePreview } | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [googleFolders, setGoogleFolders] = useState<{ id: string; name: string }[] | null>(null);
  const [oneDrivePath, setOneDrivePath] = useState('');
  const [oneDriveFolders, setOneDriveFolders] = useState<string[] | null>(null);
  const { data: sync } = useData(loadSync);

  const look = async (target: StorageTarget, label: string) => {
    setProblem('');
    setBusy(true);
    const result = await desk.previewStorage(target).finally(() => setBusy(false));
    if (!result.ok) return setProblem(result.problem.message);
    setFound({ target, label, preview: result.value });
  };
  const pick = async () => {
    const path = await shell.pickFolder();
    if (path) await look({ kind: 'folder', path }, path);
  };
  const loadGoogle = async () => {
    const result = await desk.listGoogleDriveFolders();
    if (report(result)) setGoogleFolders(result.value);
  };
  const openOneDrive = async (next: string) => {
    const result = await desk.listOneDriveFolders(next);
    if (!report(result)) return;
    setOneDrivePath(next);
    setOneDriveFolders(result.value);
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

  const googleAccount = settings.googleDriveAccount ?? null;
  const oneDriveAccount = settings.oneDriveAccount ?? null;

  return (
    <div className="storage-picker">
      {problem && <ErrorLine>{problem}</ErrorLine>}
      {found ? (
        <div className="import-preview">
          <strong className={found.target.kind === 'folder' ? 'mono storage-preview-name' : 'storage-preview-name'}>
            {found.label}
          </strong>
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
        <>
          <div className="empty-actions">
            <Button disabled={busy} icon="folder" onClick={() => void pick()}>
              Choose a synced folder
            </Button>
            {settings.googleDriveAvailable && !googleAccount && (
              <Button
                disabled={busy}
                onClick={() =>
                  void desk.signInGoogleDrive().then(async (r) => {
                    if (report(r)) await loadGoogle();
                  })
                }
              >
                Sign in to Google Drive
              </Button>
            )}
            {settings.oneDriveAvailable && !oneDriveAccount && (
              <Button
                disabled={busy}
                onClick={() =>
                  void desk.signInOneDrive().then(async (r) => {
                    if (report(r)) await openOneDrive('');
                  })
                }
              >
                Sign in to OneDrive
              </Button>
            )}
          </div>
          {settings.googleDriveAvailable && googleAccount && (
            <GoogleDrivePanel account={googleAccount} folders={googleFolders} load={loadGoogle} choose={(t, l) => void look(t, l)} mode={mode} />
          )}
          {settings.oneDriveAvailable && oneDriveAccount && (
            <OneDrivePanel
              account={oneDriveAccount}
              folders={oneDriveFolders}
              path={oneDrivePath}
              open={openOneDrive}
              choose={(t, l) => void look(t, l)}
            />
          )}
        </>
      )}
      {busy && (
        <p className="section-meta storage-status" role="status">
          {sync?.status === 'syncing' ? sync.progress?.text ?? 'Syncing…' : 'Working…'}
          {mode === 'connect' && found && ' You can keep working while this runs.'}
        </p>
      )}
    </div>
  );
}