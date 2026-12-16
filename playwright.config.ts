import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const E2E_PORT = process.env.E2E_PORT ?? '4173';
const BASE_URL = `http://127.0.0.1:${E2E_PORT}`;
const E2E_DATA_DIR = (process.env.TGF_E2E_DATA_DIR ??= fs.mkdtempSync(
  path.join(os.tmpdir(), 'tgf-e2e-data-'),
));

export default defineConfig({
  testDir: './tests/e2e',
  globalTeardown: './tests/e2e/global-teardown.ts',
  retries: 0,
  workers: 1,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'node packages/server/dist/cli.js',
    env: {
      PORT: E2E_PORT,
      HOST: '127.0.0.1',
      STATIC_DIR: 'packages/portal/dist',
      DATA_DIR: E2E_DATA_DIR,
    },
    url: `${BASE_URL}/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    gracefulShutdown: {
      signal: 'SIGTERM',
      timeout: 2_000,
    },
  },
});
