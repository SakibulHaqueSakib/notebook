/** A file of the linked folder, to change: plain text, saved only with Save, never over someone else's change. */
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { useEffect, useRef, useState } from 'react';
import { findWord, keepLineEnds, splitLines } from '../../core/texFile';
import type { Desk, DraftFile, NoteId, PdfWord } from '../../shared/types';
import { Button, copyText, currentDraftKey, discardDraft, ErrorLine, MOD, resolveDraft, saveDraft, typeDraft, useApp, useDraft, type DraftSpec, type Saved } from '../parts';

/** The key of a file's unsaved words. */
export const fileKey = (id: NoteId, file: string) => currentDraftKey(`file:${id}:${file}`);
const plain = ({ text, version }: DraftFile): Saved => ({ text: splitLines(text).join('\n'), version });

function fileDraft(desk: Desk, id: NoteId, title: string, file: string): DraftSpec {
  const read = () => desk.readDraftFile(id, file, null);
  return {
    draftId: fileKey(id, file),
    title: `${file} (${title})`,
    route: { screen: 'drafts', id, place: { file, line: null } },
    manual: true,
    load: () => read().then((now) => (now.ok ? plain(now.value) : null)),
    save: async ({ text, version }) => {
      const now = await read();
      if (!now.ok) return now;
      if (now.value.version !== version) return { ok: false, problem: { code: 'changed', message: 'The file changed.' } };
      const saved = await desk.editDraftFile(id, { file, oldText: now.value.text, newText: keepLineEnds(now.value.text, text), version });
      return saved.ok ? { ok: true, value: { text, version: saved.value.version } } : saved;
    },
  };
}

export interface FileSpot {
  line: number;
  column?: number;
  word?: PdfWord;
}

export default function FileEditor({ id, title, data, at, onClose }: {
  id: NoteId;
  title: string;
  data: DraftFile;
  /** Where to put the cursor; a new object goes there again. */
  at: FileSpot;
  onClose: (line: number) => void;
}) {
  const { desk } = useApp();
  const spec = fileDraft(desk, id, title, data.file);
  const draft = useDraft(spec, plain(data));
  const key = spec.draftId;
  const [sure, setSure] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  /** Set while the text comes from the desk, not from the keyboard. */
  const given = useRef(false);
  const dirty = draft.text !== draft.base.text;
  const save = () => void saveDraft(key);

  useEffect(() => {
    const editor = new EditorView({
      parent: holder.current!,
      state: EditorState.create({
        doc: draft.text,
        extensions: [
          history(),
          drawSelection(),
          lineNumbers(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          keymap.of([{ key: 'Mod-s', run: () => (void saveDraft(key), true) }, ...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': `Edit ${data.file}`, spellcheck: 'true' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !given.current) typeDraft(key, update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // One editor per file; later texts arrive below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === draft.text) return;
    given.current = true;
    const line = editor.state.doc.lineAt(editor.state.selection.main.head).number;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: draft.text } });
    editor.dispatch({ selection: { anchor: editor.state.doc.line(Math.min(line, editor.state.doc.lines)).from } });
    given.current = false;
  }, [draft.text]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const { doc } = editor.state;
    const found = at.word && findWord(splitLines(doc.toString()), at.line, at.word);
    const line = doc.line(Math.min(found?.line ?? at.line, doc.lines));
    const anchor = Math.min(line.from + (found?.from ?? at.column ?? 0), line.to);
    editor.dispatch({
      selection: { anchor, head: found ? line.from + found.to : anchor },
      effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
    });
    editor.focus();
  }, [at, key]);

  const leave = () => {
    const line = view.current?.state.doc.lineAt(view.current.state.selection.main.head).number ?? at.line;
    discardDraft(key);
    onClose(line);
  };

  return (
    <div className="draft-file-edit">
      <div className="draft-file-tools">
        <Button small variant="primary" disabled={!dirty || draft.saving || !!draft.theirs} title={`${MOD}S`} onClick={save}>
          Save
        </Button>
        <Button small variant={sure && dirty ? 'danger' : undefined} onClick={() => (dirty && !sure ? setSure(true) : leave())}>
          {!dirty ? 'Close' : sure ? 'Yes, drop my words' : 'Cancel'}
        </Button>
        {sure && dirty && <Button small onClick={() => setSure(false)}>Keep writing</Button>}
        <span className="editor-state" role="status">
          {draft.saving ? 'Saving…' : dirty ? 'Not saved yet' : 'Saved'}
        </span>
      </div>
      {draft.theirs && (
        <div className="conflict-box" role="alert">
          <p>This file was changed in another program while you were writing. That change was not overwritten, and your words are still here. Copy them, load the file again, and put them in where they belong.</p>
          <div className="empty-actions">
            <Button small variant="primary" onClick={() => copyText(draft.text)}>Copy my text</Button>
            <Button small variant={sure ? 'danger' : undefined} onClick={() => {
              if (sure) resolveDraft(key, 'theirs');
              setSure(!sure);
            }}>
              {sure ? 'Yes, drop my words' : 'Load the file again'}
            </Button>
          </div>
        </div>
      )}
      {draft.problem && <ErrorLine>{draft.problem.message} Your words are kept here.</ErrorLine>}
      <div className="draft-file-text" ref={holder} />
    </div>
  );
}
