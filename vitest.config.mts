import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vitest/config';
import { phoneModules } from './vite.android.config.mts';

/**
 * Gives `src/node` and `src/android` the phone's files; the tests themselves keep Node's. In the text: names
 * of Node's own modules never come to `resolveId`. underService.ts checks that it works.
 */
const phoneBuffer = join(import.meta.dirname, 'src/android/buffer.ts').replaceAll('\\', '/');
const phone: Plugin = {
  name: 'phone-under-service',
  enforce: 'pre',
  transform: (code, id) => {
    if (!/\/src\/(node|android)\/(?!.*\.test\.)/.test(id)) return undefined;
    const own = code.replace(/(?<=(?:from |import |import\()')node:[^']+(?=')/g, (name) => phoneModules[name]?.replaceAll('\\', '/') ?? name);
    // And the phone's Buffer, which has only what is needed: what it lacks must fail here, not on the phone.
    return id.includes('/src/node/') && /\bBuffer\b/.test(own) ? own + `\nimport { PhoneBuffer as Buffer } from '${phoneBuffer}';\n` : own;
  },
};

/** GitHub's computers are several times slower, Windows most of all. */
const testTimeout = process.env['CI'] || process.platform === 'win32' ? 60_000 : 5000;

/** For a test that names no state folder of its own, or writes after it is over: never the one of this computer's user. */
const env = { NOTEBOOK_STATE: mkdtempSync(join(tmpdir(), 'notebook-tests-')) };
/** On a Mac the temporary folder is behind a link. On Linux too, so that a test that mixes up its two names fails here. */
function linkedTemp(): { TMPDIR?: string } {
  if (process.platform !== 'linux') return {};
  mkdirSync(join(env.NOTEBOOK_STATE, 'tmp'));
  symlinkSync(join(env.NOTEBOOK_STATE, 'tmp'), join(env.NOTEBOOK_STATE, 'link'));
  return { TMPDIR: join(env.NOTEBOOK_STATE, 'link') };
}

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'computer', env: { ...env, ...linkedTemp() }, testTimeout, hookTimeout: Math.max(testTimeout, 10_000), setupFiles: ['tests/unit/patience.ts'], include: ['src/**/*.test.{ts,tsx}', 'tests/unit/**/*.test.{ts,tsx}', 'tests/android/**/*.test.ts'] } },
      // A phone's paths begin with `/`: Windows has none to try them on.
      ...(process.platform === 'win32' ? [] : [{
        plugins: [phone],
        test: {
          name: 'phone',
          // On a Mac this folder is behind a link, which an app's folder on a phone never is.
          env: { ...env, TMPDIR: realpathSync(tmpdir()) },
          // Its hashes are made in JavaScript.
          testTimeout: testTimeout * 3,
          include: ['src/node/desk.test.ts', 'tests/unit/{files,sync,sync-crash,copies,phone-onedrive,box,box-orders,box-random-{1,6,7,8},phone-files}.test.ts'],
          setupFiles: ['tests/android/underService.ts', 'tests/unit/patience.ts'],
        },
      }]),
    ],
  },
});
