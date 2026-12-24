/** The files and notes a task links to: chips, the box that adds one, and the read-only view of a file. */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { linkName, linksTo, writeLink } from '../../core/links';
import type { Desk, LinkedFile, Note, NoteId, Task, TaskLink } from '../../shared/types';
import { Button, ErrorLine, Icon, KindIcon, Loading, type IconName } from './bits';
import { noteRoute, useApp } from './context';
import { copyText, report, useData } from './data';
import { Dialog } from './Dialog';
import { onPhone } from './phone';

/** Sent when a missing file was found, so that every chip looks again. */
const FOUND = 'notebook:linkfound';
const nameOf = (link: { file: string; line: number | null }) => linkName(link.file) + (link.line ? `:${link.line}` : '');

/** Where the file is on this computer. Looks again when the window gets the focus back. */
function useLinked(file: string) {
  const { shell } = useApp();
  const [state, setState] = useState<LinkedFile>();
  useEffect(() => {
    let alive = true;
    const look = () => void shell.checkFile(file).then((found) => alive && setState(found));
    look();
    addEventListener(FOUND, look);
    addEventListener('focus', look);
    return () => {
      alive = false;
      removeEventListener(FOUND, look);
      removeEventListener('focus', look);
    };
  }, [shell, file]);
  return state;
}

const KIND_ICON: Record<Note['kind'], IconName> = {
  paper: 'papers',
  summary: 'papers',
  draft: 'drafts',
  work: 'work',
  meeting: 'meetings',
  thought: 'thoughts',
  aiLog: 'ailog',
  tasks: 'tasks',
};

/** A chip with its menu. The menu closes on any choice. */
function Chip({ label, title, name, items, icon, work }: { label: string; title: string; name: string; items: [string, () => void][]; icon?: IconName; work?: boolean }) {
  const menu = useId();
  return (
    <>
      <button type="button" className={work ? 'link-chip work-tag' : 'link-chip'} title={title} aria-label={label} popoverTarget={menu}>
        {icon ? <KindIcon name={icon} /> : <Icon name="link" small />}
        <span className="source-name">{name}</span>
      </button>
      <div id={menu} popover="auto" className="menu-popover link-menu">
        {items.map(([text, run]) => (
          <button key={text} type="button" className="btn btn-ghost btn-sm" popoverTarget={menu} popoverTargetAction="hide" onClick={run}>
            {text}
          </button>
        ))}
      </div>
    </>
  );
}

type FileLink = { file: string; line: number | null };

/** What can be done with a linked file here: only harmless ones are opened. `viewer` goes anywhere in the tree. */
export function useLinkedFile(link: FileLink) {
  const { shell } = useApp();
  const state = useLinked(link.file);
  const [viewing, setViewing] = useState(false);

  const open = () => (state?.open === 'text' ? setViewing(true) : void shell.openFile(link.file, 'open').then(report));
  const find = (offered: boolean) =>
    void shell.findFile(link.file, offered).then((result) => report(result) && dispatchEvent(new Event(FOUND)));
  return {
    state,
    open: state?.open ? open : null,
    show: state?.path ? () => void shell.openFile(link.file, 'show').then(report) : null,
    find,
    viewer: viewing && <FileViewer link={link} onClose={() => setViewing(false)} />,
  };
}

/** Where a file that is not here may be. Nothing while it is here. */
export function MissingFile({ state, find }: Pick<ReturnType<typeof useLinkedFile>, 'state' | 'find'>) {
  if (!state || state.path) return null;
  return (
    <>
      <span className="section-meta">{onPhone ? 'On your computer' : 'Not on this computer'}</span>
      {!onPhone && (
        <button type="button" className="source-link" onClick={() => find(false)}>
          Find it…
        </button>
      )}
      {state.offer && (
        <button type="button" className="source-link" title={state.offer} onClick={() => find(true)}>
          Use the one found
        </button>
      )}
    </>
  );
}

