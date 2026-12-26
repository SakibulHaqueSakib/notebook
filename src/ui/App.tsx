import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import type { Desk, Shell } from '../shared/types';
import { EntryDialog } from './calendar/EntryDialog';
import './calendar/calendar.css';
import { Banners } from './frame/Banners';
import { Palette } from './frame/Palette';
import { QuickAdd } from './frame/QuickAdd';
import { Rail } from './frame/Rail';
import {
  AppContext,
  connectDrafts,
  dismiss,
  FileViewer,
  flushAll,
  Loading,
  MAC,
  MOD,
  noteDraftFor,
  notify,
  onPhone,
  onShowInMain,
  redo,
  Splitter,
  undo,
  useApp,
  useData,
  useFindKeys,
  WorkProvider,
  useNotice,
  useNoticeAction,
  usePane,
  type AppValue,
  type EntryInit,
  type QuickKind,
  type Route,
  type ScreenName,
} from './parts';
import { START, step } from './parts/route';
import { goBack } from './frame/back';
import { SharedCopy } from './settings/SharedCopy';
import { DeskMissing } from './settings/Desk';
import { Meetings } from './screens/Meetings';
import { Summaries } from './screens/Summaries';
import { Tasks } from './screens/Tasks';
import { Thoughts } from './screens/Thoughts';
import { Today } from './screens/Today';
import { Work } from './screens/Work';

// Screens kept in their own folders, loaded when first shown. A missing one says so.
const others = import.meta.glob<{ default: ComponentType }>('./{papers,settings,ailog,setup,drafts,calendar}/index.tsx');
function screenFrom(folder: string): ComponentType {
  const load = others[`./${folder}/index.tsx`];
  return load ? lazy(load) : () => <p className="screen-scroll">This screen is not built yet.</p>;
}
const Papers = screenFrom('papers');
const Settings = screenFrom('settings');
const AiLog = screenFrom('ailog');
const Setup = screenFrom('setup');
const Drafts = screenFrom('drafts');
const Calendar = screenFrom('calendar');

const SCREENS: Record<ScreenName, ComponentType> = {
  today: Today,
  tasks: Tasks,
  papers: Papers,
  work: Work,
  meetings: Meetings,
  calendar: Calendar,
  thoughts: Thoughts,
  summaries: Summaries,
  ailog: AiLog,
  drafts: Drafts,
  settings: Settings,
};
/** Ctrl+1 … Ctrl+9 (Cmd on a Mac), keeping their keys; Ctrl+0 opens Calendar. */
const ORDER: ScreenName[] = ['today', 'tasks', 'papers', 'work', 'drafts', 'meetings', 'thoughts', 'ailog', 'summaries'];

/** A screen that breaks must not take the rest of the window with it. */
class Guard extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override render() {
    return this.state.broken ? (
      <p className="screen-scroll" role="alert">
        This screen could not be shown. Your files were not changed.
      </p>
    ) : (
      this.props.children
    );
  }
}

const loadSettings = (desk: Desk) => desk.getSettings();

