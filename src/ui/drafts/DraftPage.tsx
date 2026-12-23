/** One draft: edits and notes on one side, the PDF, the files or the kept versions on the other. */
import { useCallback, useRef, useState, type FormEvent } from 'react';
import type { Desk, DraftPage, EditPlace, NoteId, Result, WorkItem } from '../../shared/types';
import {
  Button,
  DateInput,
  Dialog,
  Editor,
  Empty,
  ErrorLine,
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
  TaskRow,
  useApp,
  useData,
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
  const { data: page } = useData(load);
  const work = useData(loadWork).data;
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
      {page === null && <Empty>That draft is no longer there.</Empty>}
      {page && (
        <div className="draft-page">
          <Head page={page} work={work ?? []} />
          <div className="draft-cols">
            {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
            <section className="draft-left" aria-label="Edits and notes" tabIndex={0}>
              <Edits
                page={page}
                at={editAt}
                setAt={setEditAt}
                input={editBox}
              />
              <Notes page={page} />
            </section>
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
  return (
    <div className="draft-head">
      <div className="title-row">
        <Field {...noteDraft(desk, 'draft', draft.id, draft.title, 'title')} label="Title" value={draft.title} className="editor-title-input" />
        <NoteMenu kind="draft" note={draft} />
      </div>
      <div className="props-strip">
        {select('Kind', draft.kind, KINDS, 'kind')}
        {select('Status', draft.status, STATUSES, 'status')}
        <div className="prop-field prop-field--wide">
          <span className="prop-label">Where it goes</span>
          <Field {...noteDraft(desk, 'draft', draft.id, draft.title, 'venue')} label="Where it goes" value={draft.venue} className="input" />
        </div>
        <div className="prop-field">
          <span className="prop-label">Due</span>
          <DateInput value={draft.due ?? ''} label="Due" onCommit={(due) => change({ due: due || null })} />
        </div>
        {select('Work item', draft.work, [['', 'None'], ...work.map((w): [string, string] => [w.id, w.title])], 'work')}
      </div>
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
      {rows(open)}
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
          <Button type="submit" small>
            Add edit
          </Button>
        </div>
        {at && <span className="section-meta">About {placeWords(at)}</span>}
      </form>
      {done.length > 0 && (
        <details>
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
      <div className="draft-folder">
        {page.found ? (
          <span className="mono draft-path" title={page.folder!}>
            {page.folder}
          </span>
        ) : (
          <span className="draft-missing">
            <strong>{page.folder || page.versions.length ? 'Not on this computer' : 'No LaTeX folder yet'}</strong>
            <span className="section-meta">{page.folder ? `${page.folder} is not there.` : 'Choose the folder with the LaTeX files.'}</span>
          </span>
        )}
        <Button small icon="folder" variant={page.found ? undefined : 'primary'} onClick={() => void choose()}>
          Choose folder
        </Button>
        {page.found && (
          <Button small icon="external" onClick={() => done(shell.openDraftFolder(id))}>
            Open folder
          </Button>
        )}
      </div>
      {page.found && (
        <div className="draft-make">
          <label className="draft-main">
            Main file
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
          {making ? (
            <Button onClick={() => done(desk.cancelDraftPdf(id))}>Cancel</Button>
          ) : (
            <Button variant="primary" disabled={!page.main} onClick={() => void make()}>
              Make PDF
            </Button>
          )}
          <Button onClick={() => setKeeping(true)}>Keep a version</Button>
        </div>
      )}
      {page.found && !page.boxed && <p className="section-meta">LaTeX is not walled off on this computer. Only make PDFs of files you trust.</p>}
      <div role="status">
        {making && <p className="section-meta">Making the PDF…</p>}
        {!making && page.found && page.build && !page.build.ok && (
          <div className="build-problems">
            <ErrorLine>The last PDF had problems ({moment(page.build.at)}).</ErrorLine>
            <ul>
              {problems.map((p, i) => (
                <li key={i}>
                  {p.file ? (
                    <button type="button" className="link" onClick={() => setView({ tab: 'files', place: { file: p.file!, line: p.line }, kept: null })}>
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
          <span className="section-meta">
            {page.pdf.made ? 'Made here' : 'From the folder'} · {moment(page.pdf.at)}
          </span>
        )}
        {view.tab === 'pdf' && !kept && page.pdfFile && (
          <Button small onClick={() => set({ pdf: null })}>
            Choose the PDF automatically
          </Button>
        )}
      </div>
      {kept && view.tab !== 'versions' && (
        <p className="kept-note">
          Kept version “{kept.label}”, {moment(kept.at)}.{' '}
          <Button small onClick={() => setView({ ...view, kept: null, place: null })}>
            Back to now
          </Button>
        </p>
      )}
      <div className="draft-view">
        {view.tab === 'pdf' &&
          (kept ? (
            kept.hasPdf ? <Pdf id={id} kept={kept.name} file={null} version={kept.name} /> : <Empty>This version has no PDF.</Empty>
          ) : page.pdf ? (
            <Pdf id={id} kept={null} file={null} version={page.pdf.version} />
          ) : (
            <Empty>No PDF yet.{page.found && ' Press Make PDF.'}</Empty>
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