export function FileChip({ link, onRemove, removeLabel = 'Remove link' }: { link: FileLink; onRemove: () => void; removeLabel?: string }) {
  const { state, open, show, find, viewer } = useLinkedFile(link);
  const items: [string, () => void][] = [
    ...(open ? [['Open', open] as [string, () => void]] : []),
    ...(show ? [['Show in folder', show] as [string, () => void]] : []),
    ['Copy path', () => copyText(state?.path ?? link.file)],
    [removeLabel, onRemove],
  ];

  return (
    <span className={state && !state.path ? 'link-item is-missing' : 'link-item'} data-kind="none">
      <Chip label={`Linked file ${nameOf(link)}`} title={link.file} name={nameOf(link)} icon="folder" items={items} />
      <MissingFile state={state} find={find} />
      {viewer}
    </span>
  );
}

export function NoteChip({ id, onRemove, removeLabel = 'Remove link' }: { id: string; onRemove: () => void; removeLabel?: string }) {
  const { go } = useApp();
  const load = useCallback((d: Desk) => d.readNote(id), [id]);
  const note = useData(load).data;
  const name = note === null ? 'Not on this desk' : (note?.title ?? '…');
  return (
    <span className="link-item">
      <Chip
        label={`Linked note ${name}`}
        title={name}
        name={name}
        icon={note ? KIND_ICON[note.kind] : undefined}
        work={note?.kind === 'work'}
        items={[
          ...(note ? [['Open', () => go(noteRoute(note.kind, note.id, note.paperId))] as [string, () => void]] : []),
          [removeLabel, onRemove],
        ]}
      />
    </span>
  );
}

export function TaskLinks({ links, onChange, hideWork }: { links: TaskLink[]; onChange: (links: TaskLink[]) => void; hideWork?: NoteId }) {
  const shown = links.map((link, i) => [link, i] as const).filter(([link]) => !hideWork || !linksTo([link], hideWork));
  if (!shown.length) return null;
  return (
    <div className="task-links">
      {shown.map(([link, i]) => {
        const remove = () => onChange(links.filter((_, j) => j !== i));
        return 'note' in link ? (
          <NoteChip key={`${i}:${writeLink(link)}`} id={link.note} onRemove={remove} />
        ) : (
          <FileChip key={`${i}:${writeLink(link)}`} link={link} onRemove={remove} />
        );
      })}
    </div>
  );
}

const KINDS: Partial<Record<Note['kind'], string>> = { paper: 'Paper', draft: 'Draft', work: 'Work', meeting: 'Meeting', thought: 'Thought' };

/** For a work item: the box stays open for more, finds open tasks too, and leaves out what belongs. */
export interface Adding {
  /** Open tasks that do not belong yet. */
  tasks: Task[];
  addTask: (task: Task) => void;
  has: (id: NoteId) => boolean;
}

