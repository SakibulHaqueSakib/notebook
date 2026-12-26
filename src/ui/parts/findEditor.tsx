/** The find bar in a CodeMirror editor: our bar, its search. */
import { closeSearchPanel, getSearchQuery, openSearchPanel, replaceAll, search, searchPanelOpen, SearchQuery, setSearchQuery } from '@codemirror/search';
import type { EditorState } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { whole } from '../../core/find';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MOD, notify } from './data';
import { FindBar, NONE, type Finder, type Matches } from './Find';

/** Not at the very edge. */
const MARGIN = { yMargin: 60 };

function makeSearch(find: Finder, setMatches: (matches: Matches) => void) {
  const slot = document.createElement('div');
  let view: EditorView | undefined;
  let now = find;
  let sought = find.seek;
  let looked: { doc: unknown; query: SearchQuery; from: number[]; to: number[] } | undefined;

  const count = ({ state }: EditorView) => {
    if (!searchPanelOpen(state)) return;
    const { doc, selection: { main } } = state;
    const query = getSearchQuery(state);
    if (looked?.doc !== doc || !looked.query.eq(query)) {
      looked = { doc, query, from: [], to: [] };
      const cursor = query.valid ? query.getCursor(state) : null;
      for (let next = cursor?.next(); next && !next.done; next = cursor?.next()) {
        looked.from.push(next.value.from);
        looked.to.push(next.value.to);
      }
    }
    const at = looked.from.indexOf(main.from);
    setMatches({ count: looked.from.length, at: at >= 0 && looked.to[at] === main.to ? at : -1 });
  };

  // CodeMirror's backwards command includes overlaps. Follow the same cursor as Replace all.
  const move = (by: 1 | -1, initial = false) => {
    if (!view || !looked?.from.length) return;
    const { from, to } = looked;
    const main = view.state.selection.main;
    const next = by > 0 ? from.findIndex((pos) => pos >= (initial ? main.from : main.to)) : to.findLastIndex((pos) => pos <= main.from);
    const at = next >= 0 ? next : by > 0 ? 0 : from.length - 1;
    const anchor = from[at]!;
    view.dispatch({ selection: { anchor, head: to[at]! }, effects: EditorView.scrollIntoView(anchor, MARGIN), userEvent: 'select.search' });
  };

  const surface = {
    step: (by: 1 | -1) => move(by),
    home: () => view?.focus(),
  };

  /** Tell the editor what the bar asks for. */
  const tell = () => {
    if (!view) {
      sought = now.seek;
      return;
    }
    if (now.open !== searchPanelOpen(view.state)) (now.open ? openSearchPanel : closeSearchPanel)(view);
    if (!now.open) return;
    const { words, capitals } = now;
    // Whole letters only, as in what is only shown (`findAll`).
    const test = (match: string, state: EditorState, _from: number, to: number) => whole(match, state.sliceDoc(to, to + 2), words, capitals);
    const query = new SearchQuery({ search: words, caseSensitive: capitals, literal: true, replace: now.instead, test });
    const old = getSearchQuery(view.state);
    if (!old.test || old.search !== words || old.caseSensitive !== capitals || old.replace !== now.instead) view.dispatch({ effects: setSearchQuery.of(query) });
    if (sought !== now.seek) {
      sought = now.seek;
      move(1, true);
    }
    now.focus();
  };

  return {
    slot,
    extension: [
      search({ literal: true, createPanel: () => ({ dom: slot, top: true }), scrollToMatch: (range) => EditorView.scrollIntoView(range, MARGIN) }),
      // Runs again when the whole state is set anew.
      ViewPlugin.define((editor) => {
        view = editor;
        const onResize = () => {
          if (view !== editor || !searchPanelOpen(editor.state) || !looked?.from.length) return;
          const main = editor.state.selection.main;
          if (looked.from.includes(main.from)) {
            editor.dispatch({ effects: EditorView.scrollIntoView(main.from, MARGIN) });
          }
        };
        window.addEventListener('resize', onResize);
        queueMicrotask(() => {
          if (view !== editor) return;
          now.connect(surface);
          tell();
        });
        return {
          destroy: () => {
            window.removeEventListener('resize', onResize);
            if (view === editor) view = undefined;
          },
        };
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged || update.selectionSet || update.transactions.some((t) => t.effects.length)) count(update.view);
      }),
    ],
    ask: (next: Finder) => {
      now = next;
      tell();
    },
    replace: {
      one: () => {
        if (!view || !looked || view.state.readOnly) return;
        const { from, to } = view.state.selection.main;
        const at = looked.from.indexOf(from);
        if (at >= 0 && looked.to[at] === to) {
          view.dispatch({ changes: { from, to, insert: now.instead }, selection: { anchor: from + now.instead.length }, userEvent: 'input.replace' });
        }
        move(1);
      },
      all: () => {
        const before = looked?.from.length ?? 0;
        if (!view || !replaceAll(view)) return;
        // There the undo keys work.
        view.focus();
        notify(`Replaced ${before.toLocaleString('en')}. ${MOD}Z undoes it.`);
      },
    },
  };
}

/** `extension` belongs in the editor. `bar` goes anywhere: it is shown inside the editor, over the text. */
export function useFindEditor(find: Finder, extra: { more?: ReactNode; children?: ReactNode } = {}) {
  const [matches, setMatches] = useState<Matches>(NONE);
  const [{ slot, extension, ask, replace }] = useState(() => makeSearch(find, setMatches));
  useEffect(() => ask(find), [ask, find]);
  return { extension, bar: find.open && createPortal(<FindBar find={find} matches={matches} replace={replace} more={extra.more}>{extra.children}</FindBar>, slot) };
}
