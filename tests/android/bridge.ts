/** The calls of Bridge.java over this computer's files, so the phone's file layer can be tested without a phone. */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname } from 'node:path';
import type { Phone } from '../../src/android/native';

function answer(act: () => string | void): string {
  try {
    return `=${act() ?? ''}`;
  } catch (error) {
    return `!${(error as { code?: string }).code ?? 'EIO'}`;
  }
}
function flush(path: string): void {
  const fd = fs.openSync(path, 'r');
  fs.fsyncSync(fd);
  fs.closeSync(fd);
}
const kind = (s: fs.Stats | fs.Dirent) => (s.isDirectory() ? 'd' : s.isSymbolicLink() ? 'l' : 'f');

export const bridge: Phone = {
  stat: (path) =>
    answer(() => {
      const s = fs.lstatSync(path);
      return [kind(s), s.size, s.ctimeMs, s.mtimeMs, s.dev, s.ino].join(' ');
    }),
  list: (path) => answer(() => fs.readdirSync(path, { withFileTypes: true }).map((e) => `${kind(e)}${e.name}/`).join('')),
  read: (path, from, length) =>
    answer(() => {
      const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        if (!fs.fstatSync(fd).isFile()) throw Object.assign(new Error(), { code: 'EISDIR' });
        const bytes = Buffer.alloc(Math.min(length, Math.max(0, fs.fstatSync(fd).size - from)));
        return bytes.toString('latin1', 0, fs.readSync(fd, bytes, 0, bytes.length, from));
      } finally {
        fs.closeSync(fd);
      }
    }),
  hash: (path) => answer(() => createHash('sha256').update(fs.readFileSync(path)).digest('hex')),
  write: (path, content, how) => answer(() => fs.writeFileSync(path, content, { encoding: 'latin1', flag: how === 'x' ? 'wx' : how })),
  keep: (path, content) =>
    answer(() => {
      fs.writeFileSync(`${path}~`, content, 'latin1');
      fs.renameSync(`${path}~`, path);
    }),
  sync: (path) => answer(() => flush(path)),
  rename: (from, to) =>
    answer(() => {
      fs.renameSync(from, to);
      flush(dirname(to));
    }),
  mkdir: (path) => answer(() => fs.mkdirSync(path)),
  remove: (path) => answer(() => (fs.lstatSync(path).isDirectory() ? fs.rmdirSync(path) : fs.unlinkSync(path))),
  device: () => 'Test phone',
  version: () => '0',
  open: () => false,
  zotero: () => false,
  chooseDocuments: () => undefined,
  remind: () => undefined,
  askNotifications: () => undefined,
  tryReminder: () => false,
  openedReminder: () => '',
  reminderHeld: () => '',
  openReminderSettings: () => undefined,
  chosenDocuments: () => '',
  keepDocuments: () => undefined,
  document: () => undefined,
  cancelRead: () => undefined,
  pick: () => undefined,
  came: () => '',
  send: () => undefined,
  netBody: () => false,
  net: () => undefined,
  netStop: () => undefined,
  signIn: () => false,
  signedIn: () => '',
  seal: () => '!EKEY',
  unseal: () => '!EKEY',
  look: () => undefined,
};
Object.assign(globalThis, { phone: bridge });
