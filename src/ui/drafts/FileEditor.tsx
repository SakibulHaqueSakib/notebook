/** A file of the linked folder, to change: plain text, saved only with Save, never over someone else's change. */
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { findWord, keepLineEnds, splitLines } from '../../core/texFile';
import type { Desk, DraftFile, NoteId, PdfWord } from '../../shared/types';
import { Button, copyText, currentDraftKey, discardDraft, ErrorLine, MOD, resolveDraft, saveDraft, typeDraft, useApp, useDraft, type DraftSpec, type Finder, type Saved } from '../parts';
import { useFindEditor } from '../parts/findEditor';

/** The key of a file's unsaved words. */
export const fileKey = (id: NoteId, file: string) => currentDraftKey(`file:${id}:${file}`);
const plain = ({ text, version }: DraftFile): Saved => ({ text: splitLines(text.replace(/^\ufeff/, '')).join('\n'), version });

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
      // The UTF-8 marker belongs before the first keystroke, even after Select all.
      const source = now.value.text;
      const bom = source.startsWith('\ufeff') ? '\ufeff' : '';
      const newText = bom + keepLineEnds(source.slice(bom.length), text);
      const saved = await desk.editDraftFile(id, { file, oldText: source, newText, version });
      return saved.ok ? { ok: true, value: { text, version: saved.value.version } } : saved;
    },
  };
}

export interface FileSpot {
  /** Without one: where the unsaved words are. */
  line?: number;
  column?: number;
  word?: PdfWord;
}

export default function FileEditor({ id, title, data, at, find, all, onClose }: {
  id: NoteId;
  title: string;
  data: DraftFile;
  /** Where to put the cursor; a new object goes there again. */
  at: FileSpot;
  find: Finder;
  /** Search all files: its switch and what it found. */
  all: { button: ReactNode; list: ReactNode };
  onClose: (line: number) => void;
}) {
  const { desk } = useApp();
  const spec = fileDraft(desk, id, title, data.file);
  const draft = useDraft(spec, plain(data));
  const key = spec.draftId;
  const dirty = draft.text !== draft.base.text;
  /** What was pressed that drops words, and waits for a yes. */
  const [sure, setSure] = useState<'cancel' | 'load' | null>(null);
  const cancelling = dirty && sure === 'cancel';
  const holder = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const saved = useRef(draft.base.text);
  useEffect(() => { saved.current = draft.base.text; });
  const save = () => void saveDraft(key);
  const { extension: finding, bar } = useFindEditor(find, { more: all.button, children: all.list });

  const extensions = useMemo(() => [
    history(),
    drawSelection(),
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    keymap.of([{ key: 'Mod-s', run: () => (void saveDraft(key), true) }, ...defaultKeymap, ...historyKeymap]),
    finding,
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': `Edit ${data.file}`, spellcheck: 'true', tabindex: '0' }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) typeDraft(key, update.state.doc.toString());
    }),
  ], [data.file, key, finding]);

  useEffect(() => {
    const editor = new EditorView({
      parent: holder.current!,
      state: EditorState.create({ doc: draft.text, extensions }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // One editor per file; later texts arrive below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extensions]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === draft.text) return;
    // Loading another program's text also ends the old undo history.
    const line = editor.state.doc.lineAt(editor.state.selection.main.head).number;
    const state = EditorState.create({ doc: draft.text, extensions });
    const anchor = state.doc.line(Math.min(line, state.doc.lines)).from;
    editor.setState(state);
    editor.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
  }, [draft.text, extensions]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const { doc } = editor.state;
    const text = doc.toString();
    let same = 0;
    if (!at.line && text !== saved.current) while (text[same] === saved.current[same]) same++;
    const wanted = at.line ?? doc.lineAt(same).number;
    const found = at.word && findWord(splitLines(text), wanted, at.word);
    const line = doc.line(Math.min(found?.line ?? wanted, doc.lines));
    const anchor = Math.min(line.from + (found?.from ?? at.column ?? 0), line.to);
    editor.dispatch({
      selection: { anchor, head: found ? line.from + found.to : anchor },
      effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
    });
    editor.focus();
  }, [at, key]);

  const leave = () => {
    const line = view.current?.state.doc.lineAt(view.current.state.selection.main.head).number ?? 1;
    discardDraft(key);
    onClose(line);
  };

  return (
    <div className="draft-file-edit">
      <div className="draft-file-tools">
        <Button small variant="primary" disabled={!dirty || draft.saving || !!draft.theirs} title={`${MOD}S`} onClick={save}>
          Save
        </Button>
        <Button small disabled={draft.saving} variant={cancelling ? 'danger' : undefined} onClick={() => (dirty && !cancelling ? setSure('cancel') : leave())}>
          {!dirty ? 'Close' : cancelling ? 'Yes, drop my words' : 'Cancel'}
        </Button>
        {cancelling && <Button small onClick={() => setSure(null)}>Keep writing</Button>}
        <span className="editor-state" role="status">
          {draft.saving ? 'Saving…' : dirty ? 'Not saved yet' : 'Saved'}
        </span>
      </div>
      {draft.theirs && (
        <div className="conflict-box" role="alert">
          <p>The file or its folder changed. Copy your words, then load the file again.</p>
          <div className="empty-actions">
            <Button small variant="primary" onClick={() => copyText(draft.text)}>Copy my text</Button>
            <Button small variant={sure === 'load' ? 'danger' : undefined} onClick={() => {
              if (sure === 'load') resolveDraft(key, 'theirs');
              setSure(sure === 'load' ? null : 'load');
            }}>
              {sure === 'load' ? 'Yes, drop my words' : 'Load the file again'}
            </Button>
          </div>
        </div>
      )}
      {draft.problem && <ErrorLine>{draft.problem.message} Your words are kept here.</ErrorLine>}
      <div className="draft-file-text" ref={holder} />
      {bar}
    </div>
  );
}
