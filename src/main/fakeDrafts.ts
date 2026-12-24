/** Invented drafts for `fakeDesk`. No folder and no LaTeX: enough to build the screen against. */
import { captureSources, draftNotes } from '../core/drafts';
import type { DraftDesk, DraftSource, DraftNote, DraftPage, KeptVersion, Result, Task } from '../shared/types';

interface FakeTools {
  /** A desk with nothing in it. */
  empty: boolean;
  tasksOf: (noteId: string) => Task[];
  addEdit: (noteId: string, text: string, source: DraftSource) => void;
  changed: <T>(value: T) => Result<T>;
  nextId: (prefix: string) => string;
}

const TEX = ['\\documentclass{article}', '\\begin{document}', '\\section{Probe drift}', 'The probes drifted over one season.', '', '% TODO figure', '\\end{document}', ''].join('\n');

export function fakeDrafts({ empty, tasksOf, addEdit, changed, nextId }: FakeTools) {
  const gone = () => ({ ok: false as const, problem: { code: 'notFound' as const, message: 'That is no longer there.' } });
  const noTex = () => ({ ok: false as const, problem: { code: 'invalid' as const, message: 'The demo has no LaTeX.' } });
  const make = (id: string, title: string, rest: Partial<DraftNote>): DraftNote => ({
    id, title, kind: 'paper', status: 'writing', venue: '', due: null, work: '', body: '', version: '1', openEdits: 0, doneEdits: 0, ...rest,
  });
  const drafts: DraftNote[] = empty ? [] : [
    make('draft-0', 'Probe drift over a season', { venue: 'Field Methods Letters', body: draftNotes('## Notes\nShorten the introduction.\n\n## Edits\n') }),
    make('draft-1', 'Thesis chapter 3', { kind: 'thesis', status: 'review' }),
  ];
  if (!empty) {
    addEdit('draft-0', 'Say how many probes there were', { at: { file: 'main.tex', line: 4 } });
    addEdit('draft-0', 'Add the dry-down figure', { at: { file: 'main.tex', line: 6 } });
  }
  const copies = new Map<string, Uint8Array>();
  const captured = new Map<string, string>();
  const versions: KeptVersion[] = [];
  let tex = { text: TEX, version: '1' };
  const counted = (draft: DraftNote): DraftNote => {
    const edits = tasksOf(draft.id);
    return { ...draft, openEdits: edits.filter(t => !t.done).length, doneEdits: edits.filter(t => t.done).length };
  };
  const desk: DraftDesk = {
    listDrafts: async () => drafts.map(counted).sort((a, b) => a.title.localeCompare(b.title)),
    addDraft: async ({ title }) => {
      const draft = make(nextId('draft'), title, {});
      drafts.push(draft);
      return changed({ ...draft });
    },
    updateDraft: async (id, { body, version, expected, deskId, ...patch }) => {
      void expected;
      void deskId;
      const draft = drafts.find(d => d.id === id);
      if (!draft) return gone();
      if (version !== undefined && version !== draft.version) return { ok: false, problem: { code: 'changed', message: 'This changed in the meantime.' } };
      Object.assign(draft, patch, body && { body: body.text }, { version: nextId('v') });
      return changed(counted(draft));
    },
    getDraft: async id => {
      const draft = drafts.find(d => d.id === id);
      if (!draft) return null;
      const linked = id === 'draft-0';
      const page: DraftPage = {
        draft: counted(draft), edits: tasksOf(id), folder: linked ? '/demo/Paper' : null, found: linked,
        files: linked ? [{ file: 'main.tex', size: tex.text.length, text: true }] : [], moreFiles: false, main: linked ? 'main.tex' : null,
        engine: 'pdflatex', pdfFile: null, pdf: null, build: null, building: false, boxed: true, versions: linked ? versions : [],
      };
      return page;
    },
    linkDraftFolder: async () => changed(null),
    setDraftFiles: async () => changed(null),
    listDraftFiles: async () => drafts.filter(d => d.id === 'draft-0').map(({ id, title }) => ({ id, title, files: ['main.tex'] })),
    readDraftFile: async (_id, file) => file === 'main.tex' ? { ok: true, value: { file, ...tex } } : gone(),
    editDraftFile: async (_id, { oldText, newText, version }) => {
      if (version !== tex.version || oldText !== tex.text) return { ok: false, problem: { code: 'changed', message: 'The file changed. Read it again.' } };
      tex = { text: newText, version: nextId('v') };
      return changed({ version: tex.version });
    },
    findDraftLine: async () => noTex(),
    makeDraftPdf: async () => noTex(),
    cancelDraftPdf: async () => ({ ok: true, value: null }),
    getDraftPdf: async (_id, _kept, _file, copy) => copy ? copies.get(copy) ?? null : null,
    keepDraftPdf: async (_id, bytes) => {
      const key = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))), n => n.toString(16).padStart(2, '0')).join('');
      copies.set(key, bytes);
      return changed(key);
    },
    addDraftSources: async (id, entries, version) => {
      const draft = drafts.find(d => d.id === id);
      if (!draft) return gone();
      if (version !== draft.version) return { ok: false, problem: { code: 'changed', message: 'The draft changed. Try again.' } };
      let edits = captured.get(id) ?? '';
      let added = 0;
      for (const { edit, notes, ...source } of entries) {
        if (edit) {
          const next = captureSources(edits, [{ ...source, edit }]);
          edits = next.body;
          if (next.added) addEdit(id, edit, source);
          added += next.added;
        }
        if (notes) {
          const next = captureSources('## Notes\n' + draft.body, [{ ...source, notes }]);
          draft.body = draftNotes(next.body);
          added += next.added;
        }
      }
      captured.set(id, edits);
      if (added) draft.version = nextId('v');
      return changed(added);
    },
    keepDraftVersion: async (_id, label) => {
      const version = { name: nextId('kept'), label: label || 'Version', at: new Date().toISOString(), files: ['main.tex'], hasPdf: false };
      versions.unshift(version);
      return changed(version);
    },
    removeDraftVersion: async (_id, name) => {
      versions.splice(versions.findIndex(v => v.name === name), 1);
      return changed({ removed: true });
    },
    compareDraftVersions: async () => ({ ok: true, value: [] }),
  };
  const findDraft = (id: string) => drafts.find(d => d.id === id);
  return { desk, drafts, findDraft };
}
