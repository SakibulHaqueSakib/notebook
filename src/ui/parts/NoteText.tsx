/** Note text shown read-only. No raw HTML, no pictures from elsewhere, links only through the app. */
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import { useLayoutEffect, useMemo, useRef, type MouseEvent } from 'react';
import { mediaPath } from '../../shared/media';
import { attachment } from './media';
import { sourceFromLink } from '../../core/drafts';
import { sourceRouteForDraft, useApp } from './context';
import { report } from './data';
import { mathsSpan } from './drawMaths';
import { dateWords } from './format';
import { findMaths, type Maths } from './maths';

const markdown = new MarkdownIt({ html: false, linkify: true });
// Plain text only: code keeps what was typed.
markdown.renderer.rules['text'] = (tokens, i) => markdown.utils.escapeHtml(dateWords(tokens[i]?.content ?? ''));
markdown.renderer.rules['image'] = (tokens, i) => {
  const target = String(tokens[i]?.attrGet('src') ?? '');
  const words = markdown.utils.escapeHtml(tokens[i]?.content ?? '');
  return mediaPath(target) ? `<span data-media="${markdown.utils.escapeHtml(target)}">${words}</span>` : words;
};

// Where maths was, while Markdown reads the rest: characters no note needs.
const PLACE = /\uE000(\d+)\uE001/;

function setAside(text: string): { words: string; maths: Maths[] } {
  const clean = text.replace(/[\uE000\uE001]/g, '');
  const maths = findMaths(clean);
  let words = '';
  let at = 0;
  maths.forEach((m, i) => {
    words += `${clean.slice(at, m.from)}\uE000${i}\uE001`;
    at = m.to;
  });
  return { words: words + clean.slice(at), maths };
}

/** Put the maths where it was, drawn. In code it stays as typed. */
function putBack(root: HTMLElement, maths: Maths[]) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const holding: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (PLACE.test(node.data)) holding.push(node);
  }
  for (const node of holding) {
    const code = !!node.parentElement?.closest('code');
    // Every second part is the number of a piece of maths.
    const parts = node.data.split(new RegExp(PLACE, 'g')).map((part, i) => {
      if (!(i % 2)) return part;
      const found = maths[Number(part)]!;
      return code ? found.source : mathsSpan(found);
    });
    node.replaceWith(...parts);
  }
}

export function NoteText({ text, path = 'Notes/note.md' }: { text: string; path?: string }) {
  const { shell, route, go } = useApp();
  const holder = useRef<HTMLDivElement>(null);
  const { html, maths } = useMemo(() => {
    const { words, maths } = setAside(text);
    const html = DOMPurify.sanitize(markdown.render(words), {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['img', 'style', 'form', 'input', 'button', 'textarea', 'select'],
      FORBID_ATTR: ['style'],
    })
      // Task lines: a box to look at, not a mark to read.
      .replace(/<li>(\s*<p>)?\[ \] /g, '<li>$1☐ ')
      .replace(/<li>(\s*<p>)?\[[xX]\] /g, '<li>$1☑ ');
    return { html, maths };
  }, [text]);
  // Filled by hand, so that drawing again never wipes the maths.
  useLayoutEffect(() => {
    holder.current!.innerHTML = html;
    putBack(holder.current!, maths);
    for (const node of holder.current!.querySelectorAll('a[href], [data-media]')) {
      const file = mediaPath(node.getAttribute('data-media') ?? node.getAttribute('href') ?? '', path);
      if (file) node.replaceWith(attachment(shell, file, node.textContent ?? ''));
    }
  }, [html, maths, path, shell]);
  const open = (event: MouseEvent) => {
    // A right click asks for a menu; only the middle button also means "open".
    if (event.type === 'auxclick' && event.button !== 1) return;
    const link = (event.target as HTMLElement).closest('a');
    if (!link) return;
    event.preventDefault();
    const url = link.getAttribute('href') ?? '';
    const source = sourceFromLink(url);
    if (source && route.screen === 'drafts' && route.id) {
      go(sourceRouteForDraft(route.id, source));
      return;
    }
    void shell.openLink(url).then(report);
  };
  // The links inside are what is clicked and reached by keyboard.
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div ref={holder} className="note-text" onClick={open} onAuxClick={open} />
  );
}
