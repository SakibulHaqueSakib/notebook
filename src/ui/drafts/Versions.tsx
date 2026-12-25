/** Kept versions: open one, or compare the text of two. */
import { useState } from 'react';
import type { DraftPage, FileDiff, KeptVersion } from '../../shared/types';
import { Button, Dialog, Empty, List, moment, notify, onPhone, plural, report, SectionHead, Tag, THIS_DEVICE, useApp } from '../parts';

function Remove({ id, version, onClose }: { id: string; version: KeptVersion; onClose: () => void }) {
  const { desk } = useApp();
  /** Local history has no room for it: ask once more. */
  const [forGood, setForGood] = useState(false);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    const result = await desk.removeDraftVersion(id, version.name, forGood);
    setBusy(false);
    if (!report(result)) return onClose();
    if (!result.value.removed) return setForGood(true);
    notify('Version removed.');
    onClose();
  };
  return (
    <Dialog label="Remove a kept version" onClose={onClose}>
      <div className="modal-header">
        <h2 className="modal-title">Remove “{version.label}”?</h2>
      </div>
      <div className="modal-body">
        <p role="status">
          {forGood
            ? 'It is too large for the older versions kept here. If you remove it now, it cannot be brought back.'
            : `The kept LaTeX files and PDF of ${moment(version.at)} leave your desk. They stay in this app’s history folder on ${THIS_DEVICE} for 90 days.`}
        </p>
      </div>
      <div className="modal-footer">
        <span />
        <span className="empty-actions">
          <Button data-autofocus onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={() => void remove()}>
            {forGood ? 'Remove for good' : 'Remove'}
          </Button>
        </span>
      </div>
    </Dialog>
  );
}

export function Versions({ page, onShow }: { page: DraftPage; onShow: (kept: string, tab: 'pdf' | 'files') => void }) {
  const { desk } = useApp();
  const versions = page.versions;
  const [chosen, setChosen] = useState<{ from?: string; to?: string }>({});
  const [removing, setRemoving] = useState<KeptVersion | null>(null);
  const [diff, setDiff] = useState<{ from: string; to: string; files: FileDiff[] }>();
  const there = (name: string | undefined) => versions.find((v) => v.name === name)?.name;
  const from = there(chosen.from) ?? versions[1]?.name;
  const to = there(chosen.to) ?? versions[0]?.name;

  if (!versions.length) return <Empty>No kept versions yet. {!page.found ? 'Keep one on the computer with the LaTeX folder: it comes over with the desk.' : '“Keep a version” saves the LaTeX files and the PDF as they are now.'}</Empty>;

  const compare = () => {
    if (!from || !to) return;
    void desk.compareDraftVersions(page.draft.id, from, to).then((result) => {
      if (report(result)) setDiff({ from, to, files: result.value });
    });
  };
  const pick = (label: string, value: string | undefined, key: 'from' | 'to') => (
    <label className="prop-field">
      <span className="prop-label">{label}</span>
      <select className="select" value={value} onChange={(e) => setChosen({ ...chosen, [key]: e.target.value })}>
        {versions.map((v) => (
          <option key={v.name} value={v.name}>
            {v.label} · {moment(v.at)}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className="draft-versions" tabIndex={0}>
      <List>
        {versions.map((v) => (
          <li key={v.name} className="version-row">
            <span className="version-name">
              <span className="version-label">{v.label}</span>
              <span className="section-meta num">
                {moment(v.at)} · {plural(v.files.length, 'file')}
              </span>
            </span>
            <span className="version-actions">
              {!onPhone && (
                <Button small onClick={() => onShow(v.name, 'files')} aria-label={`Files of ${v.label}`}>
                  Files
                </Button>
              )}
              {v.hasPdf && (
                <Button small onClick={() => onShow(v.name, 'pdf')} aria-label={`PDF of ${v.label}`}>
                  PDF
                </Button>
              )}
              <Button small variant="ghost" onClick={() => setRemoving(v)} aria-label={`Remove ${v.label}`}>
                Remove
              </Button>
            </span>
          </li>
        ))}
      </List>
      {!onPhone && versions.length === 1 && <p className="section-meta version-hint">Keep a second version to compare text changes.</p>}
      {removing && <Remove id={page.draft.id} version={removing} onClose={() => setRemoving(null)} />}
      {versions.length > 1 && (
        <div className="compare-section">
          <SectionHead title="Compare text files" />
          <div className="compare-bar">
            {pick('From', from, 'from')}
            {pick('To', to, 'to')}
            <Button disabled={!from || !to || from === to} onClick={compare}>
              Compare
            </Button>
          </div>
        </div>
      )}
      {diff && diff.from === from && diff.to === to && (
        <div className="diff-list">
          {!diff.files.length && <Empty>The text files are the same.</Empty>}
          {diff.files.map((file) => (
            <section key={file.file} className="diff-card">
              <h3 className="diff-file">
                <span className="mono diff-file-name">{file.file}</span>
                <Tag>{file.change}</Tag>
              </h3>
              <div className="diff-lines">
                {file.lines.map((line, i) => (
                  <div key={i} className={`diff-line diff-line--${line.kind}`}>
                    <span className="diff-sign" aria-hidden="true">
                      {{ same: ' ', add: '+', remove: '−', gap: '⋯' }[line.kind]}
                    </span>
                    {line.kind === 'add' && <ins>{line.text}</ins>}
                    {line.kind === 'remove' && <del>{line.text}</del>}
                    {line.kind === 'same' && <span>{line.text}</span>}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}