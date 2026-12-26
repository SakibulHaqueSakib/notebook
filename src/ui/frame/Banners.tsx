/** Problems that need the user, above every screen. */
import { useEffect, useState, type ReactNode } from 'react';
import type { Desk } from '../../shared/types';
import { dismissedBanners, forgetSolved } from './dismissed';
import {
  Button,
  copyText,
  Dialog,
  discardDraft,
  Icon,
  onPhone,
  plural,
  report,
  THIS_DEVICE,
  useApp,
  useData,
  useStuckDrafts,
  type Draft,
} from '../parts';

const loadSync = (desk: Desk) => desk.getSyncState();
function Banner({
  look,
  children,
  action,
  onClose,
}: {
  look: 'offline' | 'error' | 'conflict';
  children: ReactNode;
  action: ReactNode;
  onClose?: () => void;
}) {
  return (
    <div className={`status-banner status-banner--${look}`} role={look === 'error' ? 'alert' : 'status'}>
      <div className="status-banner-left">
        <Icon name="alert" small />
        <span>{children}</span>
      </div>
      <div className="status-banner-actions">
        {action}
        {onClose && (
          <button type="button" className="status-banner-close" aria-label="Close" title="Close" onClick={onClose}>
            <Icon name="close" small />
          </button>
        )}
      </div>
    </div>
  );
}

function Stuck({ drafts, onClose }: { drafts: Draft[]; onClose: () => void }) {
  const { go } = useApp();
  const [dropping, setDropping] = useState('');
  return (
    <Dialog label="Words not saved yet" onClose={onClose}>
      <div className="modal-header">
        <h2 className="modal-title">Words not saved yet</h2>
        <Button small onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="modal-body">
        {drafts.map((draft) => (
          <div key={draft.key} className="conflict-box">
            <p>
              <strong>{draft.title}</strong>
              {draft.problem ? `: ${draft.problem.message}` : ''}
            </p>
            <pre>{draft.text}</pre>
            <div className="empty-actions">
              <Button
                small
                variant="primary"
                onClick={() => {
                  go(draft.route);
                  onClose();
                }}
              >
                Open
              </Button>
              <Button small onClick={() => copyText(draft.text)}>
                Copy
              </Button>
              <Button
                small
                variant={dropping === draft.key ? 'danger' : undefined}
                onClick={() => (dropping === draft.key ? discardDraft(draft.key) : setDropping(draft.key))}
              >
                {dropping === draft.key ? 'Yes, drop these words' : 'Drop'}
              </Button>
            </div>
          </div>
        ))}
        {!drafts.length && <p>All saved.</p>}
      </div>
    </Dialog>
  );
}

export function Banners() {
  const { desk, route, go } = useApp();
  const { data: sync } = useData(loadSync);
  useEffect(() => { if (sync) forgetSolved(sync); }, [sync]);
  const stuck = useStuckDrafts();
  const [showStuck, setShowStuck] = useState(false);
  const [, setVersion] = useState(0);
  const syncNow = () => void desk.syncNow().then(report);
  const toSettings = (section: 'sync' | 'conflicts') => () => go({ screen: 'settings', section });
  const isShown = (key: string, text: string) => dismissedBanners.get(key) !== text;
  const close = (key: string, text: string) => () => {
    dismissedBanners.set(key, text);
    setVersion((v) => v + 1);
  };

  const offlineText = 'Offline. Everything here still works. Sync goes on when the storage is back.';
  const errorText = sync?.status === 'error' ? `Sync stopped.${sync.problem?.message ? ` ${sync.problem.message}` : ''}` : '';
  const removalsText = sync?.status === 'needsApproval' ? `Sync stopped before removing ${plural(sync.removals?.paths.length ?? 0, 'file')}.` : '';
  const conflictText = sync?.conflicts ? `${plural(sync.conflicts, 'sync conflict')}. Both copies were saved.` : '';

  return (
    <>
      {stuck.length > 0 && (
        <Banner
          look="error"
          action={
            <Button small onClick={() => setShowStuck(true)}>
              Show
            </Button>
          }
        >
          Some words are not saved yet. They are kept on {THIS_DEVICE}.
        </Banner>
      )}
      {showStuck && <Stuck drafts={stuck} onClose={() => setShowStuck(false)} />}
      {!onPhone && sync?.status === 'offline' && isShown('offline', offlineText) && (
        <Banner
          look="offline"
          onClose={close('offline', offlineText)}
          action={
            <Button small onClick={syncNow}>
              Retry sync
            </Button>
          }
        >
          {offlineText}
        </Banner>
      )}
      {sync?.status === 'error' && isShown('error', errorText) && (
        <Banner
          look="error"
          onClose={close('error', errorText)}
          action={
            <Button small onClick={toSettings('sync')}>
              Open sync settings
            </Button>
          }
        >
          {errorText}
        </Banner>
      )}
      {sync?.status === 'needsApproval' && isShown('needsApproval', removalsText + sync.removals?.runId) && (
        <Banner
          look="conflict"
          onClose={close('needsApproval', removalsText + sync.removals?.runId)}
          action={
            <Button small onClick={toSettings('sync')}>
              Review
            </Button>
          }
        >
          {removalsText}
        </Banner>
      )}
      {!!sync?.conflicts && !(route.screen === 'settings' && route.section === 'conflicts') && isShown('conflict', conflictText) && (
        <Banner
          look="conflict"
          onClose={close('conflict', conflictText)}
          action={
            <Button small onClick={toSettings('conflicts')}>
              Review conflict
            </Button>
          }
        >
          {conflictText}
        </Banner>
      )}
    </>
  );
}
