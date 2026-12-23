/** What src/node expects to be there without importing it. Must be loaded first. */
import { PhoneBuffer } from './buffer';

/** This start of the app. Not the system's number: that can come back, and an old lock with it. */
const pid = crypto.getRandomValues(new Uint32Array(1))[0]!;

Object.assign(globalThis, {
  Buffer: PhoneBuffer,
  process: {
    env: {},
    execPath: '',
    pid,
    /** Is that process still there? Only this one can be: the app has one page. */
    kill(other: number) {
      if (other !== pid) throw Object.assign(new Error('ESRCH: kill'), { code: 'ESRCH' });
      return true;
    },
  },
});
// Node's timers have it; the ones of a page are numbers.
Object.defineProperty(Number.prototype, 'unref', { value() { /* Nothing waits for a page to end. */ } });
