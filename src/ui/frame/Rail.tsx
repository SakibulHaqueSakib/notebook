import { useEffect, useRef, useState, type ReactNode } from 'react';
import { APP_NAME } from '../../shared/app';
import type { Desk, SyncState } from '../../shared/types';
import { ago, Button, Icon, KindIcon, menuKeys, MOD, onPhone, PHONE_UNREAD, plural, report, useApp, useData, useMenu, type IconName, type MenuItem, type ScreenName } from '../parts';
import { NEW_LABEL, SCREEN, useNew } from '../screens/actions';

const loadCounts = async (desk: Desk) => {
  const [overview, tasks, papers, sync] = await Promise.all([
    desk.overview(),
    desk.listTasks({}),
    desk.listPapers({}),
    desk.getSyncState(),
  ]);
  return {
    today: overview.doNow.length,
    tasks: tasks.length,
    papers: papers.length,
    work: overview.workingOn.length,
    aiChecks: tasks.filter((t) => t.source.kind === 'ai').length,
    sync,
  };
};

function syncLabel({ status, conflicts, lastSyncAt, waiting, progress }: SyncState): [look: string, text: string] {
  if (status === 'off') return ['offline', 'Not synced'];
  if (status === 'error') return ['error', 'Sync stopped'];
  if (status === 'needsApproval') return ['conflict', 'Sync needs you'];
  // Said first: a conflict needs the user, changes only wait for Sync.
  if (conflicts && waiting && status === 'idle') return ['conflict', `${plural(conflicts, 'conflict')} · ${waiting} waiting`];
  if (waiting !== undefined && !conflicts && status === 'idle') return ['ok', plural(waiting, 'change') + ' waiting'];
  if (conflicts) return ['conflict', plural(conflicts, 'sync conflict')];
  if (status === 'offline') return ['offline', 'Offline'];
  if (status === 'syncing') return ['ok', progress?.text ?? 'Syncing…'];
  return ['ok', lastSyncAt ? `Synced · ${ago(lastSyncAt)}` : 'Not synced yet'];
}

/** One screen in the bar. With `add` it has a + for a new one, and a menu on the right button. */
function NavRow({ add, more = [], children }: { add?: keyof typeof NEW_LABEL; more?: MenuItem[]; children: ReactNode }) {
  const make = useNew();
  // Papers come from Zotero, on the computer.
  const kind = add === 'paper' && onPhone ? undefined : add;
  const items = kind ? [{ label: NEW_LABEL[kind], icon: SCREEN[kind], run: () => void make(kind) }, ...more] : [];
  const menu = useMenu(kind ? NEW_LABEL[kind] : '', items, add && SCREEN[add]);
  return (
    <div className={kind ? 'nav-row has-add' : 'nav-row'} data-kind={add && SCREEN[add]} onContextMenu={menu.onContextMenu}>
      {children}
      {kind && (
        <button type="button" className="nav-add" aria-label={NEW_LABEL[kind]} title={NEW_LABEL[kind]} onClick={() => void make(kind)}>
          <Icon name="plus" small />
        </button>
      )}
      {menu.menu}
    </div>
  );
}

