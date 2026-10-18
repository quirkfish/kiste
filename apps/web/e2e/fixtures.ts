import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base } from "@playwright/test";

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
  return { url, stop };
}

/**
 * `test` mit einem eigenen Kiste-Server pro Test: frische Datenbank, fester Admin-Token, Port nach
 * Worker. So hängen Abläufe nicht voneinander ab und laufen parallel; `page` öffnet seine Adressen
 * relativ zu diesem Server.
 */
export const test = base.extend<{ baseURL: string }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright verlangt hier ein Destrukturierungsmuster.
  baseURL: async ({}, use, testInfo) => {
    const server = await startServer(FIRST_PORT + testInfo.parallelIndex);
    try {
      await use(server.url);
    } finally {
      await server.stop();
    }
  },
});
