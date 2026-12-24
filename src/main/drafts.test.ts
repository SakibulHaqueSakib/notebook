import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeDesk } from './fakeDesk';
import type { BodyEdit, Result } from '../shared/types';
import type { DraftFinder, Saved } from '../ui/parts/drafts';

const prefix = 'notebook:draft:';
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

describe('manual save while a save is running', () => {
  const fileKey = 'file:draft1:main.tex';
  const fileScoped = (id: string) => prefix + `desk:${id}:${fileKey}`;
  const fileKept = (id: string, text: string) => JSON.stringify({
    title: 'main.tex', route: { screen: 'drafts', id: 'draft1' }, text,
    base: { text: 'Start', version: `desk:${id}:file:v1` },
  });

  async function setup(save: (edit: BodyEdit, base: Saved) => Promise<Result<Saved>>, load: () => Promise<Saved | null>) {
    const values = storage([[fileScoped('a'), fileKept('a', 'A')]]);
    const store = await import('../ui/parts/drafts');
    const { desk } = await switchedDesk('a');
    store.connectDrafts(Object.assign((key: string) => key === fileKey ? { save, load, manual: true } : null, { desk }));
    // connectDrafts does not auto-flush manual drafts; wait for desk settings to connect.
    await new Promise(resolve => setTimeout(resolve, 20));
    return { values, store };
  }

  it('runs a queued save once with the newest words and keeps the first save version chain', async () => {
    const calls: { text: string; version: string }[] = [];
    let releaseFirst!: (r: Result<Saved>) => void;
    const save = vi.fn((edit: BodyEdit): Promise<Result<Saved>> => {
      calls.push({ text: edit.text, version: edit.version });
      if (calls.length === 1) return new Promise(resolve => { releaseFirst = resolve; });
      return Promise.resolve({ ok: true, value: { text: edit.text, version: 'desk:a:file:v3' } });
    });
    const { values, store } = await setup(save, async () => null);
    const first = store.saveDraft(fileKey);
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    store.typeDraft(fileKey, 'AB');
    const second = store.saveDraft(fileKey);
    store.typeDraft(fileKey, 'ABC');
    const third = store.saveDraft(fileKey);

    releaseFirst({ ok: true, value: { text: 'A', version: 'desk:a:file:v2' } });
    await Promise.all([first, second, third]);

    expect(calls).toEqual([
      { text: 'A', version: 'desk:a:file:v1' },
      { text: 'ABC', version: 'desk:a:file:v2' },
    ]);
    expect(values.has(fileScoped('a'))).toBe(false);
  });

  it('does not save words typed after the first Ctrl+S without a second Ctrl+S', async () => {
    let releaseFirst!: (r: Result<Saved>) => void;
    const save = vi.fn((): Promise<Result<Saved>> => new Promise(resolve => { releaseFirst = resolve; }));
    const { values, store } = await setup(save, async () => null);
    const first = store.saveDraft(fileKey);
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    store.typeDraft(fileKey, 'AB');
    releaseFirst({ ok: true, value: { text: 'A', version: 'desk:a:file:v2' } });
    await first;
    expect(save).toHaveBeenCalledTimes(1);
    expect(values.get(fileScoped('a'))).toContain('"text":"AB"');
  });

  it('does not overwrite after a failed or refused first save', async () => {
    for (const outcome of [
      { result: { ok: false, problem: { code: 'storage', message: 'Disk full' } } as Result<Saved>, load: async () => null },
      { result: { ok: false, problem: { code: 'changed', message: 'Changed' } } as Result<Saved>, load: async () => ({ text: 'Other', version: 'desk:a:file:v9' }) },
      { result: { ok: false, problem: { code: 'changed', message: 'Changed' } } as Result<Saved>, load: async () => ({ text: 'A', version: 'desk:a:file:v9' }) },
    ]) {
      let releaseFirst!: (r: Result<Saved>) => void;
      const save = vi.fn((): Promise<Result<Saved>> => {
        if (save.mock.calls.length === 1) return new Promise(resolve => { releaseFirst = resolve; });
        return Promise.resolve({ ok: true, value: { text: 'AB', version: 'desk:a:file:v10' } });
      });
      const { values, store } = await setup(save, outcome.load);
      const first = store.saveDraft(fileKey);
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
      store.typeDraft(fileKey, 'AB');
      const second = store.saveDraft(fileKey);
      releaseFirst(outcome.result);
      await Promise.all([first, second]);
      expect(save).toHaveBeenCalledTimes(1);
      expect(values.get(fileScoped('a'))).toContain('"text":"AB"');
      vi.resetModules();
      vi.unstubAllGlobals();
    }
  });

  it('keeps saving automatic notes without a second save request', async () => {
    const calls: { text: string; version: string }[] = [];
    let releaseFirst!: (r: Result<Saved>) => void;
    const values = storage([[scoped('a'), kept('a', 'A')]]);
    const store = await import('../ui/parts/drafts');
    const { desk } = await switchedDesk('a');
    const save = vi.fn((edit: BodyEdit): Promise<Result<Saved>> => {
      calls.push({ text: edit.text, version: edit.version });
      if (calls.length === 1) return new Promise(resolve => { releaseFirst = resolve; });
      return Promise.resolve({ ok: true, value: { text: edit.text, version: edit.version } });
    });
    store.connectDrafts(Object.assign((key: string) => key === rawKey ? { save, load: async () => null } : null, { desk }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    store.typeDraft(rawKey, 'AB');
    releaseFirst({ ok: true, value: { text: 'A', version: `desk:a:hash:Meetings%2FExample.md` } });
    await vi.waitFor(() => expect(values.has(scoped('a'))).toBe(false));
    expect(calls.map(c => c.text)).toEqual(['A', 'AB']);
  });

  it('saves words typed into a note while its first save turned out to be there already', async () => {
    let loaded!: (saved: Saved) => void;
    const values = storage([[scoped('a'), kept('a', 'A')]]);
    const store = await import('../ui/parts/drafts');
    const { desk } = await switchedDesk('a');
    const version = 'desk:a:hash:Meetings%2FExample.md';
    const texts: string[] = [];
    const save = async (edit: BodyEdit): Promise<Result<Saved>> => {
      texts.push(edit.text);
      return texts.length === 1 ? { ok: false, problem: { code: 'changed', message: 'Changed' } } : { ok: true, value: { text: edit.text, version } };
    };
    const load = vi.fn(() => new Promise<Saved>(resolve => { loaded = resolve; }));
    store.connectDrafts(Object.assign((key: string) => key === rawKey ? { save, load } : null, { desk }));
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    store.typeDraft(rawKey, 'AB');
    // As the pause after typing does, while the first save still runs.
    const paused = store.flushDraft(rawKey);
    loaded({ text: 'A', version });
    await paused;
    expect(texts).toEqual(['A', 'AB']);
    expect(values.has(scoped('a'))).toBe(false);
  });
});