export function Rail({
  onSearch,
  folded = false,
  onToggleFold,
}: {
  onSearch: () => void;
  folded?: boolean;
  onToggleFold?: () => void;
}) {
  const { route, go, quickAdd, desk } = useApp();
  const { data } = useData(loadCounts);
  const [look, label] = data ? syncLabel(data.sync) : ['ok', ''];
  // A phone shows the first four screens in a bar at the bottom, and all of them when this is open.
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(route);
  if (shown !== route) {
    setShown(route);
    setOpen(false);
  }
  // The phone's sheet works as a menu does: arrows, Escape, and the focus back on More.
  const sheet = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const inSheet = () => [...(sheet.current?.querySelectorAll<HTMLElement>('button') ?? [])].filter((b) => b.checkVisibility());
  const escaped = useRef(false);
  useEffect(() => {
    if (!open && escaped.current) moreButton.current?.focus();
    escaped.current = false;
    if (!open) return;
    inSheet()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('[popover]:popover-open, dialog[open]')) return;
      if (event.key === 'Escape') {
        escaped.current = true;
        setOpen(false);
      } else menuKeys(event, inSheet());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const item = (screen: ScreenName, icon: IconName, text: string, count?: number, dot?: string) => (
    <button
      type="button"
      className="nav-item"
      data-kind={screen}
      aria-current={route.screen === screen ? 'page' : undefined}
      title={folded ? (count ? `${text} (${count})` : dot ? `${text} · ${dot}` : text) : undefined}
      onClick={() => {
        setOpen(false);
        go({ screen });
      }}
    >
      <KindIcon name={icon} />
      <span className="nav-label">{text}</span>
      {!!count && <span className="nav-count">{count}</span>}
      {dot && (
        <span className="nav-dot" title={dot}>
          <span className="sr-only">{dot}</span>
        </span>
      )}
    </button>
  );

  const classes = ['rail', open && 'is-open', !onPhone && folded && 'is-folded'].filter(Boolean).join(' ');

  return (
    <aside className={classes} aria-label="Main menu">
      {open && <button type="button" className="rail-scrim" data-back aria-label="Close menu" onClick={() => setOpen(false)} />}
      <div className="rail-brand">
        <span className="brand-mark">
          <span className="brand-glyph">
            <Icon name="desk" />
          </span>
          <span className="brand-name">{APP_NAME}</span>
        </span>
        {!onPhone && onToggleFold && (
          <button
            type="button"
            className="rail-fold-btn"
            aria-label={folded ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!folded}
            title={`${folded ? 'Expand' : 'Collapse'} sidebar (${MOD}B)`}
            onClick={onToggleFold}
          >
            <Icon name="sidebar" small />
          </button>
        )}
      </div>
      <div ref={sheet} className="rail-sheet">
        <div className="rail-actions">
          <button type="button" className="rail-search-btn" onClick={() => (setOpen(false), onSearch())} title={`Search and commands (${MOD}K; ${MOD}F where there is no text to find in)`}>
            <span className="rail-search-label">
              <Icon name="search" small />
              <span className="rail-search-text">Search</span>
            </span>
            <span className="kbd">{MOD}K</span>
          </button>
          <button type="button" className="rail-add-btn" onClick={() => quickAdd()} aria-label={`Quick add (${MOD}N)`} title={`Quick add (${MOD}N)`}>
            <Icon name="plus" small />
          </button>
        </div>
        <nav className="rail-nav" aria-label="Screens">
          <NavRow>{item('today', 'today', 'Today', data?.today)}</NavRow>
          <NavRow add="task">{item('tasks', 'tasks', 'Tasks', data?.tasks)}</NavRow>
          <NavRow add="paper" more={[{ label: 'Check Zotero', run: () => void desk.checkZotero().then(report) }]}>
            {item('papers', 'papers', 'Papers', data?.papers)}
          </NavRow>
          <NavRow add="work">{item('work', 'work', 'Work', data?.work)}</NavRow>
          <NavRow add="draft">{item('drafts', 'drafts', 'Drafts')}</NavRow>
          <NavRow add="meeting">{item('meetings', 'meetings', 'Meetings')}</NavRow>
          <NavRow add="event">{item('calendar', 'calendar', 'Calendar')}</NavRow>
          <NavRow add="thought">{item('thoughts', 'thoughts', 'Thoughts')}</NavRow>
          <NavRow>{item('ailog', 'ailog', 'AI log', undefined, data?.aiChecks ? `${data.aiChecks} to check` : undefined)}</NavRow>
          <NavRow>{item('summaries', 'summaries', 'Summaries')}</NavRow>
        </nav>
        <div className="rail-footer">
          <div className="rail-sync" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)' }}>
            <button
              type="button"
              className="sync-pill"
              data-sync={look}
              title={folded ? [label || 'Sync', data?.sync.phoneUnread && PHONE_UNREAD].filter(Boolean).join('. ') : undefined}
              style={{ flex: 1, minWidth: 0, width: 'auto' }}
              onClick={() => {
                setOpen(false);
                go({ screen: 'settings', section: 'sync' });
              }}
            >
              <span className="sync-dot" aria-hidden="true" />
              <span className="sync-label" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
            </button>
            {!folded && data?.sync.waiting !== undefined && (
              <Button
                small
                variant={data.sync.waiting > 0 ? undefined : 'ghost'}
                disabled={data.sync.status === 'syncing'}
                onClick={() => void desk.syncNow().then(report)}
              >
                Sync
              </Button>
            )}
          </div>
          {!folded && data?.sync.phoneUnread && <p role="status" className="setting-help">{PHONE_UNREAD}</p>}
          {item('settings', 'settings', 'Settings')}
        </div>
      </div>
      {onPhone && (
        <nav className="rail-bar" aria-label="Main screens">
          {item('today', 'today', 'Today', data?.today)}
          {item('tasks', 'tasks', 'Tasks', data?.tasks)}
          {item('papers', 'papers', 'Papers', data?.papers)}
          {item('work', 'work', 'Work', data?.work)}
          <button ref={moreButton} type="button" className="nav-item rail-more" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
            <Icon name="more" />
            More
          </button>
        </nav>
      )}
    </aside>
  );
}
