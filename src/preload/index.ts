/** The only bridge into the page: `window.desk` and `window.shell`, built from the channel list. */
import { contextBridge, ipcRenderer } from 'electron';
import { CHANGED_CHANNEL, deskArgs, deskChannel, shellArgs, shellChannel } from '../shared/ipc';

const bridge = <K extends string>(schemas: Record<K, unknown>, channel: (name: K) => string) =>
  Object.fromEntries(
    (Object.keys(schemas) as K[]).map((name) => [
      name,
      (...args: unknown[]) => ipcRenderer.invoke(channel(name), ...args),
    ]),
  );

contextBridge.exposeInMainWorld('desk', {
  ...bridge(deskArgs, deskChannel),
  subscribe: (listener: () => void) => {
    const onChange = () => listener();
    ipcRenderer.on(CHANGED_CHANNEL, onChange);
    return () => void ipcRenderer.removeListener(CHANGED_CHANNEL, onChange);
  },
});
contextBridge.exposeInMainWorld('shell', bridge(shellArgs, shellChannel));
