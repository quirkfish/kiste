import { defineConfig, devices } from "@playwright/test";

// E2E-Tests im echten Browser gegen den gebauten Server (`pnpm e2e`). Den Server startet jeder Test
// selbst (siehe e2e/fixtures.ts), damit alle Abläufe mit leerem Datenverzeichnis beginnen.
export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: {
    // Die UI erkennt die Sprache am Browser; die Tests suchen nach den englischen Texten.
    locale: "en-US",
    // Bei Fehlschlag bleiben Trace und Screenshot in test-results/ (die CI lädt sie hoch).
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
