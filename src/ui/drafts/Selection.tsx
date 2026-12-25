import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { DraftSource } from '../../shared/types';
import { Button, copyText, onPhone } from '../parts';

interface Actions {
  onEdit?: (source: DraftSource) => void;
  onNotes?: (source: DraftSource) => void;
}
interface Latex {
  /** Show the LaTeX of where the selected text starts. */
  onLatex?: (range: Range) => void;
}
export type SelectionActions = Actions;

function textNodes(root: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

const visibleWords = (text: string) => text.replace(/\s/g, '');

export function textOffset(root: HTMLElement, range: Range): number {
  const before = new Range();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  return visibleWords(before.toString()).length;
}

export function rangeForQuote(root: HTMLElement, quote: string, offset = 0): Range | undefined {
  const nodes = textNodes(root);
  const text = nodes.map(node => visibleWords(node.data)).join('');
  const needle = visibleWords(quote);
  if (!needle) return;
  const start = text.startsWith(needle, offset) ? offset : text.indexOf(needle);
  if (start < 0) return;
  const range = new Range();
  let index = 0;
  for (const node of nodes) {
    for (let i = 0; i < node.length; i++) {
      if (/\s/.test(node.data[i]!)) continue;
      if (index === start) range.setStart(node, i);
      if (++index === start + needle.length) {
        range.setEnd(node, i + 1);
        return range;
      }
    }
  }
}

export function markQuote(range: Range | undefined): () => void {
  if (!range) return () => {};
  const registry = CSS.highlights;
  const mark = registry.get('draft-quote') ?? new Highlight();
  registry.set('draft-quote', mark);
  mark.add(range);
  return () => { mark.delete(range); };
}

/** Start from the first word when the reader has focus and Shift+Arrow is pressed. */
export function selectWithKeys(event: KeyboardEvent, text: HTMLElement | null | undefined) {
  if (!text || event.target !== event.currentTarget || !event.shiftKey || !/^Arrow/.test(event.key)) return;
  const selection = window.getSelection();
  if (!selection) return;
  const first = textNodes(text)[0];
  if (!first) return;
  event.preventDefault();
  if (!text.contains(selection.anchorNode)) selection.collapse(first, 0);
  const backwards = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
  const unit = event.key === 'ArrowUp' || event.key === 'ArrowDown' ? 'line' : event.ctrlKey || event.altKey ? 'word' : 'character';
  selection.modify('extend', backwards ? 'backward' : 'forward', unit);
}

export function SelectionBar({ root, sourceFor, onEdit, onNotes, onLatex }: Actions & Latex & {
  root: RefObject<HTMLElement | null>;
  sourceFor: (range: Range, selected: string) => DraftSource | undefined;
}) {
  const [mark, setMark] = useState<{ source: DraftSource; range: Range; x: number; y: number }>();
  const bar = useRef<HTMLDivElement>(null);
  const getSource = useRef(sourceFor);
  useEffect(() => { getSource.current = sourceFor; }, [sourceFor]);

  useEffect(() => {
    const update = () => {
      if (bar.current?.contains(document.activeElement)) return;
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return setMark(undefined);
      const range = selection.getRangeAt(0);
      if (!root.current || !root.current.contains(range.commonAncestorContainer)) return setMark(undefined);
      const source = getSource.current(range, selection.toString().trim());
      if (!source?.quote) return setMark(undefined);
      const bounds = root.current.getBoundingClientRect();
      const rect = [...range.getClientRects()].find(rect => rect.bottom >= bounds.top && rect.top <= bounds.bottom);
      if (!rect) return setMark(undefined);
      setMark({ source, range: range.cloneRange(), x: Math.max(bounds.left, rect.left), y: Math.max(bounds.top, rect.top) });
    };
    const menu = (event: globalThis.KeyboardEvent) => {
      if ((event.key === 'F10' && event.shiftKey) && bar.current && root.current?.contains(document.activeElement)) {
        event.preventDefault();
        bar.current.querySelector('button')?.focus();
      }
      if (event.key === 'Escape' && bar.current?.contains(document.activeElement)) {
        root.current?.focus();
        window.getSelection()?.removeAllRanges();
        setMark(undefined);
      }
    };
    document.addEventListener('selectionchange', update);
    document.addEventListener('keydown', menu);
    window.addEventListener('resize', update);
    document.addEventListener('scroll', update, true);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('keydown', menu);
      window.removeEventListener('resize', update);
      document.removeEventListener('scroll', update, true);
    };
  }, [root]);

  if (!mark) return null;
  const use = (action: (source: DraftSource) => void) => {
    root.current?.focus({ preventScroll: true });
    window.getSelection()?.removeAllRanges();
    setMark(undefined);
    action(mark.source);
  };
  return (
    // A tap must not let go of the words before the button has them.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div ref={bar} className="draft-selection" role="group" aria-label="Selected text" onMouseDown={(event) => event.preventDefault()}
      // On the phone it stays at the foot of the PDF: Android's own bar is at the words.
      style={onPhone ? undefined : { left: Math.max(4, Math.min(mark.x, window.innerWidth - (onLatex ? 372 : 272))), top: Math.max(4, Math.min(mark.y - 39, window.innerHeight - 43)) }}>
      {onEdit && <Button small onClick={() => use(onEdit)}>Add edit</Button>}
      {onNotes && <Button small onClick={() => use(onNotes)}>Add to notes</Button>}
      <Button small onClick={() => use(source => copyText(source.quote ?? ''))}>Copy</Button>
      {onLatex && <Button small onClick={() => use(() => onLatex(mark.range))}>Show LaTeX</Button>}
    </div>
  );
}
