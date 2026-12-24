import { rename, rm, stat } from 'node:fs/promises';
import { BOX_NAMES, PhoneBox, boxPart, type BoxPart } from '../node/box';
import { stateDir } from '../node/files';
import { readSettings } from '../node/settings';
import { choose, cancelRead, documentCall, documentFile } from './documents';
import { PARTS, type PhoneSync, type Selection } from '../shared/phoneSync';

interface Document {
  uri: string;
  stamp: string;
}
type Chosen = Partial<Record<BoxPart, Document>>;
interface SelectionState {
  deskId?: string;
  files: Chosen;
}

const KEY = 'notebook:sync-files';
const cache = (part: BoxPart) => stateDir() + '/chosen-' + part + '.zip';

export function phoneSync(storage: Storage, identify = boxPart) {
  const state: SelectionState = JSON.parse(storage.getItem(KEY) ?? '{"files":{}}') as SelectionState;
  const { files } = state;
  const listeners = new Set<(text: string) => void>();
  const progress = (text: string) => listeners.forEach(listener => listener(text));
  const bytes = (name: string) => (size: number) => progress(name + ' · ' + Math.floor(size / 1048576) + ' MB');
  let cancelled = false;
  let choosing = false;

  function remember() {
    storage.setItem(KEY, JSON.stringify(state));
  }
  async function release(uri: string) {
    if (Object.values(files).some(file => file.uri === uri)) return;
    await documentCall('release', uri).catch(() => undefined);
  }
  const file = (part: BoxPart) => {
    const access = documentFile(part, () => files[part]?.uri, bytes(BOX_NAMES[part]));
    return {
      async stamp() {
        const stamp = await access.stamp();
        if (!stamp) throw new Error('Choose ' + BOX_NAMES[part] + ' again.');
        return stamp;
      },
      async fetch(to: string) {
        // Reuse the full file just read by the picker. A partial transfer has a different name.
        const kept = files[part];
        if (kept && kept.stamp === await access.stamp()) {
          try { return await rename(cache(part), to); }
          catch { /* Already used or Android cleared it. */ }
        }
        await access.fetch(to);
      },
      store: (from: string) => access.store(from),
    };
  };
  const access = { notes: file('notes'), pictures: file('pictures'), phone: file('phone') };
  const box = new PhoneBox(access);

  async function selected(): Promise<Selection> {
    const sizes: Selection['sizes'] = {};
    for (const part of PARTS) {
      const doc = files[part];
      if (!doc) continue;
      const stamp = await documentCall('stamp', doc.uri).catch(() => null);
      if (stamp) sizes[part] = Number(stamp.split(':')[0]);
    }
    return { sizes };
  }

  async function recognize(uri: string, expected: string | null) {
    if (uri.startsWith('!')) throw new Error(uri.slice(1));
    const temp = stateDir() + '/choosing.zip';
    try {
      const stamp = await documentCall('stamp', uri);
      const already = PARTS.find(key => files[key]?.uri === uri && files[key]?.stamp === stamp);
      if (already && (!expected || expected === state.deskId)) {
        // On a restart the grant and the complete file can both still be here.
        if (await stat(cache(already)).catch(() => null)) return;
      }
      await documentCall('fetch', uri, temp, bytes('Reading'));
      if (cancelled) return;
      const found = await identify(temp);
      if (!found) throw new Error('Choose the files made by Set up a phone.');
      const { deskId, part } = found;
      if ((expected || state.deskId) && (expected || state.deskId) !== deskId) {
        throw new Error('That file belongs to another desk. Choose the files for this desk.');
      }
      if (stamp !== await documentCall('stamp', uri)) throw new Error(BOX_NAMES[part] + ' changed. Choose it again.');
      if (cancelled) return;
      const previous = files[part];
      await rename(temp, cache(part));
      files[part] = { uri, stamp };
      state.deskId = deskId;
      remember();
      if (previous) await release(previous.uri);
    } finally {
      await rm(temp, { force: true });
      await release(uri);
    }
  }

  const picker: PhoneSync = {
    selected,
    progress(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    cancel() {
      cancelled = true;
      cancelRead();
    },
    async choose(update) {
      if (choosing) throw new Error('Finish choosing the files first.');
      choosing = true;
      cancelled = false;
      const errors: string[] = [];
      try {
        const current = await readSettings();
        const expected = current.folder && current.deskId || null;
        if (expected && state.deskId && expected !== state.deskId && current.storage?.kind !== 'box') await forget();
        for (const uri of await choose()) {
          if (cancelled) { await release(uri); continue; }
          try { await recognize(uri, expected); }
          catch (error) { if (!cancelled) errors.push((error as Error).message); }
          update(await selected());
        }
        return { ...await selected(), problem: errors.join(' ') };
      } finally {
        progress('');
        choosing = false;
      }
    },
  };
  async function forget() {
    for (const part of PARTS) {
      const doc = files[part];
      delete files[part];
      if (doc) await release(doc.uri);
      await rm(cache(part), { force: true });
    }
    delete state.deskId;
    storage.removeItem(KEY);
  }
  return { picker, box, forget };
}
