/** Maths in the editor: drawn, except on the lines with the cursor. The text is never touched. */
import { syntaxTree } from '@codemirror/language';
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

function value(state: EditorState, spans: Maths[], focused: boolean): Value {
  const { doc, selection } = state;
  const editing = ({ from, to }: Maths) =>
    focused && selection.ranges.some((r) => r.from <= doc.lineAt(to).to && r.to >= doc.lineAt(from).from);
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
    const reread = tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState);
    if (!reread && !tr.selection && focused === old.focused) return old;
    return value(tr.state, reread ? spansIn(tr.state) : old.spans, focused);
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.drawn),
});

export const maths = [field, EditorView.focusChangeEffect.of((_, focused) => focus.of(focused))];

/** Inside maths, Markdown marks mean nothing. */
export const inMaths = (state: EditorState, pos: number) =>
  state.field(field, false)?.spans.some((m) => pos >= m.from && pos < m.to) ?? false;
