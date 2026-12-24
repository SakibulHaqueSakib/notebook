/** What online.spec.ts puts into the running app: the parts under test, built like the app itself. */
export { phoneFetch, secrets, signInAnswer, signInBrowser } from '../../src/android/online';
export * as fs from '../../src/android/fs';
export { OneDriveRemote } from '../../src/node/remotes/onedrive';
export { SyncService } from '../../src/node/sync';
