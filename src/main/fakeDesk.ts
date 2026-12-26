import { toBibtex } from '../core/bibtex';
import { localTime, type LinkedEvent } from '../core/calendarFile';
import { icsText } from '../core/icsText';
import { mediaInNote } from '../core/media';
import { isRepeat, repeatDates } from '../core/repeat';
import { DEFAULT_REMINDERS, localIso, reminderSettings, remindersFrom, shiftLocalDay } from '../core/reminders';
/**
 * An in-memory `Desk` with invented data, for building the screens. Also runs in a plain
 * browser (`npm run dev:web`), so: no Node, no Electron. Changes last until reload.
 * ponytail: stands in for the real desk, so no parsing or files; delete once `src/node/desk.ts` exists.
 */
import { similarPairs } from '../core/graph';
import { deskGraph } from '../core/deskGraph';
import { linksTo, withLinks, writeLink } from '../core/links';
import { annotationLink, zoteroLink } from '../core/highlights';
import { LOOSE_TASKS_ID } from '../shared/app';
import { fakeDrafts } from './fakeDrafts';
import type {
  Activity,
  AiLogEntry,
  CalendarEntry,
  Desk,
  HighlightColor,
  LineRef,
  LinkedCalendar,
  Meeting,
  NoteKind,
  OldVersion,
  PaperCard,
  PaperPage,
  PaperRef,
  Problem,
  ProblemCode,
  ReferenceToExplore,
  Result,
  SyncConflict,
  SyncState,
  Task,
  TaskSourceKind,
  Thought,
  VaultCounts,
  WorkItem,
  WorkspaceSettings,
  ZoteroAnnotation,
  ZoteroCollection,
  ZoteroPaper,
  ZoteroRef,
  ZoteroStatus,
} from '../shared/types';

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (code: ProblemCode, message: string): { ok: false; problem: Problem } => ({
  ok: false,
  problem: { code, message },
});
const gone = () => fail('notFound', 'That is no longer there.');
const stale = () => fail('changed', 'This changed in the meantime. Reload and try again.');

