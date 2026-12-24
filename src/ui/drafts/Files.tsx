/** A file of the linked folder or of a kept version: to read, and one of the folder also to change. */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { findWord, splitLines } from '../../core/texFile';
import type { Desk, DraftFile, DraftPage, DraftSource, EditPlace, PdfWord } from '../../shared/types';
import { Button, currentDraftKey, Empty, ErrorLine, FindBar, FindButton, report, useApp, useData, useFind, useFindShown, useUnsaved } from '../parts';
import { useAllFiles } from './AllFiles';
import type { FileSpot } from './FileEditor';
import { Pdf } from './Pdf';
import { markQuote, rangeForQuote, SelectionBar, selectWithKeys, textOffset, type SelectionActions } from './Selection';

// CodeMirror is large: loaded with the first file that is changed.
const FileEditor = lazy(() => import('./FileEditor'));

type FilePlace = Extract<EditPlace, { file: string }>;

/** The line to go on from: the marked one if it is in sight, else the first in sight. */
function lineInView(list: HTMLElement | null): number {
  if (!list) return 1;
  const { top, bottom } = list.getBoundingClientRect();
  const seen = (row: Element | null | undefined) => {
    const box = row?.getBoundingClientRect();
    return !!box && box.bottom > top + 4 && box.top < bottom - 4;
  };
  const marked = list.querySelector('.is-shown');
  const row = seen(marked) ? marked : [...list.children].find(seen);
  return Number((row as HTMLElement | undefined)?.dataset['line'] ?? 1);
}

function useFile(id: string, file: string | undefined, kept: string | null) {
  const load = useCallback(async (d: Desk) => (file ? d.readDraftFile(id, file, kept) : null), [id, file, kept]);
  return useData(load).data;
}

export function Files({
  page, kept, place, quote, word, onOpen, onLatex, onEdit, onNotes,
}: SelectionActions & {
  page: DraftPage;
  kept: string | null;
  place: FilePlace | null;
  quote?: string;
  word?: PdfWord;
  onOpen: (place: FilePlace) => void;
  onLatex: (place: FilePlace, word?: PdfWord) => void;
}) {
  const { desk, shell } = useApp();
  const id = page.draft.id;
  const files = useMemo(() => (kept === null ? page.files.map((f) => f.file) : (page.versions.find((v) => v.name === kept)?.files ?? [])), [kept, page.files, page.versions]);
  const file = place?.file ?? (kept === null && page.main ? page.main : files[0]);
  const entry = kept === null ? page.files.find((f) => f.file === file) : undefined;
  const isPdf = kept === null && !!file && /\.pdf$/i.test(file);
  const isText = kept !== null || !!entry?.text;

  const data = useFile(id, !isPdf && isText ? file : undefined, kept);
  const list = useRef<HTMLOListElement>(null);
  const [editing, setEditing] = useState<{ file: string; at: FileSpot; place: FilePlace | null } | null>(null);
  const unsaved = useUnsaved();
  const mine = editing?.file === file ? editing : null;
  const text = data?.ok ? data.value : null;
  // Words that were not saved are there again, also after a restart.
  const open = kept === null && !!text && !text.fixed && (!!mine || unsaved.includes(currentDraftKey(`file:${id}:${file}`)));
  const edit = (at: FileSpot) => file && setEditing({ file, at, place });
  const spot = useMemo<FileSpot>(() => ({ line: place?.line ?? undefined, word }), [place, word]);
  // It stays open once they are saved.
  if (open && !mine) edit(spot);
  const canEdit = kept === null && !!text && !text.fixed;

  const root = useRef<HTMLDivElement>(null);
  const find = useFind(root, { on: !!text });
  const matches = useFindShown(find, list, text && !open ? `${file}\n${text.text}` : null, { gap: '\n', from: () => list.current?.children[lineInView(list.current) - 1] });
  const textFiles = useMemo(() => (kept === null ? page.files.filter((f) => f.text).map((f) => f.file) : files), [kept, page.files, files]);
  const all = useAllFiles({ id, files: textFiles, kept, find, onOpen });

  if (!files.length) return <Empty>{kept === null ? 'No files to show.' : 'This version has no files.'}</Empty>;
  return (
    <div className="draft-file" ref={root}>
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
        {canEdit && !open && (
          <Button small title="Or double-click a line" onClick={() => edit({ line: lineInView(list.current) })}>
            Edit
          </Button>
        )}
        {kept === null && file && /\.(tex|ltx|bib|sty|cls|bst)$/i.test(file) && files.includes(file) && (
          <Button small variant="ghost" icon="external" onClick={() => void shell.openDraftFile(id, file).then(report)}>
            Open in my editor
          </Button>
        )}
        {kept === null && text?.fixed && <span className="section-meta">{text.fixed}</span>}
        {!isPdf && isText && !kept && onEdit && !open && <span className="section-meta draft-file-hint">Click a line number to add an edit</span>}
        {text && <FindButton find={find} />}
        {page.moreFiles && <span className="section-meta">Only the first 2,000 files are listed.</span>}
      </div>
      {file && isPdf && <Pdf id={id} kept={null} file={file} version={String(entry?.size)} draft={page.draft} onEdit={onEdit} onLatex={onLatex} />}
      {find.open && !open && !isPdf && isText && <FindBar find={find} matches={matches} more={all.button}>{all.list}</FindBar>}
      {data && !data.ok && <ErrorLine>{data.problem.message}</ErrorLine>}
      {text && open && (
        <Suspense fallback={<Empty>Opening…</Empty>}>
          {/* A place that came after Edit was pressed (another click in the PDF) goes first. */}
          <FileEditor key={file} id={id} title={page.draft.title} data={text} at={mine && mine.place === place ? mine.at : spot} find={find} all={all}
            onClose={(line) => {
              setEditing(null);
              onOpen({ file: text.file, line });
            }} />
        </Suspense>
      )}
      {text && !open && (
        <Text key={file} list={list} data={text} kept={kept} place={place} quote={quote} word={word} onEdit={onEdit} onNotes={onNotes} onChange={canEdit ? edit : undefined} />
      )}
      {file && !isPdf && !isText && (
        <Empty>{files.includes(file) ? 'This file cannot be shown here. Use Open folder.' : 'That file is not there any more.'}</Empty>
      )}
    </div>
  );
}

