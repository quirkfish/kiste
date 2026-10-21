// Hilfen für Tests: App mit frischer Datenbank und bekanntem Admin-Token.
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId, type ProjectRole, TOKEN_SCOPES, type TokenScope } from "@kiste/core";
import {
  createAgent,
  createApiToken,
  createSession,
  getProject,
  openDb,
  schema,
  setMember,
} from "@kiste/core/db";
import { createWorker, versionJobHandlers } from "@kiste/core/jobs";
import { createLocalBlobStore } from "@kiste/core/storage";
import { type Logger, pino } from "pino";
import { createApp } from "./app.ts";
import { createPasswordGuard } from "./auth.ts";

export const TEST_TOKEN = "test-token-0123456789";
export const TEST_PUBLIC_URL = "http://localhost:3000";

/**
 * Ein Request auf eine Route der Scope-Tabelle (Schlüssel wie in `ROUTE_ACCESS`), mit Platzhaltern für die Parameter
 * (Version 1, Datei `a.txt`, sonst `x`); `object` ersetzt den Parameter, der das Objekt mit Projekt nennt (Regel
 * `path`, siehe `pathObject`). Ändernde Methoden bekommen `{}` als Body.
 */
export function requestFor(key: string, object?: string) {
  const [registered = "", path = ""] = key.split(" ");
  const method = registered === "ALL" ? (path.endsWith("*") ? "PATCH" : "POST") : registered;
  const segments = path.split("/");
  if (object !== undefined) segments[4] = encodeURIComponent(object);
  const filled = segments
    .join("/")
    .replace(/^\/api\/v1/, "")
    .replace(/:n\{[^}]+\}/g, "1")
    .replace(/:n\b/g, "1")
    .replace(/:path\{[^}]+\}/g, "a.txt")
    .replace(/:\w+/g, "x")
    .replace(/\*$/, "x");
  return { method, path: filled, body: method === "GET" ? undefined : {} };
}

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
    auditRetention?: { eventsDays: number; accessDays: number };
    /** Standard `false`: Die übrigen Tests laufen ohne Aufräumlauf, der sonst auf schon geschlossene Datenbanken träfe. */
    auditPrune?: boolean;
  } = {},
) {
  const dataDir = join(mkdtempSync(join(tmpdir(), "kiste-test-")), "data");
  const db = openDb(dataDir);
  const blobs = createLocalBlobStore(join(dataDir, "blobs"));
  /** Der Guard der App, damit Tests `reset` aufrufen können wie später die Link-Routen. */
  const guard = createPasswordGuard(db);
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
    passwordGuard: guard,
    auditRetention: options.auditRetention,
    auditPrune: options.auditPrune ?? false,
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

  /** ID eines vorhandenen Projekts (ID oder Slug); ein unbekanntes ist ein Fehler im Test, kein `DomainError`. */
  function projectIdOf(idOrSlug: string) {
    try {
      return getProject(db, idOrSlug).id;
    } catch {
      throw new Error(
        `Testhilfe: Projekt „${idOrSlug}“ gibt es nicht; erst das Projekt anlegen, dann beitreten (user(…, { projects }) oder join)`,
      );
    }
  }

  /**
   * Lässt einen Menschen einem vorhandenen Projekt (ID oder Slug) mit `role` beitreten oder ändert seine Rolle, über
   * `setMember` (wiederholbar). Für Menschen, die vor dem Projekt entstehen, und für Tests, die die Rolle ändern.
   */
  function joinProject(member: string | { id: string }, project: string, role: ProjectRole) {
    const userId = typeof member === "string" ? member : member.id;
    const row = db.$client.prepare("SELECT kind FROM users WHERE id = ?").get(userId) as
      | { kind: string }
      | undefined;
    const kind = row?.kind;
    if (kind !== "human") {
      throw new Error(
        `Testhilfe: nur Menschen treten Projekten bei, ${kind === "agent" ? "Agenten sind keine Mitglieder" : `Benutzer ${userId} gibt es nicht`}`,
      );
    }
    setMember(db, { projectId: projectIdOf(project), userId, role });
  }

  /**
   * Legt einen Benutzer direkt in der Datenbank an und liefert einen Fake-Browser mit seinem Session-Cookie. `projects`
   * (Slug oder ID eines vorhandenen Projekts → Rolle) lässt einen Menschen beitreten; ohne `projects` entsteht keine
   * Mitgliedschaft, damit ein vergessener Beitritt auffällt, sobald die Rollen gelten (ADR 0016).
   */
  function user(
    handle: string,
    options: {
      isAdmin?: boolean;
      kind?: "human" | "agent";
      projects?: Record<string, ProjectRole>;
    } = {},
  ) {
    const kind = options.kind ?? "human";
    if (options.projects && kind === "agent") {
      throw new Error(
        `Testhilfe: user("${handle}") ist ein Agent; Agenten sind keine Projektmitglieder, also kein \`projects\``,
      );
    }
    // Erst alle Projekte auflösen, damit ein unbekanntes keinen halb angelegten Benutzer hinterlässt.
    const memberships = Object.entries(options.projects ?? {}).map(
      ([project, role]) => [projectIdOf(project), role] as const,
    );
    const id = newId();
    db.insert(schema.users)
      .values({ id, handle, name: handle, kind, isAdmin: !!options.isAdmin })
      .run();
    for (const [projectId, role] of memberships) setMember(db, { projectId, userId: id, role });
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
    guard,
    dataDir,
    api,
    upload,
    user,
    join: joinProject,
    agent,
    token,
    bearer,
    worker,
    drain: worker.drain,
  };
}
