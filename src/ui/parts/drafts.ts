/**
 * Words that are being typed. They live outside React, so leaving a screen loses nothing, and in
 * localStorage until the desk has them, so closing or crashing loses nothing either.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { deskIdForVersion } from '../../shared/app';
import type { BodyEdit, Desk, Problem, Result } from '../../shared/types';
import type { Route } from './context';
import { notify } from './data';

export interface Saved {
  text: string;
  version: string;
}
export type SaveDraft = (edit: BodyEdit, base: Saved) => Promise<Result<Saved>>;
/** The text as the desk has it now; null if it is gone. */
export type LoadDraft = () => Promise<Saved | null>;

export interface DraftSpec {
  /** Names one piece of text, e.g. `meeting:<id>`. */
  draftId: string;
  /** For "these words are not saved yet". */
  title: string;
  route: Route;
  save: SaveDraft;
  load: LoadDraft;
  property?: boolean;
  /** Saved when the user says so (`saveDraft`), never by itself: a file that other programs use. */
  manual?: boolean;
}

export interface Draft {
  key: string;
  title: string;
  route: Route;
  /** What the user sees. */
  text: string;
  /** What the desk had when this text started from it. */
  base: Saved;
  /** Set while the text changed in two places: the other version. */
  theirs: Saved | null;
  problem: Problem | null;
  saving: boolean;
}

const PREFIX = 'notebook:draft:';
const PAUSE = 600;

let drafts: ReadonlyMap<string, Draft> = new Map();
type Calls = Pick<DraftSpec, 'save' | 'load' | 'property' | 'manual'>;
export type DraftFinder = ((key: string) => Calls | null) & { desk: Pick<Desk, 'getSettings' | 'subscribe'> };
const io = new Map<string, Calls>();
let activeDesk: string | null = null;
let stopWatching: (() => void) | undefined;
const aliases = new Map<string, string>();
const scopeOf = (key: string) => deskIdForVersion(key);
const scoped = (id: string | null, key: string) => id ? `desk:${id}:${key}` : `unbound:${key}`;
export const currentDraftKey = (key: string) => activeDesk ? scoped(activeDesk, key) : key;
const rawKey = (key: string) => scopeOf(key) ? key.slice(`desk:${scopeOf(key)}:`.length) : key;
const keyFor = (key: string) => scopeOf(key) || key.startsWith('unbound:') ? key : aliases.get(key) ?? scoped(activeDesk, key);
const active = (key: string) => !!activeDesk && scopeOf(key) === activeDesk;
const belongs = (key: string, saved: Saved) => !deskIdForVersion(saved.version) || deskIdForVersion(saved.version) === scopeOf(key);
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Map<string, Promise<void>>();
const wanted = new Set<string>();
const listeners = new Set<() => void>();

const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function set(draft: Draft): void {
  drafts = new Map(drafts).set(draft.key, draft);
  // Writing a long text down at every key would make typing slow.
  // On Save remove the earlier copy at once, even for a long file.
  if (draft.text === draft.base.text || draft.text.length < 100_000) keep(draft.key);
  else if (!waiting.has(draft.key)) waiting.set(draft.key, setTimeout(() => keep(draft.key), 1000));
  listeners.forEach((l) => l());
}

const waiting = new Map<string, ReturnType<typeof setTimeout>>();
/** Into localStorage, as long as the desk does not have it. */
function keep(key: string): void {
  clearTimeout(waiting.get(key));
  waiting.delete(key);
  const draft = drafts.get(key);
  if (!draft || (draft.text === draft.base.text && !draft.theirs)) return localStorage.removeItem(PREFIX + key);
  const { title, route, text, base } = draft;
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ title, route, text, base }));
  } catch {
    // It has room for about 5 million letters.
    notify('There is no room to keep these words while they are not saved. Save them before you close the app.');
  }
}

function patch(key: string, changes: Partial<Draft>): void {
  const draft = drafts.get(key);
  if (draft) set({ ...draft, ...changes });
}

