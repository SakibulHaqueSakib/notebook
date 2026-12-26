import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tools } from '../../src/agent/tools';
import { createDesk } from '../../src/node/desk';
import type { Meeting, Result } from '../../src/shared/types';

const day = '2027-01-01', next = '2027-01-08', third = '2027-01-15';
const weekly = { title: 'Planning', date: day, time: '14:30', end: '15:00', place: 'Lab', with: ['A'], repeat: 'FREQ=WEEKLY' };
let temp: string, root: string, desk: ReturnType<typeof createDesk>;
function must<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(r.problem.message);
  return r.value;
}

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'dates-'));
  root = join(temp, 'desk');
  vi.stubEnv('NOTEBOOK_STATE', join(temp, 'state'));
  vi.stubEnv('HOME', temp);
  vi.stubEnv('USERPROFILE', temp);
  desk = createDesk({ who: 'user' });
  must(await desk.createDesk(root));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(temp, { recursive: true, force: true });
});

it('reads unquoted times and days and keeps older and unknown properties byte for byte', async () => {
  const path = join(root, 'Meetings', 'Old.md');
  const old = '---\r\nid: old\r\ndate: 2027-01-01 # first\r\n---\r\nWords';
  await writeFile(path, old);
  must(await desk.updateMeeting('old', { title: 'Later' }));
  const moved = join(root, 'Meetings', 'Later.md');
  expect(await readFile(moved, 'utf8')).toBe(old);
  const fields = 'time: 14:30\nend: 15:00\nskip: [2027-01-08]\nrepeat: FREQ=WEEKLY\nplace: Lab\nmadeFrom: abc\n';
  await writeFile(moved, old.replace('---\r\nWords', fields + '---\r\nWords'));
  expect(await desk.listMeetings()).toMatchObject([{ ...weekly, title: 'Later', with: [], skip: [next], madeFrom: 'abc' }]);
  const bad = old.replace('---\r\nWords', 'time: 24:60\nend: 09:00\nplace: 2\nrepeat: FREQ=SECONDLY\nskip: [bad]\nseries: false\noccurrence: 2027-02-30\nevent: 1\nmadeFrom: []\n---\r\nWords');
  await writeFile(moved, bad);
  const [loaded] = await desk.listMeetings();
  expect(loaded).toEqual({ id: 'old', title: 'Later', with: [], body: 'Words', version: loaded?.version, date: day });
  must(await desk.updateMeeting('old', { date: next }));
  expect(await readFile(moved, 'utf8')).toBe(bad.replace(day, next));
});

it('checks changes against the saved start time, clears fields and undoes clicks', async () => {
  expect((await desk.addMeeting({ title: 'No', end: '11:00' })).ok).toBe(false);
  expect((await desk.addMeeting({ ...weekly, repeat: 'FREQ=HOURLY' })).ok).toBe(false);
  const { id } = must(await desk.addMeeting({ ...weekly, madeFrom: 'a' }));
  expect((await desk.updateMeeting(id, { repeat: 'FREQ=DAILY;UNTIL=20270230' })).ok).toBe(false);
  expect((await desk.updateMeeting(id, { time: null })).ok).toBe(false);
  for (const patch of [{ date: next }, { time: '15:00' }, { repeat: null }]) {
    must(await desk.updateMeeting(id, patch));
    must(await desk.undo(null));
    expect(await desk.listMeetings()).toMatchObject([weekly]);
  }
  must(await desk.updateMeeting(id, { time: null, end: null, repeat: null, place: '', madeFrom: null }));
  expect(await readFile(join(root, 'Meetings', 'Planning.md'), 'utf8')).not.toMatch(/^(time|end|repeat|place|madeFrom):/m);
});

