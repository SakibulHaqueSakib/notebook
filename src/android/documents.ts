/** The other side of Documents.java: files of other apps that the user chose, by their Android address. */
import { BOX_NAMES, type BoxFile, type BoxPart } from '../node/box';
import { forget } from './fs';
import { phone } from './native';

export interface ChosenFile { uri: string; name: string }
type Operation = 'fetch' | 'store' | 'stamp';
type Problem = 'lost' | 'room' | 'stopped' | 'away';
type Progress = (bytes: number) => void;

/** `code` ENETDOWN: for sync that is being offline, which passes by itself. */
export class DocumentError extends Error {
  readonly code: string | undefined;
  constructor(readonly problem: Problem, name: string) {
    super(problem === 'lost' ? `Notebook cannot open ${name} any more. Choose it again.`
      : problem === 'room' ? `There is not enough room for ${name}.`
        : problem === 'stopped' ? 'Stopped.' : `${name} cannot be reached now. Try again later.`);
    this.code = problem === 'away' ? 'ENETDOWN' : undefined;
  }
}

interface Request { done(value: string): void; fail(problem: Problem): void; progress: Progress | undefined }
const waiting = new Map<number, Request>();
// Not from 1: Java may still be at work for the page before this one, and its answers are not for us.
let last = Math.floor(Math.random() * 1e9);

export function documentDone(id: number, value: string, problem: Problem | ''): void {
  const request = waiting.get(id);
  waiting.delete(id);
  if (problem) request?.fail(problem);
  else request?.done(value);
}
export function documentProgress(id: number, bytes: number): void { waiting.get(id)?.progress?.(bytes); }

/** `path`: the file in the app's own folder that is filled (`fetch`) or sent (`store`). */
export async function documentCall(op: Operation, { uri, name }: ChosenFile, path = '/', progress?: Progress): Promise<string> {
  const id = ++last;
  try {
    return await new Promise((done, fail) => {
      waiting.set(id, { done, fail: problem => { fail(new DocumentError(problem, name)); }, progress });
      phone().document(id, op, uri, path);
    });
  } finally {
    waiting.delete(id);
    if (op === 'fetch') forget(path);
  }
}
export function cancelReads(): void { for (const id of waiting.keys()) phone().cancelRead(id); }

/** Of those chosen in Android's file window, `problem` for one that cannot be used. */
export type Choice = ChosenFile | { problem: string };
let asked: ((choices: Choice[]) => void) | null = null;
let early: (choices: Choice[]) => void = () => undefined;
/** Android stopped the app, or its page, while the file window was in front: the answer comes to the next page. */
export function onEarlyChoice(listener: typeof early): void { early = listener; }
export function documentsChosen(): void {
  const answer = phone().chosenDocuments();
  if (!answer) return;
  const choices = JSON.parse(answer) as Choice[];
  if (asked) asked(choices);
  else if (choices.length) early(choices);
  asked = null;
}
export function chooseDocuments(): Promise<Choice[]> {
  return new Promise(done => {
    asked = done;
    phone().chooseDocuments();
  });
}

export function documentFile(part: BoxPart, address: () => string | undefined, progress: Progress): BoxFile {
  const file = (op: Operation, path?: string) => {
    const uri = address();
    if (!uri) return Promise.reject(new DocumentError('lost', BOX_NAMES[part]));
    return documentCall(op, { uri, name: BOX_NAMES[part] }, path, progress);
  };
  return {
    stamp: () => file('stamp').catch(() => null),
    fetch: async to => { await file('fetch', to); },
    store: async from => { await file('store', from); },
  };
}