function Frame() {
  const { desk, route, go, quickAdd } = useApp();
  const { data: settings, failed } = useData(loadSettings);
  /** The words it opens with, or `null`: closed. */
  const [palette, setPalette] = useState<string | null>(null);
  const [linkedFile, setLinkedFile] = useState<{ file: string; line: number | null } | null>(null);
  const rail = usePane('rail', { mode: 'px', defaultSize: 210, min: 160, max: 360, otherMin: 480, fold: { width: 52, below: 110 } });
  const { toggleFold } = rail;
  const missing = !!settings?.deskMissing && !onPhone;
  const ready = !!settings?.setupDone && !missing;
  const theme = settings?.theme ?? 'system';

  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset['theme'];
    else document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  useFindKeys(ready ? setPalette : undefined);
  useEffect(() => {
    if (!ready) return;
    const onKey = (event: KeyboardEvent) => {
      // On a Mac, Ctrl+K, Ctrl+N and Ctrl+B edit text.
      if (!(MAC ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return;
      const screen = event.key === '0' ? 'calendar' : (ORDER[Number(event.key) - 1] ?? (event.key === ',' ? 'settings' : undefined));
      const key = event.key.toLowerCase();
      if (!screen && key !== 'k' && key !== 'n' && (onPhone || key !== 'b')) return;
      event.preventDefault();
      event.stopPropagation();
      // Only one dialog at a time.
      if (document.querySelector('dialog[open]')) return void (key === 'k' && setPalette(null));
      if (screen) go({ screen });
      else if (key === 'k') setPalette('');
      else if (key === 'b') toggleFold();
      else quickAdd();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [ready, go, quickAdd, toggleFold]);

  useEffect(() => {
    if (!ready) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(MAC ? event.metaKey : event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      const again = event.shiftKey ? key === 'z' : key === 'y';
      if (!again && (event.shiftKey || key !== 'z')) return;
      // Text fields, editors and dialogs keep their own.
      if ((event.target as Element).closest?.('input:not([type=checkbox], [type=radio]), textarea, [contenteditable=true]') || document.querySelector('dialog[open], :popover-open')) return;
      event.preventDefault();
      void (again ? redo(desk) : undo(desk));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ready, desk]);

  if (!settings) return failed ? <p role="alert">The desk could not be opened.</p> : <Loading />;
  if (missing) return <DeskMissing settings={settings} />;
  if (!settings.setupDone) {
    return (
      <Guard>
        <Suspense fallback={<Loading />}>
          <Setup />
        </Suspense>
        {onPhone && <SharedCopy firstRun />}
      </Guard>
    );
  }
  const Current = SCREENS[route.screen];
  return (
    <div className={rail.folded ? 'app-shell is-rail-folded' : 'app-shell'} style={rail.varStyle('--rail-width')}>
      <Rail onSearch={() => setPalette('')} folded={rail.folded} onToggleFold={rail.toggleFold} />
      <Splitter pane={rail} orientation="vertical" label="Resize sidebar" />
      <main className="workspace-area" data-kind={route.screen}>
        <Banners />
        <Guard key={route.screen}>
          <Suspense fallback={<Loading />}>
            <WorkProvider>
              <Current />
            </WorkProvider>
          </Suspense>
        </Guard>
      </main>
      {palette !== null && <Palette words={palette} onClose={() => setPalette(null)} onOpenFile={setLinkedFile} sidebarFolded={rail.folded} onToggleSidebar={rail.toggleFold} />}
      {linkedFile && <FileViewer link={linkedFile} onClose={() => setLinkedFile(null)} />}
      {onPhone && <SharedCopy firstRun={false} />}
    </div>
  );
}

function Toast() {
  const notice = useNotice();
  const action = useNoticeAction();
  const run = useCallback(() => {
    dismiss();
    action?.run();
  }, [action]);
  return (
    <div className={notice ? 'toast is-shown' : 'toast'} role="status">
      {notice}
      {action && (
        <button type="button" className="btn btn-sm" title={`${action.label} (${MOD}${action.label === 'Redo' ? 'Shift+' : ''}Z)`} onClick={run}>
          {action.label}
        </button>
      )}
    </div>
  );
}

export function App({ desk, shell }: { desk: Desk; shell: Shell }) {
  const [way, setWay] = useState<Route[]>([START]);
  const route = way.at(-1)!;
  const go = useCallback((to: Route) => setWay((now) => step(now, to)), []);
  const back = useCallback(() => setWay((now) => (now.length > 1 ? now.slice(0, -1) : now)), []);
  const [adding, setAdding] = useState<{ kind?: QuickKind } | null>(null);
  const [quickAdd] = useState(() => (kind?: QuickKind) => setAdding({ kind }));
  const [entryInit, setEntryInit] = useState<EntryInit | null>(null);
  const [openEntry] = useState(() => (init: EntryInit = {}) => setEntryInit(init));
  const value = useMemo<AppValue>(() => ({ desk, shell, route, go, back, quickAdd, openEntry }), [desk, shell, route, go, back, quickAdd, openEntry]);

  useEffect(() => {
    connectDrafts(noteDraftFor(desk));
    const save = () => void flushAll();
    const failed = () => notify('Something went wrong. Please try again.');
    // Closing the window or the app: send what is still waiting.
    window.addEventListener('beforeunload', save);
    // A phone stops an app that is out of sight without a word.
    const hidden = () => document.hidden && save();
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('unhandledrejection', failed);
    return () => {
      window.removeEventListener('beforeunload', save);
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('unhandledrejection', failed);
    };
  }, [desk]);

  useEffect(() => onShowInMain(go), [go]);

  // The phone's Back button asks this (MainActivity.java).
  useEffect(() => {
    window.goBack = () => goBack() || (way.length > 1 && (setWay(way.slice(0, -1)), true));
  }, [way]);

  return (
    <AppContext.Provider value={value}>
      <Frame />
      {adding && <QuickAdd kind={adding.kind} onClose={() => setAdding(null)} />}
      {entryInit && <EntryDialog init={entryInit} onClose={() => setEntryInit(null)} />}
      <Toast />
    </AppContext.Provider>
  );
}
