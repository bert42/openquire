import { defineConfig } from '@playwright/test';

/** Playwright config. e2e/run.ts owns the servers (app on 4399, mock provider on 4398), so there is no webServer. */
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4399' },
});
