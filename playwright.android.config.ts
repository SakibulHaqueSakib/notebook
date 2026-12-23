import { defineConfig } from '@playwright/test';

/** Started by `npm run android:test`, which sees to the emulator. */
export default defineConfig({
  testDir: 'tests/android',
  testMatch: '*.spec.ts',
  workers: 1,
  timeout: 90_000,
  reporter: 'list',
});
