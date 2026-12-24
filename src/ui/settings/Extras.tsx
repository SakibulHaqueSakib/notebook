/** Settings → Extras, and the same as a step of the first run: programs that two features need. */
import { useState, type ReactNode } from 'react';
import type { WorkspaceSettings } from '../../shared/types';
import { Button, Dialog, DOCLING_SIZE, ErrorLine, latexSize, latexWords, Loading, notify, report, useApp, useDocling, useLatex } from '../parts';
import { Row, Section } from './parts';

function Remove({ name, frees, onRemove, onClose }: { name: string; frees: string; onRemove: () => void; onClose: () => void }) {
  return (
    <Dialog label={`Remove ${name}`} onClose={onClose}>
      <div className="modal-header">
        <h2 className="modal-title">Remove {name}?</h2>
      </div>
      <div className="modal-body">
        <p>Only what this app installed goes.{frees ? ` It frees about ${frees}.` : ''} You can install it again.</p>
      </div>
      <div className="modal-footer">
        <span />
        <span className="empty-actions">
          <Button data-autofocus onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            onClick={() => {
              onClose();
              onRemove();
            }}
          >
            Remove
          </Button>
        </span>
      </div>
    </Dialog>
  );
}

function Latex() {
  const { status, working, install, add, cancel, remove } = useLatex();
  const [asking, setAsking] = useState(false);
  const partOnly = !!status?.ready && status.missing.length > 0;
  const offerInstall = !!status && !working && status.canInstall && (!status.ready || (partOnly && !status.installed));
  return (
    <>
      <Row
        label="LaTeX"
        help={
          status && (
            <>
              Makes the PDF of a draft. {working ? (status.progress || 'Working…') : latexWords(status)}
              {offerInstall && <> {latexSize(status)}</>}
            </>
          )
        }
      >
        {offerInstall && <Button onClick={() => void install()}>Install LaTeX</Button>}
        {status && !working && partOnly && status.installed && <Button onClick={() => void add('synctex')}>Add synctex</Button>}
        {status?.installing && <Button aria-label="Cancel installing LaTeX" onClick={cancel}>Cancel</Button>}
        {status?.installed && !working && <Button onClick={() => setAsking(true)}>Remove LaTeX</Button>}
      </Row>
      {!working && status?.problem && <ErrorLine>{status.problem}</ErrorLine>}
      {asking && <Remove name="LaTeX" frees={status?.disk ? `${Math.round(status.disk / 1e6)} MB` : ''} onRemove={() => void remove()} onClose={() => setAsking(false)} />}
    </>
  );
}

export function Extras({ settings }: { settings: WorkspaceSettings }) {
  const { desk, shell } = useApp();
  const { status, installing, install, cancel, remove } = useDocling();
  const [asking, setAsking] = useState(false);
  const reading = !installing && !!status?.working;
  const own = settings.doclingPath;
  const state = !status ? '' : installing ? 'Installing…' : reading ? 'Reading a paper…'
    : status.installed ? `Installed${status.version ? ', version ' + status.version : ''}.` : own ? 'Not found.' : `Not installed. ${DOCLING_SIZE}`;
  return (
    <Section title="Extras" icon="plus" about="Two features need other programs. They are downloaded from their makers when you press Install, and used on this computer only.">
      <Latex />
      <Row label="Docling" help={`Reads full papers for AI agents. ${state}`}>
        {status && !own && !status.installed && <Button disabled={installing || reading} onClick={() => void install()}>Install Docling</Button>}
        {(installing || reading) && <Button aria-label="Cancel Docling" onClick={cancel}>Cancel</Button>}
        {status?.own && !installing && !reading && <Button onClick={() => setAsking(true)}>Remove Docling</Button>}
      </Row>
      {(installing || reading) && <pre className="section-meta" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{status?.progress}</pre>}
      {!installing && !reading && !own && status && !status.installed && status.own && <ErrorLine>The last installation was not finished.</ErrorLine>}
      <Row label="Your own Docling" help={own ? <span className="mono">{own}</span> : 'Optional. Use a Docling you installed yourself.'}>
        <Button onClick={() => void shell.pickProgram().then(async file => { if (file) report(await desk.updateSettings({ doclingPath: file })); })}>Choose program</Button>
        {own && <Button onClick={() => void desk.updateSettings({ doclingPath: null }).then(report)}>Stop using it</Button>}
      </Row>
      <Row label="Linked PDF folder" help={settings.linkedPdfFolder || 'Optional Zotero linked attachment base folder.'}>
        <Button onClick={() => void shell.pickFolder().then(async folder => { if (folder) report(await desk.updateSettings({ linkedPdfFolder: folder })); })}>Choose folder</Button>
      </Row>
      {asking && <Remove name="Docling" frees="8 GB" onRemove={() => void remove()} onClose={() => setAsking(false)} />}
    </Section>
  );
}