function Text({ list, data, kept, place, quote, word, onEdit, onNotes, onChange }: SelectionActions & {
  list: RefObject<HTMLOListElement | null>;
  data: DraftFile; kept: string | null; place: FilePlace | null; quote?: string; word?: PdfWord;
  /** Start changing the text there. */
  onChange?: (at: FileSpot) => void;
}) {
  const { file } = data;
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
    const row = list.current?.querySelector<HTMLElement>('.is-shown');
    row?.scrollIntoView({ block: 'center' });
    if (word && row) {
      // The keyboard goes on from here: Enter changes the line.
      list.current!.focus({ preventScroll: true });
      const found = findWord(splitLines(data.text), Number(row.dataset['line']), word);
      const text = found && list.current!.children[found.line - 1]?.querySelector('code')?.firstChild;
      if (!text) return;
      const range = new Range();
      range.setStart(text, found.from);
      range.setEnd(text, found.to);
      return markQuote(range);
    }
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
  }, [data, place, quote, word, list]);

  // Kept, so that typing in the find bar does not draw a long file again.
  const rows = useMemo(() => splitLines(data.text.replace(/\r?\n$/, '')).map((text, i) => (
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
  )), [data.text, file, kept, line, onEdit]);
  return (
    <>
      {/* Reachable by keyboard, so a long file can be scrolled. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
      <ol className="draft-lines" ref={list} tabIndex={0} aria-label={`Text of ${file}`}
        onKeyDown={e => {
          if (onChange && e.key === 'Enter' && e.target === e.currentTarget) {
            e.preventDefault();
            onChange({ line: lineInView(e.currentTarget) });
          } else selectWithKeys(e, list.current?.querySelector('.is-shown code, li:focus-within code') ?? list.current?.querySelector('code'));
        }}
        onDoubleClick={e => {
          const row = (e.target as Element).closest('li');
          if (!onChange || !row || (e.target as Element).closest('button')) return;
          const { anchorNode, anchorOffset } = window.getSelection()!;
          onChange({ line: Number(row.dataset['line']), column: row.querySelector('code')!.contains(anchorNode) ? anchorOffset : 0 });
        }}>
        {rows}
      </ol>
      <SelectionBar root={list} sourceFor={sourceFor} onEdit={onEdit} onNotes={onNotes} />
    </>
  );
}