// What an earlier run could not save.
for (let i = 0; i < localStorage.length; i++) {
  const name = localStorage.key(i);
  if (!name?.startsWith(PREFIX)) continue;
  const key = name.slice(PREFIX.length);
  try {
    const kept = JSON.parse(localStorage.getItem(name)!) as Pick<Draft, 'title' | 'route' | 'text' | 'base'>;
    if (typeof kept.text !== 'string' || typeof kept.base?.text !== 'string') continue;
    drafts = new Map(drafts).set(key, { ...kept, key, theirs: null, problem: null, saving: false });
  } catch {
    // Not ours to understand; leave it where it is.
  }
}

export function typeDraft(key: string, text: string): void {
  key = keyFor(key);
  patch(key, { text, problem: null });
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => void flushDraft(key), PAUSE),
  );
}

/** Save now. Resolves when there is nothing more that can be saved. */
export function flushDraft(key: string, asked = false): Promise<void> {
  key = keyFor(key);
  if (!active(key)) return Promise.resolve();
  clearTimeout(timers.get(key));
  const busy = running.get(key);
  if (busy) {
    if (asked) wanted.add(key);
    return busy;
  }
  const draft = drafts.get(key);
  const calls = io.get(key);
  if (calls?.manual && !asked) return Promise.resolve();
  if (!draft || !calls || draft.theirs || draft.problem || draft.text === draft.base.text) return Promise.resolve();
  const job = run(key, calls).finally(() => {
    running.delete(key);
    wanted.delete(key);
  });
  running.set(key, job);
  return job;
}

/** The user pressed Save. */
export function saveDraft(key: string): Promise<void> {
  key = keyFor(key);
  if (!running.has(key)) patch(key, { problem: null });
  return flushDraft(key, true);
}

const canWrite = (key: string) => {
  const draft = drafts.get(key);
  const calls = io.get(key);
  return !!draft && !!calls && active(key) && !draft.theirs && !draft.problem && draft.text !== draft.base.text;
};

async function run(key: string, calls: Calls): Promise<void> {
  for (;;) {
    const step = await write(key, calls);
    // A note saves by itself whatever was typed meanwhile; a file only when asked again, and never after a refusal.
    const go = io.get(key)?.manual ? step === 'ok' && wanted.delete(key) : true;
    if (step === 'more' || (go && canWrite(key))) {
      calls = io.get(key)!;
      continue;
    }
    return;
  }
}

type WriteStep = 'more' | 'ok' | 'stop';

async function write(key: string, calls: Calls, again = true): Promise<WriteStep> {
  const draft = drafts.get(key)!;
  const { text } = draft;
  let base = draft.base;
  patch(key, { saving: true });
  const wrongDesk = (): WriteStep => {
    patch(key, { saving: false, problem: { code: 'changed', message: 'Open the original desk to save these words.' } });
    return 'stop';
  };
  try {
    // A field's visible value must agree with the loaded version before we attach it to an edit.
    if (calls.property && !base.version) {
      const loaded = await calls.load();
      if (!active(key) || (loaded && !belongs(key, loaded))) return wrongDesk();
      if (!loaded) {
        patch(key, { saving: false, problem: { code: 'notFound', message: 'This note is no longer there.' } });
        return 'stop';
      }
      if (loaded.text !== base.text) {
        if (loaded.text === text) patch(key, { saving: false, base: loaded });
        else patch(key, { saving: false, theirs: loaded });
        return 'stop';
      }
      base = loaded;
      patch(key, { base });
    }
    if (!active(key) || !belongs(key, base)) return wrongDesk();
    const result = await calls.save({ text, version: base.version, deskId: scopeOf(key)! }, base);
    if (result.ok) {
      if (!belongs(key, result.value)) return wrongDesk();
      // The service can tidy a title, a list or a Markdown heading. Keep later keystrokes.
      const current = drafts.get(key);
      const next = io.get(key);
      const requested = wanted.delete(key);
      const nextText = current?.text === text ? result.value.text : current?.text;
      // Keep `saving` true straight into the next save so a stale file read cannot slip in as a conflict.
      const more = !!current && !!next && active(key) && !current.theirs && !current.problem && nextText !== result.value.text && (!next.manual || requested);
      patch(key, { saving: more, base: result.value, ...(current?.text === text ? { text: result.value.text } : {}) });
      return more ? 'more' : 'ok';
    }
    if (!active(key)) return wrongDesk();
    if (result.problem.code !== 'changed') {
      patch(key, { saving: false, problem: result.problem });
      return 'stop';
    }
    const theirs = await calls.load();
    if (!active(key) || (theirs && !belongs(key, theirs))) return wrongDesk();
    if (!theirs) {
      patch(key, { saving: false, problem: { code: 'notFound', message: 'This note is no longer there.' } });
      return 'stop';
    }
    if (theirs.text === text) {
      patch(key, { saving: false, base: theirs });
      return 'stop';
    }
    // Only something else in the note moved (its date, say): save on top of it.
    if (!calls.manual && theirs.text === base.text && again) {
      patch(key, { base: theirs });
      return await write(key, calls, false);
    }
    patch(key, { saving: false, theirs });
    return 'stop';
  } catch {
    patch(key, { saving: false, problem: { code: 'unexpected', message: 'Could not save.' } });
    return 'stop';
  }
}

