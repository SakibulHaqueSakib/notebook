/** One draft: title, details, edits and notes on one side; PDF, files or kept versions on the other. */
import { useCallback, useRef, useState, type FormEvent } from 'react';
import type { Desk, DraftPage, EditPlace, NoteId, Result, WorkItem } from '../../shared/types';
import {
  Button,
  DateInput,
  Dialog,
  Editor,
  Empty,
  ErrorLine,
  Loading,
  Field,
  List,
  moment,
  noteDraft,
  notify,
  onPhone,
  report,
  Screen,
  SectionHead,
  Segmented,
  shortDate,
  Splitter,
  TaskRow,
  useApp,
  useData,
  usePane,
} from '../parts';
import { NoteMenu } from '../screens/NoteParts';
import { Files } from './Files';
import { Pdf } from './Pdf';
import { Versions } from './Versions';
import { ENGINES, KINDS, placeWords, STATUSES } from './words';

type Tab = 'pdf' | 'files' | 'versions';
interface View {
  tab: Tab;
  place: EditPlace | null;
  kept: string | null;
}

const loadWork = (desk: Desk) => desk.listWork();

export function DraftPageView({ id }: { id: NoteId }) {
  const { go, route } = useApp();
  const load = useCallback((d: Desk) => d.getDraft(id), [id]);
  const { data: page, failed } = useData(load);
  const work = useData(loadWork).data;
  const cols = usePane('draft:cols', { mode: 'ratio', defaultSize: 0.34, min: 250, otherMin: 360 });
  const leftSplit = usePane('draft:leftSplit', { mode: 'ratio', defaultSize: 0.48, min: 140, otherMin: 150 });
  const [view, setView] = useState<View>({ tab: route.place ? 'files' : 'pdf', place: route.place ?? null, kept: null });
  const [editAt, setEditAt] = useState<EditPlace | null>(null);
  const editBox = useRef<HTMLInputElement>(null);
  // A link to a place ("main.tex, line 4") was followed, perhaps from this page itself.
  const [followed, setFollowed] = useState(route);
  if (route !== followed) {
    setFollowed(route);
    if (route.place) setView({ tab: 'files', place: route.place, kept: null });
  }

  const kept = onPhone && page?.versions.find((v) => v.name === view.kept);
  if (kept) {
    return (
      <Screen
        title={kept.label}
        subtitle={`Kept ${moment(kept.at)}`}
        bare
        actions={
          <Button icon="back" data-back onClick={() => setView({ tab: 'versions', place: null, kept: null })}>
            Back to the draft
          </Button>
        }
      >
        <Pdf id={id} kept={kept.name} file={null} version={kept.name} />
      </Screen>
    );
  }
  return (
    <Screen
      title="Drafts"
      bare
      actions={
        <Button icon="back" onClick={() => go({ screen: 'drafts' })}>
          All drafts
        </Button>
      }
    >
      {page === undefined && (failed ? <ErrorLine>The draft could not be read.</ErrorLine> : <Loading />)}
      {page === null && (
        <div className="screen-scroll">
          <Empty>That draft is no longer there.</Empty>
        </div>
      )}
      {page && (
        <div className="draft-page">
          <div className="draft-cols" style={cols.varStyle('--draft-split')}>
            <div className="draft-left">
              <Head page={page} work={work ?? []} />
              <div className="draft-left-panes" style={leftSplit.varStyle('--draft-edits')}>
                {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
                <section className="draft-edits-pane" aria-label="Edits" tabIndex={0}>
                  <Edits page={page} at={editAt} setAt={setEditAt} input={editBox} />
                </section>
                <Splitter pane={leftSplit} orientation="horizontal" label="Resize edits and notes" />
                {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
                <section className="draft-notes-pane" aria-label="Notes" tabIndex={0}>
                  <Notes page={page} />
                </section>
              </div>
            </div>
            <Splitter pane={cols} orientation="vertical" label="Resize edits and PDF" />
            {onPhone ? (
              // The LaTeX folder, its files and Make PDF are on the computer.
              <section className="draft-kept" aria-label="Kept versions">
                <SectionHead title="Kept versions" />
                <Versions page={page} onShow={(name, tab) => setView({ tab, kept: name, place: null })} />
              </section>
            ) : (
              <Right
                page={page}
                view={view}
                setView={setView}
                onEdit={(place) => {
                  setEditAt(place);
                  editBox.current?.focus();
                }}
              />
            )}
          </div>
        </div>
      )}
    </Screen>
  );
}

function Head({ page, work }: { page: DraftPage; work: WorkItem[] }) {
  const { desk } = useApp();
  const draft = page.draft;
  const change = (patch: Parameters<Desk['updateDraft']>[1]) => void desk.updateDraft(draft.id, { ...patch, version: draft.version }).then(report);
  const select = <T extends string>(label: string, value: T, options: [T, string][], key: 'kind' | 'status' | 'work') => (
    <label className="prop-field">
      <span className="prop-label">{label}</span>
      <select className="select" value={value} onChange={(e) => change({ [key]: e.target.value })}>
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  const kindLabel = KINDS.find(([k]) => k === draft.kind)?.[1] ?? draft.kind;
  const statusLabel = STATUSES.find(([s]) => s === draft.status)?.[1] ?? draft.status;
  const summary = [kindLabel, statusLabel, draft.venue, draft.due ? `Due ${shortDate(draft.due)}` : ''].filter(Boolean).join(' · ');

  return (
    <div className="draft-head">
      <div className="title-row">
        <Field {...noteDraft(desk, 'draft', draft.id, draft.title, 'title')} label="Title" value={draft.title} className="editor-title-input" />
        <NoteMenu kind="draft" note={draft} />
      </div>
      <details className="draft-details">
        <summary className="draft-details-summary">
          <span className="draft-details-text">{summary}</span>
          <span className="draft-details-cue">Details</span>
        </summary>
        <div className="props-strip">
          {select('Kind', draft.kind, KINDS, 'kind')}
          {select('Status', draft.status, STATUSES, 'status')}
          <div className="prop-field prop-field--wide">
            <span className="prop-label">Where it goes</span>
            <Field
              {...noteDraft(desk, 'draft', draft.id, draft.title, 'venue')}
              label="Where it goes"
              placeholder="Journal, conference, or chapter"
              value={draft.venue}
              className="input"
            />
          </div>
          <div className="prop-field prop-field--due">
            <span className="prop-label">Due</span>
            <DateInput value={draft.due ?? ''} label="Due" onCommit={(due) => change({ due: due || null })} />
          </div>
          {select('Work item', draft.work, [['', 'None'], ...work.map((w): [string, string] => [w.id, w.title])], 'work')}
        </div>
      </details>
    </div>
  );
}

function Edits({
  page,
  at,
  setAt,
  input,
}: {
  page: DraftPage;
  at: EditPlace | null;
  setAt: (at: EditPlace | null) => void;
  input: React.RefObject<HTMLInputElement | null>;
}) {
  const { desk } = useApp();
  const [text, setText] = useState('');
  const open = page.edits.filter((e) => !e.done);
  const done = page.edits.filter((e) => e.done);
  const files = page.files.filter((f) => f.text).map((f) => f.file);

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    void desk.addTask({ text: text.trim(), noteId: page.draft.id, ...(at && { at }) }).then((result) => {
      if (!report(result)) return;
      setText((now) => (now === text ? '' : now));
      setAt(null);
    });
  };
  const rows = (edits: typeof open) => (
    <List>
      {edits.map((edit) => (
        <li key={`${edit.ref.line}:${edit.ref.text}`}>
          <TaskRow task={edit} date="label" source={false} staysWhenDone />
        </li>
      ))}
    </List>
  );

  return (
    <div className="task-section">
      <SectionHead title="Edits">{open.length} open</SectionHead>
      <form className="edit-form" onSubmit={add}>
        <input ref={input} className="input edit-text" aria-label="What to change" placeholder="What to change" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="edit-place">
          {!onPhone && <select className="select" aria-label="In which file" value={at?.file ?? ''} onChange={(e) => setAt(e.target.value ? { file: e.target.value, line: null } : null)}>
            <option value="">No place</option>
            {at && !files.includes(at.file) && <option value={at.file}>{at.file}</option>}
            {files.map((file) => (
              <option key={file} value={file}>
                {file}
              </option>
            ))}
          </select>}
          {at && (
            <input
              type="number"
              min={1}
              className="input edit-line num"
              aria-label="Line"
              placeholder="Line"
              value={at.line ?? ''}
              onChange={(e) => setAt({ file: at.file, line: Math.max(0, Math.floor(Number(e.target.value))) || null })}
            />
          )}
          <Button type="submit">Add edit</Button>
        </div>
      </form>
      {open.length === 0 ? (
        <Empty>{page.found ? 'No open edits yet. Write one above, or click a line number in Files.' : 'No open edits yet.'}</Empty>
      ) : (
        <div className="draft-edits-list">{rows(open)}</div>
      )}
      {done.length > 0 && (
        <details className="draft-done">
          <summary className="section-meta">Done ({done.length})</summary>
          {rows(done)}
        </details>
      )}
    </div>
  );
}

function Notes({ page }: { page: DraftPage }) {
  const { desk } = useApp();
  const draft = page.draft;
  const spec = noteDraft(desk, 'draft', draft.id, draft.title);
  return (
    <div className="draft-notes">
      <SectionHead title="Notes" />
      <Editor {...spec} key={spec.draftId} label="Notes" saved={{ text: draft.body, version: draft.version }} />
    </div>
  );
}

function Right({ page, view, setView, onEdit }: { page: DraftPage; view: View; setView: (view: View) => void; onEdit: (place: EditPlace) => void }) {
  const { desk, shell } = useApp();
  const id = page.draft.id;
  const [asked, setAsked] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const making = asked || page.building;
  const kept = page.versions.find((v) => v.name === view.kept);

  const choose = async () => {
    const folder = await shell.pickFolder();
    if (folder) report(await desk.linkDraftFolder(id, folder));
  };
  const make = async () => {
    setAsked(true);
    const result = await desk.makeDraftPdf(id);
    setAsked(false);
    if (report(result)) notify(result.value.ok ? 'PDF made.' : 'LaTeX reported problems.');
  };
  const set = (files: Parameters<Desk['setDraftFiles']>[1]) => void desk.setDraftFiles(id, files).then(report);
  const done = (result: Promise<Result>) => void result.then(report);
  const problems = page.build?.problems ?? [];

  return (
    <section className="draft-right" aria-label="PDF and files">
      {!page.found && (
        <div className={page.folder ? 'draft-callout draft-callout--warn' : 'draft-callout'}>
          <div className="draft-missing">
            <strong>{page.folder || page.versions.length ? 'Not on this computer' : 'No LaTeX folder yet'}</strong>
            <span className="draft-callout-desc">
              {page.folder ? (
                <>
                  <span className="mono">{page.folder}</span> is not there.
                </>
              ) : (
                'Choose the folder with your LaTeX files to view files, make PDFs, and keep versions.'
              )}
            </span>
          </div>
          <Button small icon="folder" variant="primary" onClick={() => void choose()}>
            Choose folder
          </Button>
        </div>
      )}
      <div className="draft-tabs">
        <Segmented
          label="Show"
          options={[
            ['pdf', 'PDF'],
            ['files', 'Files'],
            ['versions', `Versions${page.versions.length ? ` (${page.versions.length})` : ''}`],
          ]}
          value={view.tab}
          onChange={(tab) => setView({ ...view, tab })}
        />
        {view.tab === 'pdf' && !kept && page.pdf && (
          <span className="section-meta draft-pdf-stamp">
            {page.pdf.made ? 'Made here' : 'From the folder'} · {moment(page.pdf.at)}
          </span>
        )}
        {view.tab === 'pdf' && !kept && page.pdfFile && (
          <Button small variant="ghost" onClick={() => set({ pdf: null })}>
            Use automatic PDF
          </Button>
        )}
        {page.found && (
          <div className="draft-make-actions">
            <Button small onClick={() => setKeeping(true)}>
              Keep a version
            </Button>
            {making ? (
              <Button small onClick={() => done(desk.cancelDraftPdf(id))}>
                Cancel
              </Button>
            ) : (
              <Button small variant="primary" disabled={!page.main} onClick={() => void make()}>
                Make PDF
              </Button>
            )}
          </div>
        )}
      </div>
      {page.found && (
        <div className="draft-latex-bar">
          <div className="draft-make-inputs">
            <label className="draft-main">
              <span className="draft-main-label">Main file</span>
              <select className="select" value={page.main ?? ''} onChange={(e) => set({ main: e.target.value })}>
                {!page.main && <option value="">None found</option>}
                {page.files.filter((f) => /\.(tex|ltx)$/i.test(f.file)).map((f) => (
                  <option key={f.file} value={f.file}>
                    {f.file}
                  </option>
                ))}
              </select>
            </label>
            <select className="select" aria-label="LaTeX program" value={page.engine} onChange={(e) => set({ engine: e.target.value as DraftPage['engine'] })}>
              {ENGINES.map((engine) => (
                <option key={engine}>{engine}</option>
              ))}
            </select>
          </div>
          <span className="mono draft-path" title={page.folder!}>
            {page.folder}
          </span>
          <span className="draft-folder-actions">
            <Button small variant="ghost" icon="folder" onClick={() => void choose()}>
              Choose folder
            </Button>
            <Button small variant="ghost" icon="external" onClick={() => done(shell.openDraftFolder(id))}>
              Open folder
            </Button>
          </span>
        </div>
      )}
      {page.found && !page.boxed && <p className="draft-notice">LaTeX is not walled off on this computer. Only make PDFs of files you trust.</p>}
      <div role="status">
        {making && <p className="draft-notice">Making the PDF…</p>}
        {!making && page.found && page.build && !page.build.ok && (
          <div className="build-problems">
            <p className="build-problems-head" role="alert">
              The last PDF had problems ({moment(page.build.at)}).
            </p>
            <ul>
              {problems.map((p, i) => (
                <li key={i}>
                  {p.file ? (
                    <button type="button" className="link mono" onClick={() => setView({ tab: 'files', place: { file: p.file!, line: p.line }, kept: null })}>
                      {placeWords({ file: p.file, line: p.line })}
                    </button>
                  ) : null}{' '}
                  {p.message}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {kept && view.tab !== 'versions' && (
        <div className="kept-note">
          <span>
            Kept version “{kept.label}”, {moment(kept.at)}.
          </span>
          <Button small onClick={() => setView({ ...view, kept: null, place: null })}>
            Back to now
          </Button>
        </div>
      )}
      <div className="draft-view">
        {view.tab === 'pdf' &&
          (kept ? (
            kept.hasPdf ? <Pdf id={id} kept={kept.name} file={null} version={kept.name} /> : <Empty>This version has no PDF.</Empty>
          ) : page.pdf ? (
            <Pdf id={id} kept={null} file={null} version={page.pdf.version} />
          ) : (
            <Empty>{page.found ? 'No PDF yet. Press Make PDF.' : 'No PDF yet. Choose a LaTeX folder above, then press Make PDF.'}</Empty>
          ))}
        {view.tab === 'files' && (
          <Files page={page} kept={view.kept} place={view.place} onOpen={(place) => setView({ ...view, place })} onEdit={view.kept ? undefined : onEdit} />
        )}
        {view.tab === 'versions' && <Versions page={page} onShow={(name, tab) => setView({ tab, kept: name, place: null })} />}
      </div>
      {keeping && <Keep id={id} onClose={() => setKeeping(false)} />}
    </section>
  );
}

function Keep({ id, onClose }: { id: NoteId; onClose: () => void }) {
  const { desk } = useApp();
  const [label, setLabel] = useState('');
  const keep = (event: FormEvent) => {
    event.preventDefault();
    onClose();
    void desk.keepDraftVersion(id, label).then((result) => report(result) && notify('Version kept.'));
  };
  return (
    <Dialog label="Keep a version" onClose={onClose}>
      <form onSubmit={keep}>
        <div className="modal-header">
          <h2 className="modal-title">Keep a version</h2>
        </div>
        <div className="modal-body">
          <p>The LaTeX files and the PDF are copied into your desk, as they are now.</p>
          <input className="input" data-autofocus aria-label="Name of this version" placeholder="Name, such as “Sent to Sam”" maxLength={40} value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <div className="modal-footer">
          <span />
          <span className="empty-actions">
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary">
              Keep
            </Button>
          </span>
        </div>
      </form>
    </Dialog>
  );
}
