/** Markdown editor that never loses words. */
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Annotation, EditorState, Text } from '@codemirror/state';
import { drawSelection, EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useRef, useState } from 'react';
import { Button, ErrorLine, Segmented } from './bits';
import { MOD, notify } from './data';
import { flushDraft, resolveDraft, retryDraft, typeDraft, useDraft, type DraftSpec, type Saved } from './drafts';
import { livePreview } from './livePreview';
import { maths } from './mathsEditor';
import { NoteText } from './NoteText';

const styles = HighlightStyle.define([
  { tag: tags.heading, class: 'tok-heading' },
  { tag: [tags.processingInstruction, tags.meta, tags.url], class: 'tok-mark' },
  { tag: tags.strong, class: 'tok-strong' },
  { tag: tags.emphasis, class: 'tok-emphasis' },
]);

/** A change that came from the desk, not from the keyboard. */
const fromDesk = Annotation.define<boolean>();

export interface EditorLine {
  /** 1-based line in the saved text. */
  line: number;
  /** The whole line, without its ending. */
  text: string;
}

interface Props extends DraftSpec {
  /** The text and version as last read. */
  saved: Saved;
  /** Accessible name of the text field. */
  label: string;
  /** Shows "Make task" for the line with the cursor. The text is saved first. */
  onMakeTask?: (line: EditorLine) => void;
}

export function Editor({ saved, label, onMakeTask, ...spec }: Props) {
  const draft = useDraft(spec, saved);
  const [mode, setMode] = useState<'write' | 'read'>('write');
  const [sure, setSure] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ text: draft.text, makeTask: () => {} });

  const makeTask = async () => {
    const editor = view.current;
    if (!editor || !onMakeTask) return;
    const line = editor.state.doc.lineAt(editor.state.selection.main.head);
    if (!line.text.trim()) return notify('Put the cursor on a line with words first.');
    await flushDraft(spec.draftId);
    const now = view.current?.state.doc;
    // Typed on while it saved? Then the line may not be that line any more.
    if (!now || line.number > now.lines || now.line(line.number).text !== line.text) return;
    onMakeTask({ line: line.number, text: line.text });
  };

  useEffect(() => {
    latest.current = { text: draft.text, makeTask: () => void makeTask() };
  });

  useEffect(() => {
    const text = latest.current.text;
    const editor = new EditorView({
      parent: holder.current!,
      state: EditorState.create({
        doc: text,
        extensions: [
          // Keep Windows line endings as they are.
          text.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : [],
          history(),
          drawSelection(),
          keymap.of([
            { key: 'Mod-Shift-t', run: () => (latest.current.makeTask(), true) },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          markdown({ base: markdownLanguage }),
          maths,
          livePreview,
          syntaxHighlighting(styles),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'true' }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || update.transactions.some((t) => t.annotation(fromDesk))) return;
            typeDraft(spec.draftId, update.state.sliceDoc());
          }),
          EditorView.domEventHandlers({ blur: () => void flushDraft(spec.draftId) }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // One editor per text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec.draftId, mode]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    if (editor.state.sliceDoc() === draft.text) return;
    // Replace only the part that differs, so the cursor stays with its words.
    const old = editor.state.doc.toString();
    const next = editor.state.toText(draft.text).toString();
    let start = 0;
    while (start < old.length && old[start] === next[start]) start++;
    let end = 0;
    while (end < old.length - start && end < next.length - start && old.at(-1 - end) === next.at(-1 - end)) end++;
    editor.dispatch({
      changes: { from: start, to: old.length - end, insert: Text.of(next.slice(start, next.length - end).split('\n')) },
      annotations: fromDesk.of(true),
    });
  }, [draft.text]);

  const state = draft.saving ? 'Saving…' : draft.text === draft.base.text ? 'Saved' : 'Not saved yet';

  return (
    <div className="editor-box">
      {draft.theirs && (
        <div className="conflict-box" role="alert">
          <p>This changed somewhere else while you were writing. Your words are still here. The other version:</p>
          <pre>{draft.theirs.text || '(empty)'}</pre>
          <div className="empty-actions">
            <Button variant="primary" small onClick={() => resolveDraft(spec.draftId, 'both')}>
              Keep both
            </Button>
            <Button small onClick={() => resolveDraft(spec.draftId, 'mine')}>
              Keep mine
            </Button>
            <Button
              small
              variant={sure ? 'danger' : undefined}
              onClick={() => {
                if (sure) resolveDraft(spec.draftId, 'theirs');
                setSure(!sure);
              }}
            >
              {sure ? 'Yes, drop my words' : 'Use the other'}
            </Button>
          </div>
        </div>
      )}
      {draft.problem && (
        <ErrorLine>
          {draft.problem.message} Your words are kept here.{' '}
          <Button small onClick={() => retryDraft(spec.draftId)}>
            Try again
          </Button>
        </ErrorLine>
      )}
      <div className="editor-tools">
        <span className="editor-state" role="status">
          {state}
        </span>
        {onMakeTask && mode === 'write' && (
          <Button small onClick={() => void makeTask()} title={`Turn the line with the cursor into a task (${MOD}Shift+T)`}>
            Make task
          </Button>
        )}
        <Segmented
          label="Write or read"
          options={[
            ['write', 'Write'],
            ['read', 'Read'],
          ]}
          value={mode}
          onChange={setMode}
        />
      </div>
      {mode === 'write' ? <div ref={holder} /> : <NoteText text={draft.text} />}
    </div>
  );
}