/** One line of the first run. Without `onTick` there is nothing to choose. */
function Extra({ name, about, ticked, onTick }: { name: string; about: string; ticked: boolean; onTick?: (ticked: boolean) => void }) {
  const words: ReactNode = (
    <span>
      <span className="choice-title">{name}</span>
      <span className="choice-desc">{about}</span>
    </span>
  );
  if (!onTick) return <div className="choice-item choice-item--still">{words}</div>;
  return (
     
    <label className={ticked ? 'choice-item is-selected' : 'choice-item'}>
      <input type="checkbox" className="choice-radio" checked={ticked} onChange={(e) => onTick(e.target.checked)} />
      {words}
    </label>
  );
}

export function ExtrasStep({ onBack, onNext }: { onBack?: () => void; onNext: () => void }) {
  const latex = useLatex();
  const docling = useDocling();
  // Linux and Mac users who write LaTeX mostly have one.
  const [wantLatex, setWantLatex] = useState(navigator.platform.startsWith('Win'));
  const [wantDocling, setWantDocling] = useState(false);
  const [l, d] = [latex.status, docling.status];
  const canLatex = !!l && !l.ready && l.canInstall && !latex.working;
  const canDocling = !!d && !d.installed && !docling.installing;
  const [takeLatex, takeDocling] = [canLatex && wantLatex, canDocling && wantDocling];
  const some = takeLatex || takeDocling;
  const go = () => {
    if (takeLatex) void latex.install();
    if (takeDocling) void docling.install();
    if (some) notify('Installing goes on while you work. Settings, under Extras, shows how far it is.');
    onNext();
  };
  return (
    <>
      <h1 className="settings-heading">Extras</h1>
      <p className="settings-desc">Two features need other programs. You can also install them later in Settings, under Extras.</p>
      {l && d ? (
        <fieldset className="choice-list">
          <legend className="sr-only">Extras to install</legend>
          <Extra
            name="LaTeX"
            about={`Makes PDFs of the papers you write. ${latex.working ? (l.progress || 'Being installed.') : latexWords(l)}${canLatex ? ' ' + latexSize(l) : ''}`}
            ticked={wantLatex}
            onTick={canLatex ? setWantLatex : undefined}
          />
          <Extra
            name="Docling"
            about={`Reads full papers for AI agents. ${docling.installing ? 'Being installed.' : d.installed ? `Already installed${d.version ? ', version ' + d.version : ''}.` : `Not installed. ${DOCLING_SIZE}`}`}
            ticked={wantDocling}
            onTick={canDocling ? setWantDocling : undefined}
          />
        </fieldset>
      ) : (
        <Loading />
      )}
      <div className="firstrun-foot">
        {onBack ? <Button onClick={onBack}>Back</Button> : <span />}
        <span className="empty-actions">
          {some && <Button onClick={onNext}>Skip</Button>}
          <Button variant="primary" disabled={!l || !d} onClick={go}>
            {some ? 'Install and continue' : 'Continue'}
          </Button>
        </span>
      </div>
    </>
  );
}
