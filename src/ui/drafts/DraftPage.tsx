/** One draft: title, details, edits and notes on one side; PDF, files or kept versions on the other. */
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { missingPart } from '../../shared/latex';
import type { Desk, DraftPage, DraftSource, EditPlace, NoteId, PdfWord, Result, WorkItem } from '../../shared/types';
import {
  Button,
  DateInput,
  Dialog,
  Editor,
  Empty,
  ErrorLine,
  Loading,
  Field,
  latexSize,
  latexWords,
  List,
  moment,
  noteDraft,
  notify,
  onPhone,
  plural,
  report,
  Screen,
  SectionHead,
  Segmented,
  shortDate,
  Splitter,
  TaskRow,
  WorkTags,
  useApp,
  useData,
  useLatex,
  usePane,
  useUnsaved,
} from '../parts';
import { NoteMenu } from '../screens/NoteParts';
import { Files } from './Files';
import { Pdf } from './Pdf';
import { Reference } from './Reference';
import { saveCaptures } from './capture';
import { Versions } from './Versions';
import { ENGINES, KINDS, placeWords, STATUSES } from './words';

type Tab = 'pdf' | 'files' | 'versions';
interface View {
  tab: Tab;
  place: EditPlace | null;
  kept: string | null;
  quote?: string;
  word?: PdfWord;
  takeComments?: boolean;
  /** On the phone: the PDF on a screen of its own. */
  read?: boolean;
}

function fromPlace(place: EditPlace | undefined, quote?: string, word?: PdfWord): View {
  return {
    tab: place && (!place.kind || place.kind === 'file') ? 'files' : 'pdf',
    place: place ?? null,
    kept: place && 'kept' in place ? place.kept ?? null : null,
    quote,
    word,
    read: place?.kind === 'pdf',
  };
}

const loadWork = (desk: Desk) => desk.listWork();
const loadSettings = (desk: Desk) => desk.getSettings();

/** A time in the middle of a sentence. */
const then = (at: string) => moment(at).replace(/^(Today|Yesterday)/, (day) => day.toLowerCase());

/** Said above the PDF where the LaTeX folder is. */
function othersGet({ at, from, tooBig, notWhole, state }: NonNullable<DraftPage['shared']>): string {
  if (tooBig) return 'Other devices do not get this PDF: it is over 50 MB.';
  if (notWhole) return 'Other devices do not get this PDF: the file is not complete.';
  if (state === 'waiting' || !at) return 'Other devices get this PDF with the next sync.';
  return state === 'same' ? `Other devices get this PDF · ${moment(at)}` : `Other devices have a newer PDF, from ${from}, of ${then(at)}.`;
}

/** Said above the PDF on a device that has the PDF and not the LaTeX. */
function PdfOnly({ pdf, onChoose }: { pdf: NonNullable<DraftPage['pdf']>; onChoose?: () => void }) {
  return (
    <div className="draft-callout draft-only">
      <div className="draft-missing">
        <strong>PDF only on this device</strong>
        <span className="draft-callout-desc">
          The LaTeX files stay on {pdf.from}. You see its PDF of {then(pdf.at)}. Select words in the PDF to add an edit: it goes back with the next sync.
        </span>
      </div>
      {onChoose && (
        <span className="draft-callout-ask">
          <span className="draft-callout-desc">Have the folder here too?</span>
          <Button small icon="folder" onClick={onChoose}>
            Choose folder
          </Button>
        </span>
      )}
    </div>
  );
}

