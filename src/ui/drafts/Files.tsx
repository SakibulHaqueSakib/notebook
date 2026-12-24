/** A file of the linked folder or of a kept version, to read. */
import { useCallback, useEffect, useRef } from 'react';
import type { Desk, DraftPage, DraftSource, EditPlace } from '../../shared/types';
import { Button, Empty, ErrorLine, report, useApp, useData } from '../parts';
import { Pdf } from './Pdf';
import { markQuote, rangeForQuote, SelectionBar, selectWithKeys, textOffset, type SelectionActions } from './Selection';

type FilePlace = Extract<EditPlace, { file: string }>;

export function Files({
  page, kept, place, quote, onOpen, onEdit, onNotes,
}: SelectionActions & {
  page: DraftPage;
  kept: string | null;
  place: FilePlace | null;
  quote?: string;
  onOpen: (place: FilePlace) => void;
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
        {!isPdf && isText && !kept && onEdit && <span className="section-meta draft-file-hint">Click a line number to add an edit</span>}
        {page.moreFiles && <span className="section-meta">Only the first 2,000 files are listed.</span>}
      </div>
      {file && isPdf && <Pdf id={id} kept={null} file={file} version={String(entry?.size)} draft={page.draft} onEdit={onEdit} />}
      {file && !isPdf && isText && <Text key={file} id={id} file={file} kept={kept} place={place} quote={quote} onEdit={onEdit} onNotes={onNotes} />}
      {file && !isPdf && !isText && (
        <Empty>{files.includes(file) ? 'This file cannot be shown here. Use Open folder.' : 'That file is not there any more.'}</Empty>
      )}
    </div>
  );
}

function Text({ id, file, kept, place, quote, onEdit, onNotes }: SelectionActions & {
  id: string; file: string; kept: string | null; place: FilePlace | null; quote?: string;
}) {
  const load = useCallback((d: Desk) => d.readDraftFile(id, file, kept), [id, file, kept]);
  const { data } = useData(load);
  const list = useRef<HTMLOListElement>(null);
  const line = place?.line;
  const sourceFor = (range: Range): DraftSource | undefined => {
    const codes = [...(list.current?.querySelectorAll('code') ?? [])].filter(code => range.intersectsNode(code));
    const first = codes[0];
    if (!first) return;
    const words = codes.map(code => {
      const intersection = range.cloneRange();
      if (!code.contains(range.startContainer)) intersection.setStart(code, 0);
      if (!code.contains(range.endContainer)) intersection.setEnd(code, code.childNodes.length);
      return intersection.toString();
    }).join('\n').trim();
    if (!words) return;
    const offset = first.contains(range.startContainer) ? textOffset(first, range) : undefined;
    return { at: { file, line: Number(first.parentElement?.dataset['line']), kept: kept ?? undefined, offset }, quote: words };
  };

  useEffect(() => {
    if (!data?.ok) return;
    const row = list.current?.querySelector('.is-shown');
    row?.scrollIntoView({ block: 'center' });
    if (!quote || !row) return;
    const parts = quote.split('\n');
    const clear: (() => void)[] = [];
    let current: Element | null = row;
    for (const [i, part] of parts.entries()) {
      const code = current?.querySelector('code');
      if (code && part.trim()) clear.push(markQuote(rangeForQuote(code, part, i === 0 ? place?.offset : undefined)));
      current = current?.nextElementSibling ?? null;
    }
    return () => clear.forEach(fn => fn());
  }, [data, place, quote]);

  if (!data) return null;
  if (!data.ok) return <ErrorLine>{data.problem.message}</ErrorLine>;
  const lines = data.value.text.replace(/\r?\n$/, '').split(/\r?\n/);
  return (
    <>
      {/* Reachable by keyboard, so a long file can be scrolled. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
      <ol className="draft-lines" ref={list} tabIndex={0} aria-label={`Text of ${file}`}
        onKeyDown={e => selectWithKeys(e, list.current?.querySelector('.is-shown code, li:focus-within code') ?? list.current?.querySelector('code'))}>
        {lines.map((text, i) => (
          <li key={i} data-line={i + 1} className={line === i + 1 ? 'is-shown' : undefined}>
            {onEdit ? (
              <button type="button" className="line-number num" aria-label={`Write an edit about line ${i + 1}`} title="Write an edit about this line"
                onClick={() => onEdit({ at: { file, line: i + 1, kept: kept ?? undefined } })}>
                {i + 1}
              </button>
            ) : (
              <span className="line-number num">{i + 1}</span>
            )}
            <code>{text}</code>
          </li>
        ))}
      </ol>
      <SelectionBar root={list} sourceFor={sourceFor} onEdit={onEdit} onNotes={onNotes} />
    </>
  );
}
