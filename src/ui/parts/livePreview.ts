/**
 * Markdown marks are hidden on lines the cursor is not on, headings look like headings and task
 * lines get a real tick box. Only the look changes: the text itself is never touched, except by
 * ticking a box.
 */
import { syntaxTree } from '@codemirror/language';
import { getSearchQuery, searchPanelOpen } from '@codemirror/search';
import type { Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { changeTask } from '../../core/tasks';
import { isAllowedLink } from '../../shared/links';
import { mediaPath } from '../../shared/media';
import type { Shell } from '../../shared/types';
import { MOD, report } from './data';
import { attachment } from './media';
import { DATE_MARK, dateWords, today } from './format';
import { foundLines, inMaths } from './mathsEditor';

class Tick extends WidgetType {
  constructor(
    readonly done: boolean,
    readonly words: string,
  ) {
    super();
  }
  override eq(other: Tick) {
    return other.done === this.done && other.words === this.words;
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'task-check cm-tick';
    box.checked = this.done;
    box.setAttribute('aria-label', `In text: ${this.words}`);
    // The cursor stays where it is.
    box.addEventListener('mousedown', (event) => event.preventDefault());
    box.addEventListener('change', () => {
      const line = view.state.doc.lineAt(view.posAtDOM(box));
      const ref = { noteId: '', line: line.number, text: line.text };
      const insert = changeTask(ref, 'done', box.checked ? today() : null);
      view.dispatch({ changes: { from: line.from, to: line.to, insert } });
    });
    return box;
  }
  override ignoreEvent() {
    return true;
  }
}

class Words extends WidgetType {
  constructor(readonly words: string) {
    super();
  }
  override eq(other: Words) {
    return other.words === this.words;
  }
  toDOM() {
    const span = document.createElement('span');
    span.textContent = this.words;
    return span;
  }
}

class Media extends WidgetType {
  constructor(readonly shell: Shell, readonly path: string, readonly name: string) { super(); }
  override eq(other: Media) { return other.path === this.path && other.name === this.name; }
  toDOM() { return attachment(this.shell, this.path, this.name); }
}

class Bullet extends WidgetType {
  toDOM() {
    const dot = document.createElement('span');
    dot.textContent = '•';
    return dot;
  }
}

class Rule extends WidgetType {
  override eq() {
    return true;
  }
  toDOM() {
    const line = document.createElement('span');
    line.className = 'cm-rule';
    return line;
  }
  override ignoreEvent() {
    return false;
  }
}

const hidden = Decoration.replace({});
const rule = Decoration.replace({ widget: new Rule() });
const bullet = Decoration.replace({ widget: new Bullet() });

function marks(view: EditorView, shell: Shell): DecorationSet {
  const { doc, selection } = view.state;
  const found: Range<Decoration>[] = [];
  const active = foundLines(view.state, view.viewport.from, view.viewport.to);
  // What was found must be seen, also with the focus in the find bar.
  if (view.hasFocus || searchPanelOpen(view.state)) {
    for (const range of selection.ranges) {
      for (let n = doc.lineAt(range.from).number; n <= doc.lineAt(range.to).number; n++) active.add(n);
    }
  }
  const editing = (pos: number) => active.has(doc.lineAt(pos).number);
  const hide = (from: number, to: number, look = hidden) => {
    if (from < to && !editing(from) && !inMaths(view.state, from) && doc.lineAt(from).to >= to) found.push(look.range(from, to));
  };

  for (const { from, to } of view.visibleRanges) {
    for (const match of doc.sliceString(from, to).matchAll(DATE_MARK)) {
      const at = from + match.index;
      // Code keeps what was typed.
      if (/Code/.test(syntaxTree(view.state).resolveInner(at, 1).name)) continue;
      hide(at, at + match[0].length, Decoration.replace({ widget: new Words(dateWords(match[0])) }));
    }
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: ({ name, node }) => {
        const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
        if (heading && !inMaths(view.state, node.from)) {
          found.push(Decoration.line({ class: `cm-heading cm-h${heading[1]}` }).range(doc.lineAt(node.from).from));
        } else if (name === 'HeaderMark' && node.parent?.name.startsWith('ATX')) {
          const space = doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0;
          hide(node.from, node.to + space);
        } else if (name === 'HorizontalRule' || (name === 'HeaderMark' && node.parent?.name === 'SetextHeading2')) {
          // A line of dashes, also where Markdown takes it to make the line above a heading.
          hide(node.from, node.to, rule);
        } else if (name === 'QuoteMark') {
          found.push(Decoration.line({ class: 'cm-quote' }).range(doc.lineAt(node.from).from));
          hide(node.from, node.to + (doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0));
        } else if (name === 'ListMark' && /^[-*+]$/.test(doc.sliceString(node.from, node.to))) {
          // A task line gets its box instead.
          if (!node.parent?.getChild('Task')) hide(node.from, node.to, bullet);
        } else if (name === 'EmphasisMark' || name === 'StrikethroughMark') {
          hide(node.from, node.to);
        } else if (name === 'CodeMark' && node.parent?.name === 'InlineCode') {
          hide(node.from, node.to);
        } else if (name === 'Link' || name === 'Image' || name === 'Autolink' || name === 'URL') {
          if (node.parent && ['Link', 'Image', 'Autolink'].includes(node.parent.name)) return;
          const url = name === 'URL' ? node : node.getChild('URL');
          if (!url || inMaths(view.state, node.from)) return;
          const target = doc.sliceString(url.from, url.to).replace(/^<|>$/g, '');
          const [open, close] = node.getChildren('LinkMark');
          const path = mediaPath(target, 'Notes/note.md');
          if (path && open && close) {
            const label = doc.sliceString(open.to, close.from).replace(/\\([\\[\]])/g, '$1');
            hide(node.from, node.to, Decoration.replace({ widget: new Media(shell, path, label) }));
            return false;
          }
          if (name !== 'Image' && isAllowedLink(target)) {
            const from = name === 'Link' && open ? open.to : url.from;
            const to = name === 'Link' && close ? close.from : url.to;
            if (from < to) {
              found.push(Decoration.mark({ tagName: 'a', attributes: {
                href: target, 'data-note-link': '', title: `${MOD}click to open in browser`, class: 'note-link',
              } }).range(from, to));
            }
          }
          if (open && close) {
            hide(open.from, open.to);
            hide(close.from, node.to);
          }
        } else if (name === 'TaskMarker') {
          const line = doc.lineAt(node.from);
          const mark = node.parent?.parent?.getChild('ListMark');
          const start = mark && /^[-*+]$/.test(doc.sliceString(mark.from, mark.to)) ? mark.from : node.from;
          const words = doc.sliceString(node.to, line.to).replace(/(?:^|\s)(?:due|done):\d{4}-\d{2}-\d{2}(?=\s|$)/g, '');
          const done = doc.sliceString(node.from + 1, node.to - 1) !== ' ';
          hide(start, node.to, Decoration.replace({ widget: new Tick(done, words.trim()) }));
        }
      },
    });
  }
  return Decoration.set(found, true);
}

export const livePreview = (shell: Shell) => [ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = marks(view, shell);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.focusChanged ||
        searchPanelOpen(update.state) !== searchPanelOpen(update.startState) ||
        getSearchQuery(update.state) !== getSearchQuery(update.startState) ||
        syntaxTree(update.state) !== syntaxTree(update.startState)
      ) {
        this.decorations = marks(update.view, shell);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
), EditorView.domEventHandlers({
  click(event) {
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('[data-note-link]');
    if (!link) return false;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey || event.detail === 0) void shell.openLink(link.getAttribute('href') ?? '').then(report);
    return false;
  },
  auxclick(event) {
    if ((event.target as HTMLElement).closest('[data-note-link]')) event.preventDefault();
  },
})];
