/** Markdown editor that never loses words. */
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Annotation, EditorState, Text, Transaction } from '@codemirror/state';
import { drawSelection, EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useRef, useState } from 'react';
import { Button, ErrorLine, Segmented } from './bits';
import { MOD, notify } from './data';
import { flushDraft, resolveDraft, retryDraft, typeDraft, useDraft, type DraftSpec, type Saved } from './drafts';
import { isAllowedLink } from '../../shared/links';
import { linkLabel, linkTarget, mediaMarkdown } from '../../shared/media';
import { useApp } from './context';
import { onPhone } from './phone';
import { addMedia } from './media';
import { FindBar, FindButton, useFind, useFindShown, type Finder } from './Find';
import { useFindEditor } from './findEditor';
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
  const { shell } = useApp();
  const draft = useDraft(spec, saved);
  const [mode, setMode] = useState<'write' | 'read'>('write');
  const [sure, setSure] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const attach = useRef<(files: File[], at?: number) => void>(() => {});
  const [attaching, setAttaching] = useState(false);
  const latest = useRef({ text: draft.text, makeTask: () => {} });
  const root = useRef<HTMLDivElement>(null);
  const find = useFind(root);
  const { extension: finding, bar } = useFindEditor(find);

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
    const points = new Set<{ at: number }>();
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
          markdown({ base: markdownLanguage, pasteURLAsLink: false }),
          finding,
          maths,
          livePreview(shell),
          syntaxHighlighting(styles),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'true' }),
          EditorView.updateListener.of((update) => {
            for (const point of points) point.at = update.changes.mapPos(point.at, 1);
            if (!update.docChanged || update.transactions.some((t) => t.annotation(fromDesk))) return;
            typeDraft(spec.draftId, update.state.sliceDoc());
          }),
          EditorView.domEventHandlers({
            blur: () => void flushDraft(spec.draftId),
            paste: (event, current) => {
              const files = Array.from(event.clipboardData?.files ?? []);
              if (files.length && !onPhone) {
                attach.current(files);
                return true;
              }
              const url = event.clipboardData?.getData('text/plain').trim() ?? '';
              if (!/^https?:/i.test(url) || !isAllowedLink(url)) return false;
              const { from, to, empty } = current.state.selection.main;
              const target = linkTarget(url);
              const insert = empty ? `<${target}>` : `[${linkLabel(current.state.sliceDoc(from, to))}](<${target}>)`;
              current.dispatch(current.state.replaceSelection(insert), { userEvent: 'input.paste' });
              return true;
            },
            dragover: (event) => !onPhone && !!event.dataTransfer?.types.includes('Files'),
            drop: (event, current) => {
              const files = Array.from(event.dataTransfer?.files ?? []);
              if (onPhone || !files.length) return false;
              attach.current(files, current.posAtCoords({ x: event.clientX, y: event.clientY }) ?? undefined);
              return true;
            },
          }),
        ],
      }),
    });
    view.current = editor;
    attach.current = (files, at = editor.state.selection.main.to) => {
      if (!files.length || points.size) return;
      const point = { at };
      points.add(point);
      setAttaching(true);
      void addMedia(shell, files, (path, name) => {
        if (view.current !== editor) return false;
        const eol = editor.state.lineBreak;
        const before = point.at ? eol + eol : '';
        const insert = before + mediaMarkdown(path, name, 'Notes/note.md') + eol + eol;
        editor.dispatch({ changes: { from: point.at, insert }, userEvent: 'input' });
        return true;
      }).finally(() => {
        points.delete(point);
        if (view.current === editor) setAttaching(false);
      });
    };
    return () => {
      attach.current = () => {};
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
      // Not typed here, so not for this editor's undo.
      annotations: [fromDesk.of(true), Transaction.addToHistory.of(false)],
    });
  }, [draft.text]);

  const state = draft.saving ? 'Saving…' : draft.text === draft.base.text ? 'Saved' : 'Not saved yet';

  return (
    <div className="editor-box" ref={root}>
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
        {!onPhone && mode === 'write' && <>
          <input hidden ref={input} type="file" multiple onChange={(event) => {
            attach.current(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
          }} />
          <Button small disabled={attaching} onClick={() => input.current?.click()}>Add picture or file</Button>
          {attaching && <span role="status">Adding file…</span>}
        </>}
        <FindButton find={find} />
        <Segmented
          label="Write or read"
          options={[
            ['write', 'Write'],
            ['read', 'Read'],
          ]}
          value={mode}
          onChange={(next) => { if (!attaching) setMode(next); }}
        />
      </div>
      {mode === 'write' ? (
        <>
          <div ref={holder} />
          {bar}
        </>
      ) : (
        <Read text={draft.text} find={find} />
      )}
    </div>
  );
}

function Read({ text, find }: { text: string; find: Finder }) {
  const page = useRef<HTMLDivElement>(null);
  const matches = useFindShown(find, page, text);
  return (
    <>
      {find.open && <FindBar find={find} matches={matches} />}
      <div ref={page} tabIndex={-1} className="editor-read"><NoteText text={text} /></div>
    </>
  );
}
