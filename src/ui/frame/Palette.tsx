/** Ctrl+K, and Ctrl+F where there is no text to find in: search the desk, or run a command. */
import { useCallback, useState, type KeyboardEvent } from 'react';
import type { Desk, NoteKind } from '../../shared/types';
import { Dialog, Icon, KindIcon, MOD, noteRoute, notify, onPhone, report, SOURCE_ICON, SOURCE_LABEL, sourceRoute, twinWords, useApp, useData, type IconName } from '../parts';

const KINDS: Record<NoteKind, [IconName, string]> = {
  thought: ['thoughts', 'Thought'],
  meeting: ['meetings', 'Meeting'],
  work: ['work', 'Work'],
  summary: ['papers', 'Summary'],
  paper: ['papers', 'Paper'],
  aiLog: ['ailog', 'AI log'],
  tasks: ['tasks', 'Tasks'],
  draft: ['drafts', 'Draft'],
};

const GROUPS = ['Notes', 'Tasks', 'Draft files', 'Commands'] as const;
const loadTasks = (desk: Desk) => desk.listTasks({ includeDone: true });
const loadFiles = (desk: Desk) => desk.listDraftFiles();

interface Item {
  group: (typeof GROUPS)[number];
  icon: IconName;
  label: string;
  meta: string;
  run: () => void;
}

export function Palette({
  words,
  onClose,
  sidebarFolded,
  onToggleSidebar,
}: {
  /** To start with. */
  words: string;
  onClose: () => void;
  sidebarFolded?: boolean;
  onToggleSidebar?: () => void;
}) {
  const { desk, go, quickAdd } = useApp();
  const [query, setQuery] = useState(words);
  const [active, setActive] = useState(0);
  const hits = useData(useCallback((d: Desk) => d.search(query), [query])).data;
  const tasks = useData(loadTasks).data;
  const files = useData(loadFiles).data;

  const command = (icon: IconName, label: string, meta: string, run: () => void): Item => ({
    group: 'Commands',
    icon,
    label,
    // Its shortcut: a phone has no such keys.
    meta: onPhone ? '' : meta,
    run,
  });
  const commands = [
    command('plus', 'Quick add', `${MOD}N`, () => quickAdd()),
    ...(!onPhone && onToggleSidebar ? [command('sidebar', sidebarFolded ? 'Expand sidebar' : 'Collapse sidebar', `${MOD}B`, onToggleSidebar)] : []),
    command('today', 'Go to Today', `${MOD}1`, () => go({ screen: 'today' })),
    command('tasks', 'Go to Tasks', `${MOD}2`, () => go({ screen: 'tasks' })),
    command('papers', 'Go to Papers', `${MOD}3`, () => go({ screen: 'papers' })),
    command('work', 'Go to Work', `${MOD}4`, () => go({ screen: 'work' })),
    command('drafts', 'Go to Drafts', `${MOD}5`, () => go({ screen: 'drafts' })),
    command('meetings', 'Go to Meetings', `${MOD}6`, () => go({ screen: 'meetings' })),
    command('thoughts', 'Go to Thoughts', `${MOD}7`, () => go({ screen: 'thoughts' })),
    command('ailog', 'Go to AI log', `${MOD}8`, () => go({ screen: 'ailog' })),
    command('settings', 'Open Settings', `${MOD},`, () => go({ screen: 'settings' })),
    command('refresh', 'Check Zotero', 'Papers', () => {
      void desk.checkZotero().then((r) => report(r) && notify('Zotero checked.'));
    }),
    command('refresh', 'Sync now', 'Storage', () => {
      void desk.syncNow().then((r) => report(r) && notify('Synced.'));
    }),
  ].filter((c) => !(onPhone && c.label === 'Check Zotero') && c.label.toLowerCase().includes(query.trim().toLowerCase()));

  const needle = query.trim().toLowerCase();
  const has = (text: string) => !!needle && text.toLowerCase().includes(needle);
  const items: Item[] = [
    // The tasks without a note stand below, one by one.
    ...(needle ? (hits ?? []) : []).filter((hit) => hit.kind !== 'tasks').slice(0, 20).map((hit): Item => ({
      group: 'Notes',
      icon: KINDS[hit.kind][0],
      label: hit.title,
      meta: [KINDS[hit.kind][1], twinWords(hit)].filter(Boolean).join(' · '),
      run: () => go(noteRoute(hit.kind, hit.id, hit.paperId)),
    })),
    ...(tasks ?? [])
      .filter((task) => has(task.text) || task.links?.some((link) => 'file' in link && has(link.file)))
      .sort((a, b) => Number(a.done) - Number(b.done))
      .slice(0, 10)
      .map((task): Item => ({
        group: 'Tasks',
        icon: SOURCE_ICON[task.source.kind],
        label: task.text,
        meta: [task.done && 'Done', task.source.kind === 'loose' ? 'Task' : `${SOURCE_LABEL[task.source.kind]}: ${task.source.title}`].filter(Boolean).join(' · '),
        run: () => go(sourceRoute(task.source) ?? { screen: 'tasks' }),
      })),
    ...(files ?? [])
      .flatMap(({ id, title, files }) => files.filter(has).map((file): Item => ({
        group: 'Draft files',
        icon: 'drafts',
        label: file,
        meta: title,
        run: () => go({ screen: 'drafts', id, place: { file, line: null } }),
      })))
      .slice(0, 10),
    ...commands,
  ];
  const current = Math.min(active, items.length - 1);

  const run = (item: Item | undefined) => {
    if (!item) return;
    onClose();
    // After the dialog has given the focus back.
    setTimeout(item.run);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % (items.length || 1);
      setActive(next);
      document.getElementById(`cmdk-${next}`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(items[current]);
    }
  };

  return (
    <Dialog label="Search and commands" onClose={onClose}>
      <div className="cmdk-head">
        <Icon name="search" />
        <input
          className="cmdk-input"
          data-autofocus
          role="combobox"
          aria-expanded="true"
          aria-controls="cmdk-list"
          aria-activedescendant={current >= 0 ? `cmdk-${current}` : undefined}
          aria-label="Search notes, tasks and files, or run a command"
          placeholder="Search, or run a command…"
          onFocus={(e) => e.target.select()}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKey}
        />
        <span className="kbd">{MOD}K</span>
        <span className="kbd">{MOD}F</span>
        <span className="kbd">Esc</span>
      </div>
      <div className="cmdk-body" role="listbox" id="cmdk-list" aria-label="Results">
        {GROUPS.map((group) => {
          if (!items.some((i) => i.group === group)) return null;
          return (
            <div key={group} role="group" aria-label={group}>
              <div className="cmdk-group-label" aria-hidden="true">
                {group}
              </div>
              {items.map((item, i) =>
                item.group !== group ? null : (
                  // The keys are handled by the input, which keeps the focus.
                  // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                  <div
                    key={i}
                    id={`cmdk-${i}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={i === current}
                    data-kind={item.icon}
                    className={i === current ? 'cmdk-item is-active' : 'cmdk-item'}
                    onClick={() => run(item)}
                  >
                    <span className="cmdk-item-left">
                      <KindIcon name={item.icon} />
                      {item.label}
                    </span>
                    <span className="cmdk-item-meta">{item.meta}</span>
                  </div>
                ),
              )}
            </div>
          );
        })}
        {!items.length && <p className="empty-line">Nothing found.</p>}
      </div>
    </Dialog>
  );
}