export function DraftPageView({ id }: { id: NoteId }) {
  const { desk, go, back, route } = useApp();
  const load = useCallback((d: Desk) => d.getDraft(id), [id]);
  const { data: page, failed } = useData(load);
  const work = useData(loadWork).data;
  const cols = usePane('draft:cols', { mode: 'ratio', defaultSize: 0.34, min: 250, otherMin: 360 });
  const leftSplit = usePane('draft:leftSplit', { mode: 'ratio', defaultSize: 0.48, min: 140, otherMin: 150 });
  const [view, setView] = useState<View>(() => fromPlace(route.place, route.quote, route.word));
  const [source, setSource] = useState<DraftSource | null>(null);
  const [reference, setReference] = useState<'edit' | 'notes'>();
  const addEdit = (picked: DraftSource) => {
    setSource(picked);
    requestAnimationFrame(() => editBox.current?.focus());
  };
  const addNotes = (picked: DraftSource) => {
    if (page) void saveCaptures(desk, page.draft, [{ ...picked, notes: true }]);
  };
  const editBox = useRef<HTMLInputElement>(null);
  // A link to a place ("main.tex, line 4") was followed, perhaps from this page itself.
  const [followed, setFollowed] = useState(route);
  if (route !== followed) {
    setFollowed(route);
    if (route.place) setView(fromPlace(route.place, route.quote, route.word));
  }

  const kept = onPhone && page?.versions.find((v) => v.name === view.kept);
  if (kept) {
    return (
      <Screen
        title={kept.label}
        subtitle={`Kept ${moment(kept.at)}`}
        bare
        back={
          <Button variant="ghost" icon="back" data-back onClick={() => setView({ tab: 'versions', place: null, kept: null })}>
            Back to the draft
          </Button>
        }
      >
        <Pdf id={id} kept={kept.name} file={null} version={kept.name} place={view.place?.kind === 'pdf' ? view.place : undefined} quote={view.quote} />
      </Screen>
    );
  }
  if (onPhone && view.read && page?.pdf) {
    return (
      <Screen
        title={page.draft.title}
        bare
        back={
          <Button variant="ghost" icon="back" data-back onClick={() => setView(fromPlace(undefined))}>
            Back to the draft
          </Button>
        }
      >
        {page.pdf.from && <PdfOnly pdf={page.pdf} />}
        <Pdf id={id} kept={null} file={null} version={page.pdf.version} place={view.place?.kind === 'pdf' ? view.place : undefined} quote={view.quote} draft={page.draft} pageEdit />
      </Screen>
    );
  }
  return (
    <Screen
      title="Drafts"
      subtitle={page && plural(page.draft.openEdits, 'open edit')}
      bare
      back={
        route.fromGraph ? (
          <Button variant="ghost" icon="back" onClick={back}>
            Back to graph
          </Button>
        ) : (
          <Button variant="ghost" icon="back" onClick={() => go({ screen: 'drafts' })}>
            All drafts
          </Button>
        )
      }
      actions={
        onPhone && page?.pdf && (
          /* In the top bar, so that the edits stay first. */
          <Button variant="primary" onClick={() => setView({ ...fromPlace(undefined), read: true })}>
            Read PDF
          </Button>
        )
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
                <section className="sheet draft-edits-pane" data-kind="tasks" aria-label="Edits" tabIndex={0}>
                  <Edits page={page} source={source} setSource={setSource} input={editBox} onReference={() => setReference('edit')} />
                </section>
                <Splitter pane={leftSplit} orientation="horizontal" label="Resize edits and notes" />
                {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
                <section className="sheet draft-notes-pane" aria-label="Notes" tabIndex={0}>
                  <Notes page={page} onReference={() => setReference('notes')} />
                </section>
              </div>
            </div>
            <Splitter pane={cols} orientation="vertical" label="Resize edits and PDF" />
            {onPhone ? (
              // The LaTeX folder, its files and Make PDF are on the computer.
              <section className="draft-kept" aria-label="Kept versions">
                {!page.pdf && <p className="draft-notice">{noPdf(page)}</p>}
                <SectionHead title="Kept versions" icon="drafts" />
                <Versions page={page} onShow={(name, tab) => setView({ tab, kept: name, place: null })} />
              </section>
            ) : (
              <Right
                page={page}
                view={view}
                setView={setView}
                onEdit={addEdit}
                onNotes={addNotes}
              />
            )}
          </div>
          {reference && <Reference onClose={() => setReference(undefined)} add={reference === 'edit' ? addEdit : addNotes} />}
        </div>
      )}
    </Screen>
  );
}

