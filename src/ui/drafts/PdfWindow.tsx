/** Standalone PDF window for a draft (or one of its kept versions): follows rebuilds live. */
import { useCallback, useEffect, useMemo } from 'react';
import type { Desk, NoteId, Shell } from '../../shared/types';
import { AppContext, Empty, showInMain, moment, useApp, useData, useFindKeys, useNotice, type AppValue } from '../parts';
import { Pdf } from './Pdf';
import './drafts.css';

const loadSettings = (desk: Desk) => desk.getSettings();

function Body({ draftId, kept, file }: { draftId: NoteId; kept: string | null; file: string | null }) {
  const { shell } = useApp();
  const notice = useNotice();
  useFindKeys();
  const { data: settings } = useData(loadSettings);
  const load = useCallback((d: Desk) => d.getDraft(draftId), [draftId]);
  const { data: page } = useData(load);
  const theme = settings?.theme ?? 'system';

  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset['theme'];
    else document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  const keptVersion = kept !== null ? page?.versions.find((v) => v.name === kept) : undefined;
  const title = page ? (keptVersion ? `${page.draft.title} — ${keptVersion.label}` : page.draft.title) : '';

  useEffect(() => {
    if (title) document.title = title;
  }, [title]);

  if (page === undefined) return <Empty>Opening…</Empty>;
  if (page === null) {
    return (
      <main className="pdf-window">
        <div className="screen-scroll">
          <Empty>That draft is no longer there.</Empty>
        </div>
      </main>
    );
  }

  const entry = file !== null ? page.files.find((f) => f.file === file) : undefined;
  const version = kept !== null ? kept : file !== null ? String(entry?.size ?? '') : (page.pdf?.version ?? '');
  const hasPdf = kept !== null ? !!keptVersion?.hasPdf : file !== null ? !!entry : !!page.pdf;

  return (
    <main className="pdf-window" aria-label={title}>
      {keptVersion && (
        <div className="pdf-window-strip" role="status">
          Kept version “{keptVersion.label}”, {moment(keptVersion.at)}.
        </div>
      )}
      {!keptVersion && page.building && (
        <div className="pdf-window-strip" role="status">
          Making the PDF…
        </div>
      )}
      {!keptVersion && !page.building && page.build && !page.build.ok && (
        <div className="pdf-window-strip pdf-window-strip--warn" role="alert">
          The last PDF had problems ({moment(page.build.at)}).
        </div>
      )}
      {hasPdf ? (
        <Pdf id={draftId} kept={kept} file={file} version={version} draft={page.draft} standalone pageEdit={!page.found}
          onLatex={page.found ? (place, word) => {
            showInMain({ screen: 'drafts', id: draftId, place, word });
            void shell.showMainWindow();
          } : undefined} />
      ) : (
        <div className="screen-scroll">
          <Empty>{kept !== null ? 'This version has no PDF.' : 'No PDF yet.'}</Empty>
        </div>
      )}
      <div className={notice ? 'toast is-shown' : 'toast'} role="status">{notice}</div>
    </main>
  );
}

export default function PdfWindow({
  desk,
  shell,
  draftId,
  kept,
  file,
}: {
  desk: Desk;
  shell: Shell;
  draftId: NoteId;
  kept: string | null;
  file: string | null;
}) {
  const value = useMemo<AppValue>(
    () => ({ desk, shell, route: { screen: 'drafts', id: draftId }, go: () => {}, back: () => {}, quickAdd: () => {}, openEntry: () => {} }),
    [desk, shell, draftId],
  );
  return (
    <AppContext.Provider value={value}>
      <Body draftId={draftId} kept={kept} file={file} />
    </AppContext.Provider>
  );
}
