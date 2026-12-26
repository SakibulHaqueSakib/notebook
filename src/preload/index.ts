/** The only bridge into the page: `window.desk` and `window.shell`, built from the channel list. */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { CHANGED_CHANNEL, deskArgs, deskChannel, OPEN_REMINDER_CHANNEL, shellArgs, shellChannel, type ReminderTarget } from '../shared/ipc';

const bridge = <K extends string>(schemas: Record<K, unknown>, channel: (name: K) => string) =>
  Object.fromEntries(
    (Object.keys(schemas) as K[]).map((name) => [
      name,
      (...args: unknown[]) => ipcRenderer.invoke(channel(name), ...args),
    ]),
  );

let pendingReminder: ReminderTarget | null = null;
let reminderListener: ((target: ReminderTarget) => void) | null = null;
ipcRenderer.on(OPEN_REMINDER_CHANNEL, (_event, target: ReminderTarget) => {
  if (reminderListener) reminderListener(target);
  else pendingReminder = target;
});

contextBridge.exposeInMainWorld('desk', {
  ...bridge(deskArgs, deskChannel),
  subscribe: (listener: () => void) => {
    const onChange = () => listener();
    ipcRenderer.on(CHANGED_CHANNEL, onChange);
    return () => void ipcRenderer.removeListener(CHANGED_CHANNEL, onChange);
  },
});
contextBridge.exposeInMainWorld('shell', bridge(shellArgs, shellChannel));
// Where a file dropped on the page is; only the preload can tell.
contextBridge.exposeInMainWorld('pathOf', (file: File) => webUtils.getPathForFile(file));
contextBridge.exposeInMainWorld('onOpenReminder', (listener: (target: ReminderTarget) => void) => {
  reminderListener = listener;
  if (pendingReminder) {
    const queued = pendingReminder;
    pendingReminder = null;
    listener(queued);
  }
  return () => {
    if (reminderListener === listener) reminderListener = null;
  };
});
