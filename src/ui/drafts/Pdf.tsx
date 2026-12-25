/** Fetch a PDF from the desk and show it. */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DraftNote, DraftSource, PdfWord } from '../../shared/types';
import { Button, Dialog, Empty, onPhone, report, useApp } from '../parts';
import { saveCaptures } from './capture';
import type { PdfSpot } from './latexPlace';
import type { PdfOrigin, PdfPlace } from './PdfComments';
import { placeWords } from './words';

// pdf.js is large: loaded with the first PDF.
const PdfView = lazy(async () => ({ default: (await import('./PdfView')).PdfView }));

/** `version` changes when the file does; the old pages stay until the new ones are there. */
export function Pdf({
  id, kept, file, copy, version, standalone = false, draft, onEdit, onLatex, place, quote, takeComments, pageEdit,
}: {
  id: string;
  kept: string | null;
  file: string | null;
  copy?: string;
  version: string;
  standalone?: boolean;
  draft?: DraftNote;
  onEdit?: (source: DraftSource) => void;
  /** Go to a line of the LaTeX. */
  onLatex?: (found: { file: string; line: number }, word?: PdfWord) => void;
  place?: PdfPlace;
  quote?: string;
  takeComments?: boolean;
  /** Offer an edit about a whole page: for scans, and on a device without the LaTeX. */
  pageEdit?: boolean;
}) {
  const { desk, shell } = useApp();
  const name = JSON.stringify([id, kept, file, copy]);
  const [loaded, setLoaded] = useState<{ name: string; data: Uint8Array | null }>();
  const [editing, setEditing] = useState<DraftSource>();
  const origin = useMemo<PdfOrigin>(() => ({ kind: 'pdf', kept: kept ?? undefined, file: file ?? undefined, copy }), [kept, file, copy]);
  const show = useMemo(() => place && { at: place, quote }, [place, quote]);

  const latex = useRef(onLatex);
  useEffect(() => { latex.current = onLatex; });
  const find = useCallback(async ({ page, x, y, word }: PdfSpot) => {
    // A build can finish while the old pages are still on screen.
    if (!loaded?.data) return false;
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', loaded.data.slice()));
    const displayed = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    const found = await desk.findDraftLine(id, file, page, x, y, displayed);
    if (report(found)) latex.current?.(found.value, word);
    return found.ok;
  }, [desk, id, file, loaded]);

  useEffect(() => {
    let alive = true;
    void desk.getDraftPdf(id, kept, file, copy).then((data) => alive && setLoaded({ name, data }));
    return () => {
      alive = false;
    };
  }, [desk, id, kept, file, copy, version, name]);

  if (loaded?.name !== name) return <Empty>Opening…</Empty>;
  if (!loaded.data) return <Empty>{copy ? 'This PDF is not on this computer. Choose it again to open it.' : 'This PDF could not be read.'}</Empty>;
  return (
    <Suspense fallback={<Empty>Opening…</Empty>}>
      <PdfView
        key={name}
        data={loaded.data}
        name={name}
        standalone={standalone}
        origin={origin}
        show={show}
        takeComments={takeComments}
        pageEdit={pageEdit}
        onEdit={draft ? onEdit ?? setEditing : undefined}
        onNotes={draft ? source => void saveCaptures(desk, draft, [{ ...source, notes: true }]) : undefined}
        // A kept version and a marked-up copy have no SyncTeX data, and are not the text as it is now.
        onLatex={onLatex && !onPhone && !kept && !copy ? find : undefined}
        save={draft ? entries => saveCaptures(desk, draft, entries) : undefined}
        onNewWindow={!standalone && !onPhone && !copy ? () => void shell.openDraftPdfWindow(id, kept, file).then(report) : undefined}
      />
      {editing && draft && <PdfEdit source={editing} draft={draft} onClose={() => setEditing(undefined)} />}
    </Suspense>
  );
}

function PdfEdit({ source, draft, onClose }: { source: DraftSource; draft: DraftNote; onClose: () => void }) {
  const { desk } = useApp();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog label="Add edit" onClose={onClose}>
      <form onSubmit={event => {
        event.preventDefault();
        if (!text.trim() || busy) return;
        setBusy(true);
        void saveCaptures(desk, draft, [{ ...source, edit: text.trim() }]).then(saved => {
          if (saved) onClose();
          else setBusy(false);
        });
      }}>
        <div className="modal-header"><h2 className="modal-title">Add edit</h2></div>
        <div className="modal-body draft-source-preview">
          {source.quote ? <blockquote>{source.quote}</blockquote> : <p className="section-meta">{placeWords(source.at)}</p>}
          <input data-autofocus className="input" aria-label="What to change" value={text} onChange={e => setText(e.target.value)} />
        </div>
        <div className="modal-footer">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!text.trim() || busy}>Add edit</Button>
        </div>
      </form>
    </Dialog>
  );
}
