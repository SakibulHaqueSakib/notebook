/** Both sides changed a note. Show both; the user keeps one or both. */
import type { ConflictChoice, Desk, SyncConflict } from '../../shared/types';
import { ago, Button, Empty, ErrorLine, Loading, report, Screen, useApp, useData } from '../parts';
import { friendlyName } from './words';

const loadConflicts = (desk: Desk) => desk.listConflicts();

/** Lines that the other version does not have are marked. */
function Pane({ title, meta, text, other }: { title: string; meta: string; text: string; other: string }) {
  const there = new Set(other.split(/\r?\n/));
  return (
    <section className="diff-pane" aria-label={title}>
      <div className="diff-pane-head">
        <div className="diff-pane-title">{title}</div>
        <div className="diff-pane-meta">{meta}</div>
      </div>
      {/* Reachable by keyboard, so a long version can be scrolled. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <div className="diff-body" tabIndex={0}>
        {text.split(/\r?\n/).map((line, i) => (
          <div key={i} className={line && !there.has(line) ? 'diff-line diff-line--changed' : 'diff-line'}>
            {line || ' '}
          </div>
        ))}
      </div>
    </section>
  );
}

function Conflict({ c }: { c: SyncConflict }) {
  const { desk } = useApp();
  // A copy by hand: nothing was synced, and yours kept the name.
  const byHand = c.device === 'copy';
  const other = byHand ? 'the copy' : c.device;
  const keep = (choice: ConflictChoice) => void desk.resolveConflict(c.id, choice, c.version, c.copyVersion).then(report);
  return (
    <li className="conflict">
      <h2 className="settings-heading">{friendlyName(c.path)}</h2>
      <div className="diff-grid">
        <Pane title={byHand ? 'Your version' : 'Synced version'} meta="Kept under the first name" text={c.text} other={c.copyText} />
        <Pane title={`Version from ${other}`} meta={`Saved as a copy ${ago(c.at)}`} text={c.copyText} other={c.text} />
      </div>
      <div className="conflict-actions">
        <Button variant="primary" onClick={() => keep('both')}>
          Keep both
        </Button>
        <Button onClick={() => keep('original')}>{byHand ? 'Keep yours' : 'Keep the synced one'}</Button>
        <Button onClick={() => keep('copy')}>Keep the one from {other}</Button>
      </div>
    </li>
  );
}

export function Conflicts() {
  const { go } = useApp();
  const { data, failed } = useData(loadConflicts);
  return (
    <Screen
      title="Sync conflicts"
      subtitle={data && `${data.length} changed in two places`}
      actions={
        <Button variant="ghost" icon="back" onClick={() => go({ screen: 'settings' })}>
          Settings
        </Button>
      }
    >
      {!data && !failed && <Loading />}
      {failed && <ErrorLine>The conflicts could not be read.</ErrorLine>}
      {!!data?.length && (
        <p className="conflict-banner-box">
          <strong>Nothing was deleted.</strong> Both versions are here until you choose. A version you do not keep goes to
          local history.
        </p>
      )}
      <ul className="conflict-list">
        {data?.map((c) => (
          <Conflict key={c.id} c={c} />
        ))}
      </ul>
      {data?.length === 0 && <Empty>No conflicts.</Empty>}
    </Screen>
  );
}
