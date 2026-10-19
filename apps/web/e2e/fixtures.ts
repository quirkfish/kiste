import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";

export { expect } from "@playwright/test";

/** Fester Admin-Token der Test-Server (die Einrichtung verlangt ihn). */
export const ADMIN_TOKEN = "e2e-admin-token-0123456789";

const SERVER_ENTRY = fileURLToPath(new URL("../../server/src/index.ts", import.meta.url));
const FIRST_PORT = 3100;

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntilReady(url: string, child: ChildProcess) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (exited(child)) throw new Error(`Kiste-Server beendet (Code ${child.exitCode})`);
    const res = await fetch(`${url}/api/v1/health`).catch(() => undefined);
    if (res?.ok) return;
    await sleep(100);
  }
  throw new Error("Kiste-Server wurde nicht rechtzeitig bereit");
}

/** Startet den Server mit leerem Datenverzeichnis; `stop` beendet ihn und räumt auf. */
async function startServer(port: number) {
  const url = `http://localhost:${port}`;
  const dataDir = mkdtempSync(join(tmpdir(), "kiste-e2e-"));
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      KISTE_PORT: String(port),
      KISTE_DATA_DIR: dataDir,
      KISTE_PUBLIC_URL: url,
      KISTE_ADMIN_TOKEN: ADMIN_TOKEN,
      KISTE_LOG_LEVEL: "warn",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });

  async function stop() {
    if (!exited(child)) {
      const done = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      const forced = setTimeout(() => child.kill("SIGKILL"), 5000);
      await done;
      clearTimeout(forced);
    }
    rmSync(dataDir, { recursive: true, force: true });
  }

  try {
    await waitUntilReady(url, child);
  } catch (err) {
    await stop();
    throw err;
  }
  return { url, dataDir, stop };
}

/** Name der Funktion, über die jede Seite eine CSP-Verletzung an den Test meldet. */
const CSP_REPORT = "__kisteReportCspViolation";

/**
 * `test` mit einem eigenen Kiste-Server pro Test: frische Datenbank, fester Admin-Token, Port nach
 * Worker. So hängen Abläufe nicht voneinander ab und laufen parallel; `page` öffnet seine Adressen
 * relativ zu diesem Server.
 *
 * Jeder Test prüft nebenbei die Content-Security-Policy der App (ADR 0007, N-4): Eine Verletzung auf
 * irgendeiner Seite (`securitypolicyviolation` oder ein Konsolenfehler über die CSP, auch aus
 * Workern) lässt ihn fehlschlagen, ohne dass die Specs davon wissen müssen. Ein Test, der eine
 * Blockade bewusst auslösen will, nähme `test` aus `@playwright/test` statt dieser Fixture.
 */
export const test = base.extend<{
  server: { url: string; dataDir: string };
  baseURL: string;
  dataDir: string;
  cspGuard: undefined;
}>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright verlangt hier ein Destrukturierungsmuster.
  server: async ({}, use, testInfo) => {
    const server = await startServer(FIRST_PORT + testInfo.parallelIndex);
    try {
      await use(server);
    } finally {
      await server.stop();
    }
  },
  baseURL: async ({ server }, use) => use(server.url),
  /** Datenverzeichnis des Test-Servers, für Testdaten, die keine API anlegen kann (siehe `createMember`). */
  dataDir: async ({ server }, use) => use(server.dataDir),

  cspGuard: [
    async ({ context }, use) => {
      const violations: string[] = [];
      // Die Seite meldet sofort an den Test: Was in einer Seite steht, ginge mit der nächsten
      // Navigation oder dem Schließen verloren.
      await context.exposeFunction(CSP_REPORT, (message: string) => {
        violations.push(message);
      });
      await context.addInitScript((report) => {
        document.addEventListener("securitypolicyviolation", (event) => {
          const send = (window as unknown as Record<string, unknown>)[report];
          const what = `${event.violatedDirective} blocked ${event.blockedURI || "inline"}`;
          if (typeof send === "function") send(`${what} on ${event.documentURI}`);
        });
      }, CSP_REPORT);
      context.on("console", (message) => {
        if (message.type() === "error" && /Content Security Policy/i.test(message.text())) {
          violations.push(`console: ${message.text()}`);
        }
      });

      await use(undefined);

      expect(violations, "Verletzungen der Content-Security-Policy").toEqual([]);
    },
    { auto: true },
  ],
});
