// Test helpers: app with a fresh database and a known admin token.
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGENT_TOKEN_SCOPES,
  newId,
  type ProjectRole,
  TOKEN_SCOPES,
  type TokenScope,
} from "@kiste/core";
import {
  createAgent,
  createApiToken,
  createSession,
  getProject,
  getUser,
  openDb,
  schema,
  setMember,
} from "@kiste/core/db";
import { createWorker, versionJobHandlers } from "@kiste/core/jobs";
import { createLocalBlobStore } from "@kiste/core/storage";
import { type Logger, pino } from "pino";
import { createApp } from "./app.ts";
import { createPasswordGuard } from "./auth.ts";
import { presignSecret } from "./presign.ts";

export const TEST_TOKEN = "test-token-0123456789";
export const TEST_PUBLIC_URL = "http://localhost:3000";

/**
 * A request to a route of the scope table (keys as in `ROUTE_ACCESS`), with placeholders for the parameters
 * (version 1, file `a.txt`, otherwise `x`); `object` replaces the parameter that names the object with a project (rule
 * `path`, see `pathObject`). Mutating methods get `{}` as body.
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

/** Body of a response: parsed JSON, otherwise text (e.g. from tus), empty `undefined`. */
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
    /** `null`: without KISTE_PUBLIC_URL, the address follows the request. */
    publicUrl?: string | null;
    maxUploadBytes?: number;
    auditRetention?: { eventsDays: number; accessDays: number };
    /** Default `false`: the other tests run without the cleanup run, which would otherwise hit databases already closed. */
    auditPrune?: boolean;
  } = {},
) {
  const dataDir = join(mkdtempSync(join(tmpdir(), "kiste-test-")), "data");
  const db = openDb(dataDir);
  const blobs = createLocalBlobStore(join(dataDir, "blobs"));
  /** The app's guard, so tests can call `reset` like the link routes later. */
  const guard = createPasswordGuard(db);
  const app = createApp({
    logger: options.logger ?? pino({ level: "silent" }),
    db,
    blobs,
    uploadDir: join(dataDir, "uploads"),
    adminTokenHash: createHash("sha256").update(TEST_TOKEN).digest(),
    presignSecret: presignSecret(dataDir, db).secret,
    publicUrl: options.publicUrl === null ? undefined : (options.publicUrl ?? TEST_PUBLIC_URL),
    maxUploadBytes: options.maxUploadBytes,
    webDir: options.webDir,
    cliBundle: options.cliBundle,
    passwordGuard: guard,
    auditRetention: options.auditRetention,
    auditPrune: options.auditPrune ?? false,
  });

  /** JSON request to /api/v1 with a token; returns status and parsed body. */
  // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses; callers can pass T.
  async function api<T = any>(method: string, path: string, body?: unknown) {
    const res = await app.request(`/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await bodyOf(res)) as T, res };
  }

  /**
   * Uploads bytes via PUT /blobs and returns the SHA-256; by default with the admin token, with `as` as that user's
   * session (`cookie`) or token. Whoever attaches a blob must be able to read it (#34): upload as the acting client.
   */
  async function upload(
    data: string | Uint8Array,
    mime = "application/octet-stream",
    as?: { cookie: string } | { token: string },
  ) {
    const auth =
      as === undefined
        ? { Authorization: `Bearer ${TEST_TOKEN}` }
        : "cookie" in as
          ? { Cookie: as.cookie, Origin: TEST_PUBLIC_URL }
          : { Authorization: `Bearer ${as.token}` };
    const res = await app.request("/api/v1/blobs", {
      method: "PUT",
      headers: { ...auth, "Content-Type": mime },
      body: data,
    });
    if (res.status >= 300) throw new Error(`Upload failed: ${res.status} ${await res.text()}`);
    return ((await res.json()) as { sha256: string }).sha256;
  }

  /** ID of an existing project (ID or slug); an unknown one is a bug in the test, not a `DomainError`. */
  function projectIdOf(idOrSlug: string) {
    try {
      return getProject(db, idOrSlug).id;
    } catch {
      throw new Error(
        `Test helper: project "${idOrSlug}" does not exist; create the project first, then join (user(…, { projects }) or join)`,
      );
    }
  }

  /**
   * Makes a human join an existing project (ID or slug) with `role` or changes their role, via `setMember`
   * (repeatable). For humans created before the project, and for tests that change the role.
   */
  function joinProject(member: string | { id: string }, project: string, role: ProjectRole) {
    const userId = typeof member === "string" ? member : member.id;
    const row = db.$client.prepare("SELECT kind FROM users WHERE id = ?").get(userId) as
      | { kind: string }
      | undefined;
    const kind = row?.kind;
    if (kind !== "human") {
      throw new Error(
        `Test helper: only humans join projects, ${kind === "agent" ? "agents are not members" : `user ${userId} does not exist`}`,
      );
    }
    setMember(db, { projectId: projectIdOf(project), userId, role });
  }

  /**
   * Creates a user directly in the database and returns a fake browser with their session cookie. `projects` (slug or
   * ID of an existing project → role) makes a human join; without `projects` no membership is created, so a forgotten
   * join shows up as soon as roles apply (ADR 0016).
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
        `Test helper: user("${handle}") is an agent; agents are not project members, so no \`projects\``,
      );
    }
    // Resolve all projects first, so an unknown one leaves no half-created user behind.
    const memberships = Object.entries(options.projects ?? {}).map(
      ([project, role]) => [projectIdOf(project), role] as const,
    );
    const id = newId();
    db.insert(schema.users)
      .values({ id, handle, name: handle, kind, isAdmin: !!options.isAdmin })
      .run();
    for (const [projectId, role] of memberships) setMember(db, { projectId, userId: id, role });
    const cookie = `kiste_session=${createSession(db, id)}`;
    // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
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

  /** Client that sends `token` as bearer; `raw` for requests without JSON (uploads, HEAD). */
  function bearer(token: string) {
    // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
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

  /** Creates an agent, like `POST /agents`. */
  const agent = (handle: string) => createAgent(db, { handle, name: handle });

  /**
   * Creates an API token for `userId` (default: all scopes the user can have, i.e. without `verdict` for an agent; all
   * projects) and returns a client for it.
   */
  function token(
    userId: string,
    options: { scopes?: TokenScope[]; projects?: string[]; expiresAt?: Date; name?: string } = {},
  ) {
    const created = createApiToken(db, {
      userId,
      name: options.name ?? "test",
      scopes:
        options.scopes ??
        (getUser(db, userId).kind === "agent" ? [...AGENT_TOKEN_SCOPES] : [...TOKEN_SCOPES]),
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
