/** Ctrl+K, and Ctrl+F where there is no text to find in: search the desk, or run a command. */
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { linkName } from '../../core/links';
import { repeatDates } from '../../core/repeat';
import { rankPalette } from '../../core/search';
import type { Desk, IsoDate, Meeting, NoteKind, SearchHit } from '../../shared/types';
import { addDays } from '../calendar/dates';
import { Dialog, Icon, KindIcon, MOD, noteRoute, notify, onPhone, redo, report, SOURCE_ICON, SOURCE_LABEL, sourceRoute, today, twinWords, undo, useApp, useData, type IconName } from '../parts';

const KINDS: Record<NoteKind, [IconName, string]> = {
  thought: ['thoughts', 'Thought'],
  meeting: ['meetings', 'Meeting'],
  work: ['work', 'Work'],
  summary: ['summaries', 'Summary'],
  paper: ['papers', 'Paper'],
  aiLog: ['ailog', 'AI log'],
  tasks: ['tasks', 'Tasks'],
  draft: ['drafts', 'Draft'],
};

const loadTasks = (desk: Desk) => desk.listTasks({ includeDone: true });
const loadFiles = (desk: Desk) => desk.listDraftFiles();

interface Item {
  icon: IconName;
  label: string;
  meta: string;
  run: () => void;
}

/** Of a repeating entry the next date from today, else its last one. */
function dayToShow(m: Meeting): IsoDate {
  if (!m.repeat) return m.date;
  const now = today();
  // Ten years ahead: enough also for a rule of every few years.
  return repeatDates(m.repeat, m.date, now, addDays(now, 3660), m.skip)[0] ?? repeatDates(m.repeat, m.date, m.date, now, m.skip).at(-1) ?? m.date;
}

