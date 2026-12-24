import { useEffect, useState } from 'react';
import type { Result, StoragePreview } from '../../shared/types';
import { Button, ErrorLine, notify, onPhone, plural, useApp } from '../parts';
import { Place } from './StoragePicker';

/** What bringing it in will do: the counts are of what then happens. */
function Counts({ download, differ }: StoragePreview) {
  if (!download && !differ) return <p>Nothing new in this copy.</p>;
  return (
    <>
      <p>{plural(download, 'file')} to bring in{differ > 0 && `, ${differ} changed on both sides`}.</p>
      {differ > 0 && <p>Where both changed, yours keeps its name. The one from the copy is saved beside it, as a conflict to look at.</p>}
      <p>What is newer here stays, and what you removed here stays removed. Nothing here is removed.</p>
    </>
  );
}

/** `file`: a copy that was given, not chosen here. */
export function CopyPicker({ firstRun = false, file: given, onDone }: { firstRun?: boolean; file?: string; onDone?: () => void }) {
  const { desk, shell } = useApp();
  const [found, setFound] = useState<{ file: string; preview: StoragePreview } | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(!!given);

  useEffect(() => {
    if (!given) return;
    let alive = true;
    void desk.previewCopy(given).then((result) => {
      if (!alive) return;
      setBusy(false);
      if (result.ok) setFound({ file: given, preview: result.value });
      else setProblem(result.problem.message);
    });
    return () => {
      alive = false;
    };
  }, [desk, given]);

  /** One thing at a time, with its problem in words. False also when the user went back. */
  const run = async (work: () => Promise<Result<unknown> | null>): Promise<boolean> => {
    setBusy(true);
    setProblem('');
    // The phone says in words why a file could not be fetched.
    const result = await work().catch((error: Error): Result<unknown> => ({ ok: false, problem: { code: 'storage', message: error.message } }));
    setBusy(false);
    if (result?.ok === false) setProblem(result.problem.message);
    return !!result?.ok;
  };
  const pick = () =>
    run(async () => {
      const file = await shell.pickCopy(false);
      if (!file) return null;
      const result = await desk.previewCopy(file);
      if (result.ok) setFound({ file, preview: result.value });
      return result;
    });
  const bring = async (folder: string | null) => {
    if (!found || !(await run(() => desk.bringCopy(found.file, folder)))) return;
    setFound(null);
    notify('Copy brought in.');
    onDone?.();
  };
  const save = async () => {
    const saved = await run(async () => {
      const file = await shell.pickCopy(true);
      return file ? desk.saveCopy(file) : null;
    });
    if (saved) notify('Copy saved.');
  };
  const nothing = found && !firstRun && !found.preview.download && !found.preview.differ;

  return (
    <div className="storage-picker">
      {problem && <ErrorLine>{problem}</ErrorLine>}
      {found ? (
        <div className="import-preview">
          <Counts {...found.preview} />
          <div className="empty-actions">
            {firstRun && !onPhone ? (
              <Place disabled={busy} onChoose={(folder) => void bring(folder)} />
            ) : (
              !nothing && (
                // On a phone the desk is always in the app's own folder: nothing to choose.
                <Button disabled={busy} variant="primary" onClick={() => void (firstRun ? shell.pickFolder() : Promise.resolve(null)).then(bring)}>
                  Bring in
                </Button>
              )
            )}
            <Button disabled={busy} onClick={() => (given ? onDone?.() : setFound(null))}>
              {nothing ? 'Close' : 'Cancel'}
            </Button>
          </div>
        </div>
      ) : given ? (
        !busy && <Button onClick={onDone}>Close</Button>
      ) : (
        <div className="empty-actions">
          {!firstRun && (
            <Button disabled={busy} onClick={() => void save()}>
              Save a copy
            </Button>
          )}
          <Button disabled={busy} onClick={() => void pick()}>
            Bring in a copy
          </Button>
        </div>
      )}
      {busy && <p className="section-meta" role="status">This can take a minute.</p>}
    </div>
  );
}
