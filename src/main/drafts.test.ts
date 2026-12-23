import { afterEach, expect, it, vi } from 'vitest';
import { createFakeDesk } from './fakeDesk';
import type { BodyEdit, Result } from '../shared/types';
import type { DraftFinder, Saved } from '../ui/parts/drafts';

const prefix = 'thesis-desk:draft:';
const rawKey = 'meeting:shared:title';
const scoped = (id: string) => prefix + `desk:${id}:${rawKey}`;

function storage(entries: [string, string][]) {
  const values = new Map(entries);
  vi.stubGlobal('localStorage', {
    get length() { return values.size; },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  return values;
}
const kept = (id: string, text: string) => JSON.stringify({
  title: 'Example', route: { screen: 'meetings', id: 'shared' }, text,
  base: { text: 'Earlier', version: `desk:${id}:hash:Meetings%2FExample.md` },
});

async function switchedDesk(initial: string) {
  const seed = await createFakeDesk().getSettings();
  let id = initial;
  let change = () => {};
  return {
    desk: {
      getSettings: async () => ({ ...seed, deskId: id }),
      subscribe: (listener: () => void) => { change = listener; return () => { change = () => {}; }; },
    },
    open: (next: string) => { id = next; change(); },
  };
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it('restores drafts only for the open desk and retains unscoped words', async () => {
  const legacy = prefix + rawKey;
  const values = storage([[scoped('a'), kept('a', 'A words')], [scoped('b'), kept('b', 'B words')], [legacy, kept('a', 'Unscoped words')]]);
  const { connectDrafts } = await import('../ui/parts/drafts');
  const { desk, open } = await switchedDesk('b');
  const save = vi.fn(async (edit: BodyEdit): Promise<Result<Saved>> => ({ ok: true, value: { text: edit.text, version: edit.version } }));
  const find: DraftFinder = Object.assign((key: string) => key === rawKey ? { save, load: async () => null } : null, { desk });
  connectDrafts(find);
  await vi.waitFor(() => expect(values.has(scoped('b'))).toBe(false));
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0]?.[0]).toMatchObject({ text: 'B words', deskId: 'b' });
  expect(values.has(scoped('a'))).toBe(true);
  expect(values.has(legacy)).toBe(true);
  open('a');
  await vi.waitFor(() => expect(values.has(scoped('a'))).toBe(false));
  expect(save.mock.calls[1]?.[0]).toMatchObject({ text: 'A words', deskId: 'a' });
  expect(values.has(legacy)).toBe(true);
});

it('does not reload or retry a pending save against another desk', async () => {
  const values = storage([[scoped('a'), kept('a', 'A words')], [scoped('b'), kept('b', 'B words')]]);
  const { connectDrafts } = await import('../ui/parts/drafts');
  const { desk, open } = await switchedDesk('a');
  let finish!: (r: Result<Saved>) => void;
  const load = vi.fn(async () => ({ text: 'Earlier', version: 'desk:b:hash:Meeting.md' }));
  const save = vi.fn((edit: BodyEdit): Promise<Result<Saved>> => edit.deskId === 'a'
    ? new Promise(resolve => { finish = resolve; })
    : Promise.resolve({ ok: true, value: { text: edit.text, version: edit.version } }));
  connectDrafts(Object.assign(() => ({ save, load }), { desk }));
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  open('b');
  await vi.waitFor(() => expect(values.has(scoped('b'))).toBe(false));
  finish({ ok: false, problem: { code: 'changed', message: 'Changed' } });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(load).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledTimes(2);
  expect(values.has(scoped('a'))).toBe(true);
});

it('loads a field version and submits its earlier value with the edit', async () => {
  storage([]);
  const { noteDraft } = await import('../ui/parts/noteDrafts');
  const desk = createFakeDesk();
  const meeting = (await desk.listMeetings())[0]!;
  const spec = noteDraft(desk, 'meeting', meeting.id, meeting.title, 'with');
  const saved = (await spec.load())!;
  expect(saved.version).toBe(meeting.version);
  await desk.updateMeeting(meeting.id, { with: ['Elsewhere'] });
  expect(await spec.save({ text: 'Draft', version: saved.version, deskId: 'demo' }, saved)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  expect((await desk.listMeetings()).find(m => m.id === meeting.id)?.with).toEqual(['Elsewhere']);
});


it('reports a newly failed pending save before the caller can remove a note', async () => {
  const values = storage([[scoped('a'), kept('a', 'Retain these words')]]);
  const { connectDrafts, flushAll } = await import('../ui/parts/drafts');
  const { desk } = await switchedDesk('a');
  let finish!: (r: Result<Saved>) => void;
  const save = vi.fn(() => new Promise<Result<Saved>>(resolve => { finish = resolve; }));
  connectDrafts(Object.assign(() => ({ save, load: async () => null }), { desk }));
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  const pending = expect(flushAll()).rejects.toThrow('Some words are not saved yet.');
  finish({ ok: false, problem: { code: 'storage', message: 'Could not save.' } });
  await pending;
  expect(values.get(scoped('a'))).toContain('Retain these words');
});
