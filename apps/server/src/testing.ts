// Hilfen für Tests: App mit frischer Datenbank und bekanntem Admin-Token.
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kiste/core/db";
import { type Logger, pino } from "pino";
import { createApp } from "./app.ts";

export const TEST_TOKEN = "test-token-0123456789";

export function testApp(options: { logger?: Logger; webDir?: string } = {}) {
  const dataDir = join(mkdtempSync(join(tmpdir(), "kiste-test-")), "data");
  const db = openDb(dataDir);
  const app = createApp({
    logger: options.logger ?? pino({ level: "silent" }),
    db,
    adminTokenHash: createHash("sha256").update(TEST_TOKEN).digest(),
    webDir: options.webDir,
  });

  /** JSON-Request an /api/v1 mit Token; liefert Status und geparsten Body. */
  // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten; Aufrufer können T angeben.
  async function api<T = any>(method: string, path: string, body?: unknown) {
    const res = await app.request(`/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T, res };
  }

  return { app, db, dataDir, api };
}
