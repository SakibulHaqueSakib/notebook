/** Both sides changed a note. Show both; the user keeps one or both. */
import type { ConflictChoice, Desk, SyncConflict } from '../../shared/types';
import { ago, Button, Empty, ErrorLine, Loading, report, Screen, THIS_DEVICE, useApp, useData } from '../parts';
import { friendlyName, readable } from './words';

const loadConflicts = (desk: Desk) => desk.listConflicts();

/** Properties by name, then the words. What the other version does not have is marked. */
function Pane({ title, meta, path, text, other }: { title: string; meta: string; path: string; text: string; other: string }) {
  const { properties, words } = readable(path, text, other);
  const there = new Set(readable(path, other, text).words.split(/\r?\n/));
  return (
    <section className="diff-pane" aria-label={title}>
      <div className="diff-pane-head">
        <div className="diff-pane-title">{title}</div>
        <div className="diff-pane-meta">{meta}</div>
      </div>
      {/* Reachable by keyboard, so a long version can be scrolled. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <div className="diff-body" tabIndex={0}>
        {properties.length > 0 && (
          <dl className="diff-props">
            {properties.map(({ key, label, value, changed }) => (
              <div key={key} className={changed ? 'diff-line--changed' : undefined}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {words.split(/\r?\n/).map((line, i) => (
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
  const keep = (choice: ConflictChoice) => void desk.resolveConflict(c.id, choice, c.version, c.copyVersion).then(report);
  if (c.twin) {
    const folder = (path: string) => path.slice(0, path.lastIndexOf('/'));
    const name = (path: string) => (folder(c.path) === folder(c.copyPath) ? friendlyName(path.slice(folder(path).length + 1)) : friendlyName(path));
    const [first, second] = [name(c.path), name(c.copyPath)];
    return (
      <li className="conflict">
        <h2 className="settings-heading">
          One note, two names: {first} and {second}
        </h2>
        <p className="conflict-why">
          It was renamed in one place, and changed or renamed in another.
          {c.text === c.copyText && ' Only the names differ.'} Keep both makes two separate notes.
        </p>
        <div className="diff-grid">
          <Pane title={first} meta={`Saved on ${THIS_DEVICE} ${ago(c.twin.at)}`} path={c.path} text={c.text} other={c.copyText} />
          <Pane title={second} meta={`Saved on ${THIS_DEVICE} ${ago(c.at)}`} path={c.copyPath} text={c.copyText} other={c.text} />
        </div>
        <div className="conflict-actions">
          <Button onClick={() => keep('original')}>Keep this one: {first}</Button>
          <Button onClick={() => keep('copy')}>Keep that one: {second}</Button>
          <Button onClick={() => keep('both')}>Keep both</Button>
        </div>
      </li>
    );
  }
  // A copy by hand: nothing was synced, and yours kept the name.
  const byHand = c.device === 'copy';
  const other = byHand ? 'the copy' : c.device;
  return (
    <li className="conflict">
      <h2 className="settings-heading">{friendlyName(c.path)}</h2>
      <div className="diff-grid">
        <Pane title={byHand ? 'Your version' : 'Synced version'} meta="Kept under the first name" path={c.path} text={c.text} other={c.copyText} />
        <Pane title={`Version from ${other}`} meta={`Saved as a copy ${ago(c.at)}`} path={c.path} text={c.copyText} other={c.text} />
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
          Older versions.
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
