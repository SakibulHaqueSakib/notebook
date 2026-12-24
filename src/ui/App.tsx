import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import type { Desk, Shell } from '../shared/types';
import { Banners } from './frame/Banners';
import { Palette } from './frame/Palette';
import { QuickAdd } from './frame/QuickAdd';
import { Rail } from './frame/Rail';
import {
  AppContext,
  connectDrafts,
  flushAll,
  MAC,
  noteDraftFor,
  notify,
  onPhone,
  useApp,
  useData,
  useNotice,
  type AppValue,
  type QuickKind,
  type Route,
  type ScreenName,
} from './parts';
import { START, step } from './parts/route';
import { goBack } from './frame/back';
import { SharedCopy } from './settings/SharedCopy';
import { Meetings } from './screens/Meetings';
import { Tasks } from './screens/Tasks';
import { Thoughts } from './screens/Thoughts';
import { Today } from './screens/Today';
import { Work } from './screens/Work';

// Screens kept in their own folders, loaded when first shown. A missing one says so.
const others = import.meta.glob<{ default: ComponentType }>('./{papers,settings,ailog,setup,drafts}/index.tsx');
function screenFrom(folder: string): ComponentType {
  const load = others[`./${folder}/index.tsx`];
  return load ? lazy(load) : () => <p className="screen-scroll">This screen is not built yet.</p>;
}
const Papers = screenFrom('papers');
const Settings = screenFrom('settings');
const AiLog = screenFrom('ailog');
const Setup = screenFrom('setup');
const Drafts = screenFrom('drafts');

const SCREENS: Record<ScreenName, ComponentType> = {
  today: Today,
  tasks: Tasks,
  papers: Papers,
  work: Work,
  meetings: Meetings,
  thoughts: Thoughts,
  ailog: AiLog,
  drafts: Drafts,
  settings: Settings,
};
/** Ctrl+1 … Ctrl+8 (Cmd on a Mac), in the order of the left bar. */
const ORDER: ScreenName[] = ['today', 'tasks', 'papers', 'work', 'drafts', 'meetings', 'thoughts', 'ailog'];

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
  const { route, go, quickAdd } = useApp();
  const { data: settings, failed } = useData(loadSettings);
  const [palette, setPalette] = useState(false);
  const ready = !!settings?.setupDone;
  const theme = settings?.theme ?? 'system';

  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset['theme'];
    else document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  useEffect(() => {
    if (!ready) return;
    const onKey = (event: KeyboardEvent) => {
      // On a Mac, Ctrl+K and Ctrl+N edit text.
      if (!(MAC ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return;
      const screen = ORDER[Number(event.key) - 1] ?? (event.key === ',' ? 'settings' : undefined);
      const key = event.key.toLowerCase();
      if (!screen && key !== 'k' && key !== 'n') return;
      event.preventDefault();
      event.stopPropagation();
      // Only one dialog at a time.
      if (document.querySelector('dialog[open]')) return void (key === 'k' && setPalette(false));
      if (screen) go({ screen });
      else if (key === 'k') setPalette(true);
      else quickAdd();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [ready, go, quickAdd]);

  if (!settings) return failed ? <p role="alert">The desk could not be opened.</p> : null;
  if (!settings.setupDone) {
    return (
      <Guard>
        <Suspense>
          <Setup />
        </Suspense>
        {onPhone && <SharedCopy firstRun />}
      </Guard>
    );
  }
  const Current = SCREENS[route.screen];
  return (
    <div className="app-shell">
      <Rail onSearch={() => setPalette(true)} />
      <main className="workspace-area">
        <Banners />
        <Guard key={route.screen}>
          <Suspense>
            <Current />
          </Suspense>
        </Guard>
      </main>
      {palette && <Palette onClose={() => setPalette(false)} />}
      {onPhone && <SharedCopy firstRun={false} />}
    </div>
  );
}

function Toast() {
  const notice = useNotice();
  return (
    <div className={notice ? 'toast is-shown' : 'toast'} role="status">
      {notice}
    </div>
  );
}

export function App({ desk, shell }: { desk: Desk; shell: Shell }) {
  const [way, setWay] = useState<Route[]>([START]);
  const route = way.at(-1)!;
  const go = useCallback((to: Route) => setWay((now) => step(now, to)), []);
  const [adding, setAdding] = useState<{ kind?: QuickKind } | null>(null);
  const [quickAdd] = useState(() => (kind?: QuickKind) => setAdding({ kind }));
  const value = useMemo<AppValue>(() => ({ desk, shell, route, go, quickAdd }), [desk, shell, route, go, quickAdd]);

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

  // The phone's Back button asks this (MainActivity.java).
  useEffect(() => {
    window.goBack = () => goBack() || (way.length > 1 && (setWay(way.slice(0, -1)), true));
  }, [way]);

  return (
    <AppContext.Provider value={value}>
      <Frame />
      {adding && <QuickAdd kind={adding.kind} onClose={() => setAdding(null)} />}
      <Toast />
    </AppContext.Provider>
  );
}
