/** Bring in an Obsidian vault: look (nothing is written), run, then say what happened. */
import { useCallback, useEffect, useState } from 'react';
import type { Result, VaultCounts, VaultImportPreview, VaultImportReport, VaultItemKind, VaultProblem } from '../../shared/types';
import { Button, ErrorLine, useApp } from '../parts';

const KINDS: [VaultItemKind, string][] = [
  ['thoughts', 'Thoughts'],
  ['meetings', 'Meetings'],
  ['work', 'Work items'],
  ['papers', 'Papers'],
  ['toExplore', 'References to explore'],
  ['aiLog', 'AI log entries'],
  ['tasks', 'Tasks without a note'],
  ['highlights', 'Papers with highlights'],
  ['pictures', 'Pictures'],
];

function Counts({ title, counts }: { title: string; counts: VaultCounts }) {
  const some = KINDS.filter(([kind]) => counts[kind] > 0);
  return (
    <>
      <p>
        <strong>{title}</strong>
        {!some.length && ': nothing'}
      </p>
      <ul className="import-counts">
        {some.map(([kind, name]) => (
          <li key={kind} className="num">
            {name}: {counts[kind]}
          </li>
        ))}
      </ul>
    </>
  );
}

function Problems({ title, list }: { title: string; list: VaultProblem[] }) {
  if (!list.length) return null;
  return (
    <details open={list.length <= 5}>
      <summary>
        {title} ({list.length})
      </summary>
      <ul className="problem-list">
        {list.map((p, i) => (
          <li key={i}>
            <span className="mono">{p.path}</span>: {p.message}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** `source`: a vault already chosen, looked at right away. */
export function VaultImport({ source: chosen }: { source?: string }) {
  const { desk, shell } = useApp();
  const [preview, setPreview] = useState<VaultImportPreview | null>(null);
  const [done, setDone] = useState<VaultImportReport | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(!!chosen);

  const take = useCallback((result: Result<VaultImportPreview>) => {
    if (result.ok) setPreview(result.value);
    else setProblem(result.problem.message);
  }, []);
  useEffect(() => {
    if (chosen) void desk.previewVaultImport(chosen).then(take).finally(() => setBusy(false));
  }, [chosen, desk, take]);
  const look = async () => {
    const source = await shell.pickFolder();
    if (!source) return;
    setProblem('');
    setDone(null);
    setPreview(null);
    setBusy(true);
    take(await desk.previewVaultImport(source).finally(() => setBusy(false)));
  };
  const run = async () => {
    setProblem('');
    setBusy(true);
    const result = await desk.runVaultImport(preview!.source).finally(() => setBusy(false));
    if (!result.ok) return setProblem(result.problem.message);
    setPreview(null);
    setDone(result.value);
  };

  return (
    <div>
      {problem && <ErrorLine>{problem}</ErrorLine>}
      {preview && (
        <div className="import-preview">
          <p className="mono">{preview.source}</p>
          <Counts title="Will be brought in" counts={preview.toAdd} />
          {KINDS.some(([k]) => preview.alreadyThere[k]) && <Counts title="Already here" counts={preview.alreadyThere} />}
          <Problems title="Problems" list={preview.problems} />
          <div className="empty-actions">
            <Button variant="primary" disabled={busy} onClick={() => void run()}>
              Bring these in
            </Button>
            <Button disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {done && (
        <div className="import-preview" role="status">
          <Counts title="Brought in" counts={done.added} />
          {KINDS.some(([k]) => done.alreadyThere[k]) && <Counts title="Already here" counts={done.alreadyThere} />}
          <Problems title="Left out" list={done.leftOut} />
          <Problems title="Problems" list={done.problems} />
        </div>
      )}
      {busy ? (
        <p className="section-meta" role="status">
          Working…
        </p>
      ) : (
        !preview && (
          <Button icon="folder" onClick={() => void look()}>
            Choose the vault folder
          </Button>
        )
      )}
    </div>
  );
}
