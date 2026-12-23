import { useState } from 'react';
import type { StoragePreview } from '../../shared/types';
import { Button, ErrorLine, notify, report, useApp } from '../parts';
import { Place } from './StoragePicker';

export function CopyPicker({ firstRun = false, onDone }: { firstRun?: boolean; onDone?: () => void }) {
  const { desk, shell } = useApp();
  const [found, setFound] = useState<{ file: string; preview: StoragePreview } | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const pick = async () => {
    const file = await shell.pickCopy(false);
    if (!file) return;
    setBusy(true); setProblem('');
    const result = await desk.previewCopy(file).finally(() => setBusy(false));
    if (result.ok) setFound({ file, preview: result.value });
    else setProblem(result.problem.message);
  };
  const bring = async (folder: string | null) => {
    if (!found) return;
    setBusy(true); setProblem('');
    const result = await desk.bringCopy(found.file, folder).finally(() => setBusy(false));
    if (!result.ok) return setProblem(result.problem.message);
    setFound(null); notify('Copy brought in.'); onDone?.();
  };
  const save = async () => {
    const file = await shell.pickCopy(true);
    if (!file) return;
    setBusy(true);
    const result = await desk.saveCopy(file).finally(() => setBusy(false));
    if (report(result)) notify('Copy saved.');
  };
  return <div className="storage-picker">
    {problem && <ErrorLine>{problem}</ErrorLine>}
    {found ? <div className="import-preview">
      <p>{found.preview.download} files to bring in, {found.preview.differ} different. Both versions are kept.</p>
      {firstRun ? <Place disabled={busy} onChoose={folder => void bring(folder)} /> :
        <Button disabled={busy} variant="primary" onClick={() => void bring(null)}>Bring in</Button>}
      <Button disabled={busy} onClick={() => setFound(null)}>Cancel</Button>
    </div> : <div className="empty-actions">
      {!firstRun && <Button disabled={busy} onClick={() => void save()}>Save a copy</Button>}
      <Button disabled={busy} onClick={() => void pick()}>Bring in a copy</Button>
    </div>}
  </div>;
}
