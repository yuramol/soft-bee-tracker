import { defineConfig } from '@playwright/test';

// The extension tests need no website, so they also run while `yarn dev` is up.
// Next.js refuses a second dev server in the same folder, which playwright.config.ts would start.
export default defineConfig({
  testDir: './e2e/extension',
  globalSetup: './e2e/extension/build-extension.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // Every test starts a full Chromium. More at once slows page loads past the timeouts.
  workers: process.env.CI ? 1 : 3,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'on-first-retry'
  }
});
