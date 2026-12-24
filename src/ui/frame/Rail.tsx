import { useState } from 'react';
import { APP_NAME } from '../../shared/app';
import type { Desk, SyncState } from '../../shared/types';
import { ago, Button, Icon, KindIcon, MOD, onPhone, plural, report, useApp, useData, type IconName, type ScreenName } from '../parts';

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

  const item = (screen: ScreenName, icon: IconName, text: string, count?: number, dot?: string) => (
    <button
      type="button"
      className="nav-item"
      data-kind={screen}
      aria-current={route.screen === screen ? 'page' : undefined}
      title={folded ? (count ? `${text} (${count})` : dot ? `${text} · ${dot}` : text) : undefined}
      onClick={() => go({ screen })}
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
      <div className="rail-actions">
        <button type="button" className="rail-search-btn" onClick={() => (setOpen(false), onSearch())} title={`Search and commands (${MOD}K)`}>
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
        {item('today', 'today', 'Today', data?.today)}
        {item('tasks', 'tasks', 'Tasks', data?.tasks)}
        {item('papers', 'papers', 'Papers', data?.papers)}
        {item('work', 'work', 'Work', data?.work)}
        {item('drafts', 'drafts', 'Drafts')}
        {item('meetings', 'meetings', 'Meetings')}
        {item('thoughts', 'thoughts', 'Thoughts')}
        {item('ailog', 'ailog', 'AI log', undefined, data?.aiChecks ? `${data.aiChecks} to check` : undefined)}
      </nav>
      {onPhone && (
        <button type="button" className="nav-item rail-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="more" />
          More
        </button>
      )}
      <div className="rail-footer">
        <div className="rail-sync" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)' }}>
          <button
            type="button"
            className="sync-pill"
            data-sync={look}
            title={folded ? label || 'Sync' : undefined}
            style={{ flex: 1, minWidth: 0, width: 'auto' }}
            onClick={() => go({ screen: 'settings', section: 'sync' })}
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
        {item('settings', 'settings', 'Settings')}
      </div>
    </aside>
  );
}
