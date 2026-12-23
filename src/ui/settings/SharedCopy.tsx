/** A copy of the desk that another app on the phone shared with this one. */
import { useEffect, useState } from 'react';
import { Button, Dialog, ErrorLine, report, useApp } from '../parts';
import { CopyPicker } from './CopyPicker';

export function SharedCopy({ firstRun }: { firstRun: boolean }) {
  const { desk } = useApp();
  const [copy, setCopy] = useState(window.sharedCopy);
  useEffect(() => {
    const came = () => setCopy(window.sharedCopy);
    window.addEventListener('sharedcopy', came);
    return () => window.removeEventListener('sharedcopy', came);
  }, []);
  if (!copy) return null;
  const close = () => {
    window.sharedCopy = undefined;
    setCopy(undefined);
  };
  return (
    <Dialog label="Bring in a copy" onClose={close}>
      <div className="modal-header">
        <h2 className="modal-title">Bring in a copy</h2>
      </div>
      <div className="modal-body">
        {copy.file ? (
          <CopyPicker
            key={copy.file}
            file={copy.file}
            firstRun={firstRun}
            onDone={() => {
              close();
              if (firstRun) void desk.getSettings().then(async ({ folder }) => folder && report(await desk.updateSettings({ setupDone: true })));
            }}
          />
        ) : (
          <>
            <ErrorLine>{copy.problem}</ErrorLine>
            <Button onClick={close}>Close</Button>
          </>
        )}
      </div>
    </Dialog>
  );
}
