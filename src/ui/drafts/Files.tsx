/** A file of the linked folder or of a kept version, to read. */
import { useCallback, useEffect, useRef } from 'react';
import type { Desk, DraftPage, EditPlace } from '../../shared/types';
import { Button, Empty, ErrorLine, report, useApp, useData } from '../parts';
import { Pdf } from './Pdf';

export function Files({
  page,
  kept,
  place,
  onOpen,
  onEdit,
}: {
  page: DraftPage;
  kept: string | null;
  place: EditPlace | null;
  onOpen: (place: EditPlace) => void;
  /** A line was chosen to write an edit about; not for kept versions. */
  onEdit?: (place: EditPlace) => void;
}) {
  const { desk } = useApp();
  const id = page.draft.id;
  const files = kept === null ? page.files.map((f) => f.file) : (page.versions.find((v) => v.name === kept)?.files ?? []);
  const file = place?.file ?? (kept === null && page.main ? page.main : files[0]);
  const entry = kept === null ? page.files.find((f) => f.file === file) : undefined;
  const isPdf = kept === null && !!file && /\.pdf$/i.test(file);
  const isText = kept !== null || !!entry?.text;

  if (!files.length) return <Empty>{kept === null ? 'No files to show.' : 'This version has no files.'}</Empty>;
  return (
    <div className="draft-file">
      <div className="draft-file-bar">
        <select className="select" aria-label="File" value={file ?? ''} onChange={(e) => onOpen({ file: e.target.value, line: null })}>
          {file && !files.includes(file) && <option value={file}>{file} (not there)</option>}
          {files.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        {isPdf && page.pdfFile !== file && (
          <Button small onClick={() => void desk.setDraftFiles(id, { pdf: file }).then(report)}>
            Use as the draft’s PDF
          </Button>
        )}
        {!isPdf && isText && onEdit && <span className="section-meta draft-file-hint">Click a line number to add an edit</span>}
        {page.moreFiles && <span className="section-meta">Only the first 2,000 files are listed.</span>}
      </div>
      {file && isPdf && <Pdf id={id} kept={null} file={file} version={String(entry?.size)} />}
      {file && !isPdf && isText && <Text id={id} file={file} kept={kept} line={place?.line ?? null} onEdit={onEdit} />}
      {file && !isPdf && !isText && (
        <Empty>{files.includes(file) ? 'This file cannot be shown here. Use Open folder.' : 'That file is not there any more.'}</Empty>
      )}
    </div>
  );
}

function Text({ id, file, kept, line, onEdit }: { id: string; file: string; kept: string | null; line: number | null; onEdit?: (place: EditPlace) => void }) {
  const load = useCallback((d: Desk) => d.readDraftFile(id, file, kept), [id, file, kept]);
  const { data } = useData(load);
  const list = useRef<HTMLOListElement>(null);
  const loaded = data?.ok;

  useEffect(() => {
    if (loaded) list.current?.querySelector('.is-shown')?.scrollIntoView({ block: 'center' });
  }, [loaded, line]);

  if (!data) return null;
  if (!data.ok) return <ErrorLine>{data.problem.message}</ErrorLine>;
  const lines = data.value.text.replace(/\r?\n$/, '').split(/\r?\n/);
  return (
    // Reachable by keyboard, so a long file can be scrolled.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <ol className="draft-lines" ref={list} tabIndex={0} aria-label={`Text of ${file}`}>
      {lines.map((text, i) => (
        <li key={i} className={line === i + 1 ? 'is-shown' : undefined}>
          {onEdit ? (
            <button type="button" className="line-number num" aria-label={`Write an edit about line ${i + 1}`} title="Write an edit about this line" onClick={() => onEdit({ file, line: i + 1 })}>
              {i + 1}
            </button>
          ) : (
            <span className="line-number num">{i + 1}</span>
          )}
          <code>{text}</code>
        </li>
      ))}
    </ol>
  );
}