// Temporary interface for the screens branch. Drop this commit when merging box.
import type { Result } from '../shared/types';
import type { FileContext } from './files';
import type { Remote } from './remotes/folder';

export type BoxPart = 'notes' | 'pictures' | 'phone';
export const BOX_NAMES: Record<BoxPart, string> = {
  notes: 'Notebook 1 notes.zip',
  pictures: 'Notebook 2 pictures.zip',
  phone: 'Notebook 3 from phone.zip',
};
/** One of the three files, wherever it is. Paths are in the app's own file system. */
export interface BoxFile {
  /** Another answer when the content may have changed (size and time); null: it cannot be reached now. */
  stamp(): Promise<string | null>;
  fetch(to: string): Promise<void>;
  /** In place: the same file afterwards, with this content. */
  store(from: string): Promise<void>;
}
export async function boxPart(path: string): Promise<{ part: BoxPart; deskId: string } | null> {
  void path;
  return null;
}

export class PhoneBox {
  constructor(files: Record<BoxPart, BoxFile>) { void files; }
  remote(ctx: FileContext | null, device?: string): Remote {
    void ctx;
    void device;
    throw new Error('The three-file exchange is waiting for branch box.');
  }
  async first(folder: string, options?: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void }): Promise<Result<string>> {
    void folder;
    void options;
    return this.run();
  }
  async run(): Promise<Result<never>> {
    return { ok: false, problem: { code: 'notAllowed', message: 'The three-file exchange is waiting for branch box.' } };
  }
}
