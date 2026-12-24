/** Choose where to sync: look first (counts), then confirm. Also used to fetch a desk on first run. */
import { useEffect, useState } from 'react';
import { MiB } from '../../shared/media';
import type { Desk, StoragePreview, StorageTarget, WorkspaceSettings } from '../../shared/types';
import { Button, ErrorLine, flushAll, onPhone, plural, report, THIS_DEVICE, useApp, useData } from '../parts';
import { friendlyName } from './words';

const formatSize = (bytes: number) =>
  bytes < MiB ? `${Math.max(1, Math.ceil(bytes / 1024))} KB` : `${(bytes / MiB).toFixed(1)} MB`;

type ChooseTarget = (target: StorageTarget, label: string) => void;

function OneDrivePanel({
  account,
  desks,
  folders,
  path,
  open,
  choose,
}: {
  account: string;
  desks: string[] | null;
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
      {desks && desks.length > 0 && (
        <>
          <p className="section-meta storage-note">Desks found in OneDrive:</p>
          <ul className="folder-list">
            {desks.map((folder) => (
              <li key={folder}>
                <Button small variant="primary" icon="folder" onClick={() => choose({ kind: 'onedrive', path: folder }, `OneDrive · ${folder}`)}>
                  {folder}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {folders === null ? (
        <div className="empty-actions">
          <Button small onClick={() => void open('')}>
            Choose a OneDrive folder
          </Button>
        </div>
      ) : (
        <>
          <p className="section-meta storage-note">
            {path ? `In ${path}` : desks?.length ? 'Or browse folders:' : 'Top of OneDrive — open a folder to use it.'}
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

/** Before a desk is made or opened in a folder: what the user should know about that place. */
export function useWarned(then: (folder: string) => void) {
  const { desk } = useApp();
  const [asked, setAsked] = useState<{ folder: string; warnings: string[] } | null>(null);
  const choose = async (folder: string) => {
    const result = await desk.checkPlace(folder, false);
    if (!report(result)) return;
    if (result.value.length) setAsked({ folder, warnings: result.value });
    else then(folder);
  };
  const box = asked && (
    <div className="conflict-box" role="alert">
      <p className="mono">{asked.folder}</p>
      {asked.warnings.map((warning) => (
        <p key={warning}>{warning}</p>
      ))}
      <div className="empty-actions">
        <Button
          variant="primary"
          onClick={() => {
            setAsked(null);
            then(asked.folder);
          }}
        >
          Use it anyway
        </Button>
        <Button onClick={() => setAsked(null)}>Cancel</Button>
      </div>
    </div>
  );
  return { choose, box };
}

/** Choose a folder that holds a desk. */
export function PickDesk({ onChoose }: { onChoose: (folder: string) => void }) {
  const { shell } = useApp();
  const { choose, box } = useWarned(onChoose);
  return (
    box ?? (
      <div className="empty-actions">
        <Button variant="primary" icon="folder" onClick={() => void shell.pickFolder().then((folder) => (folder ? choose(folder) : undefined))}>
          Choose the desk folder
        </Button>
      </div>
    )
  );
}

/** The storage holds a desk that is not this one: open that one here, into a folder of its own. */
export function OtherDesk({ target, onDone }: { target: StorageTarget; onDone?: () => void }) {
  const { desk, shell } = useApp();
  const [lacking, setLacking] = useState<string[] | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const look = async () => {
    setProblem('');
    setBusy(true);
    const result = await desk.compareDesk(target).finally(() => setBusy(false));
    if (result.ok) setLacking(result.value);
    else setProblem(result.problem.message);
  };
  const open = async (folder: string) => {
    setProblem('');
    setBusy(true);
    try {
      await flushAll();
      const result = await desk.openSyncedDesk(target, folder);
      if (!result.ok) return setProblem(result.problem.message);
      onDone?.();
    } catch {
      setProblem('Some words are not saved yet. Save them first.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="other-desk">
      {problem && <ErrorLine>{problem}</ErrorLine>}
      {lacking === null ? (
        <Button disabled={busy} onClick={() => void look()}>
          Open that desk here
        </Button>
      ) : (
        <>
          {lacking.length ? (
            <>
              <p>
                The desk you have open has {plural(lacking.length, 'note or file', 'notes or files')} that the other one lacks or has with other words.
                Nothing is merged by itself.
              </p>
              <ul className="problem-list">
                {lacking.slice(0, 10).map((rel) => (
                  <li key={rel}>{friendlyName(rel)}</li>
                ))}
                {lacking.length > 10 && <li>and {lacking.length - 10} more</li>}
              </ul>
            </>
          ) : (
            <p>The other desk has every note and file of the one you have open.</p>
          )}
          {onPhone ? (
            <>
              <p>The desk you had open stays on this phone, untouched. Save a copy first if you want to keep its notes.</p>
              <div className="empty-actions">
                <Button variant="primary" disabled={busy} onClick={() => void shell.pickFolder().then((folder) => { if (folder) void open(folder); })}>
                  Open that desk on this phone
                </Button>
                <Button disabled={busy} onClick={() => setLacking(null)}>
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <>
              <p>The folder of the desk you have open is not touched. Where should the other one go?</p>
              <Place disabled={busy} onChoose={(folder) => void open(folder)} />
              <Button disabled={busy} onClick={() => setLacking(null)}>
                Cancel
              </Button>
            </>
          )}
        </>
      )}
      {busy && <p className="section-meta" role="status">This can take a minute.</p>}
    </div>
  );
}

/** The place for a new desk: the suggested folder (made if it is not there), or another one. */
export function Place({ disabled, onChoose }: { disabled?: boolean; onChoose: (folder: string) => void }) {
  const { shell } = useApp();
  const [suggested, setSuggested] = useState('');
  const { choose, box } = useWarned(onChoose);
  useEffect(() => {
    void shell.suggestedFolder().then(setSuggested);
  }, [shell]);
  if (box) return box;
  return (
    <div className="place">
      <p className="mono">{suggested}</p>
      <div className="empty-actions">
        <Button variant="primary" disabled={disabled || !suggested} onClick={() => void choose(suggested)}>
          Use this folder
        </Button>
        <Button disabled={disabled} onClick={() => void shell.pickFolder().then((folder) => (folder ? choose(folder) : undefined))}>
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
  /** The storage that was looked at and holds another desk. */
  const [other, setOther] = useState<StorageTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [googleFolders, setGoogleFolders] = useState<{ id: string; name: string }[] | null>(null);
  const [oneDriveBrowse, setOneDriveBrowse] = useState<{ account: string; path: string; folders: string[] | null; desks: string[] | null } | null>(null);
  const [downloading, setDownloading] = useState(false);
  const { data: sync } = useData(loadSync);

  const googleAccount = settings.googleDriveAccount ?? null;
  const oneDriveAccount = settings.oneDriveAccount ?? null;
  const activeOneDrive = oneDriveAccount && oneDriveBrowse?.account === oneDriveAccount ? oneDriveBrowse : null;
  const oneDrivePath = activeOneDrive?.path ?? '';
  const oneDriveFolders = activeOneDrive?.folders ?? null;
  const oneDriveDesks = activeOneDrive?.desks ?? null;

  const look = async (target: StorageTarget, label: string) => {
    setProblem('');
    setOther(null);
    setBusy(true);
    const result = await (mode === 'open' ? desk.previewDesk(target) : desk.previewStorage(target)).finally(() => setBusy(false));
    if (!result.ok) {
      if (result.problem.code === 'otherDesk') setOther(target);
      return setProblem(result.problem.message);
    }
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
  const openOneDrive = async (next: string, account = oneDriveAccount) => {
    const [foldersResult, desksResult] = await Promise.all([
      desk.listOneDriveFolders(next),
      oneDriveDesks === null ? desk.findOneDriveDesks() : Promise.resolve(null),
    ]);
    if (!report(foldersResult)) return;
    if (account) {
      setOneDriveBrowse((prev) => ({
        account,
        path: next,
        folders: foldersResult.value,
        desks: desksResult?.ok ? desksResult.value : (prev?.account === account ? prev.desks : null),
      }));
    }
  };
  /** `folder`: where the copy goes on this device, for `open`. */
  const confirm = async (folder?: string) => {
    const { target } = found!;
    setProblem('');
    setBusy(true);
    if (mode === 'open') {
      setDownloading(true);
      await flushAll().catch(() => undefined);
    }
    const result = await (mode === 'open' ? desk.openSyncedDesk(target, folder!) : desk.connectStorage(target)).finally(() => {
      setBusy(false);
      setDownloading(false);
    });
    if (!result.ok) return setProblem(result.problem.message);
    setFound(null);
    onDone?.();
  };

  useEffect(() => {
    if (!oneDriveAccount || mode !== 'open' || oneDriveFolders !== null) return;
    let alive = true;
    void Promise.all([desk.listOneDriveFolders(''), desk.findOneDriveDesks()]).then(([foldersResult, desksResult]) => {
      if (!alive) return;
      if (foldersResult.ok) {
        setOneDriveBrowse({
          account: oneDriveAccount,
          path: '',
          folders: foldersResult.value,
          desks: desksResult.ok ? desksResult.value : [],
        });
      }
    });
    return () => { alive = false; };
  }, [desk, mode, oneDriveAccount, oneDriveFolders]);

  const openSummary = (preview: StoragePreview) => {
    if (preview.remoteIsNew) return 'There is no desk in this folder.';
    const what = preview.notes !== undefined && preview.bytes !== undefined
      ? `${plural(preview.notes, 'note')} (${plural(preview.download, 'file')}, ${formatSize(preview.bytes)})`
      : preview.bytes !== undefined
        ? `${plural(preview.download, 'file')} (${formatSize(preview.bytes)})`
        : plural(preview.download, 'file');
    return onPhone
      ? `${what} to bring to ${THIS_DEVICE}.`
      : `${what} to bring to ${THIS_DEVICE}. Where should your copy go? It is kept in step with the one above.`;
  };

  return (
    <div className="storage-picker">
      {problem && <ErrorLine>{problem}</ErrorLine>}
      {other && <OtherDesk key={'path' in other ? other.path : other.kind} target={other} onDone={() => { setOther(null); setProblem(''); onDone?.(); }} />}
      {found ? (
        <div className="import-preview">
          <strong className={found.target.kind === 'folder' ? 'mono storage-preview-name' : 'storage-preview-name'}>
            {found.label}
          </strong>
          {mode === 'open' ? (
            <>
              <p>{openSummary(found.preview)}</p>
              {!found.preview.remoteIsNew && !onPhone && <Place disabled={busy} onChoose={(folder) => void confirm(folder)} />}
            </>
          ) : (
            <p>
              {plural(found.preview.upload, 'file')} to send, {found.preview.download} to get, {found.preview.differ} different
              on both sides (both versions are kept). Nothing is removed.
            </p>
          )}
          <div className="empty-actions">
            {mode === 'open' && onPhone && !found.preview.remoteIsNew && !downloading && (
              <Button variant="primary" disabled={busy} onClick={() => void shell.pickFolder().then((folder) => { if (folder) void confirm(folder); })}>
                Download
              </Button>
            )}
            {mode === 'connect' && (
              <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
                Connect
              </Button>
            )}
            {downloading ? (
              <Button onClick={() => void desk.cancelDownload().then(report)}>
                Cancel download
              </Button>
            ) : (
              <Button disabled={busy} onClick={() => { setFound(null); setProblem(''); }}>
                Cancel
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="empty-actions">
            {!onPhone && (
              <Button disabled={busy} icon="folder" onClick={() => void pick()}>
                Choose a synced folder
              </Button>
            )}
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
                    if (report(r)) await openOneDrive('', r.value);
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
              desks={oneDriveDesks}
              folders={oneDriveFolders}
              path={oneDrivePath}
              open={openOneDrive}
              choose={(t, l) => void look(t, l)}
            />
          )}
        </>
      )}
      {busy && (
        <div className="storage-progress" role="status">
          <p className="section-meta storage-status">
            {sync?.status === 'syncing' ? sync.progress?.text ?? 'Syncing…' : 'Working…'}
            {mode === 'connect' && found && ' You can keep working while this runs.'}
          </p>
          {downloading && sync?.status === 'syncing' && sync.progress && sync.progress.total > 0 && (
            <progress
              className="sync-progress"
              value={sync.progress.completed}
              max={sync.progress.total}
              aria-label="Download progress"
            />
          )}
        </div>
      )}
    </div>
  );
}