import { expect, test } from 'vitest';
import { createFakeDesk } from './fakeDesk';

test('holds the data the screens are designed against', async () => {
  const desk = createFakeDesk();
  const tasks = await desk.listTasks({ includeDone: true });
  expect(tasks).toHaveLength(32);
  expect(new Set(tasks.map((t) => t.source.kind))).toEqual(new Set(['loose', 'thought', 'meeting', 'work', 'paper', 'ai', 'draft']));
  expect((await desk.listPapers({})).filter((p) => p.hasNotes)).toHaveLength(12);
  expect(await desk.listZoteroCollections()).toHaveLength(15);
  expect(await desk.listWork()).toHaveLength(8);
  expect(await desk.listConflicts()).toHaveLength(1);
  const { doNow, comingUp } = await desk.overview();
  expect(doNow.length).toBeGreaterThan(0);
  expect([...new Set(comingUp.map((w) => w.status))]).toEqual(['next', 'later']);
  expect((await desk.listWork()).some((w) => w.doneTasks > 0 && w.openTasks > 0)).toBe(true);
  expect((await desk.getSettings()).agentAccess).toBe('off');
});

test('a line must still be where it was', async () => {
  const desk = createFakeDesk();
  const changed = { ok: false, problem: { code: 'changed' } };
  const note = (await desk.readNote('thought-0'))!;
  const ref = { noteId: note.id, line: 1, text: note.body.split('\n')[0]! };
  expect(await desk.makeTask({ ...ref, line: 2 })).toMatchObject(changed);
  const made = await desk.makeTask(ref);
  expect(made.ok && made.value.ref).toMatchObject({ line: 1, text: `- [ ] ${ref.text}` });
  expect((await desk.readNote(note.id))!.body.startsWith('- [ ] ')).toBe(true);
  expect(await desk.makeTask(ref)).toMatchObject(changed);

  const [reference] = (await desk.overview()).toExplore;
  expect(await desk.removeToExplore({ ...reference!.ref, text: '- other' })).toMatchObject(changed);
});

test('a to-do on a paper without a file makes the file', async () => {
  const desk = createFakeDesk();
  const paper = { zotero: { groupId: null, key: 'ITEM2001' } };
  const added = await desk.addTask({ text: 'Read it', paper });
  expect(added.ok && added.value.source.kind).toBe('paper');
  expect((await desk.getPaper(paper))?.tasks).toHaveLength(1);
});

test('changes stick, and a stale edit is refused', async () => {
  const desk = createFakeDesk();
  const [task] = await desk.listTasks({});
  const done = await desk.setTaskDone(task!.ref, true);
  expect(done.ok && done.value.done).toBe(true);
  expect(await desk.setTaskDone(task!.ref, true)).toMatchObject({ ok: false, problem: { code: 'changed' } });

  const stale = await desk.updateThought('thought-0', { body: { text: 'new', version: 'old' } });
  expect(stale).toMatchObject({ ok: false, problem: { code: 'changed' } });

  // A status on a paper that has no file yet makes one.
  const ref = { zotero: { groupId: null, key: 'ITEM2000' } };
  expect((await desk.getPaper(ref))?.paper.id).toBeNull();
  const set = await desk.updatePaper(ref, { status: 'planned' });
  expect(set.ok && set.value.id).toBeTruthy();
});

test('a synced desk can be previewed and opened from nothing', async () => {
  const desk = createFakeDesk({ empty: true });
  const target = { kind: 'folder', path: '/demo/Cloud/Notebook' } as const;
  expect(await desk.previewStorage(target)).toMatchObject({ ok: true, value: { upload: 0, remoteIsNew: false } });
  expect((await desk.getSettings()).storage).toBeNull();
  expect(await desk.openSyncedDesk(target, '/demo/New')).toMatchObject({ ok: true, value: { folder: '/demo/New', storage: target } });
});

test('an empty desk is empty', async () => {
  const desk = createFakeDesk({ empty: true });
  expect((await desk.getSettings()).folder).toBeNull();
  expect(await desk.listTasks({ includeDone: true })).toEqual([]);
  expect(await desk.listZoteroCollections()).toEqual([]);
  expect(await desk.addTask({ text: 'x' })).toMatchObject({ ok: false, problem: { code: 'noDesk' } });
});

