import { defineConfig } from '@playwright/test';

// Před spuštěním: docker compose up -d, cargo build (server), npm run build.
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 4,
  reporter: 'list',
  use: { locale: 'cs-CZ', timezoneId: 'Europe/Prague', screenshot: 'only-on-failure' },
});