it('writes once under the lock, keeps the original slot and preserves written notes through removal and undo', async () => {
  const m = must(await desk.addMeeting({ ...weekly, body: 'Private' }));
  expect(must(await desk.writeOccurrence(m.id, day)).id).toBe(m.id);
  expect((await desk.writeOccurrence(m.id, '2027-01-02')).ok).toBe(false);
  const [a, b] = await Promise.all([desk.writeOccurrence(m.id, next), desk.writeOccurrence(m.id, next)]);
  const note = must(a);
  expect(must(b).id).toBe(note.id);
  expect(note.repeat).toBeUndefined();
  expect(note).toMatchObject({ title: weekly.title, with: weekly.with, place: weekly.place, time: weekly.time, end: weekly.end, date: next, series: m.id, occurrence: next });
  expect(note.body).toContain('## Notes');
  expect(note.body).not.toContain('Private');
  expect((await desk.updateMeeting(note.id, { repeat: weekly.repeat })).ok).toBe(false);
  must(await desk.updateMeeting(note.id, { date: '2027-02-01' }));
  expect((await desk.listCalendar(day, third)).map(e => [e.date, e.noteId, e.series])).toEqual([[day, m.id, undefined], [third, undefined, m.id]]);
  expect(await desk.listCalendar('2027-02-01', '2027-02-01')).toMatchObject([{ noteId: note.id, repeats: true }]);
  expect(must(await desk.calendarFile(m.id))).toContain('RECURRENCE-ID:20270108T143000');
  must(await desk.removeNote(m.id, m.version));
  expect((await desk.listMeetings()).map(n => n.id)).toEqual([note.id]);
  must(await desk.undo(null));
  expect(await desk.listMeetings()).toHaveLength(2);
});

it('skips and restores dates, and keeps exceptions and the end when the series moves', async () => {
  const m = must(await desk.addMeeting({ ...weekly, repeat: 'FREQ=WEEKLY;UNTIL=20270131' }));
  expect((await desk.skipOccurrence(m.id, day, true)).ok).toBe(false);
  for (const date of [third, next, next]) must(await desk.skipOccurrence(m.id, date, true));
  expect(await desk.listMeetings()).toMatchObject([{ skip: [next, third] }]);
  expect((await desk.listCalendar(day, third)).map(e => e.date)).toEqual([day]);
  must(await desk.undo(null));
  expect(await desk.listMeetings()).toMatchObject([{ skip: [third] }]);
  must(await desk.skipOccurrence(m.id, third, false));
  expect(await readFile(join(root, 'Meetings', 'Planning.md'), 'utf8')).not.toContain('skip:');
  must(await desk.skipOccurrence(m.id, next, true));
  expect(must(await desk.updateMeeting(m.id, { date: '2027-01-02' }))).toMatchObject({ repeat: m.repeat, skip: [next] });
});

it('keeps plain entries in notes, search, history and calendar only, and shows tasks and drafts by due date', async () => {
  const m = must(await desk.addMeeting({ ...weekly, event: true, madeFrom: 'idea' }));
  expect(m.body).toBe('');
  expect((await desk.readNote(m.id))?.path).toBe('Meetings/Planning.md');
  expect(await desk.search('Planning')).toHaveLength(1);
  expect((await desk.getWorkGraph()).dots).toHaveLength(0);
  const n = must(await desk.writeOccurrence(m.id, next));
  expect(n).toMatchObject({ title: m.title, event: true, body: '' });
  expect(await desk.listMeetings()).toEqual([]);
  must(await desk.updateMeeting(n.id, { place: 'Hall' }));
  expect(await desk.listHistory(n.id)).not.toHaveLength(0);
  const t = must(await desk.addTask({ text: 'Read', due: day }));
  must(await desk.setTaskDone(t.ref, true));
  const done = (await desk.listTasks({ includeDone: true }))[0]!;
  must(await desk.addTask({ text: 'Book', due: day, noteId: n.id }));
  for (const status of ['writing', 'submitted', 'done'] as const) {
    const draft = must(await desk.addDraft({ title: status }));
    must(await desk.updateDraft(draft.id, { status, due: day }));
  }
  const entries = await desk.listCalendar(day, day);
  expect(entries).toMatchObject([
    { kind: 'task', title: 'Book', done: false, noteId: n.id },
    { kind: 'task', title: 'Read', done: true, task: done.ref },
    { kind: 'draft', title: 'writing' },
    { kind: 'event', title: 'Planning', madeFrom: 'idea' },
  ]);
  expect(entries[1]).not.toHaveProperty('noteId');
  expect(new Set(entries.map(e => e.key)).size).toBe(entries.length);
});

