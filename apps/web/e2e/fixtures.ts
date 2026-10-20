import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";

export { expect } from "@playwright/test";

/** Fester Admin-Token der Test-Server (die Einrichtung verlangt ihn). */
export const ADMIN_TOKEN = "e2e-admin-token-0123456789";

const SERVER_ENTRY = fileURLToPath(new URL("../../server/src/index.ts", import.meta.url));
/** So lange darf ein Server bis zum Start brauchen. */
const START_TIMEOUT_MS = 20_000;
/** So oft versucht `startServer` einen neuen Port, wenn ihm jemand den gewählten wegnahm. */
const PORT_ATTEMPTS = 5;
/** Ab dieser Stufe (pino: 40 = warn) erscheinen Logzeilen des Servers in der Ausgabe des Tests. */
const SHOWN_LOG_LEVEL = 40;

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/**
 * Ein Port, den das System gerade als frei vergibt. Feste Ports (früher 3100 plus Worker) kollidierten, sobald zwei
 * Läufe gleichzeitig liefen (`EADDRINUSE`, oder schlimmer: ein Test sprach mit dem Server des anderen Laufs). Bis der
 * Server den Port belegt, kann ihn ein anderer Prozess nehmen; dann scheitert der Start, und `startServer` nimmt einen
 * neuen.
 */
async function freePort(): Promise<number> {
  const probe = createServer().listen(0);
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

/** Den Port hat ein anderer Prozess genommen, bevor der Server ihn belegen konnte. */
class PortTaken extends Error {}

/**
 * Startet einen Server auf `port`. Bereit ist er, sobald er selbst meldet, dass er lauscht: seine Startzeile im Log mit
 * diesem Port und diesem Datenverzeichnis. Eine Antwort auf `/health` allein bewiese das nicht, denn auf einem Port,
 * den der Server nicht bekam, antwortet womöglich ein anderer Kiste-Server (etwa der eines parallelen Laufs).
 */
async function launch(port: number) {
  const url = `http://localhost:${port}`;
  const dataDir = mkdtempSync(join(tmpdir(), "kiste-e2e-"));
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      KISTE_PORT: String(port),
      KISTE_DATA_DIR: dataDir,
      KISTE_PUBLIC_URL: url,
      KISTE_ADMIN_TOKEN: ADMIN_TOKEN,
      // `info` für die Startzeile; durchgereicht wird wie früher nur ab `warn`.
      KISTE_LOG_LEVEL: "info",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  // Bis zum Start gesammelt, um `EADDRINUSE` zu erkennen; ausgegeben wird alles.
  let startErrors: string | undefined = "";
  child.stderr.on("data", (chunk: Buffer) => {
    if (startErrors !== undefined) startErrors += chunk.toString();
    process.stderr.write(chunk);
  });
  const listening = new Promise<void>((ready) => {
    createInterface({ input: child.stdout }).on("line", (line) => {
      let record: { level?: number; port?: number; dataDir?: string } | undefined;
      try {
        record = JSON.parse(line);
      } catch {
        record = undefined;
      }
      if (record?.port === port && record.dataDir === resolve(dataDir)) ready();
      else if (!record || (record.level ?? 0) >= SHOWN_LOG_LEVEL) process.stdout.write(`${line}\n`);
    });
  });

  async function stop() {
    if (!exited(child)) {
      const done = once(child, "exit");
      child.kill("SIGTERM");
      const forced = setTimeout(() => child.kill("SIGKILL"), 5000);
      await done;
      clearTimeout(forced);
    }
    rmSync(dataDir, { recursive: true, force: true });
  }

  // Jeder Ausgang liefert seinen Fehler als Wert, statt abzulehnen: Was nach dem Start noch eintritt (der Server endet
  // mit `stop`), bliebe sonst als unbehandelte Ablehnung liegen. `close` statt `exit`: erst dann ist stderr gelesen.
  const ended = once(child, "close").then(([code]) =>
    startErrors?.includes("EADDRINUSE")
      ? new PortTaken(`Port ${port} ist belegt`)
      : new Error(`Kiste-Server beendet (Code ${code})`),
  );
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Error>((settle) => {
    timer = setTimeout(
      () => settle(new Error("Kiste-Server wurde nicht rechtzeitig bereit")),
      START_TIMEOUT_MS,
    );
  });
  const failure = await Promise.race([listening.then(() => undefined), ended, late]);
  clearTimeout(timer);
  startErrors = undefined;
  if (failure) {
    await stop();
    throw failure;
  }
  return { url, dataDir, stop };
}

/** Startet einen Server mit leerem Datenverzeichnis auf einem freien Port; `stop` beendet ihn und räumt auf. */
async function startServer() {
  for (let attempt = 1; ; attempt++) {
    try {
      return await launch(await freePort());
    } catch (err) {
      if (!(err instanceof PortTaken) || attempt >= PORT_ATTEMPTS) throw err;
    }
  }
}

/** Name der Funktion, über die jede Seite eine CSP-Verletzung an den Test meldet. */
const CSP_REPORT = "__kisteReportCspViolation";

/**
 * `test` mit einem eigenen Kiste-Server pro Test: frische Datenbank, fester Admin-Token, freier Port.
 * So hängen Abläufe nicht voneinander ab und laufen parallel, auch zwei Läufe gleichzeitig; `page`
 * öffnet seine Adressen relativ zu diesem Server.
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
  server: async ({}, use) => {
    const server = await startServer();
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