/** Choose a file of this computer, or search for something on the desk. */
export function LinkDialog({ onLink, onClose, adding }: { onLink: (link: TaskLink) => void; onClose: () => void; adding?: Adding }) {
  const { shell } = useApp();
  const [line, setLine] = useState('');
  const [query, setQuery] = useState('');
  const [added, setAdded] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const found = useData(useCallback((d: Desk) => d.search(query), [query])).data;
  const hits = (found ?? []).filter((hit) => KINDS[hit.kind] && !adding?.has(hit.id)).slice(0, 8);
  const needle = query.trim().toLowerCase();
  // Before anything is typed: the open tasks, to pick from.
  const tasks = (adding?.tasks ?? []).filter((task) => task.text.toLowerCase().includes(needle)).slice(0, needle ? 8 : 50);
  const title = adding ? 'Add to this work' : 'Link to this task';

  /** The box stays: say what was taken, and go back to the search, as the pressed row leaves. */
  const taken = (name: string) => {
    setAdded(`Added “${name}”.`);
    search.current?.focus();
  };
  const add = (link: TaskLink, name: string) => {
    if (adding) taken(name);
    else onClose();
    onLink(link);
  };
  const choose = async () => {
    const file = await shell.pickFile();
    const at = Number(line) > 0 ? Math.floor(Number(line)) : null;
    if (file) add({ file, line: at }, linkName(file));
  };

  return (
    <Dialog label={title} onClose={onClose}>
      <div className="modal-header">
        <h2 className="modal-title">{title}</h2>
      </div>
      <div className="modal-body">
        {!onPhone && (
          <div className="link-pick">
            <Button variant="primary" icon="folder" data-autofocus={!adding || undefined} onClick={() => void choose()}>
              Choose a file…
            </Button>
            <input type="number" min={1} className="input edit-line num" aria-label="Line (optional)" placeholder="Line" value={line} onChange={(e) => setLine(e.target.value)} />
          </div>
        )}
        <label>
          <span className="field-label">{adding ? 'Or a task, paper, draft, work item or note' : 'Or a paper, draft, work item or note'}</span>
          <input ref={search} type="search" className="input" value={query} data-autofocus={onPhone || !!adding || undefined} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <ul className="rows link-hits">
          {tasks.map((task) => (
            <li key={`${task.ref.noteId}:${task.ref.line}`}>
              <button
                type="button"
                className="list-row"
                onClick={() => {
                  taken(task.text);
                  adding!.addTask(task);
                }}
              >
                <span className="list-row-title">{task.text}</span>
                <span className="section-meta">{task.source.kind === 'loose' ? 'Task' : `Task · ${task.source.title}`}</span>
              </button>
            </li>
          ))}
          {hits.map((hit) => (
            <li key={hit.id}>
              <button type="button" className="list-row" onClick={() => add({ note: hit.id }, hit.title)}>
                <span className="list-row-title">{hit.title}</span>
                <span className="section-meta">{KINDS[hit.kind]}</span>
              </button>
            </li>
          ))}
        </ul>
        {needle && !hits.length && !tasks.length && <p className="empty-line">Nothing found.</p>}
        {adding && (
          <p className="update-line" role="status">
            {added}
          </p>
        )}
      </div>
      <div className="modal-footer">
        <span />
        <Button onClick={onClose}>{adding ? 'Done' : 'Cancel'}</Button>
      </div>
    </Dialog>
  );
}

export function FileViewer({ link, onClose }: { link: { file: string; line: number | null }; onClose: () => void }) {
  const { shell } = useApp();
  const [read, setRead] = useState<{ text?: string; problem?: string }>({});
  const target = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let alive = true;
    void shell.readLinkedFile(link.file).then((result) => alive && setRead(result.ok ? { text: result.value } : { problem: result.problem.message }));
    return () => {
      alive = false;
    };
  }, [shell, link.file]);
  // In braces: newer Chromium returns a promise here, which React would call when the box closes.
  useEffect(() => {
    target.current?.scrollIntoView({ block: 'center' });
  }, [read.text]);

  return (
    <Dialog label={nameOf(link)} onClose={onClose}>
      <div className="modal-header">
        <h2 className="modal-title" title={link.file}>
          {nameOf(link)}
        </h2>
        <Button small data-autofocus onClick={onClose}>
          Close
        </Button>
      </div>
      {read.problem && <ErrorLine>{read.problem}</ErrorLine>}
      {read.text === undefined ? (
        !read.problem && <Loading />
      ) : (
        // Reachable by keyboard, to scroll it.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        <pre className="file-view" tabIndex={0} aria-label={`Text of ${linkName(link.file)}`}>
          {read.text.replace(/\r?\n$/, '').split(/\r?\n/).map((text, i) => (
            <span key={i} ref={i + 1 === link.line ? target : undefined} className={i + 1 === link.line ? 'file-line is-target' : 'file-line'}>
              {text + '\n'}
            </span>
          ))}
        </pre>
      )}
    </Dialog>
  );
}
