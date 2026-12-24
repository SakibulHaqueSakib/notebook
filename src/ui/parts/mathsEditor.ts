/** Maths in the editor: drawn, except on the lines with the cursor. The text is never touched. */
import { syntaxTree } from '@codemirror/language';
import { getSearchQuery, searchPanelOpen } from '@codemirror/search';
import { StateEffect, StateField, type EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { mathsSpan } from './drawMaths';
import { findMaths, type Maths } from './maths';

class Drawn extends WidgetType {
  constructor(readonly maths: Maths) {
    super();
  }
  override eq(other: Drawn) {
    return other.maths.source === this.maths.source;
  }
  toDOM(view: EditorView) {
    return mathsSpan(this.maths, () => view.requestMeasure());
  }
  // A click puts the cursor there, which shows the text.
  override ignoreEvent() {
    return false;
  }
}

const focus = StateEffect.define<boolean>();

interface Value {
  spans: Maths[];
  focused: boolean;
  drawn: DecorationSet;
}

const spansIn = (state: EditorState) =>
  findMaths(state.doc.toString()).filter((m) => !/Code/.test(syntaxTree(state).resolveInner(m.from, 1).name));

function value(state: EditorState, spans: Maths[], focused: boolean, finding = false): Value {
  const { doc, selection } = state;
  const lines = spans.length ? foundLines(state) : new Set<number>();
  const hasMatch = (from: number, to: number) => {
    if (!lines.size) return false;
    const end = doc.lineAt(to).number;
    for (let n = doc.lineAt(from).number; n <= end; n++) if (lines.has(n)) return true;
    return false;
  };
  const editing = ({ from, to }: Maths) =>
    ((focused || finding) && selection.ranges.some((r) => r.from <= doc.lineAt(to).to && r.to >= doc.lineAt(from).from)) ||
    hasMatch(from, to);
  const found: Range<Decoration>[] = spans
    .filter((m) => !editing(m))
    .map((m) => Decoration.replace({ widget: new Drawn(m) }).range(m.from, m.to));
  return { spans, focused, drawn: Decoration.set(found) };
}

// A state field, not a view plugin: only that may replace over several lines.
const field = StateField.define<Value>({
  create: (state) => value(state, spansIn(state), false),
  update(old, tr) {
    const focused = tr.effects.reduce((now, e) => (e.is(focus) ? e.value : now), old.focused);
    const finding = searchPanelOpen(tr.state);
    const reread = tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState);
    if (!reread && !tr.selection && focused === old.focused && finding === searchPanelOpen(tr.startState) && getSearchQuery(tr.state) === getSearchQuery(tr.startState)) return old;
    return value(tr.state, reread ? spansIn(tr.state) : old.spans, focused, finding);
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.drawn),
});

export const maths = [field, EditorView.focusChangeEffect.of((_, focused) => focus.of(focused))];

/** Inside maths, Markdown marks mean nothing. */
export const inMaths = (state: EditorState, pos: number) =>
  state.field(field, false)?.spans.some((m) => pos >= m.from && pos < m.to) ?? false;

/** Lines with what the find bar found: nothing is hidden there, so that what Replace changes can be seen. */
export function foundLines(state: EditorState, from = 0, to = state.doc.length): Set<number> {
  const lines = new Set<number>();
  const query = getSearchQuery(state);
  if (!searchPanelOpen(state) || !query.valid) return lines;
  const cursor = query.getCursor(state, from, to);
  for (let next = cursor.next(); !next.done; next = cursor.next()) {
    // The bar takes only a single line.
    lines.add(state.doc.lineAt(next.value.from).number);
  }
  return lines;
}
