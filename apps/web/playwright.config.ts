import { defineConfig, devices } from "@playwright/test";

// E2E-Tests im echten Browser gegen den gebauten Server (`pnpm e2e`). Den Server startet jeder Test
// selbst (siehe e2e/fixtures.ts), damit alle Abläufe mit leerem Datenverzeichnis beginnen; den Port
// wählt die Fixture frei. Zwei Läufe gleichzeitig brauchen nur getrennte Ausgabeverzeichnisse:
// Playwright leert `test-results` zu Beginn und schreibt dort die Traces aller Worker, also der
// zweite Lauf etwa mit `pnpm e2e --output /tmp/kiste-e2e-2`.
export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  // Der NAS-Runner ist zeitweise ausgelastet; Zeitmessungen und Warte-Polls (Text-Viewer, WebGL) reißen dann
  // vereinzelt. Ein Wiederholungslauf in der CI; ein echter Fehler reißt beide Läufe, Wackler zeigt `list` als flaky.
  retries: process.env.CI ? 1 : 0,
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
