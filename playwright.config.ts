import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  // On Windows a second window takes the focus, and with it the calendar that a test has open.
  workers: process.env.CI || process.platform === 'win32' ? 1 : 6,
  timeout: 60_000,
  expect: { timeout: process.env['NOTEBOOK_SLOW'] ? 60_000 : 5_000 },
  forbidOnly: !!process.env['CI'],
  reporter: 'list',
});
