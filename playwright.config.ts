import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  workers: process.env.CI ? 1 : 6,
  timeout: 60_000,
  forbidOnly: !!process.env['CI'],
  reporter: 'list',
});
