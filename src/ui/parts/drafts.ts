/**
 * Words that are being typed. They live outside React, so leaving a screen loses nothing, and in
 * localStorage until the desk has them, so closing or crashing loses nothing either.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { BodyEdit, Problem, Result } from '../../shared/types';
import type { Route } from './context';

export interface Saved {
  text: string;
  version: string;
}
export type SaveDraft = (edit: BodyEdit) => Promise<Result<Saved>>;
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

const PREFIX = 'thesis-desk:draft:';
const PAUSE = 600;

let drafts: ReadonlyMap<string, Draft> = new Map();
const io = new Map<string, { save: SaveDraft; load: LoadDraft }>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function set(draft: Draft): void {
  drafts = new Map(drafts).set(draft.key, draft);
  if (draft.text === draft.base.text && !draft.theirs) localStorage.removeItem(PREFIX + draft.key);
  else {
    const { title, route, text, base } = draft;
    localStorage.setItem(PREFIX + draft.key, JSON.stringify({ title, route, text, base }));
  }
  listeners.forEach((l) => l());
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
  patch(key, { text, problem: null });
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => void flushDraft(key), PAUSE),
  );
}

/** Save now. Resolves when there is nothing more that can be saved. */
export function flushDraft(key: string): Promise<void> {
  clearTimeout(timers.get(key));
  const busy = running.get(key);
  if (busy) return busy.then(() => flushDraft(key));
  const draft = drafts.get(key);
  const calls = io.get(key);
  if (!draft || !calls || draft.theirs || draft.problem || draft.text === draft.base.text) return Promise.resolve();
  const job = write(key, calls.save, calls.load).finally(() => running.delete(key));
  running.set(key, job);
  return job.then(() => flushDraft(key));
}

async function write(key: string, save: SaveDraft, load: LoadDraft, again = true): Promise<void> {
  const { text, base } = drafts.get(key)!;
  patch(key, { saving: true });
  try {
    const result = await save({ text, version: base.version });
    if (result.ok) return patch(key, { saving: false, base: { text, version: result.value.version } });
    if (result.problem.code !== 'changed') return patch(key, { saving: false, problem: result.problem });
    const theirs = await load();
    if (!theirs) {
      return patch(key, { saving: false, problem: { code: 'notFound', message: 'This note is no longer there.' } });
    }
    if (theirs.text === text) return patch(key, { saving: false, base: theirs });
    // Only something else in the note moved (its date, say): save on top of it.
    if (theirs.text === base.text && again) {
      patch(key, { base: theirs });
      return await write(key, save, load, false);
    }
    patch(key, { saving: false, theirs });
  } catch {
    patch(key, { saving: false, problem: { code: 'unexpected', message: 'Could not save.' } });
  }
}

export function flushAll(): Promise<unknown> {
  return Promise.all([...drafts.keys()].map(flushDraft));
}

/** The desk has a new version of this text (or the same one). */
function arrived(key: string, saved: Saved): void {
  const draft = drafts.get(key);
  if (!draft || draft.saving) return;
  const { text, base, theirs } = draft;
  if (saved.version === base.version && saved.text === base.text) return;
  // Both sides ended up with the same words: nothing left to choose.
  if (saved.text === text) return patch(key, { base: saved, theirs: null });
  if (theirs) return patch(key, { theirs: saved });
  if (text === base.text) return patch(key, { base: saved, text: saved.text });
  if (saved.text === base.text) return patch(key, { base: saved });
  clearTimeout(timers.get(key));
  patch(key, { theirs: saved });
}

export function resolveDraft(key: string, choice: 'mine' | 'theirs' | 'both'): void {
  const draft = drafts.get(key);
  if (!draft?.theirs) return;
  const { theirs, text } = draft;
  const merged = `${theirs.text.replace(/\s+$/, '')}\n\n---\n\nMy version:\n\n${text}`;
  const next = choice === 'mine' ? text : choice === 'theirs' ? theirs.text : merged;
  patch(key, { text: next, base: theirs, theirs: null });
  void flushDraft(key);
}

export function retryDraft(key: string): void {
  patch(key, { problem: null });
  void flushDraft(key);
}

/** Forget typed words. Only ever on the user's word. */
export function discardDraft(key: string): void {
  clearTimeout(timers.get(key));
  localStorage.removeItem(PREFIX + key);
  const next = new Map(drafts);
  next.delete(key);
  drafts = next;
  listeners.forEach((l) => l());
}

/** How to save drafts of a kind after a restart, before their screen is opened. */
export function connectDrafts(calls: (key: string) => { save: SaveDraft; load: LoadDraft } | null): void {
  for (const key of drafts.keys()) {
    const found = calls(key);
    if (!found) continue;
    io.set(key, found);
    void flushDraft(key);
  }
}

/** Words that will not save by themselves. */
export function useStuckDrafts(): Draft[] {
  const all = useSyncExternalStore(listen, () => drafts);
  return [...all.values()].filter((d) => {
    // An emptied title has no words to lose.
    if (d.text === d.base.text || d.saving || (!d.text.trim() && d.problem?.code === 'invalid')) return false;
    return !!(d.theirs || d.problem || !io.has(d.key));
  });
}

/** Edit one saved text. Saves shortly after typing stops and when the screen goes away. */
export function useDraft(spec: DraftSpec, saved: Saved): Draft {
  const { draftId: key, title, route } = spec;
  const draft = useSyncExternalStore(listen, () => drafts.get(key));

  useEffect(() => {
    io.set(spec.draftId, { save: spec.save, load: spec.load });
  });

  // Order matters: the calls above are in place before anything is saved.
  useEffect(() => {
    const kept = drafts.get(key);
    if (kept) patch(key, { title, route, problem: null });
    else set({ key, title, route, text: saved.text, base: saved, theirs: null, problem: null, saving: false });
    arrived(key, saved);
    void flushDraft(key);
    return () => void flushDraft(key);
    // Opening happens once per text; later values arrive below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    arrived(key, { text: saved.text, version: saved.version });
  }, [key, saved.text, saved.version]);

  return draft ?? { key, title, route, text: saved.text, base: saved, theirs: null, problem: null, saving: false };
}
