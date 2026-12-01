import { defineConfig, devices } from "@playwright/test";

// E2E tests in a real browser against the built server (`pnpm e2e`). Every test starts the server itself (see
// e2e/fixtures.ts) so all flows begin with an empty data directory; the fixture picks a free port. Two runs at the same
// time only need separate output directories: Playwright empties `test-results` at the start and writes the traces of
// all workers there, so run the second one e.g. with `pnpm e2e --output /tmp/kiste-e2e-2`.
export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  // The CI runner is occasionally busy; timings and polling waits (text viewer, WebGL) then fail now and then. One retry
  // in CI; a real failure fails both runs, and `list` shows flakes as flaky.
  retries: process.env.CI ? 1 : 0,
  // Shared CI runners render WebGL in software and vary a lot in speed: the first 3D view of a run (three.js chunk,
  // shaders) can take well over 5 s there. Locally the defaults stay, so truly slow spots still stand out.
  timeout: process.env.CI ? 60_000 : 30_000,
  expect: { timeout: process.env.CI ? 20_000 : 5_000 },
  reporter: "list",
  use: {
    // The UI detects the language from the browser; the tests look for the English texts.
    locale: "en-US",
    // On failure trace and screenshot stay in test-results/ (CI uploads them).
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
