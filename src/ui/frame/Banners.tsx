/** Problems that need the user, above every screen. */
import { useState, type ReactNode } from 'react';
import type { Desk } from '../../shared/types';
import {
  Button,
  Dialog,
  discardDraft,
  Icon,
  notify,
  plural,
  report,
  useApp,
  useData,
  useStuckDrafts,
  type Draft,
} from '../parts';

const loadSync = (desk: Desk) => desk.getSyncState();

function Banner({ look, children, action }: { look: 'offline' | 'error' | 'conflict'; children: ReactNode; action: ReactNode }) {
  return (
    <div className={`status-banner status-banner--${look}`} role={look === 'error' ? 'alert' : 'status'}>
      <div className="status-banner-left">
        <Icon name="alert" small />
        <span>{children}</span>
      </div>
      <div className="status-banner-actions">{action}</div>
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
              <Button small onClick={() => void navigator.clipboard.writeText(draft.text).then(() => notify('Copied.'))}>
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
  const stuck = useStuckDrafts();
  const [showStuck, setShowStuck] = useState(false);
  const syncNow = () => void desk.syncNow().then(report);
  const toSettings = (section: 'sync' | 'conflicts') => () => go({ screen: 'settings', section });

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
          Some words are not saved yet. They are kept on this computer.
        </Banner>
      )}
      {showStuck && <Stuck drafts={stuck} onClose={() => setShowStuck(false)} />}
      {sync?.status === 'offline' && (
        <Banner
          look="offline"
          action={
            <Button small onClick={syncNow}>
              Retry sync
            </Button>
          }
        >
          Offline. Everything here still works. Sync goes on when the storage is back.
        </Banner>
      )}
      {sync?.status === 'error' && (
        <Banner
          look="error"
          action={
            <Button small onClick={toSettings('sync')}>
              Open sync settings
            </Button>
          }
        >
          Sync stopped. {sync.problem?.message}
        </Banner>
      )}
      {sync?.status === 'needsApproval' && (
        <Banner
          look="conflict"
          action={
            <Button small onClick={toSettings('sync')}>
              Review
            </Button>
          }
        >
          Sync stopped before removing {plural(sync.removals?.paths.length ?? 0, 'file')}.
        </Banner>
      )}
      {!!sync?.conflicts && !(route.screen === 'settings' && route.section === 'conflicts') && (
        <Banner
          look="conflict"
          action={
            <Button small onClick={toSettings('conflicts')}>
              Review conflict
            </Button>
          }
        >
          {plural(sync.conflicts, 'sync conflict')}. Both copies were saved.
        </Banner>
      )}
    </>
  );
}