it('ignores conflicts and broken calendar files and sees changed bytes', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const folder = join(root, 'Calendar');
  await mkdir(folder, { recursive: true });
  const data = JSON.stringify({ version: 1, id, name: 'Lab', device: 'A', color: 2, from: 'other', first: day, last: third,
    events: [{ title: 'Trip', start: day, end: third }, null] });
  await writeFile(join(folder, id + ' (conflict A).json'), data);
  await writeFile(join(folder, id + '.json'), '{');
  expect(await desk.listCalendar(next, next)).toEqual([]);
  await writeFile(join(folder, id + '.json'), data);
  expect(await desk.listCalendar(next, next)).toMatchObject([{ calendar: id, date: day, endDate: third }]);
  await writeFile(join(folder, id + '.json'), data.replace('Trip', 'Tour'));
  expect(await desk.listCalendar(next, next)).toMatchObject([{ title: 'Tour' }]);
  must(await desk.addMeeting({ title: 'Tour', date: day }));
  expect(await desk.listCalendar(day, day)).toMatchObject([{ kind: 'meeting' }]);
});

it('lets agents set meeting fields, withholds private calendars and gates changes to the series', async () => {
  const agent = createDesk({ who: 'agent' });
  must(await desk.updateSettings({ agentAccess: 'write' }));
  expect((await tools.add_meeting.call({ ...weekly, event: true })).ok).toBe(false);
  const m = must(await tools.add_meeting.call(weekly)) as Meeting;
  expect(must(await tools.list_notes.call({ kind: 'meeting' }))).toMatchObject({ items: [weekly] });
  must(await agent.writeOccurrence(m.id, next));
  expect((await agent.skipOccurrence(m.id, third, true)).ok).toBe(false);
  expect((await tools.update_meeting.call({ id: m.id, place: 'Hall' })).ok).toBe(false);
  must(await desk.updateSettings({ agentAccess: 'full' }));
  must(await agent.skipOccurrence(m.id, third, true));
  expect(must(await tools.update_meeting.call({ id: m.id, place: 'Hall', time: '13:30' }))).toMatchObject({ place: 'Hall', time: '13:30' });
  for (const r of [await agent.listCalendar(day, day), await agent.listCalendars(), await agent.calendarFile(m.id),
    await agent.addCalendar({ url: 'https://invalid.example/' }), await agent.updateCalendar('id', {}), await agent.removeCalendar('id'),
    await agent.refreshCalendars()]) expect(r).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
});

it('leaves undefined fields out of a change, including the check for stale edits', async () => {
  const m = must(await desk.addMeeting({ ...weekly, madeFrom: 'source' }));
  const file = join(root, 'Meetings', 'Planning.md');
  const before = await readFile(file, 'utf8');
  must(await desk.updateMeeting(m.id, { date: undefined, with: undefined, time: undefined, end: undefined, repeat: undefined, place: undefined }));
  expect(await readFile(file, 'utf8')).toBe(before);
  const work = must(await desk.addWork({ title: 'Plan', about: 'Start' }));
  must(await desk.updateWork(work.id, { about: 'Changed' }));
  expect(must(await desk.updateWork(work.id, { version: work.version, status: 'done', about: undefined }))).toMatchObject({ about: 'Changed' });
  must(await desk.updateSettings({ agentAccess: 'full' }));
  expect((await tools.update_meeting.call({ id: m.id, place: undefined })).ok).toBe(false);
  expect(must(await tools.update_meeting.call({ id: m.id, madeFrom: undefined, time: '13:00' }))).toMatchObject({ madeFrom: 'source' });
});

it('uses stable ids for twin series, their notes, plain entries and exports', async () => {
  const m = must(await desk.addMeeting(weekly));
  const note = must(await desk.writeOccurrence(m.id, next));
  const source = join(root, 'Meetings', 'Planning.md');
  await writeFile(join(root, 'Meetings', 'A copy.md'), (await readFile(source, 'utf8')).replace(day, '2026-12-25'));
  const twin = (await desk.listMeetings()).find(n => n.repeat)!.id;
  expect(twin).toContain('?file=');
  const entries = await desk.listCalendar('2026-12-25', third);
  expect(entries.map(e => [e.date, e.noteId, e.series])).toEqual([
    [day, twin, undefined], [next, note.id, undefined], [third, undefined, m.id],
  ]);
  expect(must(await desk.writeOccurrence(twin, next)).id).toBe(note.id);
  const written = must(await desk.writeOccurrence(twin, third));
  expect(written.series).toBe(m.id);
  const raw = must(await desk.calendarFile(twin));
  expect(raw).not.toContain('?file=');
  expect(raw.match(/RECURRENCE-ID:/g)).toHaveLength(2);
  const entry = must(await desk.addMeeting({ title: 'Visit', madeFrom: twin, event: true }));
  expect(entry.madeFrom).toBe(m.id);
  expect(await readFile(join(root, 'Meetings', 'Visit.md'), 'utf8')).not.toContain('?file=');
  must(await desk.updateMeeting(entry.id, { madeFrom: null }));
  expect(must(await desk.updateMeeting(entry.id, { madeFrom: twin })).madeFrom).toBe(m.id);
  for (const id of [written.id, entry.id]) {
    const path = (await desk.readNote(id))!.path;
    expect(await readFile(join(root, path), 'utf8')).not.toContain('?file=');
  }
});