export function pendingNoteText(): string[] {
  return [...drafts.values()].filter(draft => active(draft.key) && draft.text !== draft.base.text).flatMap(draft => [draft.text, draft.theirs?.text ?? '']);
}

export async function flushAll(): Promise<void> {
  [...waiting.keys()].forEach(key => keep(key));
  const keys = [...drafts.keys()].filter(active);
  const pending = keys.filter(key => {
    const draft = drafts.get(key)!;
    return draft.text !== draft.base.text && !draft.problem && !draft.theirs && io.has(key) && !io.get(key)!.manual;
  });
  await Promise.all(keys.map(key => flushDraft(key)));
  // A caller may be about to remove a note. A newly failed save must stop that action.
  if (pending.some(key => {
    const draft = drafts.get(key);
    return draft && draft.text !== draft.base.text;
  })) throw new Error('Some words are not saved yet.');
}

/** The desk has a new version of this text (or the same one). */
function arrived(key: string, saved: Saved): void {
  const draft = drafts.get(key);
  if (!draft || draft.saving) return;
  const { text, base, theirs } = draft;
  if (saved.version === base.version && saved.text === base.text) {
    if (theirs && io.get(key)?.manual) patch(key, { theirs: null });
    return;
  }
  // Both sides ended up with the same words: nothing left to choose.
  if (saved.text === text) return patch(key, { base: saved, theirs: null });
  if (theirs) return patch(key, { theirs: saved });
  if (text === base.text) return patch(key, { base: saved, text: saved.text });
  if (!io.get(key)?.manual && saved.text === base.text) return patch(key, { base: saved });
  clearTimeout(timers.get(key));
  patch(key, { theirs: saved });
}

export function resolveDraft(key: string, choice: 'mine' | 'theirs' | 'both'): void {
  key = keyFor(key);
  const draft = drafts.get(key);
  if (!draft?.theirs) return;
  const { theirs, text } = draft;
  const merged = `${theirs.text.replace(/\s+$/, '')}\n\n---\n\nMy version:\n\n${text}`;
  const next = choice === 'mine' ? text : choice === 'theirs' ? theirs.text : merged;
  patch(key, { text: next, base: theirs, theirs: null });
  void flushDraft(key);
}

export function retryDraft(key: string): void {
  key = keyFor(key);
  patch(key, { problem: null });
  void flushDraft(key);
}

/** Forget typed words. Only ever on the user's word. */
export function discardDraft(key: string): void {
  if (!drafts.has(key)) key = keyFor(key);
  clearTimeout(timers.get(key));
  wanted.delete(key);
  localStorage.removeItem(PREFIX + key);
  const next = new Map(drafts);
  next.delete(key);
  drafts = next;
  listeners.forEach((l) => l());
}

