import { BOX_NAMES, type BoxFile, type BoxPart } from '../node/box';
import { phone } from './native';

type Operation = Parameters<ReturnType<typeof phone>['document']>[1];
interface Request {
  finish(value: string): void;
  fail(error: Error): void;
  progress?: (bytes: number) => void;
}
let next = 0;
const outstanding = new Map<number, Request>();

export function documentDone(id: number, value: string, error: string) {
  const request = outstanding.get(id);
  if (!request) return;
  outstanding.delete(id);
  if (error) request.fail(new Error(error));
  else request.finish(value);
}

export function documentProgress(id: number, bytes: number) {
  outstanding.get(id)?.progress?.(bytes);
}

function ask(start: (id: number) => void, progress?: Request['progress']): Promise<string> {
  const id = ++next;
  return new Promise((finish, fail) => {
    outstanding.set(id, { finish, fail, progress });
    try { start(id); }
    catch (cause) {
      outstanding.delete(id);
      fail(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });
}

export async function choose(): Promise<string[]> {
  return JSON.parse(await ask(id => phone().chooseDocuments(id))) as string[];
}

export function documentCall(op: Operation, uri: string, path = '/', progress?: Request['progress']) {
  return ask(id => phone().document(id, op, uri, path), progress);
}

export function documentFile(part: BoxPart, address: () => string | undefined, progress: Request['progress']): BoxFile {
  const file = async (op: Operation, path?: string) => {
    const uri = address();
    if (!uri) throw new Error('Choose ' + BOX_NAMES[part] + ' again.');
    try { return await documentCall(op, uri, path, progress); }
    catch { throw new Error('Check ' + BOX_NAMES[part] + ' and choose it again.'); }
  };
  return {
    stamp: () => file('stamp').catch(() => null),
    async fetch(to) { await file('fetch', to); },
    async store(from) {
      if (part !== 'phone') throw new Error('Only the computer writes ' + BOX_NAMES[part] + '.');
      await file('store', from);
    },
  };
}

export function cancelRead() {
  for (const [id, request] of outstanding) if (request.progress) phone().cancelRead(id);
}