export function Palette({
  words,
  onClose,
  onOpenFile,
  sidebarFolded,
  onToggleSidebar,
}: {
  /** To start with. */
  words: string;
  onClose: () => void;
  onOpenFile: (link: { file: string; line: number | null }) => void;
  sidebarFolded?: boolean;
  onToggleSidebar?: () => void;
}) {
  const { desk, shell, go, quickAdd, openEntry } = useApp();
  const [query, setQuery] = useState(words);
  const [active, setActive] = useState(0);
  const needle = query.trim().toLowerCase();
  const [found, setFound] = useState<{ needle: string; hits: SearchHit[]; entries: Map<string, IsoDate> }>({
    needle: '',
    hits: [],
    entries: new Map(),
  });
  const tasks = useData(loadTasks).data;
  const files = useData(loadFiles).data;

  useEffect(() => {
    if (!needle) return;
    let alive = true;
    const run = async () => {
      try {
        const hits = await desk.search(needle);
        const entries = new Map<string, IsoDate>();
        const meetingIds = hits.filter((h) => h.kind === 'meeting').slice(0, 20).map((h) => h.id);
        if (meetingIds.length) {
          const loaded = await Promise.all(meetingIds.map((id) => desk.getMeeting(id)));
          for (const m of loaded) if (m?.event) entries.set(m.id, dayToShow(m));
        }
        if (alive) setFound({ needle, hits, entries });
      } catch {
        // ignore
      }
    };
    // Run at once when opened with words; wait briefly while typing to skip an IPC call per key.
    const immediate = needle === words.trim().toLowerCase();
    const timer = immediate ? undefined : setTimeout(() => void run(), 40);
    if (immediate) void run();
    const stop = desk.subscribe(() => void run());
    return () => {
      alive = false;
      clearTimeout(timer);
      stop();
    };
  }, [desk, needle, words]);

  const commands = useMemo<Item[]>(() => {
    const command = (icon: IconName, label: string, meta: string, run: () => void): Item => ({
      icon,
      label,
      // Its shortcut: a phone has no such keys.
      meta: onPhone ? '' : meta,
      run,
    });
    return [
      command('plus', 'Quick add', `${MOD}N`, () => quickAdd()),
      command('calendar', 'Add to calendar…', '', () => openEntry()),
      ...(!onPhone && onToggleSidebar ? [command('sidebar', sidebarFolded ? 'Expand sidebar' : 'Collapse sidebar', `${MOD}B`, onToggleSidebar)] : []),
      command('undo', 'Undo', `${MOD}Z`, () => void undo(desk)),
      command('redo', 'Redo', `${MOD}Shift+Z`, () => void redo(desk)),
      command('today', 'Go to Today', `${MOD}1`, () => go({ screen: 'today' })),
      command('tasks', 'Go to Tasks', `${MOD}2`, () => go({ screen: 'tasks' })),
      command('papers', 'Go to Papers', `${MOD}3`, () => go({ screen: 'papers' })),
      command('work', 'Go to Work', `${MOD}4`, () => go({ screen: 'work' })),
      command('drafts', 'Go to Drafts', `${MOD}5`, () => go({ screen: 'drafts' })),
      command('meetings', 'Go to Meetings', `${MOD}6`, () => go({ screen: 'meetings' })),
      command('calendar', 'Go to Calendar', `${MOD}0`, () => go({ screen: 'calendar' })),
      command('thoughts', 'Go to Thoughts', `${MOD}7`, () => go({ screen: 'thoughts' })),
      command('ailog', 'Go to AI log', `${MOD}8`, () => go({ screen: 'ailog' })),
      command('summaries', 'Go to Summaries', `${MOD}9`, () => go({ screen: 'summaries' })),
      command('settings', 'Open Settings', `${MOD},`, () => go({ screen: 'settings' })),
      command('refresh', 'Check Zotero', 'Papers', () => {
        void desk.checkZotero().then((r) => report(r) && notify('Zotero checked.'));
      }),
      command('refresh', 'Sync now', 'Storage', () => {
        void desk.syncNow().then((r) => report(r) && notify('Synced.'));
      }),
    ].filter((c) => !(onPhone && c.label === 'Check Zotero'));
  }, [desk, go, quickAdd, openEntry, sidebarFolded, onToggleSidebar]);

  const items = useMemo<Item[]>(() => {
    if (!needle) return commands;
    const hits = found.needle === needle
      ? found.hits
      : found.needle && needle.startsWith(found.needle)
        ? found.hits.filter((h) => h.title.toLowerCase().includes(needle) || h.snippet.toLowerCase().includes(needle))
        : [];
    return rankPalette(needle, {
      hits,
      tasks: tasks ?? [],
      draftFiles: files ?? [],
      commands: commands.map((c) => c.label),
    }).map((match): Item => {
      switch (match.kind) {
        case 'note': {
          const entryDate = match.hit.kind === 'meeting' ? found.entries.get(match.hit.id) : undefined;
          if (entryDate !== undefined) {
            return {
              icon: 'calendar',
              label: match.hit.title,
              meta: ['Entry', twinWords(match.hit)].filter(Boolean).join(' · '),
              run: () => go({ screen: 'calendar', ...(entryDate ? { date: entryDate } : {}), id: match.hit.id }),
            };
          }
          return {
            icon: KINDS[match.hit.kind][0],
            label: match.hit.title,
            meta: [KINDS[match.hit.kind][1], twinWords(match.hit)].filter(Boolean).join(' · '),
            run: () => go(noteRoute(match.hit.kind, match.hit.id, match.hit.paperId)),
          };
        }
        case 'task':
          return {
            icon: SOURCE_ICON[match.task.source.kind],
            label: match.task.text,
            meta: [
              match.task.done && 'Done',
              match.task.source.kind === 'loose' ? 'Task' : `Task · ${SOURCE_LABEL[match.task.source.kind]}: ${match.task.source.title}`,
            ]
              .filter(Boolean)
              .join(' · '),
            run: () => go(sourceRoute(match.task.source) ?? { screen: 'tasks' }),
          };
        case 'draftFile':
          return {
            icon: 'drafts',
            label: match.file,
            meta: `${match.draftTitle} · Draft file`,
            run: () => go({ screen: 'drafts', id: match.draftId, place: { file: match.file, line: null } }),
          };
        case 'linkedFile':
          return {
            icon: 'link',
            label: linkName(match.file),
            meta: match.file,
            run: () => {
              if (onPhone) return go(sourceRoute(match.source) ?? { screen: 'tasks' });
              void shell.checkFile(match.file).then((state) => {
                if (state.open === 'text') onOpenFile({ file: match.file, line: match.line });
                else if (state.open) void shell.openFile(match.file, 'open').then(report);
                else if (state.path) void shell.openFile(match.file, 'show').then(report);
                else go(sourceRoute(match.source) ?? { screen: 'tasks' });
              });
            },
          };
        case 'command':
          return commands[match.index]!;
      }
    });
  }, [needle, found, tasks, files, commands, go, shell, onOpenFile]);

  const current = items.length ? Math.min(active, items.length - 1) : -1;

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

  const renderItem = (item: Item, i: number) => (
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
      <span className="cmdk-item-meta" title={item.meta || undefined}>
        {item.meta}
      </span>
    </div>
  );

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
        {!needle ? (
          <div role="group" aria-label="Commands">
            <div className="cmdk-group-label" aria-hidden="true">
              Commands
            </div>
            {items.map(renderItem)}
          </div>
        ) : (
          items.map(renderItem)
        )}
        {!items.length && <p className="empty-line">Nothing found.</p>}
      </div>
    </Dialog>
  );
}
