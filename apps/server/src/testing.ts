// Hilfen für Tests: App mit frischer Datenbank und bekanntem Admin-Token.
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId } from "@kiste/core";
import { createSession, openDb, schema } from "@kiste/core/db";
import { createWorker, versionJobHandlers } from "@kiste/core/jobs";
import { createLocalBlobStore } from "@kiste/core/storage";
import { type Logger, pino } from "pino";
import { createApp } from "./app.ts";

export const TEST_TOKEN = "test-token-0123456789";
export const TEST_PUBLIC_URL = "http://localhost:3000";

export function testApp(options: { logger?: Logger; webDir?: string; publicUrl?: string } = {}) {
  const dataDir = join(mkdtempSync(join(tmpdir(), "kiste-test-")), "data");
  const db = openDb(dataDir);
  const blobs = createLocalBlobStore(join(dataDir, "blobs"));
  const app = createApp({
    logger: options.logger ?? pino({ level: "silent" }),
    db,
    blobs,
    uploadDir: join(dataDir, "uploads"),
    adminTokenHash: createHash("sha256").update(TEST_TOKEN).digest(),
    publicUrl: options.publicUrl ?? TEST_PUBLIC_URL,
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

  /** Lädt Bytes über PUT /blobs hoch und liefert den SHA-256. */
  async function upload(data: string | Uint8Array, mime = "application/octet-stream") {
    const res = await app.request("/api/v1/blobs", {
      method: "PUT",
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": mime },
      body: data,
    });
    if (res.status >= 300)
      throw new Error(`Upload fehlgeschlagen: ${res.status} ${await res.text()}`);
    return ((await res.json()) as { sha256: string }).sha256;
  }

  /**
   * Legt einen Benutzer direkt in der Datenbank an (die Verwaltung folgt mit M5) und liefert einen Fake-Browser
   * mit seinem Session-Cookie.
   */
  function user(handle: string, options: { isAdmin?: boolean; kind?: "human" | "agent" } = {}) {
    const id = newId();
    db.insert(schema.users)
      .values({
        id,
        handle,
        name: handle,
        kind: options.kind ?? "human",
        isAdmin: !!options.isAdmin,
      })
      .run();
    const cookie = `kiste_session=${createSession(db, id)}`;
    // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
    const request = async (method: string, path: string, body?: unknown): Promise<any> => {
      const res = await app.request(`/api/v1${path}`, {
        method,
        headers: { Cookie: cookie, Origin: TEST_PUBLIC_URL, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : undefined };
    };
    return { id, cookie, request };
  }

  const worker = createWorker({ db, handlers: versionJobHandlers(db, blobs), backoffMs: 0 });

  return { app, db, blobs, dataDir, api, upload, user, worker, drain: worker.drain };
}
