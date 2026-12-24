import { useEffect, useState } from 'react';
import { TextLayer, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { DraftCapture, DraftSource, EditPlace } from '../../shared/types';
import { Button, Dialog, Empty, ErrorLine, Loading } from '../parts';
import { textOffset } from './Selection';

export type PdfPlace = Extract<EditPlace, { kind: 'pdf' }>;
export type PdfOrigin = Omit<PdfPlace, 'page'>;

interface Annotation {
  id: string;
  subtype: string;
  rect: number[];
  quadPoints?: Float32Array | null;
  color?: Uint8ClampedArray | null;
  titleObj?: { str: string };
  contentsObj?: { str: string };
}

interface Comment {
  source: DraftSource;
  author: string;
  color: string;
}

const markup = new Set(['Highlight', 'Underline', 'StrikeOut', 'Squiggly']);
const hex = (bytes: Iterable<number>) => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');

async function markedWords(page: PDFPageProxy, annotations: Annotation[]) {
  const viewport = page.getViewport({ scale: 1 });
  const holder = document.createElement('div');
  holder.className = 'pdf-page-box';
  holder.setAttribute('aria-hidden', 'true');
  Object.assign(holder.style, { position: 'fixed', left: '-10000px', top: '0', width: viewport.width + 'px', height: viewport.height + 'px' });
  holder.style.setProperty('--total-scale-factor', '1');
  const words = document.createElement('div');
  words.className = 'textLayer';
  holder.append(words);
  document.body.append(holder);
  try {
    await new TextLayer({ textContentSource: page.streamTextContent(), container: words, viewport }).render();
    const bounds = words.getBoundingClientRect();
    const spans = [...words.querySelectorAll('span')].filter(span => span.firstChild instanceof Text);
    return new Map(annotations.filter(a => markup.has(a.subtype)).map(a => {
      const quads = a.quadPoints ?? a.rect;
      const size = a.quadPoints ? 8 : 4;
      const boxes: DOMRect[] = [];
      for (let i = 0; i + size <= quads.length; i += size) {
        const corners: number[][] = [];
        for (let j = 0; j < size; j += 2) corners.push(viewport.convertToViewportPoint(quads[i + j]!, quads[i + j + 1]!) as number[]);
        const xs = corners.map(p => p[0]!);
        const ys = corners.map(p => p[1]!);
        boxes.push(new DOMRect(bounds.left + Math.min(...xs), bounds.top + Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)));
      }
      const parts: string[] = [];
      let offset: number | undefined;
      const range = new Range();
      for (const span of spans) {
        const rect = span.getBoundingClientRect();
        if (!boxes.some(box => rect.right > box.left && rect.left < box.right && rect.bottom > box.top && rect.top < box.bottom)) continue;
        const text = span.firstChild as Text;
        let part = '';
        for (let i = 0; i < text.length; i++) {
          range.setStart(text, i);
          range.setEnd(text, i + 1);
          const char = range.getBoundingClientRect();
          const x = (char.left + char.right) / 2;
          const y = (char.top + char.bottom) / 2;
          if (boxes.some(box => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)) {
            if (offset === undefined && text.data[i]!.trim()) offset = textOffset(words, range);
            part += text.data[i];
          }
        }
        if (part.trim()) parts.push(part.trim());
      }
      return [a.id, { quote: parts.join(' '), offset }] as const;
    }));
  } finally { holder.remove(); }
}

async function readComments(pdf: PDFDocumentProxy, origin: PdfOrigin, cancelled: () => boolean) {
  const comments: Comment[] = [];
  for (let page = 1; page <= pdf.numPages && !cancelled(); page++) {
    const sheet = await pdf.getPage(page);
    const annotations = (await sheet.getAnnotations({ intent: 'display' }) as Annotation[])
      .filter(a => markup.has(a.subtype) || a.subtype === 'Text' || (a.subtype !== 'Popup' && a.subtype !== 'Widget' && a.subtype !== 'Link' && a.contentsObj?.str));
    const words = annotations.some(a => markup.has(a.subtype)) ? await markedWords(sheet, annotations) : new Map();
    for (const a of annotations) {
      const marked = words.get(a.id) as { quote: string; offset?: number } | undefined;
      const comment = a.contentsObj?.str;
      const author = a.titleObj?.str ?? '';
      const color = a.color?.length === 3 ? '#' + hex(a.color) : '';
      const identity = JSON.stringify([pdf.fingerprints[0], page, a.id, a.subtype, a.rect]);
      const annotation = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity))));
      comments.push({ author, color, source: { at: { ...origin, page, annotation, author: author || undefined, color: color || undefined, offset: marked?.offset }, quote: marked?.quote, comment } });
    }
  }
  return comments;
}

export function PdfComments({ pdf, origin, onClose, save }: {
  pdf: PDFDocumentProxy;
  origin: PdfOrigin;
  onClose: () => void;
  save: (entries: DraftCapture[]) => Promise<boolean>;
}) {
  const [comments, setComments] = useState<Comment[]>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<Record<number, { edit?: boolean; notes?: boolean }>>({});
  useEffect(() => {
    let cancelled = false;
    void readComments(pdf, origin, () => cancelled).then(result => {
      if (!cancelled) setComments(result);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [pdf, origin]);
  const entries = comments?.flatMap(({ source }, i) => {
    const choice = choices[i];
    return choice?.edit || choice?.notes ? [{ ...source, edit: choice.edit ? 'Review PDF comment' : undefined, notes: choice.notes }] : [];
  }) ?? [];
  const submit = async () => {
    setBusy(true);
    if (await save(entries)) onClose();
    else setBusy(false);
  };
  return (
    <Dialog label="Take in comments from this PDF" onClose={onClose}>
      <div className="modal-header"><h2 className="modal-title">Take in comments from this PDF</h2></div>
      <div className="modal-body draft-comment-list">
        {failed ? <ErrorLine>Could not read comments from this PDF.</ErrorLine> : !comments ? <Loading /> : !comments.length ? <Empty>No comments or highlights in this PDF.</Empty> : comments.map(({ source, color, author }, i) => (
          <fieldset key={i} className="draft-source-preview">
            <legend>Page {(source.at as PdfPlace).page}{author ? ' · ' + author : ''}</legend>
            {color && <span className="section-meta"><span aria-hidden="true" className="draft-comment-color" style={{ backgroundColor: color }} /> Colour {color}</span>}
            {source.quote && <blockquote>{source.quote}</blockquote>}
            {source.comment && <p>{source.comment}</p>}
            {(['edit', 'notes'] as const).map(kind => (
              <label key={kind}><input type="checkbox" checked={!!choices[i]?.[kind]} onChange={e => {
                const checked = e.target.checked;
                setChoices(now => ({ ...now, [i]: { ...now[i], [kind]: checked } }));
              }} />{kind === 'edit' ? 'Add edit' : 'Add to notes'}</label>
            ))}
          </fieldset>
        ))}
      </div>
      <div className="modal-footer">
        <Button onClick={onClose}>Close</Button>
        <Button variant="primary" disabled={busy || !entries.length || entries.length > 2000} onClick={() => void submit()}>Take in selected</Button>
      </div>
    </Dialog>
  );
}
