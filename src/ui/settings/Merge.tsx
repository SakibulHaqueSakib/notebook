/** One note made of the two versions of a conflict, in one column: the user leaves out what they do not want. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { joined, mergedText, taken, type Proposal, type Side, type Take } from '../../core/mergeNotes';
import type { SyncConflict } from '../../shared/types';
import { Button, ErrorLine, report, useApp } from '../parts';
import { friendlyName, propertyName, readLine, shown } from './words';

/** One line as it reads. An empty one keeps its height. */
function Line({ text }: { text: string }) {
  const line = readLine(text);
  return (
    <span className={`merge-text${line.raw ? ' merge-raw' : ''}${line.heading ? ' merge-heading' : ''}`}>
      {line.raw ? line.text : line.text.split(/\*\*(.+?)\*\*/).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))}
      {!line.text && ' '}
    </span>
  );
}

export function Merge({ c, proposal, names, onBack }: {
  c: SyncConflict;
  proposal: Proposal;
  /** What the two versions are called: the first name and the other one. */
  names: readonly [string, string];
  onBack: () => void;
}) {
  const { desk } = useApp();
  const [omit, setOmit] = useState<ReadonlySet<number>>(new Set());
  const [tasks, setTasks] = useState<Record<number, Side>>({});
  const [properties, setProperties] = useState<Record<string, Take>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const name = (side: Side) => names[side === 'first' ? 0 : 1];

  async function save() {
    let text: string;
    try {
      text = mergedText(proposal, { omit, tasks, properties });
    } catch {
      return setProblem('These two cannot be put together here. Keep one version or both.');
    }
    setBusy(true);
    setProblem('');
    report(await desk.resolveConflict(c.id, 'merge', c.version, c.copyVersion, text).finally(() => setBusy(false)));
  }
  const radio = (group: string, checked: boolean, choose: () => void, side: Side | null, value: ReactNode) => (
    <label key={side ?? 'both'} className={`merge-line merge-only merge-only--${side ?? 'both'}`}>
      <input type="radio" name={`${c.id} ${group}`} checked={checked} onChange={choose} />
      <span className="merge-side">{side ? name(side) : 'Both'}</span>
      {value}
    </label>
  );
  const property = (text: string) => <span className="merge-text">{text}</span>;

  return (
    <li className="conflict">
      <div className="merge-head">
        <Button variant="ghost" icon="back" data-back onClick={onBack}>
          Back
        </Button>
        <h2 className="settings-heading" tabIndex={-1} ref={heading}>
          Merge: {friendlyName(c.path)}
        </h2>
      </div>
      <p className="conflict-why">Lines marked with a name are in that version only. Untick what you do not want.</p>
      <div className="merge-note">
        {proposal.properties.length > 0 && (
          <div className="merge-props">
            {proposal.properties.map(({ key, first, second, list, takes, preselected }) => {
              const chosen = properties[key] ?? preselected;
              const take = (value: Take) => () => setProperties((all) => ({ ...all, [key]: value }));
              return (
                <fieldset key={key} className="merge-choice">
                  <legend>{propertyName(key)}</legend>
                  {takes.includes('both') && radio(key, chosen === 'both', take('both'), null, property(shown(key, joined(first, second))))}
                  {radio(key, chosen === 'first', take('first'), 'first', property(shown(key, first)))}
                  {takes.includes('second') && radio(key, chosen === 'second', take('second'), 'second', property(shown(key, second)))}
                  {!takes.includes('second') ? (
                    <p className="conflict-why">
                      The value in {name('second')} ({shown(key, second)}) cannot be written into this note without damage. To have it, keep that version.
                    </p>
                  ) : list && !takes.includes('both') && <p className="conflict-why">The two together cannot be written into this note without damage.</p>}
                </fieldset>
              );
            })}
          </div>
        )}
        <div className="merge-body">
          {proposal.pieces.map((piece, i) => {
            if (piece.kind === 'same') return <div key={i} className="merge-line"><Line text={piece.text} /></div>;
            if (piece.kind === 'task') {
              const chosen = tasks[i] ?? piece.preselected;
              const take = (side: Side) => () => setTasks((all) => ({ ...all, [i]: side }));
              return (
                <fieldset key={i} className="merge-choice">
                  <legend>One task, two ways</legend>
                  {radio(String(i), chosen === 'first', take('first'), 'first', <Line text={piece.first} />)}
                  {radio(String(i), chosen === 'second', take('second'), 'second', <Line text={piece.second} />)}
                </fieldset>
              );
            }
            const look = `merge-line merge-only merge-only--${piece.side}`;
            // A heading or an empty line that goes with the lines under or beside it.
            if (piece.follows) {
              if (!taken(proposal.pieces, i, omit)) return null;
              if (!piece.text.trim()) return <div key={i} className="merge-line"> </div>;
              return (
                <div key={i} className={look}>
                  <span className="merge-side">{name(piece.side)}</span>
                  <Line text={piece.text} />
                </div>
              );
            }
            return (
              <label key={i} className={look}>
                <input
                  type="checkbox"
                  checked={!omit.has(i)}
                  onChange={() => setOmit((all) => {
                    const next = new Set(all);
                    if (!next.delete(i)) next.add(i);
                    return next;
                  })}
                />
                <span className="merge-side">{name(piece.side)}</span>
                <Line text={piece.text} />
              </label>
            );
          })}
        </div>
      </div>
      {problem && <ErrorLine>{problem}</ErrorLine>}
      <p className="conflict-why">Both versions stay in Older versions.</p>
      <div className="conflict-actions">
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          Save merged note
        </Button>
      </div>
    </li>
  );
}