it('shows both written notes but exports one override for a single slot', async () => {
  const m = must(await desk.addMeeting(weekly));
  const note = must(await desk.writeOccurrence(m.id, next));
  const raw = await readFile(join(root, (await desk.readNote(note.id))!.path), 'utf8');
  await writeFile(join(root, 'Meetings', 'Other.md'), raw.replace(note.id, 'other'));
  expect(await desk.listCalendar(next, next)).toHaveLength(2);
  expect(must(await desk.calendarFile(m.id)).match(/RECURRENCE-ID:/g)).toHaveLength(1);
});

it('refuses to export impossible days instead of rolling them into the next month', async () => {
  await writeFile(join(root, 'Meetings', 'Bad.md'), '---\nid: bad\ndate: 2027-02-30\n---\n');
  expect(await desk.calendarFile('bad')).toMatchObject({ ok: false, problem: { message: 'This meeting has no valid date.' } });
});

it('keeps good skipped days and restores a day even after the first date moves onto it', async () => {
  const m = must(await desk.addMeeting(weekly));
  const path = join(root, 'Meetings', 'Planning.md');
  const text = await readFile(path, 'utf8');
  await writeFile(path, text.replace('---\n## Notes', 'skip: [2027-01-08, 2027-02-30]\n---\n## Notes'));
  expect(must(await desk.skipOccurrence(m.id, third, true)).skip).toEqual([next, third]);
  must(await desk.updateMeeting(m.id, { date: next }));
  expect(must(await desk.skipOccurrence(m.id, next, false)).skip).toEqual([third]);
});

it('checks the end against the first day when either one changes', async () => {
  const repeat = 'FREQ=WEEKLY;UNTIL=20270108';
  const bad = { ok: false, problem: { message: 'The end is before the first date.' } };
  expect(await desk.addMeeting({ ...weekly, date: third, repeat })).toMatchObject(bad);
  const m = must(await desk.addMeeting({ ...weekly, date: next, repeat }));
  expect(await desk.updateMeeting(m.id, { date: third })).toMatchObject(bad);
  expect(await desk.updateMeeting(m.id, { repeat: 'FREQ=WEEKLY;UNTIL=20270101' })).toMatchObject(bad);
  must(await desk.updateMeeting(m.id, { date: third, repeat: null }));
});

it('omits event false and accepts a rule or null through the tool', async () => {
  const m = must(await desk.addMeeting({ ...weekly, event: false }));
  expect(await readFile(join(root, 'Meetings', 'Planning.md'), 'utf8')).not.toContain('event:');
  must(await desk.updateSettings({ agentAccess: 'full' }));
  expect((await tools.update_meeting.call({ id: m.id, repeat: '' })).ok).toBe(false);
  expect((await tools.add_meeting.call({ ...weekly, repeat: '' })).ok).toBe(false);
  expect(must(await tools.update_meeting.call({ id: m.id, repeat: null }))).not.toHaveProperty('repeat');
});

it('getMeeting reads meetings and plain entries with all fields and version, and is not an agent call', async () => {
  const m = must(await desk.addMeeting({ ...weekly, place: 'Hall' }));
  const entry = must(await desk.addMeeting({ title: 'Plain item', date: day, time: '09:00', repeat: 'FREQ=WEEKLY;COUNT=3', event: true }));
  expect(await desk.getMeeting(m.id)).toMatchObject({ id: m.id, date: day, place: 'Hall', version: m.version });
  expect(await desk.getMeeting(entry.id)).toMatchObject({ id: entry.id, date: day, time: '09:00', repeat: 'FREQ=WEEKLY;COUNT=3', event: true, version: entry.version });
  expect(await desk.getMeeting('missing-id')).toBeNull();
  must(await desk.updateSettings({ agentAccess: 'full' }));
  const agent = createDesk({ who: 'agent' });
  expect(await agent.getMeeting(m.id)).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
});