/** Day relative to today, so overdue things stay overdue. */
function day(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
const at = (offset: number, time = '10:30') => `${day(offset)}T${time}:00Z`;
function localMoment(offset: number, hour: number, minute = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
const list = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
const pick = <T>(items: readonly T[], i: number): T => items[i % items.length] as T;

const LONG =
  'A deliberately very long title about how calibration drift in low-cost soil moisture probes changes what a season of field measurements can honestly tell us';

/** The keys of a collection and of everything below it. */
function below(all: ZoteroCollection[], top: ZoteroRef): Set<string> {
  const keys = new Set([top.key]);
  // Parents come before their children in the list.
  for (const c of all) if (c.ref.groupId === top.groupId && c.parentKey && keys.has(c.parentKey)) keys.add(c.ref.key);
  return keys;
}

function sample() {
  const workTitles = ['Probe calibration rig', 'Chapter 3: sampling design', 'Field season plan', LONG, 'Data cleaning scripts', 'Ethics renewal', 'Poster for the spring meeting', 'Literature map'];
  const work: WorkItem[] = workTitles.map((title, i) => ({
    id: `work-${i}`,
    title,
    status: pick(['now', 'now', 'next', 'next', 'later', 'later', 'done', 'done'] as const, i),
    about: i === 5 ? '' : 'Invented work item used to try out the board.',
    area: pick(['Lab', 'Writing', 'Field', ''], i),
    started: i < 2 || i > 5 ? day(-30 - i) : null,
    finished: i > 5 ? day(-i) : null,
    body: i === 5 ? '' : 'Some notes.\n\n## To do\n',
    version: '1',
    openTasks: 0,
    // Two share a paper and a file; "Ethics renewal" has nothing.
    links: i < 3 ? [{ note: `paper-${i}` }, { note: 'paper-4' }, { file: i ? '~/code/drift.py' : `~/data/rig-${i}.csv`, line: null }] : [],
    doneTasks: 0,
  }));

  const meetingTitles = ['Supervision with Dr. Rowan', 'Lab meeting', 'Stats clinic', LONG, 'Quick call (no notes yet)'];
  const meetings: Meeting[] = [
    ...meetingTitles.map((title, i): Meeting => ({
      id: `meeting-${i}`,
      title,
      date: i === 0 ? day(-7) : day(-2 - i * 6),
      with: i === 4 ? [] : pick([['Dr. Rowan'], ['Kim', 'Alex', 'Noor'], ['Priya']], i),
      body: i === 4 ? '' : '## Notes\n\nTalked about the sampling plan.\n\n## Decided\n\n- Two sites, not three.\n\n## To do\n',
      version: '1',
      ...(i === 0 ? { time: '10:00', end: '11:00', place: 'Room 304', repeat: 'FREQ=WEEKLY' } : {}),
      ...(i === 1 ? { time: '14:00', end: '15:00', place: 'Seminar room B' } : {}),
      ...(i === 2 ? { time: '11:30', end: '12:15' } : {}),
    })),
    {
      id: 'event-0',
      title: 'Lab check-in',
      date: day(0),
      time: '14:00',
      end: '15:00',
      place: 'Seminar room B',
      with: [],
      body: '',
      version: '1',
      event: true,
      madeFrom: 'work-0',
    },
    {
      id: 'event-1',
      title: 'Submit ethics addendum',
      date: day(2),
      time: '16:00',
      end: '16:30',
      with: [],
      body: '',
      version: '1',
      event: true,
      madeFrom: 'work-5',
    },
  ];

  const calendars: LinkedCalendar[] = [
    { id: '11111111-1111-4111-8111-111111111111', name: 'Lab calendar', color: 2, from: 'google', device: 'Demo computer', here: true, lastLook: at(0, '09:00'), problem: null },
    { id: '22222222-2222-4222-8222-222222222222', name: 'Department seminars', color: 5, from: 'outlook', device: 'Office desktop', here: false, lastLook: null, problem: null },
  ];
  const linkedEvents = new Map<string, LinkedEvent[]>([
    [
      calendars[0]!.id,
      [
        { title: 'Probe maintenance', start: localMoment(0, 14, 30), end: localMoment(0, 15, 30), place: 'Workshop' },
        { title: 'Field equipment check', start: day(1), end: day(1) },
        { title: 'Spring hydrology workshop', start: day(3), end: day(5), place: 'Science Hall' },
      ],
    ],
    [
      calendars[1]!.id,
      [
        { title: 'Soil physics colloquium', start: localMoment(0, 16, 0), end: localMoment(0, 17, 0), place: 'Lecture theatre 2' },
        { title: 'Graduate methods talk', start: localMoment(1, 11, 0), end: localMoment(1, 12, 0), place: 'Room 108' },
        { title: 'Data sharing briefing', start: localMoment(4, 9, 30), end: localMoment(4, 10, 30) },
      ],
    ],
  ]);

  const thoughtTitles = ['Is the dry-down curve the real signal?', 'Ask about rain gauges', LONG, 'Idea for figure 2', ''];
  const thoughts: Thought[] = thoughtTitles.map((title, i) => ({
    id: `thought-${i}`,
    title: title || 'Untitled',
    date: day(-i * 3),
    body: i === 4 ? '' : 'A passing thought, written down before it goes.\n\nMaybe worth a small test.',
    version: '1',
  }));

  const aiLog: AiLogEntry[] = [
    { id: 'ai-0', when: at(0, '08:12'), done: 'Sorted new highlights into the three open questions.', check: 'Check the second group: two quotes may not fit.', project: 'Literature map' },
    { id: 'ai-1', when: at(-1), done: 'Drafted a to-do list from the supervision notes.', check: '', project: 'Chapter 3' },
    { id: 'ai-2', when: at(-4), done: LONG, check: 'Confirm the numbers in the summary.', project: '' },
    { id: 'ai-3', when: at(-9), done: 'Imported notes for one paper.', check: '', project: '' },
  ];

  const colors: HighlightColor[] = ['yellow', 'orange', 'gray', 'red', 'green', 'blue', 'purple', 'magenta'];
  const hex = ['#ffd400', '#f19837', '#aaaaaa', '#ff6666', '#5fb236', '#2ea8e5', '#a28ae5', '#e56eee'];

  const surnames = ['Okafor', 'Lindqvist', 'Marín', 'Tanaka', 'Haddad', 'Novak'];
  const papers: PaperCard[] = list(16, (i) => ({
    id: `paper-${i}`,
    title: i === 3 ? LONG : `${pick(['Sensing', 'Modelling', 'Measuring', 'Mapping'], i)} ${pick(['soil moisture', 'canopy temperature', 'runoff', 'root growth'], i >> 1)} with ${pick(['cheap probes', 'drones', 'long records', 'mixed models'], i)} (${i + 1})`,
    authors: i === 7 ? [] : list(1 + (i % 3), (j) => `${pick(['A.', 'B.', 'C.'], j)} ${pick(surnames, i + j)}`),
    year: i === 7 ? null : 2012 + (i % 12),
    venue: pick(['Journal of Invented Hydrology', 'Field Methods Letters', ''], i),
    doi: i % 4 === 0 ? '' : `10.5555/example.${1000 + i}`,
    zoteroKeys: i === 11 ? [] : [{ groupId: i % 5 === 4 ? 42 : null, key: `ITEM${1000 + i}` }],
    citekeys: [`${pick(surnames, i).toLowerCase()}${2012 + (i % 12)}`],
    // 0-11 have imported notes, 12-15 only a status.
    status: i >= 12 ? pick(['planned', 'reading', 'read', 'planned'] as const, i) : pick(['reading', 'read', 'planned', null] as const, i),
    tags: pick([['methods'], [], ['methods', 'key paper'], ['to cite']], i),
    zoteroTags:
      i === 0
        ? ['methods', 'soil moisture', 'calibration', 'field work', 'hydrology', 'drift', 'probes', 'time series', 'low-cost', 'vadose zone', 'monitoring']
        : i < 11 && i % 2 === 1
          ? ['hydrology', 'fieldwork']
          : [],
    why: i % 3 === 0 ? 'Closest to the design in chapter 3.' : '',
    added: day(-i * 5),
    hasNotes: i < 12,
    newNotes: i === 1 || i === 6,
    zoteroLink: i === 11 ? null : zoteroLink({ groupId: i % 5 === 4 ? 42 : null, key: `ITEM${1000 + i}` }, 'items'),
  }));

  /** In Zotero but not (yet) in the desk. */
  const extra: ZoteroPaper[] = list(6, (i) => ({
    ref: { groupId: null, key: `ITEM${2000 + i}` },
    title: i === 2 ? LONG : `An unread paper about field sensors, part ${i + 1}`,
    authors: [`D. ${pick(surnames, i)}`],
    year: 2020 + (i % 5),
    venue: 'Field Methods Letters',
    doi: '',
    citekey: null,
    paperId: null,
    status: null,
    hasNotes: false,
    newNotes: false,
    annotationCount: i % 3,
    link: zoteroLink({ groupId: null, key: `ITEM${2000 + i}` }, 'items'),
  }));

  // [name, parent index or -1, group id]. 15 nested collections; "Empty shelf" has no papers.
  const tree: [string, number, number | null][] = [
    ['Thesis', -1, null],
    ['Chapter 2', 0, null],
    ['Chapter 3', 0, null],
    ['Sampling design', 2, null],
    ['Spatial', 3, null],
    ['Temporal', 3, null],
    ['Methods', -1, null],
    ['Sensors', 6, null],
    ['Low-cost probes', 7, null],
    ['Statistics', 6, null],
    ['Empty shelf', -1, null],
    [LONG, -1, null],
    ['Lab reading group', -1, 42],
    ['This term', 12, 42],
    ['Last term', 12, 42],
  ];
  const collectionKey = (i: number) => 'COLL' + String(i).padStart(4, '0');
  const collections: ZoteroCollection[] = tree.map(([name, parent, groupId], i) => ({
    ref: { groupId, key: collectionKey(i) },
    parentKey: parent < 0 ? null : collectionKey(parent),
    name,
    libraryName: groupId === null ? 'My Library' : 'Field Lab (group)',
    count: 0,
    link: zoteroLink({ groupId, key: collectionKey(i) }, 'collections'),
  }));

  // Which collection each paper sits in, by key.
  const places = new Map<string, string>();
  const spread = (refs: ZoteroRef[], group: boolean) => {
    const target = collections.filter((c) => (c.ref.groupId !== null) === group && c.name !== 'Empty shelf');
    refs.forEach((ref, i) => places.set(ref.key, pick(target, i).ref.key));
  };
  const allRefs = [...papers.flatMap((p) => p.zoteroKeys), ...extra.map((e) => e.ref)];
  spread(allRefs.filter((r) => r.groupId === null), false);
  spread(allRefs.filter((r) => r.groupId !== null), true);
  for (const c of collections) c.count = [...places.values()].filter((k) => below(collections, c.ref).has(k)).length;

  const picture = 'figure-1.svg';
  const annotations = new Map<string, ZoteroAnnotation[]>(
    papers.slice(0, 12).map((p, i) => [
      p.id as string,
      // paper-9 was imported but has no highlights.
      list(i === 9 ? 0 : i === 0 ? 10 : 2 + (i % 4), (j): ZoteroAnnotation => {
        const key = 'ANNO' + String(i * 100 + j).padStart(4, '0');
        const attachment = { groupId: p.zoteroKeys[0]?.groupId ?? null, key: `FILE${1000 + i}` };
        return {
          key, attachment,
          type: j === 8 ? 'image' : j === 9 ? 'note' : 'highlight',
          color: pick(colors, j),
          colorHex: pick(hex, j),
          text: j >= 8 ? '' : j === 3 ? `${LONG}. ${LONG}.` : 'Probe readings drifted by several percent over one season without recalibration.',
          comment: j % 3 === 1 || j === 9 ? 'Compare with our rig.' : '',
          pageLabel: String(2 + j),
          page: 2 + j,
          sortIndex: String(j).padStart(5, '0'),
          link: annotationLink(attachment, key, 2 + j),
          picture: j === 8 ? picture : null,
          tags: j === 0 ? ['definition'] : [],
        };
      }),
    ]),
  );

  // [note id, how many tasks, offsets of due dates (null = none)]
  const tasks: (Omit<Task, 'source'> & { noteId: string })[] = [];
  const places2: [string, number][] = [
    [LOOSE_TASKS_ID, 9],
    ['work-0', 4],
    ['work-1', 3],
    ['meeting-0', 4],
    ['meeting-1', 3],
    ['paper-0', 3],
    ['ai-0', 2],
    ['ai-2', 1],
    ['thought-1', 1],
  ];
  const texts = ['Email the lab about spare probes', 'Rewrite the methods paragraph', 'Check the rain gauge log', 'Book the field vehicle', 'Plot the dry-down curves'];
  const dues = [-9, -1, 0, 2, 6, 8, 20, null, null];
  for (const [noteId, count] of places2) {
    for (let j = 0; j < count; j++) {
      const n = tasks.length;
      const done = n % 7 === 6;
      const text = n === 4 ? LONG : pick(texts, n);
      const offset = pick(dues, n);
      tasks.push({
        noteId,
        ref: { noteId, line: 10 + j, text: `- [${done ? 'x' : ' '}] ${text}` },
        text,
        done,
        due: offset === null ? null : day(offset),
        doneOn: done ? day(-1) : null,
      });
    }
  }

  const myNotes = new Map<string, string>([
    ['paper-0', 'The drift correction is the useful part. Their sites are much wetter than ours.'],
    ['paper-3', 'Re-read section 4.'],
  ]);
  const toExplore: { paperId: string; line: number; text: string }[] = [
    { paperId: 'paper-0', line: 30, text: 'The calibration method they cite on page 4' },
    { paperId: 'paper-0', line: 31, text: LONG },
    { paperId: 'paper-1', line: 30, text: 'Their public data set' },
    { paperId: 'paper-12', line: 30, text: 'Follow-up study from the same group' },
  ];
  const similar: [string, string][] = [
    ['paper-0', 'paper-1'],
    ['paper-2', 'paper-0'],
  ];
  // paper-1 is already similar to paper-0; paper-4 is on the desk; extra[0] is only in Zotero.
  const relatedRefs = new Map<string, ZoteroRef[]>([
    ['paper-0', [papers[1]!.zoteroKeys[0]!, papers[4]!.zoteroKeys[0]!, extra[0]!.ref]],
  ]);

  const activity: Activity[] = [
    { id: 'act-0', at: at(0, '08:12'), summary: 'Added a task to Supervision with Dr. Rowan', path: 'Meetings/Supervision.md', noteId: 'meeting-0', undone: false, canUndo: true },
    { id: 'act-1', at: at(-1), summary: 'Set a paper to Reading', path: 'Papers/okafor2012.md', noteId: 'paper-0', undone: false, canUndo: false },
    { id: 'act-2', at: at(-3), summary: 'Added a thought', path: 'Thoughts/Ask about rain gauges.md', noteId: 'thought-1', undone: true, canUndo: false },
  ];

  const conflicts: SyncConflict[] = [
    {
      id: 'conflict-0',
      path: 'Meetings/Lab meeting.md',
      copyPath: `Meetings/Lab meeting (conflict Laptop ${day(-1)} 1810 3fa9c1).md`,
      device: 'Laptop',
      at: at(-1, '18:10'),
      text: `---\nid: meeting-9\ndate: ${day(-2)}\nwith: [Sam]\n---\n## Notes\n\nWritten on the office computer.\n\n## To do\n- [ ] Send the plan due:2030-03-01\n- [ ] Order the filters\n`,
      version: 'original-version',
      copyVersion: 'copy-version',
      copyText: `---\nid: meeting-9\ndate: ${day(-2)}\nwith: [Sam, Kim]\n---\n## Notes\n\nWritten on the laptop, on the train.\n\n## To do\n- [ ] Send the plan due:2030-03-08\n- [ ] Book the small room for the next one\n`,
    },
  ];

  return { work, meetings, calendars, linkedEvents, thoughts, aiLog, papers, extra, collections, places, annotations, picture, tasks, myNotes, toExplore, similar, relatedRefs, activity, conflicts };
}

export interface FakeDeskOptions {
  /** A desk before first run: no folder, nothing in it. */
  empty?: boolean;
  noCloud?: boolean;
  removals?: boolean;
  slowDownload?: boolean;
}

export function createFakeDesk({ empty = false, noCloud = false, removals = false, slowDownload = false }: FakeDeskOptions = {}): Desk {
  const data = sample();
  if (empty) {
    for (const value of Object.values(data)) {
      if (Array.isArray(value)) value.length = 0;
      else if (value instanceof Map) value.clear();
    }
  }
  const { work, meetings, calendars, linkedEvents, thoughts, aiLog, papers, extra, collections, places, annotations, picture, tasks, myNotes, toExplore, similar, relatedRefs, activity, conflicts } = data;

  let settings: WorkspaceSettings = {
    folder: empty ? null : '/demo/Notebook',
    setupDone: !empty,
    deviceName: 'Demo computer',
    theme: 'system',
    agentAccess: 'off',
    legend: { yellow: 'regular', orange: 'definition', gray: 'heading', red: 'contradicting', green: 'positive', blue: 'interesting', purple: 'negative/confusing', magenta: 'positive/confusing' },
    zoteroFolder: empty ? null : '/demo/Zotero',
    storage: empty ? null : { kind: 'folder', path: '/demo/Cloud/Notebook' },
    oneDriveAvailable: !noCloud,
    googleDriveAvailable: !noCloud,
    googleDriveAccount: null,
    oneDriveAccount: null,
    reminders: { ...DEFAULT_REMINDERS, on: empty ? null : false },
    background: false,
    startWithComputer: false,
  };
  let zotero: ZoteroStatus = { folder: settings.zoteroFolder, checkedAt: empty ? null : at(0, '09:00'), papersWithNewNotes: empty ? 0 : 2, problem: null };
  let phoneFolder: string | null = null;
  let lastSyncAt: string | null = empty ? null : at(0, '09:05');

  const listeners = new Set<() => void>();
  let counter = 100;
  const nextId = (prefix: string) => `${prefix}-${counter++}`;
  const bump = () => String(counter++);
  const changed = <T>(value: T): Result<T> => {
    listeners.forEach((listener) => listener());
    return ok(value);
  };
  /** Callers get copies, as they would over IPC. */
  const copy = <T>(value: T): T => structuredClone(value);

  // ----- older versions: meetings, thoughts and work only -----
  type Kept = { id: string; title: string; body: string };
  const history: (OldVersion & { text: string; restore: () => void })[] = [];
  const keep = <T extends Kept>(items: T[], item: T, why: OldVersion['why']) => {
    const before = structuredClone(item);
    const list: Kept[] = items;
    history.unshift({
      id: nextId('old'), noteId: item.id, kind: list === meetings ? 'meeting' : list === thoughts ? 'thought' : 'work',
      title: item.title, at: new Date().toISOString(), why, gone: false, text: item.body,
      restore: () => {
        const index = items.findIndex((i) => i.id === before.id);
        if (index >= 0) keep(items, items[index]!, 'changed');
        const next = { ...before, version: bump() };
        if (index >= 0) items[index] = next;
        else items.push(next);
      },
    });
  };
  const view = ({ id, noteId, kind, title, at, why }: OldVersion): OldVersion => ({
    id, noteId, kind, title, at, why,
    gone: ![...work, ...meetings, ...thoughts].some((n) => n.id === noteId),
  });

  // ----- tasks -----
  const sourceOf = (noteId: string): Task['source'] => {
    const note = findNote(noteId);
    const kinds: Record<NoteKind, TaskSourceKind> = { tasks: 'loose', thought: 'thought', meeting: 'meeting', work: 'work', paper: 'paper', aiLog: 'ai', summary: 'paper', draft: 'draft' };
    return { kind: note ? kinds[note.kind] : 'loose', noteId, title: note?.title ?? 'Tasks' };
  };
  const toTask = ({ noteId, ...task }: (typeof tasks)[number]): Task => ({ ...task, source: sourceOf(noteId) });
  const byDue = (a: Task, b: Task) => (a.due ?? '9999').localeCompare(b.due ?? '9999');
  const openTasks = () => tasks.filter((t) => !t.done).map(toTask).sort(byDue);
  const findTask = (ref: LineRef) => tasks.find((t) => t.noteId === ref.noteId && t.ref.line === ref.line && t.ref.text === ref.text);
  const newTask = (noteId: string, text: string, due: string | null, line = counter++) => {
    const task = { noteId, ref: { noteId, line, text: `- [ ] ${text}` }, text, done: false, due, doneOn: null };
    tasks.push(task);
    return task;
  };

  // ----- notes -----
  function findNote(id: string) {
    if (empty && id === LOOSE_TASKS_ID) return null;
    const all: [NoteKind, string, { id: string | null; title: string; body?: string; version?: string }[]][] = [
      ['work', 'Work', work],
      ['meeting', 'Meetings', meetings],
      ['thought', 'Thoughts', thoughts],
      ['paper', 'Papers', papers],
      ['aiLog', 'AI log', aiLog.map((a) => ({ id: a.id, title: a.done, body: a.done }))],
      ['draft', 'Drafts', drafts.drafts],
      ['tasks', '', [{ id: LOOSE_TASKS_ID, title: 'Tasks', body: tasks.filter((t) => t.noteId === LOOSE_TASKS_ID).map((t) => t.ref.text).join('\n') }]],
    ];
    for (const [kind, dir, notes] of all) {
      const note = notes.find((n) => n.id === id);
      if (note) {
        const path = kind === 'tasks' ? 'Tasks.md' : `${dir}/${note.title}.md`;
        return { id, kind, title: note.title, path, body: note.body ?? myNotes.get(id) ?? '', version: note.version ?? '1' };
      }
    }
    return null;
  }
  const withCounts = (item: WorkItem): WorkItem => {
    const own = tasks.filter((t) => t.noteId === item.id || linksTo(t.links, item.id));
    const doneTasks = own.filter((t) => t.done).length;
    return { ...item, openTasks: own.length - doneTasks, doneTasks };
  };

  /** Apply a patch to a meeting, thought or work item, refusing a stale body. */
  function update<T extends { id: string; title: string; body: string; version: string }>(
    items: T[],
    id: string,
    { body, version, expected, deskId, ...fields }: { body?: { text: string; version: string }; version?: string; expected?: string; deskId?: string } & object,
  ): Result<T> {
    const item = items.find((i) => i.id === id);
    if (!item) return gone();
    if (body && body.version !== item.version) return stale();
    if (deskId && deskId !== 'demo') return stale();
    if (expected !== undefined) {
      const key = Object.keys(fields)[0] as keyof T;
      const actual = item[key];
      if ((Array.isArray(actual) ? actual.join(', ') : String(actual ?? '')) !== expected) return stale();
    } else if (version !== undefined && version !== item.version) return stale();
    keep(items, item, 'changed');
    Object.assign(item, fields);
    Object.assign(item, { ...(body ? { body: body.text } : {}), version: bump() });
    return changed(copy(item));
  }

  // ----- papers -----
  const sameRef = (a: ZoteroRef, b: ZoteroRef) => a.groupId === b.groupId && a.key === b.key;
  const findPaper = (ref: PaperRef) =>
    'id' in ref ? papers.find((p) => p.id === ref.id) : papers.find((p) => p.zoteroKeys.some((k) => sameRef(k, ref.zotero)));
  const cardFromZotero = (z: ZoteroPaper): PaperCard => ({
    id: null, title: z.title, authors: z.authors, year: z.year, venue: z.venue, doi: z.doi, zoteroKeys: [z.ref], citekeys: [],
    status: null, tags: [], why: '', added: null, hasNotes: false, newNotes: false, zoteroLink: z.link,
  });
  const peek = (ref: PaperRef): PaperCard | null => {
    const found = findPaper(ref);
    if (found) return found;
    const item = 'zotero' in ref ? extra.find((e) => sameRef(e.ref, ref.zotero)) : undefined;
    return item ? cardFromZotero(item) : null;
  };
  /** The card, creating the "file" if there is none. */
  const ensure = (ref: PaperRef): PaperCard | null => {
    const card = peek(ref);
    if (card && card.id === null) {
      card.id = nextId('paper');
      card.added = day(0);
      papers.push(card);
    }
    return card;
  };
  const notesVersion = (id: string | null) => `v:${(id && myNotes.get(id)) || ''}`;
  const explored = (e: (typeof toExplore)[number]): ReferenceToExplore => ({
    ref: { noteId: e.paperId, line: e.line, text: `- ${e.text}` },
    text: e.text,
    paperId: e.paperId,
    paperTitle: papers.find((p) => p.id === e.paperId)?.title ?? '',
  });
  const page = (card: PaperCard): PaperPage => {
    const id = card.id;
    const linked = similar.flatMap(([a, b]) => (a === id ? [b] : b === id ? [a] : []));
    const found = id ? annotations.get(id) : undefined;
    const related = (id ? relatedRefs.get(id) ?? [] : []).flatMap((ref) => {
      const existing = findPaper({ zotero: ref });
      if (existing) return [{ ref, title: existing.title, authors: existing.authors, year: existing.year, id: existing.id, status: existing.status }];
      const unread = extra.find((e) => sameRef(e.ref, ref));
      return unread ? [{ ref, title: unread.title, authors: unread.authors, year: unread.year, id: null, status: null }] : [];
    });
    const bibtex =
      card.hasNotes && card.zoteroKeys.length > 0
        ? toBibtex({
            type: 'journalArticle',
            citekey: card.citekeys[0] ?? null,
            creators: card.authors.map((name) => {
              const parts = name.split(' ');
              return { first: parts.slice(0, -1).join(' '), last: parts.at(-1) ?? name, role: 'author' };
            }),
            fields: {
              title: card.title,
              date: card.year ? `${card.year}-06-00` : '',
              publicationTitle: card.venue,
              DOI: card.doi,
            },
          })
        : '';
    return copy({
      paper: card,
      myNotes: (id && myNotes.get(id)) || '',
      myNotesVersion: notesVersion(id),
      imported: id && found ? { paperId: id, importedAt: at(-3), tags: card.zoteroTags ?? [], annotations: found } : null,
      zotero: related.length || bibtex ? { related, bibtex } : undefined,
      tasks: tasks.filter((t) => t.noteId === id).map(toTask),
      similar: papers.filter((p) => linked.includes(p.id as string)),
      toExplore: toExplore.filter((e) => e.paperId === id).map(explored),
      exploreCode: '',
    });
  };
  const zoteroPaper = (card: PaperCard, ref: ZoteroRef): ZoteroPaper => ({
    ref,
    title: card.title,
    authors: card.authors,
    year: card.year,
    venue: card.venue,
    doi: card.doi,
    citekey: card.citekeys[0] ?? null,
    paperId: card.id,
    status: card.status,
    hasNotes: card.hasNotes,
    newNotes: card.newNotes,
    annotationCount: annotations.get(card.id ?? '')?.length ?? 0,
    link: card.zoteroLink ?? '',
  });
  const onDesk = () => papers.filter((p) => p.hasNotes || p.status || p.aiNotes || p.aiFullText);
  const editPaper = (ref: PaperRef, edit: (card: PaperCard) => void): Result<PaperPage> => {
    const card = ensure(ref);
    if (!card) return gone();
    edit(card);
    return changed(page(card));
  };

  let pendingRemovals: { runId: string; paths: string[] } | null = removals
    ? { runId: 'demo-run', paths: ['Thoughts/Old idea.md', 'Meetings/Lab check-in.md', 'Papers/smith2024.md', 'Work/Pilot study.md', 'Thoughts/Draft outline.md', 'Meetings/Advisor notes.md'] }
    : null;
  let downloadProgress: SyncState['progress'];
  let downloadCancelled = false;
  let downloadedSoFar = 0;

  // ----- sync, import -----
  const syncState = (): SyncState => ({
    status: downloadProgress ? 'syncing' : pendingRemovals ? 'needsApproval' : settings.storage ? 'idle' : 'off',
    lastSyncAt,
    problem: null,
    removals: pendingRemovals,
    conflicts: conflicts.length,
    waiting: settings.syncMode === 'manual' && settings.storage ? 0 : undefined,
    progress: downloadProgress,
  });
  const counts = (n: number): VaultCounts => ({ thoughts: n * 5, meetings: n * 4, work: n * 6, papers: n * 12, toExplore: n * 3, aiLog: n * 7, tasks: n * 30, highlights: n * 140, pictures: n * 2 });
  const problems = [{ path: 'PhD/Meetings/broken.md', message: 'The properties at the top cannot be read.' }];
  const needDesk = () => (settings.folder ? null : fail('noDesk', 'Open or start a desk first.'));
  const setSettings = (patch: Partial<WorkspaceSettings>) => {
    settings = { ...settings, ...patch };
    return changed(copy(settings));
  };
  const recent = <T extends { date: string }>(items: T[]) => copy([...items].sort((a, b) => b.date.localeCompare(a.date)));

  /** A paper marked as having new highlights gets one; the others have nothing new. */
  const importNotes = (ref: PaperRef) => {
    const card = ensure(ref);
    if (!card) return gone();
    const own = annotations.get(card.id as string) ?? [];
    const added = card.newNotes && own[0] ? 1 : 0;
    if (added) own.push({ ...own[0]!, key: 'NEW' + String(counter++), sortIndex: '99999' });
    annotations.set(card.id as string, own);
    Object.assign(card, { hasNotes: true, newNotes: false });
    zotero.papersWithNewNotes = papers.filter((p) => p.newNotes).length;
    return changed(copy({ paper: card, added, changed: 0, removed: 0, pictures: 0 }));
  };

  const drafts = fakeDrafts({
    empty,
    tasksOf: (noteId) => tasks.filter((t) => t.noteId === noteId).map(toTask),
    addEdit: (noteId, text, source) => Object.assign(newTask(noteId, text, null), source),
    changed,
    nextId,
  });
  if (!empty) {
    if (drafts.drafts[0]) drafts.drafts[0].due = day(4);
    if (drafts.drafts[1]) drafts.drafts[1].due = day(11);
  }

  // ----- undo -----
  // ponytail: each step holds all of the invented data, so an undo also takes back later typed words.
  type Step = { id: string; name: string; before: typeof data; after: typeof data };
  const steps: Record<'undo' | 'redo', Step[]> = { undo: [], redo: [] };
  const turn = (way: 'undo' | 'redo', id: string | null): Result<{ name: string }> => {
    const step = id ? steps[way].find((s) => s.id === id) : steps[way].at(-1);
    if (!step) return fail('notFound', `Nothing to ${way}.`);
    const to = structuredClone(way === 'undo' ? step.before : step.after);
    for (const key of Object.keys(data) as (keyof typeof data)[]) {
      const [now, then] = [data[key], to[key]] as unknown[];
      if (Array.isArray(now)) now.splice(0, now.length, ...(then as unknown[]));
      else if (now instanceof Map) {
        now.clear();
        (then as Map<unknown, unknown>).forEach((value, name) => now.set(name, value));
      }
    }
    steps[way].splice(steps[way].indexOf(step), 1);
    steps[way === 'undo' ? 'redo' : 'undo'].push(step);
    return changed({ name: step.name });
  };
  const undoable = (method: keyof Desk) => {
    const run = desk[method].bind(desk) as (...args: unknown[]) => Promise<Result<unknown>>;
    Object.assign(desk, {
      [method]: async (...args: unknown[]) => {
        const about = args[0] as string | { noteId?: string; id?: string };
        const patch = args[1];
        const typed = typeof patch === 'object' && patch !== null && ('body' in patch || 'title' in patch);
        const name = findNote(typeof about === 'string' ? about : about.noteId ?? about.id ?? '')?.title ?? 'Tasks';
        const before = structuredClone(data);
        const result = await run(...args);
        if (result.ok && !typed) {
          steps.undo.push({ id: nextId('step'), name, before, after: structuredClone(data) });
          steps.redo = [];
        }
        return result;
      },
    });
  };
  const desk: Desk = {
    ...drafts.desk,
    getSettings: async () => copy({ ...settings, deskId: settings.folder ? 'demo' : null }),
    updateSettings: async (patch) => {
      const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<WorkspaceSettings>;
      if (patch.zoteroFolder !== undefined) zotero = { ...zotero, folder: patch.zoteroFolder };
      return setSettings(given);
    },
    createDesk: async (folder) => setSettings({ folder }),
    openDesk: async (folder) => setSettings({ folder }),
    checkPlace: async () => ok([]),
    moveDesk: async (folder) => { setSettings({ folder }); return ok({ folder, kept: null }); },
    previewDesk: async () => ok({ upload: 0, download: 42, differ: 0, remoteIsNew: false, notes: 18, bytes: 2_400_000 }),
    compareDesk: async () => ok([]),
    listBrokenFiles: async () => (empty ? [] : [{ path: 'Work/Old idea.md', message: 'The properties at the top cannot be read. Fix the file to edit it here.' }]),

    overview: async () => {
      const open = openTasks();
      return copy({
        doNow: open.filter((t) => t.due !== null && t.due <= day(7)),
        workingOn: work.filter((w) => w.status === 'now').map(withCounts),
        comingUp: (['next', 'later'] as const).flatMap((s) => work.filter((w) => w.status === s).map(withCounts)),
        reading: papers.filter((p) => p.status === 'reading'),
        planned: papers.filter((p) => p.status === 'planned'),
        toExplore: toExplore.map(explored),
        aiDid: aiLog.slice(0, 3),
        meetings: recent(meetings.filter((m) => !m.event)).slice(0, 3),
        thoughts: recent(thoughts).slice(0, 3),
      });
    },
    search: async (query) => {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const ids = [...work, ...meetings, ...thoughts, ...papers, ...aiLog].map((n) => n.id as string);
      return ids.flatMap((id) => {
        const note = findNote(id);
        if (!note || !`${note.title}\n${note.body}`.toLowerCase().includes(q)) return [];
        return [{ kind: note.kind, id, title: note.title, snippet: note.body.slice(0, 120) }];
      });
    },
    readNote: async (id) => {
      const note = findNote(id);
      return note ? { ...note, media: mediaInNote(note.body, note.path) } : null;
    },
    editNote: async (id, { version, title, oldText, newText }) => {
      const hasOld = oldText !== undefined;
      if (hasOld !== (newText !== undefined)) return fail('invalid', 'Give both old_text and new_text, or neither.');
      if (title === undefined && !hasOld) return fail('invalid', 'Give a new title, text to replace, or both.');
      const note = findNote(id);
      if (!note) return gone();
      if (version !== note.version) return stale();
      if (title !== undefined && (note.kind === 'tasks' || note.kind === 'summary' || note.kind === 'paper')) return fail('invalid', 'This note cannot be renamed.');
      let body = note.body;
      if (hasOld) {
        const at = oldText ? body.indexOf(oldText) : body ? -1 : 0;
        if (at < 0) return stale();
        if (oldText && body.indexOf(oldText, at + 1) >= 0) return fail('invalid', 'That text occurs more than once.');
        body = body.slice(0, at) + newText! + body.slice(at + oldText.length);
      }
      const next = bump();
      for (const items of [work, meetings, thoughts, drafts.drafts]) {
        const item = items.find((i) => i.id === id);
        if (item) {
          if (title !== undefined) item.title = title;
          if (hasOld) item.body = body;
          item.version = next;
          return changed(findNote(id)!);
        }
      }
      if (note.kind === 'paper') { myNotes.set(id, body); return changed(findNote(id)!); }
      return changed({ ...note, body, version: next });
    },
    removeNote: async (id, version) => {
      for (const items of [work, meetings, thoughts]) {
        const index = items.findIndex((i) => i.id === id);
        if (index < 0) continue;
        if (items[index]?.version !== version) return stale();
        keep<Kept>(items, items[index], 'removed');
        items.splice(index, 1);
        return changed(null);
      }
      const paper = papers.findIndex((p) => p.id === id);
      if (paper < 0) return gone();
      papers.splice(paper, 1);
      return changed(null);
    },

    listHistory: async (noteId) => history.filter((v) => !noteId || v.noteId === noteId).map(view),
    searchHistory: async (words) => words.map((w) => history.filter((v) => v.text.toLowerCase().includes(w.toLowerCase())).map((v) => v.id)),
    readOldVersion: async (id) => {
      const found = history.find((v) => v.id === id);
      return found ? { ...view(found), text: found.text } : null;
    },
    restoreVersion: async (id) => {
      const found = history.find((v) => v.id === id);
      if (!found) return gone();
      found.restore();
      return changed(findNote(found.noteId)!);
    },
    // Made up: the real commands need the installed app's path.
    getAgentSetup: async () => ({
      claudeCode: "claude mcp add --transport stdio notebook -- '/demo/notebook' mcp",
      antigravity: "agy mcp add notebook -- '/demo/notebook' mcp",
      claudeDesktop: JSON.stringify({ mcpServers: { 'notebook': { command: '/demo/notebook', args: ['mcp'] } } }, null, 2),
      codex: '[mcp_servers.notebook]\ncommand = "/demo/notebook"\nargs = ["mcp"]',
    }),

    listTasks: async ({ sources, noteId, includeDone }) =>
      tasks
        .filter((t) => includeDone || !t.done)
        .map(toTask)
        .filter((t) => (!sources || sources.includes(t.source.kind)) && (!noteId || t.source.noteId === noteId))
        .sort(byDue),
    addTask: async ({ text, due, noteId, paper, links, ...source }) => {
      const refused = needDesk();
      if (refused) return refused;
      const target = paper ? ensure(paper)?.id : (noteId ?? LOOSE_TASKS_ID);
      if (!target) return gone();
      const task = Object.assign(newTask(target, text, due ?? null), source);
      if (links?.length) Object.assign(task, { links, ref: { ...task.ref, text: withLinks(task.ref.text, links) } });
      return changed(toTask(task));
    },
    setTaskDone: async (ref, done) => {
      const task = findTask(ref);
      if (!task) return stale();
      const line = `- [${done ? 'x' : ' '}] ${[task.text, ...(task.links ?? []).map(writeLink)].join(' ')}`;
      Object.assign(task, { done, doneOn: done ? day(0) : null, ref: { ...task.ref, text: line } });
      return changed(toTask(task));
    },
    setTaskDue: async (ref, due) => {
      const task = findTask(ref);
      if (!task) return stale();
      task.due = due;
      return changed(toTask(task));
    },
    setTaskLinks: async (ref, links) => {
      const task = findTask(ref);
      if (!task) return stale();
      Object.assign(task, { links: links.length ? links : undefined, ref: { ...task.ref, text: withLinks(task.ref.text, links) } });
      return changed(toTask(task));
    },
    removeTask: async (ref) => {
      const task = findTask(ref);
      if (!task) return stale();
      tasks.splice(tasks.indexOf(task), 1);
      return changed(null);
    },
    undoState: async () => ({ undo: steps.undo.at(-1) ?? null, redo: steps.redo.at(-1) ?? null }),
    undo: async (id) => turn('undo', id),
    redo: async () => turn('redo', null),
    makeTask: async (ref) => {
      const note = [...work, ...meetings, ...thoughts].find((n) => n.id === ref.noteId);
      const lines = note?.body.split('\n');
      if (!note || lines?.[ref.line - 1] !== ref.text) return stale();
      const text = ref.text.replace(/^\s*(?:[-*]\s+)?/, '').trim();
      if (!text) return fail('invalid', 'That line is empty.');
      lines[ref.line - 1] = `- [ ] ${text}`;
      Object.assign(note, { body: lines.join('\n'), version: bump() });
      return changed(toTask(newTask(note.id, text, null, ref.line)));
    },

    listWork: async () => copy(work.map(withCounts)),
    addWork: async ({ title, status = 'next', about = '', area = '', body = '' }) => {
      const refused = needDesk();
      if (refused) return refused;
      const item: WorkItem = { id: nextId('work'), title, status, about, area, body, started: status === 'now' ? day(0) : null, finished: null, version: '1', openTasks: 0, doneTasks: 0, links: [] };
      work.push(item);
      return changed(copy(item));
    },
    updateWork: async (id, patch) => {
      const result = update(work, id, patch);
      return result.ok ? ok(withCounts(result.value)) : result;
    },
    setWorkLink: async (workId, item, on) => {
      const to = work.find((w) => w.id === workId);
      if (!to) return gone();
      if ('task' in item) {
        const task = findTask(item.task);
        if (!task) return stale();
        const links = (task.links ?? []).filter((l) => !linksTo([l], workId));
        if (on) links.push({ note: workId });
        Object.assign(task, { links: links.length ? links : undefined, ref: { ...task.ref, text: withLinks(task.ref.text, links) } });
        return changed(null);
      }
      const id = 'paper' in item ? ensure(item.paper)?.id : null;
      const link = 'file' in item ? item : { note: 'note' in item ? item.note : id! };
      to.links = to.links.filter((l) => writeLink(l) !== writeLink(link));
      if (on) to.links.push(link);
      return changed(null);
    },

    getWorkGraph: async () => copy(deskGraph([
      ...work.map((w) => ({ id: w.id, kind: 'work' as const, title: w.title, finished: w.status === 'done', links: w.links })),
      ...papers.map((p) => ({ id: p.id as string, kind: 'paper' as const, title: p.title, similar: similar.filter(([a]) => a === p.id).map(([, b]) => b) })),
      ...drafts.drafts.map((d) => ({ id: d.id, kind: 'draft' as const, title: d.title, work: d.work })),
      ...meetings.map((m) => ({ id: m.id, kind: 'meeting' as const, title: m.title })),
      ...thoughts.map((t) => ({ id: t.id, kind: 'thought' as const, title: t.title })),
    ], tasks.map(toTask), '')),

    listMeetings: async () => recent(meetings.filter((m) => !m.event)),
    getMeeting: async (id) => {
      const found = meetings.find((m) => m.id === id);
      return found ? copy(found) : null;
    },
    addMeeting: async ({ title, date = day(0), with: people = [], body, event, time, end, place, repeat, madeFrom }) => {
      const refused = needDesk();
      if (refused) return refused;
      if (repeat && !isRepeat(repeat)) return fail('invalid', 'That repeat rule cannot be used.');
      const meeting: Meeting = {
        id: nextId(event ? 'event' : 'meeting'),
        title,
        date,
        with: people,
        body: body ?? (event ? '' : '## Notes\n\n## Decided\n\n## To do\n'),
        version: '1',
        ...(time ? { time } : {}),
        ...(time && end ? { end } : {}),
        ...(place ? { place } : {}),
        ...(repeat ? { repeat } : {}),
        ...(event ? { event: true } : {}),
        ...(madeFrom ? { madeFrom } : {}),
      };
      meetings.push(meeting);
      return changed(copy(meeting));
    },
    updateMeeting: async (id, patch) => {
      if (patch.repeat && !isRepeat(patch.repeat)) return fail('invalid', 'That repeat rule cannot be used.');
      return update(meetings, id, patch);
    },
    listCalendar: async (from, to) => {
      if (!settings.folder) return [];
      const entries: CalendarEntry[] = [];
      const localKeys = new Set<string>();
      const localKey = (title: string, date: string, time?: string) => `${title.trim().toLowerCase()}\0${date}\0${time ?? ''}`;
      for (const m of meetings) {
        const kind = m.event ? 'event' : 'meeting';
        if (m.repeat && isRepeat(m.repeat)) {
          const written = new Set(meetings.filter((o) => o.series === m.id && o.occurrence).map((o) => o.occurrence!));
          for (const date of repeatDates(m.repeat, m.date, from, to, m.skip ?? [])) {
            if (date === m.date) {
              localKeys.add(localKey(m.title, date, m.time ?? undefined));
              entries.push({
                key: `note:${m.id}`,
                kind,
                title: m.title,
                date,
                ...(m.time ? { time: m.time } : {}),
                ...(m.time && m.end ? { end: m.end } : {}),
                ...(m.place ? { place: m.place } : {}),
                ...(m.with.length ? { with: [...m.with] } : {}),
                noteId: m.id,
                repeats: true,
                ...(m.madeFrom ? { madeFrom: m.madeFrom } : {}),
              });
            } else if (!written.has(date)) {
              localKeys.add(localKey(m.title, date, m.time ?? undefined));
              entries.push({
                key: `series:${m.id}:${date}`,
                kind,
                title: m.title,
                date,
                ...(m.time ? { time: m.time } : {}),
                ...(m.time && m.end ? { end: m.end } : {}),
                ...(m.place ? { place: m.place } : {}),
                ...(m.with.length ? { with: [...m.with] } : {}),
                series: m.id,
                repeats: true,
                ...(m.madeFrom ? { madeFrom: m.madeFrom } : {}),
              });
            }
          }
        } else if (m.date >= from && m.date <= to) {
          localKeys.add(localKey(m.title, m.date, m.time ?? undefined));
          entries.push({
            key: `note:${m.id}`,
            kind,
            title: m.title,
            date: m.date,
            ...(m.time ? { time: m.time } : {}),
            ...(m.time && m.end ? { end: m.end } : {}),
            ...(m.place ? { place: m.place } : {}),
            ...(m.with.length ? { with: [...m.with] } : {}),
            noteId: m.id,
            ...(m.series ? { repeats: true } : {}),
            ...(m.madeFrom ? { madeFrom: m.madeFrom } : {}),
          });
        }
      }
      for (const t of tasks) {
        if (t.due && t.due >= from && t.due <= to) {
          entries.push({
            key: `task:${t.noteId}:${t.ref.line}`,
            kind: 'task',
            title: t.text,
            date: t.due,
            ...(t.noteId !== LOOSE_TASKS_ID ? { noteId: t.noteId } : {}),
            task: copy(t.ref),
            done: t.done,
          });
        }
      }
      for (const d of drafts.drafts) {
        if (d.due && d.due >= from && d.due <= to) {
          entries.push({ key: `draft:${d.id}`, kind: 'draft', title: d.title, date: d.due, noteId: d.id });
        }
      }
      for (const cal of calendars) {
        const evs = linkedEvents.get(cal.id) ?? [];
        evs.forEach((ev, idx) => {
          if (ev.start.length === 10) {
            if (ev.start <= to && ev.end >= from && !localKeys.has(localKey(ev.title, ev.start))) {
              entries.push({
                key: `linked:${cal.id}:${idx}`,
                kind: 'linked',
                title: ev.title,
                date: ev.start,
                ...(ev.end > ev.start ? { endDate: ev.end } : {}),
                ...(ev.place ? { place: ev.place } : {}),
                calendar: cal.id,
              });
            }
          } else {
            const s = localTime(ev.start);
            const e = localTime(ev.end);
            if (s.date <= to && e.date >= from && !localKeys.has(localKey(ev.title, s.date, s.time))) {
              entries.push({
                key: `linked:${cal.id}:${idx}`,
                kind: 'linked',
                title: ev.title,
                date: s.date,
                ...(e.date > s.date ? { endDate: e.date } : {}),
                time: s.time,
                end: e.time,
                ...(ev.place ? { place: ev.place } : {}),
                calendar: cal.id,
              });
            }
          }
        });
      }
      entries.sort((a, b) => a.date.localeCompare(b.date) || (a.time ? 1 : 0) - (b.time ? 1 : 0) || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title));
      return copy(entries);
    },
    listReminders: async () => {
      const rem = reminderSettings(settings.reminders);
      if (rem.on !== true) return [];
      const now = new Date();
      const today = localIso(now);
      const entries = await desk.listCalendar(today, shiftLocalDay(today, 31));
      for (const t of tasks) {
        if (!t.done && t.due && t.due < today) {
          entries.push({
            key: `task:${t.noteId}:${t.ref.line}`,
            kind: 'task',
            title: t.text,
            date: t.due,
            ...(t.noteId !== LOOSE_TASKS_ID ? { noteId: t.noteId } : {}),
            task: copy(t.ref),
            done: false,
          });
        }
      }
      for (const d of drafts.drafts) {
        if (d.due && d.due < today && !['submitted', 'done'].includes(d.status)) {
          entries.push({ key: `draft:${d.id}`, kind: 'draft', title: d.title, date: d.due, noteId: d.id });
        }
      }
      return copy(remindersFrom(entries, rem, now));
    },
    writeOccurrence: async (seriesId, date) => {
      const series = meetings.find((m) => m.id === seriesId);
      if (!series) return gone();
      const existing = meetings.find((m) => m.series === seriesId && m.occurrence === date);
      if (existing) return ok(copy(existing));
      const note: Meeting = {
        id: nextId('meeting'),
        title: series.title,
        date,
        with: [...series.with],
        body: '## Notes\n\n## Decided\n\n## To do\n',
        version: '1',
        ...(series.time ? { time: series.time } : {}),
        ...(series.time && series.end ? { end: series.end } : {}),
        ...(series.place ? { place: series.place } : {}),
        series: seriesId,
        occurrence: date,
        ...(series.event ? { event: true } : {}),
        ...(series.madeFrom ? { madeFrom: series.madeFrom } : {}),
      };
      meetings.push(note);
      return changed(copy(note));
    },
    skipOccurrence: async (seriesId, date, skip) => {
      const series = meetings.find((m) => m.id === seriesId);
      if (!series) return gone();
      keep(meetings, series, 'changed');
      const next = new Set(series.skip ?? []);
      if (skip) next.add(date);
      else next.delete(date);
      series.skip = next.size ? [...next].sort() : undefined;
      series.version = bump();
      return changed(copy(series));
    },
    calendarFile: async (id) => {
      const m = meetings.find((x) => x.id === id);
      if (!m) return gone();
      return ok(icsText(m, meetings, new Date()));
    },
    listCalendars: async () => copy(calendars),
    addCalendar: async ({ url, name }) => {
      const refused = needDesk();
      if (refused) return refused;
      const trimmed = url.trim();
      if (!/^https:\/\/\S+/i.test(trimmed)) return fail('invalid', 'Give a private calendar link starting with https://.');
      const from: LinkedCalendar['from'] = /google\.com/i.test(trimmed) ? 'google' : /outlook\.|office365\.|live\.com/i.test(trimmed) ? 'outlook' : 'other';
      const id = `33333333-3333-4333-8333-${String(counter++).padStart(12, '0')}`;
      const cal: LinkedCalendar = {
        id,
        name: name?.trim() || (from === 'google' ? 'Google calendar' : from === 'outlook' ? 'Outlook calendar' : 'Linked calendar'),
        color: (calendars.length * 3) % 8,
        from,
        device: settings.deviceName,
        here: true,
        lastLook: new Date().toISOString(),
        problem: null,
      };
      calendars.push(cal);
      linkedEvents.set(id, [{ title: `${cal.name} check-in`, start: localMoment(2, 13, 0), end: localMoment(2, 14, 0) }]);
      return changed(copy(cal));
    },
    updateCalendar: async (id, patch) => {
      const cal = calendars.find((c) => c.id === id);
      if (!cal) return gone();
      if (patch.name !== undefined) cal.name = patch.name;
      if (patch.color !== undefined) cal.color = patch.color;
      return changed(copy(cal));
    },
    removeCalendar: async (id) => {
      const index = calendars.findIndex((c) => c.id === id);
      if (index < 0) return gone();
      calendars.splice(index, 1);
      linkedEvents.delete(id);
      return changed(null);
    },
    refreshCalendars: async () => {
      const now = new Date().toISOString();
      for (const cal of calendars) {
        if (cal.here) {
          cal.lastLook = now;
          cal.problem = null;
        }
      }
      return changed(copy(calendars));
    },
    listSummaries: async () => [],
    listThoughts: async () => recent(thoughts),
    addThought: async ({ body, title }) => {
      const refused = needDesk();
      if (refused) return refused;
      const thought: Thought = { id: nextId('thought'), title: title ?? (body.split('\n')[0]?.slice(0, 60) || 'Untitled'), date: day(0), body, version: '1' };
      thoughts.push(thought);
      return changed(copy(thought));
    },
    updateThought: async (id, patch) => update(thoughts, id, patch),

    listPapers: async ({ status }) => copy(onDesk().filter((p) => !status || p.status === status)),
    getPaper: async (ref) => {
      const card = peek(ref);
      return card ? page(card) : null;
    },
    getPaperGraph: async () => {
      const own = papers.filter((p) => p.id);
      return copy({
        papers: own.map((p, i) => ({
          id: p.id as string, title: p.title, authors: p.authors, year: p.year, status: p.status, tags: p.tags,
          zoteroTags: p.hasNotes && i % 3 === 0 ? ['Hydrology'] : [],
        })),
        similar: similarPairs(own.map((p) => ({ id: p.id as string, similar: similar.filter(([a]) => a === p.id).map(([, b]) => b) }))),
      });
    },
    doclingStatus: async () => ({ installing: false, working: false, progress: '', installed: false, version: null, own: false }),
    removeDocling: async () => ok(null),
    installDocling: async () => ok(null),
    cancelDocling: async () => ok(null),
    latexStatus: async () => ({ ready: true, folder: '/usr/bin', own: false, installed: false, missing: [], canInstall: true, download: 54e6, disk: 210e6, installing: false, progress: '', problem: null }),
    installLatex: async () => ok(null),
    installLatexPart: async () => ok(null),
    cancelLatex: async () => ok(null),
    removeLatex: async () => ok(null),
    getPaperTextFile: async () => null,
    getPaperText: async () => fail('notFound', 'No PDF.'),
    listAiRequests: async () => [],
    getPaperNotes: async () => fail('notFound', 'No source.'),
    savePaperSummary: async () => fail('notFound', 'No source.'),
    updatePaper: async (ref, { status, tags, why, aiNotes, aiFullText }) => {
      const result = editPaper(ref, (card) => {
        if (aiNotes !== undefined) card.aiNotes = aiNotes;
        if (aiFullText !== undefined) card.aiFullText = aiFullText;
        if (status !== undefined) card.status = status;
        if (tags) card.tags = tags;
        if (why !== undefined) card.why = why;
      });
      return result.ok ? ok(result.value.paper) : result;
    },
    saveMyNotes: async (ref, { text, version }) => {
      if (version !== notesVersion(peek(ref)?.id ?? null)) return stale();
      return editPaper(ref, (card) => myNotes.set(card.id as string, text));
    },
    addPaperNote: async (ref, text) =>
      editPaper(ref, (card) => myNotes.set(card.id as string, [myNotes.get(card.id as string), text].filter(Boolean).join('\n\n'))),
    addToExplore: async (ref, text) => editPaper(ref, (card) => toExplore.push({ paperId: card.id as string, line: counter++, text })),
    removeToExplore: async (line) => {
      const index = toExplore.findIndex((e) => e.paperId === line.noteId && e.line === line.line && `- ${e.text}` === line.text);
      if (index < 0) return stale();
      toExplore.splice(index, 1);
      return changed(null);
    },
    setSimilar: async (a, b, linked) => {
      const first = ensure(a)?.id;
      const second = ensure(b)?.id;
      if (!first || !second || first === second) return fail('invalid', 'Choose two different papers.');
      const index = similar.findIndex((pair) => pair.includes(first) && pair.includes(second));
      if (linked && index < 0) similar.push([first, second]);
      if (!linked && index >= 0) similar.splice(index, 1);
      return changed(null);
    },
    getHighlightPicture: async (name) =>
      name === picture
        ? `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160"><rect width="320" height="160" fill="#fff"/><path d="M20 140 C90 130 130 40 300 30" fill="none" stroke="#2ea8e5" stroke-width="4"/><path d="M20 10 V140 H305" fill="none" stroke="#666"/></svg>')}`
        : null,

    getZoteroReading: async () => ok({
      running: false, recorded: true,
      opened: [extra[5]!.ref, papers[0]!.zoteroKeys[0]!].map((ref, i) => ({ ref, at: new Date(Date.now() - i * 86400000).toISOString() })),
      open: [extra[5]!.ref, papers[0]!.zoteroKeys[0]!],
    }),
    getZoteroStatus: async () => copy(zotero),
    findZotero: async () => {
      zotero = { ...zotero, folder: '/demo/Zotero' };
      setSettings({ zoteroFolder: zotero.folder });
      return ok(copy(zotero));
    },
    checkZotero: async () => {
      if (!zotero.folder) return fail('zoteroMissing', 'Zotero was not found.');
      zotero = { ...zotero, checkedAt: new Date().toISOString(), papersWithNewNotes: papers.filter((p) => p.newNotes).length };
      return changed(copy(zotero));
    },
    listZoteroCollections: async () => copy(zotero.folder ? collections : []),
    listZoteroPapers: async (collection) => {
      const keys = collection && below(collections, collection);
      const here = (ref: ZoteroRef) => !collection || !keys || (ref.groupId === collection.groupId && keys.has(places.get(ref.key) ?? ''));
      return copy([
        ...papers.flatMap((p) => p.zoteroKeys.filter(here).map((ref) => zoteroPaper(p, ref))),
        ...extra.filter((e) => here(e.ref) && !findPaper({ zotero: e.ref })),
      ]);
    },
    importPaperNotes: async (ref) => {
      const checked = await desk.checkZotero();
      return checked.ok ? importNotes(ref) : checked;
    },
    updatePaperNotes: async (refs) => {
      const checked = await desk.checkZotero();
      return checked.ok ? ok(refs.map(importNotes)) : checked;
    },

    previewVaultImport: async (source) => ok({ source, toAdd: counts(1), alreadyThere: counts(0), problems }),
    runVaultImport: async (source) =>
      needDesk() ??
      changed({
        source,
        finishedAt: new Date().toISOString(),
        added: counts(1),
        alreadyThere: counts(0),
        leftOut: [{ path: 'PhD/Papers/Untouched card.md', message: 'No notes, status or own text.' }],
        problems,
      }),

    listAiLog: async () => copy([...aiLog].sort((a, b) => b.when.localeCompare(a.when))),
    logDone: async ({ done, check = '', project = '' }) => {
      const refused = needDesk();
      if (refused) return refused;
      const entry: AiLogEntry = { id: nextId('ai'), when: new Date().toISOString(), done, check, project };
      aiLog.push(entry);
      if (check) newTask(entry.id, check, null);
      return changed(copy(entry));
    },
    listActivity: async () => copy(activity),
    undoActivity: async (id) => {
      const entry = activity.find((a) => a.id === id);
      if (!entry) return gone();
      if (!entry.canUndo) return fail('changed', 'The file has changed since, so this cannot be undone.');
      Object.assign(entry, { undone: true, canUndo: false });
      return changed(null);
    },

    getSyncState: async () => syncState(),
    previewStorage: async () =>
      ok(settings.folder
        ? { upload: 3, download: 5, differ: 1, remoteIsNew: false, notes: 4, bytes: 180_000 }
        : { upload: 0, download: 42, differ: 0, remoteIsNew: false, notes: 18, bytes: 2_400_000 }),
    openSyncedDesk: async (target, folder) => {
      if (slowDownload) {
        downloadCancelled = false;
        const total = 6;
        for (let i = downloadedSoFar; i < total; i++) {
          downloadProgress = { completed: i, total, text: `Downloading ${i + 1} of ${total}` };
          listeners.forEach((listener) => listener());
          await new Promise((r) => setTimeout(r, 120));
          if (downloadCancelled) {
            downloadedSoFar = i;
            downloadProgress = undefined;
            listeners.forEach((listener) => listener());
            return fail('invalid', 'Download paused. Choose Download to continue where it stopped.');
          }
        }
        downloadedSoFar = 0;
        downloadProgress = undefined;
      }
      lastSyncAt = new Date().toISOString();
      return setSettings({ folder, storage: target });
    },
    cancelDownload: async () => {
      downloadCancelled = true;
      return ok(null);
    },
    connectStorage: async (target) => {
      lastSyncAt = new Date().toISOString();
      setSettings({ storage: target });
      return ok(syncState());
    },
    disconnectStorage: async () => {
      setSettings({ storage: null });
      return ok(syncState());
    },
    signInGoogleDrive: async () => { setSettings({ googleDriveAccount: 'Signed in' }); return ok('Signed in'); },
    signOutGoogleDrive: async () => { setSettings({ googleDriveAccount: null }); return ok(null); },
    listGoogleDriveFolders: async () => ok([{ id: 'demo-drive-id', name: 'Notebook' }]),
    createGoogleDriveFolder: async () => ok('new-demo-drive-id'),
    signInOneDrive: async () => {
      setSettings({ oneDriveAccount: 'demo@university.example' });
      return ok('demo@university.example');
    },
    signOutOneDrive: async () => {
      setSettings({ oneDriveAccount: null });
      return ok(null);
    },
    listOneDriveFolders: async (path) => ok(path ? [] : ['Documents', 'Notebook']),
    findOneDriveDesks: async () => ok(['Notebook', 'Documents/Lab desk']),
    saveCopy: async () => ok(null),
    previewCopy: async () => ok({ upload: 0, download: 5, differ: 1, remoteIsNew: false }),
    bringCopy: async (_file, folder) => { if (folder) setSettings({ folder }); return ok(null); },
    setUpPhone: async () => {
      if (!settings.storage) return fail('notAllowed', 'Connect storage first.');
      phoneFolder = 'Notebook phone';
      return changed({ folder: phoneFolder });
    },
    phoneStatus: async () => ({ on: phoneFolder !== null, folder: phoneFolder, lastFromPhone: phoneFolder && lastSyncAt, lastFromComputers: settings.storage?.kind === 'box' ? lastSyncAt : null, ...settings.storage?.kind === 'box' && { waiting: { count: 3, since: new Date(Date.now() - 7_200_000).toISOString() } } }),
    removePhone: async () => { phoneFolder = null; return changed(null); },
    checkEveryFile: async () => desk.syncNow(),
    syncNow: async () => {
      if (!settings.storage) return fail('notAllowed', 'Connect storage first.');
      lastSyncAt = new Date().toISOString();
      return changed(syncState());
    },
    approveRemovals: async (runId) => {
      if (!pendingRemovals || pendingRemovals.runId !== runId) return fail('notFound', 'Nothing is waiting for approval.');
      pendingRemovals = null;
      lastSyncAt = new Date().toISOString();
      return changed(syncState());
    },
    listConflicts: async () => copy(conflicts),
    resolveConflict: async (id, _choice, version, copyVersion) => {
      const index = conflicts.findIndex((c) => c.id === id);
      if (index < 0) return gone();
      if (conflicts[index]!.version !== version || conflicts[index]!.copyVersion !== copyVersion) return fail('changed', 'Conflict changed. Reload and try again.');
      conflicts.splice(index, 1);
      return changed(null);
    },

    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  for (const method of ['addTask', 'setTaskDone', 'setTaskDue', 'setTaskLinks', 'makeTask', 'removeTask', 'updatePaper', 'addToExplore', 'removeToExplore', 'setSimilar', 'setWorkLink', 'removeNote', 'updateWork', 'updateMeeting', 'updateThought'] as const) undoable(method);
  return desk;
}