test('work task counts include tasks linked from elsewhere', async () => {
  const desk = createFakeDesk();
  const [work] = await desk.listWork();
  const loose = (await desk.listTasks({})).find((t) => t.source.kind === 'loose')!;
  const before = work!.openTasks;
  expect((await desk.setWorkLink(work!.id, { task: loose.ref }, true)).ok).toBe(true);
  expect((await desk.listWork()).find((w) => w.id === work!.id)!.openTasks).toBe(before + 1);
});

test('calendar: repeating meetings, occurrences, plain entries, tasks, drafts, and linked calendars', async () => {
  const desk = createFakeDesk();
  const cals = await desk.listCalendars();
  expect(cals).toHaveLength(2);

  // Plain calendar entries stay out of listMeetings, but getMeeting reads both meetings and entries.
  const meetings = await desk.listMeetings();
  expect(meetings.every((m) => !m.event)).toBe(true);
  const series = meetings.find((m) => m.repeat)!;
  expect(series.repeat).toBe('FREQ=WEEKLY');
  expect(await desk.getMeeting(series.id)).toMatchObject({ id: series.id, repeat: 'FREQ=WEEKLY', version: series.version });
  expect(await desk.getMeeting('event-0')).toMatchObject({ id: 'event-0', event: true, title: 'Lab check-in' });
  expect(await desk.getMeeting('no-such-id')).toBeNull();

  // listCalendar returns repeating occurrences, linked events, whole-day, multi-day, tasks, and drafts.
  const d = (offset: number) => {
    const dt = new Date();
    dt.setDate(dt.getDate() + offset);
    const two = (n: number) => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${two(dt.getMonth() + 1)}-${two(dt.getDate())}`;
  };
  const entries = await desk.listCalendar(d(-10), d(20));
  expect(new Set(entries.map((e) => e.kind))).toEqual(new Set(['meeting', 'event', 'task', 'draft', 'linked']));
  expect(entries.some((e) => e.kind === 'linked' && !e.time && !e.endDate)).toBe(true);
  expect(entries.some((e) => e.kind === 'linked' && !!e.endDate)).toBe(true);

  // Writing an occurrence creates one note and replaces the synthetic entry; repeating writeOccurrence returns the same note.
  const occDate = d(7);
  const written = await desk.writeOccurrence(series.id, occDate);
  expect(written.ok && written.value.series === series.id && written.value.occurrence === occDate).toBe(true);
  const again = await desk.writeOccurrence(series.id, occDate);
  expect(again.ok && written.ok && again.value.id === written.value.id).toBe(true);

  // Skipping removes an occurrence from listCalendar.
  const skipDate = d(14);
  expect((await desk.listCalendar(skipDate, skipDate)).some((e) => e.series === series.id)).toBe(true);
  expect((await desk.skipOccurrence(series.id, skipDate, true)).ok).toBe(true);
  expect((await desk.listCalendar(skipDate, skipDate)).some((e) => e.series === series.id)).toBe(false);

  // calendarFile builds an .ics file.
  const ics = await desk.calendarFile(series.id);
  expect(ics.ok && ics.value.includes('BEGIN:VCALENDAR') && ics.value.includes('RRULE:FREQ=WEEKLY')).toBe(true);

  // Linked calendars can be added, updated, refreshed, and removed.
  expect((await desk.addCalendar({ url: 'http://insecure.example/cal.ics' })).ok).toBe(false);
  const added = await desk.addCalendar({ url: 'https://calendar.google.com/calendar/ical/demo/basic.ics', name: 'Personal' });
  expect(added.ok && added.value.from === 'google').toBe(true);
  if (added.ok) {
    expect((await desk.updateCalendar(added.value.id, { name: 'Renamed', color: 4 })).ok).toBe(true);
    expect((await desk.refreshCalendars()).ok).toBe(true);
    expect((await desk.removeCalendar(added.value.id)).ok).toBe(true);
  }
  expect(await desk.listCalendars()).toHaveLength(2);
});
