import { defineConfig, type Plugin } from 'vitest/config';
import { phoneModules } from './vite.android.config.mts';

/** Gives `src/node` the phone's files; the tests themselves keep Node's. */
const phone: Plugin = {
  name: 'phone-under-service',
  enforce: 'pre',
  resolveId: (id, importer) => (/\/src\/node\/(?!.*\.test\.)/.test(importer ?? '') ? phoneModules[id] : undefined),
};

/** GitHub's computers are several times slower, Windows most of all. */
const testTimeout = process.env['CI'] ? 60_000 : 5000;

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'computer', testTimeout, include: ['src/**/*.test.{ts,tsx}', 'tests/unit/**/*.test.{ts,tsx}', 'tests/android/**/*.test.ts'] } },
      {
        plugins: [phone],
        test: {
          name: 'phone',
          testTimeout,
          include: ['src/node/desk.test.ts', 'tests/unit/{files,sync,sync-crash,copies,phone-onedrive,box,box-random-1}.test.ts'],
          setupFiles: ['tests/android/underService.ts'],
        },
      },
    ],
  },
});
