/** Invented drafts for `fakeDesk`. No folder and no LaTeX: enough to build the screen against. */
import { draftNotes } from '../core/drafts';
import type { DraftDesk, DraftNote, DraftPage, KeptVersion, Result, Task } from '../shared/types';

interface FakeTools {
  /** A desk with nothing in it. */
  empty: boolean;
  tasksOf: (noteId: string) => Task[];
  addEdit: (noteId: string, text: string, at: { file: string; line: number }) => void;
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
    addEdit('draft-0', 'Say how many probes there were', { file: 'main.tex', line: 4 });
    addEdit('draft-0', 'Add the dry-down figure', { file: 'main.tex', line: 6 });
  }
  const versions: KeptVersion[] = [];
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
        files: linked ? [{ file: 'main.tex', size: TEX.length, text: true }] : [], moreFiles: false, main: linked ? 'main.tex' : null,
        engine: 'pdflatex', pdfFile: null, pdf: null, build: null, building: false, boxed: true, versions: linked ? versions : [],
      };
      return page;
    },
    linkDraftFolder: async () => changed(null),
    setDraftFiles: async () => changed(null),
    readDraftFile: async (_id, file) => file === 'main.tex' ? { ok: true, value: { file, text: TEX, version: '1' } } : gone(),
    editDraftFile: async () => noTex(),
    makeDraftPdf: async () => noTex(),
    cancelDraftPdf: async () => ({ ok: true, value: null }),
    getDraftPdf: async () => null,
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