/** Why there is no PDF on a device without the folder. */
const noPdf = (page: DraftPage) =>
  page.draft.pdfOnly ? 'The PDF is not all here yet. Sync again.' : 'No PDF yet. Make it on the computer that has the LaTeX folder, then sync both.';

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
      <WorkTags id={draft.id} also={draft.work} />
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
  source,
  setSource,
  input,
  onReference,
}: {
  page: DraftPage;
  source: DraftSource | null;
  setSource: (source: DraftSource | null) => void;
  onReference: () => void;
  input: React.RefObject<HTMLInputElement | null>;
}) {
  const { desk } = useApp();
  const [text, setText] = useState('');
  const open = page.edits.filter((e) => !e.done);
  const done = page.edits.filter((e) => e.done);
  const files = page.files.filter((f) => f.text).map((f) => f.file);
  const at = source?.at;
  const manual = at && (!at.kind || at.kind === 'file') ? at : null;
  const preview = source && (source.quote || source.citation || source.comment || !manual || manual.kept);
  const setAt = (place: EditPlace | null) => setSource(place ? { at: place } : null);

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    const saved = source ? saveCaptures(desk, page.draft, [{ ...source, edit: text.trim() }]) :
      desk.addTask({ text: text.trim(), noteId: page.draft.id }).then(report);
    void saved.then((result) => {
      if (!result) return;
      setText((now) => (now === text ? '' : now));
      setAt(null);
    });
  };
  const rows = (edits: typeof open) => (
    <List>
      {edits.map((edit) => (
        <li key={`${edit.ref.line}:${edit.text}`}>
          <TaskRow task={edit} date="label" source={false} staysWhenDone />
        </li>
      ))}
    </List>
  );

  return (
    <div className="task-section">
      <SectionHead title="Edits" icon="tasks" count={`${open.length} open`}><Button small onClick={onReference}>Add reference</Button></SectionHead>
      <form className="edit-form" onSubmit={add}>
        <input ref={input} className="input edit-text" aria-label="What to change" placeholder="What to change" value={text} onChange={(e) => setText(e.target.value)} />
        {preview && at && (
          <div className="draft-source-preview section-meta">
            <span>{placeWords(at)}</span> <Button small onClick={() => setSource(null)}>Remove source</Button>
            {source.citation && <div>{source.citation}</div>}
            {source.quote && <blockquote>{source.quote}</blockquote>}
          </div>
        )}
        <div className="edit-place">
          {!preview && !onPhone && (page.found || manual) && <select className="select" aria-label="In which file" value={manual?.file ?? ''} onChange={(e) => setAt(e.target.value ? { file: e.target.value, line: null } : null)}>
            <option value="">No place</option>
            {manual && !files.includes(manual.file) && <option value={manual.file}>{manual.file}</option>}
            {files.map((file) => (
              <option key={file} value={file}>
                {file}
              </option>
            ))}
          </select>}
          {!preview && manual && (
            <input
              type="number"
              min={1}
              className="input edit-line num"
              aria-label="Line"
              placeholder="Line"
              value={manual.line ?? ''}
              onChange={(e) => setAt({ file: manual.file, line: Math.max(0, Math.floor(Number(e.target.value))) || null })}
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

function Notes({ page, onReference }: { page: DraftPage; onReference: () => void }) {
  const { desk } = useApp();
  const draft = page.draft;
  const spec = noteDraft(desk, 'draft', draft.id, draft.title);
  return (
    <div className="draft-notes">
      <SectionHead title="Notes" icon="more"><Button small onClick={onReference}>Add reference</Button></SectionHead>
      <Editor {...spec} key={spec.draftId} label="Notes" saved={{ text: draft.body, version: draft.version }} />
    </div>
  );
}

function Right({ page, view, setView, onEdit, onNotes }: { page: DraftPage; view: View; setView: (view: View) => void; onEdit: (source: DraftSource) => void; onNotes: (source: DraftSource) => void }) {
  const { desk, shell } = useApp();
  const id = page.draft.id;
  const picker = useRef<HTMLInputElement>(null);
  const [asked, setAsked] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const unsaved = useUnsaved().some((key) => key.includes(`:file:${id}:`));
  const making = asked || page.building;
  const kept = page.versions.find((v) => v.name === view.kept);
  const pdfPlace = view.place?.kind === 'pdf' ? view.place : undefined;
  const filePlace = view.place && (!view.place.kind || view.place.kind === 'file') ? view.place : null;
  /** No LaTeX folder here, but the PDF that came with the desk. */
  const only = !page.found && !!page.pdf?.from;
  // Without the folder the only files are those of a kept version.
  const tab = only && view.tab === 'files' && !kept ? 'pdf' : view.tab;
  const storage = useData(loadSettings).data?.storage;
  const chosenPdf = pdfPlace?.copy;
  const pickPdf = async (file: File) => {
    if (file.size > 100 * 1024 * 1024) return notify('The PDF is larger than 100 MB.');
    try {
      const copied = await desk.keepDraftPdf(id, new Uint8Array(await file.arrayBuffer()));
      if (report(copied)) setView({ tab: 'pdf', kept: null, place: { kind: 'pdf', page: 1, copy: copied.value }, takeComments: true });
    } catch {
      notify('Could not open this PDF.');
    }
  };

  const choose = async () => {
    const folder = await shell.pickFolder();
    if (folder) report(await desk.linkDraftFolder(id, folder));
  };
  const make = async () => {
    setAsked(true);
    const result = await desk.makeDraftPdf(id);
    setAsked(false);
    if (report(result)) notify((result.value.ok ? 'PDF made.' : 'LaTeX reported problems.') + (unsaved ? ' Words that you have not saved are not in it.' : ''));
  };
  const toLatex = (place: EditPlace, word?: PdfWord) => setView({ tab: 'files', kept: null, place, word });
  const set = (files: Parameters<Desk['setDraftFiles']>[1]) => void desk.setDraftFiles(id, files).then(report);
  const done = (result: Promise<Result>) => void result.then(report);
  const problems = page.build?.problems ?? [];
  const latex = useLatex();

  return (
    <section className="draft-right" aria-label="PDF and files">
      {only && !page.folder && <PdfOnly pdf={page.pdf!} onChoose={() => void choose()} />}
      {!page.found && !(only && !page.folder) && (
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
          as="tabs"
          label="Show"
          options={[
            ['pdf', 'PDF'],
            ...(only ? [] : [['files', 'Files'] as [Tab, string]]),
            ['versions', `Versions${page.versions.length ? ` (${page.versions.length})` : ''}`],
          ]}
          value={tab}
          onChange={(tab) => setView({ ...view, tab })}
        />
        {tab === 'pdf' && (
          <>
            <input type="file" ref={picker} hidden accept=".pdf,application/pdf" onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void pickPdf(file);
            }} />
            <Button small onClick={() => picker.current?.click()}>Choose PDF for comments</Button>
            {(chosenPdf || pdfPlace?.file) && <Button small onClick={() => setView({ tab: 'pdf', kept: null, place: null })}>Back to draft PDF</Button>}
          </>
        )}
        {tab === 'pdf' && !kept && !chosenPdf && page.pdf && (
          <span className="section-meta draft-pdf-stamp">
            {page.pdf.from ? `From ${page.pdf.from}` : page.pdf.made ? 'Made here' : 'From the folder'} · {moment(page.pdf.at)}
          </span>
        )}
        {tab === 'pdf' && !kept && page.pdfFile && (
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
      {page.found && latex.status && !latex.status.ready && (
        <div className="draft-callout">
          <div className="draft-missing">
            <strong>{latex.working ? 'Installing LaTeX' : latex.status.folder ? 'This LaTeX cannot make a PDF' : 'No LaTeX on this computer'}</strong>
            <span className="draft-callout-desc">
              {latex.working ? latex.status.progress : `${latex.status.folder || !latex.status.canInstall ? latexWords(latex.status) : 'It makes the PDF.'} ${latex.status.canInstall ? latexSize(latex.status) : ''} ${latex.status.problem ?? ''}`}
            </span>
          </div>
          {latex.working ? (
            <Button small aria-label="Cancel installing LaTeX" onClick={latex.cancel}>Cancel</Button>
          ) : (
            latex.status.canInstall && <Button small variant="primary" onClick={() => void latex.install()}>Install LaTeX</Button>
          )}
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
                  {latex.status?.own && missingPart(p.message) && (
                    <>
                      {' '}
                      <Button small disabled={latex.working} onClick={() => void latex.add(missingPart(p.message)!)}>
                        {latex.working ? latex.status.progress : `Install ${missingPart(p.message)}`}
                      </Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {kept && tab !== 'versions' && (
        <div className="kept-note">
          <span>
            Kept version “{kept.label}”, {moment(kept.at)}.
          </span>
          <Button small onClick={() => setView({ ...view, kept: null, place: null })}>
            Back to now
          </Button>
        </div>
      )}
      {tab === 'pdf' && !kept && !chosenPdf && !pdfPlace?.file && page.pdf && page.shared && storage && (
        <p className="draft-notice">{othersGet(page.shared)}</p>
      )}
      <div className="draft-view">
        {tab === 'pdf' &&
          (chosenPdf || pdfPlace?.file || kept?.hasPdf || (!kept && page.pdf) ? (
            <Pdf id={id} kept={kept?.name ?? null} file={pdfPlace?.file ?? null} copy={chosenPdf}
              version={chosenPdf ?? kept?.name ?? page.pdf?.version ?? ''} place={pdfPlace} quote={view.quote} takeComments={view.takeComments} draft={page.draft} onEdit={onEdit} onLatex={page.found ? toLatex : undefined} pageEdit={!page.found} />
          ) : (
            <Empty>{kept ? 'This version has no PDF.' : page.found ? 'No PDF yet. Press Make PDF.' : noPdf(page)}</Empty>
          ))}
        {tab === 'files' && (
          <Files key={JSON.stringify([id, page.folder, view.kept])} page={page} kept={view.kept} place={filePlace} quote={view.quote} word={view.word} onOpen={(place) => setView({ ...view, place, quote: undefined, word: undefined })} onLatex={toLatex} onEdit={onEdit} onNotes={onNotes} />
        )}
        {tab === 'versions' && <Versions page={page} onShow={(name, tab) => setView({ tab, kept: name, place: null })} />}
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
