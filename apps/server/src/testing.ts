// Hilfen für Tests: App mit frischer Datenbank und bekanntem Admin-Token.
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId, TOKEN_SCOPES, type TokenScope } from "@kiste/core";
import { createAgent, createApiToken, createSession, openDb, schema } from "@kiste/core/db";
import { createWorker, versionJobHandlers } from "@kiste/core/jobs";
import { createLocalBlobStore } from "@kiste/core/storage";
import { type Logger, pino } from "pino";
import { createApp } from "./app.ts";

export const TEST_TOKEN = "test-token-0123456789";
export const TEST_PUBLIC_URL = "http://localhost:3000";

/** Body einer Antwort: JSON geparst, sonst Text (z. B. von tus), leer `undefined`. */
async function bodyOf(res: Response) {
  const text = await res.text();
  if (!text) return undefined;
  return res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text;
}

export function testApp(
  options: {
    logger?: Logger;
    webDir?: string;
    cliBundle?: string;
    publicUrl?: string;
    maxUploadBytes?: number;
  } = {},
) {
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
    maxUploadBytes: options.maxUploadBytes,
    webDir: options.webDir,
    cliBundle: options.cliBundle,
  });

  /** JSON-Request an /api/v1 mit Token; liefert Status und geparsten Body. */
  // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten; Aufrufer können T angeben.
  async function api<T = any>(method: string, path: string, body?: unknown) {
    const res = await app.request(`/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await bodyOf(res)) as T, res };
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
      return { status: res.status, body: await bodyOf(res) };
    };
    return { id, cookie, request };
  }

  /** Client, der `token` als Bearer schickt; `raw` für Anfragen ohne JSON (Uploads, HEAD). */
  function bearer(token: string) {
    // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
    const request = async (method: string, path: string, body?: unknown): Promise<any> => {
      const res = await app.request(`/api/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await bodyOf(res), res };
    };
    const raw = (path: string, init: RequestInit = {}) =>
      app.request(`/api/v1${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
      });
    return { token, request, raw };
  }

  /** Legt einen Agenten an, wie `POST /agents`. */
  const agent = (handle: string) => createAgent(db, { handle, name: handle });

  /** Legt ein API-Token für `userId` an (Standard: alle Scopes, alle Projekte) und liefert einen Client dafür. */
  function token(
    userId: string,
    options: { scopes?: TokenScope[]; projects?: string[]; expiresAt?: Date; name?: string } = {},
  ) {
    const created = createApiToken(db, {
      userId,
      name: options.name ?? "test",
      scopes: options.scopes ?? [...TOKEN_SCOPES],
      projects: options.projects,
      expiresAt: options.expiresAt,
    });
    return { id: created.apiToken.id, ...bearer(created.token) };
  }

  const worker = createWorker({ db, handlers: versionJobHandlers(db, blobs), backoffMs: 0 });

  return {
    app,
    db,
    blobs,
    dataDir,
    api,
    upload,
    user,
    agent,
    token,
    bearer,
    worker,
    drain: worker.drain,
  };
}
