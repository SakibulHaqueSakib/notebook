/** The three files of phone sync: which ones the user chose, and the phone's side of the exchange over them. */
import { rename, rm } from 'node:fs/promises';
import { BOX_NAMES, PhoneBox, boxPart, type BoxFile, type BoxPart } from '../node/box';
import { stateDir } from '../node/files';
import { readSettings } from '../node/settings';
import { PARTS, type PhoneSync, type Selection } from '../shared/phoneSync';
import { phone } from './native';
import { cancelReads, chooseDocuments, DocumentError, documentCall, documentFile, onEarlyChoice, type Choice, type ChosenFile } from './documents';

interface Chosen {
  deskId?: string;
  /** `stamp`: of the content that was read to see what it is. */
  files: Partial<Record<BoxPart, { uri: string; stamp: string }>>;
  /** Chosen, and not looked at yet: goes on after Android stopped the app. */
  pending: Choice[];
}
const KEY = 'notebook:sync-files';
/** What was read to see what a file is. The first sync takes it, and need not fetch it again. */
const copyOf = (part: BoxPart) => `${stateDir()}/chosen-${part}.zip`;
const megabytes = (name: string, bytes: number) => `Reading ${name}: ${Math.floor(bytes / 1048576)} MB`;

export function phoneSync(storage: Storage, identify = boxPart) {
  const state: Chosen = { files: {}, pending: [], ...JSON.parse(storage.getItem(KEY) ?? '{}') as Partial<Chosen> };
  const { files } = state;
  const listeners = new Set<(text: string) => void>();
  const say = (text: string) => { for (const listener of listeners) listener(text); };
  const save = () => { storage.setItem(KEY, JSON.stringify(state)); };
  let running: Promise<Selection> | null = null;
  let cancelled = false;

  const file = (part: BoxPart): BoxFile => {
    const there = documentFile(part, () => files[part]?.uri, bytes => { say(megabytes(BOX_NAMES[part], bytes)); });
    return {
      ...there,
      async fetch(to) {
        if (files[part]?.stamp && files[part].stamp === await there.stamp()) {
          try { return await rename(copyOf(part), to); }
          catch { /* Taken already. */ }
        }
        await there.fetch(to);
      },
    };
  };
  const box = new PhoneBox({ notes: file('notes'), pictures: file('pictures'), phone: file('phone') });

  /** Android's permission only for what is chosen. */
  function giveBack() {
    const uris = [...Object.values(files), ...state.pending].flatMap(one => 'uri' in one ? [one.uri] : []);
    phone().keepDocuments(JSON.stringify(uris));
  }
  async function drop(part: BoxPart) {
    delete files[part];
    await rm(copyOf(part), { force: true });
  }
  async function forget() {
    // All at once: a screen may ask what is chosen at any moment.
    const dropped = PARTS.map(drop);
    delete state.deskId;
    state.pending = [];
    save();
    giveBack();
    await Promise.all(dropped);
  }

  async function selected(): Promise<Selection> {
    const sizes: Selection['sizes'] = {};
    await Promise.all(PARTS.map(async part => {
      const uri = files[part]?.uri;
      if (!uri) return;
      try { sizes[part] = Number((await documentCall('stamp', { uri, name: '' })).split(':')[0]); }
      // Its app does not answer now: it is still the one that was chosen.
      catch (error) { if ((error as DocumentError).problem !== 'lost') sizes[part] = 0; }
    }));
    return { sizes };
  }

  /** What `chosen` is, by its content. `first`: nothing else was taken in since the file window. */
  async function recognise(chosen: ChosenFile, expected: string | null, first: boolean): Promise<void> {
    // Chosen before, and perhaps lost since: Android gives the same file the same address.
    if (PARTS.some(part => files[part]?.uri === chosen.uri)) return;
    const temp = `${stateDir()}/choosing.zip`;
    try {
      const stamp = await documentCall('stamp', chosen);
      await documentCall('fetch', chosen, temp, bytes => { say(megabytes(chosen.name, bytes)); });
      const found = await identify(temp);
      if (!found) throw new Error(`${chosen.name} is not one of the three files, or is not all there yet. Try again in a minute.`);
      const { deskId, part } = found;
      // Without a desk on this phone, other files may be chosen instead of those from before.
      if (!expected && first && state.deskId !== deskId) for (const old of PARTS) await drop(old);
      else if (deskId !== (expected ?? state.deskId)) throw new Error(`${chosen.name} belongs to another desk.`);
      await rename(temp, copyOf(part));
      files[part] = { uri: chosen.uri, stamp };
      state.deskId = deskId;
    } finally { await rm(temp, { force: true }); }
  }

  async function look(update: (selection: Selection) => void): Promise<Selection> {
    cancelled = false;
    const { folder, deskId, storage: target } = await readSettings();
    const expected = folder && deskId || null;
    if (!state.pending.length) {
      // Files of a desk that is no longer the one on this phone.
      if (expected && state.deskId && expected !== state.deskId && target?.kind !== 'box') await forget();
      state.pending = await chooseDocuments();
      save();
    }
    const problems: string[] = [];
    let first = true;
    while (state.pending.length && !cancelled) {
      const chosen = state.pending[0]!;
      try {
        if ('problem' in chosen) throw new Error(chosen.problem);
        await recognise(chosen, expected, first);
        first = false;
      } catch (error) { if (!cancelled) problems.push((error as Error).message); }
      state.pending.shift();
      save();
      update(await selected());
    }
    state.pending = [];
    save();
    giveBack();
    say('');
    return { ...await selected(), problem: problems.join(' ') };
  }

  const picker: PhoneSync = {
    selected,
    waiting: () => !!running || state.pending.length > 0,
    choose: update => running ??= look(update).finally(() => { running = null; }),
    cancel() {
      cancelled = true;
      cancelReads();
    },
    progress(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  onEarlyChoice(choices => {
    state.pending = choices;
    save();
    dispatchEvent(new Event('documentschosen'));
  });
  /** At a start of the app: what the first sync had no use for, up to all the pictures. */
  async function tidy() {
    if ((await readSettings()).storage?.kind === 'box' && !picker.waiting()) for (const part of PARTS) await rm(copyOf(part), { force: true });
  }
  return { picker, box, forget, tidy };
}
