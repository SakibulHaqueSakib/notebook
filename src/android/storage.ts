/**
 * `localStorage` for the phone, one small file a key. The browser's own writes to disk seconds later,
 * and Android may stop the app before that: the words just typed would be gone (parts/drafts.ts).
 */
import { PhoneBuffer } from './buffer';
import { PIECE, phone, result } from './native';

const FOLDER = '/state/page';

/** Read whole, at once, before the screens ask for their drafts. */
export function fileStorage(): Storage {
  for (const folder of ['/state', FOLDER]) phone().mkdir(folder);
  const kept = new Map<string, string>();
  const place = (key: string) => `${FOLDER}/${encodeURIComponent(key)}`;
  for (const entry of result(phone().list(FOLDER), 'scandir', FOLDER).split('/').slice(0, -1)) {
    const name = entry.slice(1);
    // A write that was cut short: the file it was to replace is still whole.
    if (name.endsWith('~')) phone().remove(`${FOLDER}/${name}`);
    else {
      const answer = phone().read(`${FOLDER}/${name}`, 0, PIECE);
      if (answer.startsWith('=')) kept.set(decodeURIComponent(name), PhoneBuffer.fromLatin1(answer.slice(1)).toString());
    }
  }
  return {
    get length() {
      return kept.size;
    },
    key: (i) => [...kept.keys()][i] ?? null,
    getItem: (key) => kept.get(key) ?? null,
    /** Never throws: with a full disk the words stay in memory, and saving the note says what is wrong. */
    setItem(key, value) {
      kept.set(key, value);
      phone().keep(place(key), PhoneBuffer.from(value).toString('latin1'));
    },
    removeItem(key) {
      if (kept.delete(key)) phone().remove(place(key));
    },
    clear() {
      for (const key of [...kept.keys()]) this.removeItem(key);
    },
  };
}