/** How to save drafts of a kind after a restart, before their screen is opened. */
export function connectDrafts(calls: DraftFinder): void {
  stopWatching?.();
  let generation = 0;
  let connected = false;
  const refresh = () => {
    const request = ++generation;
    void calls.desk.getSettings().then(settings => {
      if (request !== generation || (connected && activeDesk === (settings.deskId ?? null))) return;
      connected = true;
      activeDesk = settings.deskId ?? null;
      for (const key of io.keys()) {
        if (!active(key)) {
          clearTimeout(timers.get(key));
          io.delete(key);
        }
      }
      for (const key of drafts.keys()) {
        if (!active(key)) continue;
        const found = calls(rawKey(key));
        if (!found) continue;
        io.set(key, found);
        patch(key, { problem: null });
        void flushDraft(key);
      }
      listeners.forEach(l => l());
    }).catch(() => undefined);
  };
  const stop = calls.desk.subscribe(refresh);
  stopWatching = () => { generation++; stop(); };
  refresh();
}

/** Words that will not save by themselves. */
export function useStuckDrafts(): Draft[] {
  const all = useSyncExternalStore(listen, () => drafts);
  const scope = useSyncExternalStore(listen, () => activeDesk);
  return [...all.values()].filter((d) => {
    if (scopeOf(d.key) && scopeOf(d.key) !== scope) return false;
    // An emptied title has no words to lose.
    if (d.text === d.base.text || d.saving || (!d.text.trim() && d.problem?.code === 'invalid')) return false;
    return !!(d.theirs || d.problem || !io.has(d.key));
  });
}

/** The keys of texts with words that the desk does not have. */
export function useUnsaved(): string[] {
  return [...useSyncExternalStore(listen, () => drafts).values()].filter((d) => d.text !== d.base.text).map((d) => d.key);
}

/** Edit one saved text. Saves shortly after typing stops and when the screen goes away. */
export function useDraft(spec: DraftSpec, saved: Saved): Draft {
  const { draftId, title, route } = spec;
  const scope = useSyncExternalStore(listen, () => activeDesk);
  const owner = scopeOf(draftId) ?? deskIdForVersion(saved.version) ?? scope;
  const key = scoped(owner, rawKey(draftId));
  const draft = useSyncExternalStore(listen, () => drafts.get(key));
  const initial = belongs(key, saved) ? saved : { text: '', version: '' };

  useEffect(() => {
    if (!scopeOf(draftId)) aliases.set(draftId, key);
    if (owner && owner === scope && belongs(key, saved)) io.set(key, { save: spec.save, load: spec.load, property: spec.property, manual: spec.manual });
  });

  // Order matters: the calls above are in place before anything is saved.
  useEffect(() => {
    const kept = drafts.get(key);
    if (kept) patch(key, { title, route, problem: null });
    else set({ key, title, route, text: initial.text, base: initial, theirs: null, problem: null, saving: false });
    if (!spec.property && belongs(key, saved)) arrived(key, saved);
    void flushDraft(key);
    return () => {
      void flushDraft(key);
      if (!spec.manual) return;
      // Out of sight and not saved: the bar above every screen tells of it from now on.
      io.delete(key);
      drafts = new Map(drafts);
      listeners.forEach((l) => l());
    };
    // Opening happens once per text; later values arrive below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (owner && owner === scope) void flushDraft(key);
  }, [key, scope, owner]);

  useEffect(() => {
    if (!spec.property && belongs(key, saved)) arrived(key, { text: saved.text, version: saved.version });
    else if (spec.property && owner && owner === scope) {
      let alive = true;
      // Field supplies the visible text. Load its version and compare before saving it.
      void spec.load().then(now => {
        if (alive && active(key) && now && belongs(key, now)) arrived(key, now);
      }).catch(() => undefined);
      return () => { alive = false; };
    }
    // Only load again when the screen's displayed property changes, or the desk changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, scope, saved.text, saved.version]);

  return draft ?? { key, title, route, text: initial.text, base: initial, theirs: null, problem: null, saving: false };
}
