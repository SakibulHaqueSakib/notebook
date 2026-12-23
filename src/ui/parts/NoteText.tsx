/** Note text shown read-only. No raw HTML, no pictures from elsewhere, links only through the app. */
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import { useMemo, type MouseEvent } from 'react';
import { useApp } from './context';
import { report } from './data';
import { dateWords } from './format';

const markdown = new MarkdownIt({ html: false });
// Plain text only: code keeps what was typed.
markdown.renderer.rules['text'] = (tokens, i) => markdown.utils.escapeHtml(dateWords(tokens[i]?.content ?? ''));
// A picture becomes its description: nothing is ever fetched.
markdown.renderer.rules['image'] = (tokens, i) => markdown.utils.escapeHtml(tokens[i]?.content ?? '');

export function NoteText({ text }: { text: string }) {
  const { shell } = useApp();
  const html = useMemo(
    () =>
      DOMPurify.sanitize(markdown.render(text), {
        USE_PROFILES: { html: true },
        FORBID_TAGS: ['img', 'style', 'form', 'input', 'button', 'textarea', 'select'],
        FORBID_ATTR: ['style'],
      })
        // Task lines: a box to look at, not a mark to read.
        .replace(/<li>(\s*<p>)?\[ \] /g, '<li>$1☐ ')
        .replace(/<li>(\s*<p>)?\[[xX]\] /g, '<li>$1☑ '),
    [text],
  );
  const open = (event: MouseEvent) => {
    const link = (event.target as HTMLElement).closest('a');
    if (!link) return;
    event.preventDefault();
    void shell.openLink(link.getAttribute('href') ?? '').then(report);
  };
  // The links inside are what is clicked and reached by keyboard.
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div className="note-text" onClick={open} onAuxClick={open} dangerouslySetInnerHTML={{ __html: html }} />
  );
}
