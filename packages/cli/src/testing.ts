// Test helpers: a `Runtime` with fakes for process and network, so that `run` runs without a child process.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { Asset, Me, Version } from "@quirkfish/kiste-api";
import { onTestFinished, vi } from "vitest";
import type { Runtime } from "./context.ts";
import { run } from "./run.ts";
import { stateFilePath } from "./state.ts";

export const SERVER = "http://kiste.test:3000";
/** Looks like an API token; the tests check that it is never printed. */
export const TOKEN = "kiste_s3cr3t-T0ken_do-not-print";

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const ME_ADMIN = {
  auth: "admin",
  user: null,
  isAdmin: true,
  scopes: ["read", "write", "comment"],
  allProjects: true,
  projects: [{ id: "p1", slug: "moonbase", role: "project_admin" }],
  token: null,
} satisfies Me;

export const ME_TOKEN = {
  auth: "token",
  user: { id: "u1", handle: "bot", name: "Bot", kind: "agent", isAdmin: false },
  isAdmin: false,
  scopes: ["read"],
  allProjects: false,
  projects: [
    { id: "p1", slug: "moonbase", role: "editor" },
    { id: "p2", slug: "moon", role: "editor" },
  ],
  token: { id: "t1", name: "ci", prefix: "kiste_AbCd", expiresAt: null },
} satisfies Me;

export type Seen = { method: string; url: string; authorization: string | null };
type Handler = (request: Request) => Response | Promise<Response>;

/** A `fetch` that dispatches requests by `<METHOD> <path>` to handlers and records them in `seen`. */
export function stubFetch(routes: Record<string, Handler>) {
  const seen: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    seen.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.get("authorization"),
    });
    const handler = routes[`${request.method} ${new URL(request.url).pathname}`];
    return handler ? handler(request) : json({ error: { code: "not_found", message: "x" } }, 404);
  };
  return { fetch, seen };
}

/** A server that answers `/health` and `/auth/me` (default: version 0.0.0, admin token). */
export function stubServer(options: { version?: string; me?: unknown; validToken?: string } = {}) {
  return stubFetch({
    "GET /api/v1/health": () => json({ status: "ok", version: options.version ?? "0.0.0" }),
    "GET /api/v1/auth/me": (request) =>
      options.validToken && request.headers.get("authorization") !== `Bearer ${options.validToken}`
        ? json({ error: { code: "unauthorized", message: "Not logged in" } }, 401)
        : json(options.me ?? ME_ADMIN),
  });
}

export const sha256Of = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

export const ASSET = {
  id: "a1",
  ref: "space/anchor",
  projectId: "p1",
  projectSlug: "space",
  slug: "anchor",
  name: "Anchor",
  description: "",
  kind: "asset",
  type: "model",
  typeAuto: true,
  tags: [],
  status: "draft",
  currentVersion: 2,
  openComments: 0,
  usage: { state: "never", versions: [], modified: false },
  deletedAt: null,
  deletionSuggestion: null,
  needed: null,
  archivedAt: null,
  createdAt: "2026-10-19T10:00:00.000Z",
  updatedAt: "2026-10-19T11:30:00.000Z",
  url: `${SERVER}/p/space/a/anchor`,
} satisfies Asset;

export const VERSION = {
  id: "v2",
  assetId: "a1",
  number: 2,
  note: "",
  status: "draft",
  metadata: {},
  provenance: {},
  createdBy: null,
  creator: null,
  createdAt: "2026-10-19T11:30:00.000Z",
  files: [
    {
      path: "anchor.glb",
      sha256: sha256Of("anchor"),
      role: "main",
      size: 5,
      mime: "model/gltf-binary",
    },
  ],
} satisfies Version;

export type Recorded = {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: Buffer;
};

/**
 * Like `stubFetch`, except that the handlers get the request including its body and all requests (with body) are in
 * `requests`. A handler that returns nothing answers 404. The key `<METHOD> <path>/*` applies to everything below the
 * path (one more segment) if there is no more specific one. Like the real `fetch`, a request with an aborted signal
 * sends nothing, and a running one ends as soon as its signal aborts, even if the handler never answers.
 */
export function recordingFetch(
  routes: Record<string, (request: Recorded) => Response | Promise<Response>>,
) {
  const requests: Recorded[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const signal = init?.signal ?? request.signal;
    if (signal.aborted) throw signal.reason;
    const url = new URL(request.url);
    const recorded: Recorded = {
      method: request.method,
      path: url.pathname,
      query: url.searchParams,
      headers: request.headers,
      body: request.body ? Buffer.from(await request.arrayBuffer()) : Buffer.alloc(0),
    };
    requests.push(recorded);
    const handler =
      routes[`${request.method} ${url.pathname}`] ??
      routes[`${request.method} ${url.pathname.replace(/[^/]+$/, "*")}`];
    const answer = Promise.resolve(
      handler ? handler(recorded) : json({ error: { code: "not_found", message: "x" } }, 404),
    );
    // If the handler aborted itself (Ctrl+C in the middle of the request), no "abort" event follows.
    if (signal.aborted) throw signal.reason;
    return Promise.race([
      answer,
      new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      ),
    ]);
  };
  return { fetch, requests };
}

const TUS_API = "/api/v1";
/** The hash the fake `tusRoutes` reports for every finished tus upload. */
export const TUS_BLOB_SHA = "b".repeat(64);

/**
 * The routes of an in-memory tus server (`POST/HEAD/PATCH /uploads`, plus `PUT /blobs` for small files), for
 * `recordingFetch`. `hooks` run after the n-th accepted chunk, make HEAD and PATCH fail as on a dropped connection
 * (`down`) or make HEAD answer with a status (`headStatus`, the server rejects the URL).
 */
export function tusRoutes() {
  const uploads = new Map<string, { offset: number; length: number }>();
  const hooks = {
    onPatch: (_n: number) => {},
    down: false,
    headStatus: undefined as number | undefined,
  };
  let created = 0;
  let patches = 0;
  const idOf = (request: Recorded) => request.path.split("/").pop() ?? "";
  const routes: Record<string, (request: Recorded) => Response | Promise<Response>> = {
    [`POST ${TUS_API}/uploads`]: (r) => {
      const id = `u${++created}`;
      uploads.set(id, { offset: 0, length: Number(r.headers.get("upload-length")) });
      return new Response(null, { status: 201, headers: { location: `${TUS_API}/uploads/${id}` } });
    },
    [`HEAD ${TUS_API}/uploads/*`]: (r) => {
      if (hooks.down) throw new TypeError("fetch failed");
      if (hooks.headStatus) {
        return json({ error: { code: "forbidden", message: "No" } }, hooks.headStatus);
      }
      const upload = uploads.get(idOf(r));
      if (!upload) return json({ error: { code: "not_found", message: "gone" } }, 404);
      return new Response(null, {
        headers: { "upload-offset": String(upload.offset), "upload-length": String(upload.length) },
      });
    },
    [`PATCH ${TUS_API}/uploads/*`]: (r) => {
      if (hooks.down) throw new TypeError("fetch failed");
      const upload = uploads.get(idOf(r));
      if (!upload) return json({ error: { code: "not_found", message: "gone" } }, 404);
      if (Number(r.headers.get("upload-offset")) !== upload.offset)
        return new Response(null, { status: 409 });
      upload.offset += r.body.length;
      hooks.onPatch(++patches);
      return new Response(null, {
        status: 204,
        headers: {
          "upload-offset": String(upload.offset),
          ...(upload.offset === upload.length ? { "kiste-blob-sha256": TUS_BLOB_SHA } : {}),
        },
      });
    },
    [`PUT ${TUS_API}/blobs`]: (r) =>
      json({ sha256: "c".repeat(64), size: r.body.length, mime: "application/octet-stream" }, 201),
  };
  return { routes, uploads, hooks };
}

/**
 * Runs `run` without waiting for the delays between retries (up to a minute): time only passes as fast as `run` needs
 * it. Real I/O (files) runs normally.
 */
export async function withFakeTime<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    let done = false;
    const result = run().finally(() => {
      done = true;
    });
    // Limited by real time (the `Date` clock keeps running), so that a hanging run does not keep spinning in the
    // background forever; a number of steps was not enough, because file access takes real time.
    const giveUp = Date.now() + 120_000;
    while (!done && Date.now() < giveUp) await vi.advanceTimersByTimeAsync(1000);
    return await result;
  } finally {
    vi.useRealTimers();
  }
}

/** An empty directory that disappears after the test. */
export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kiste-cli-test-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type TestOptions = {
  /** Config directory (`XDG_CONFIG_HOME`); default: a new empty one, to share between calls. */
  dir?: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof globalThis.fetch;
  /** Content of stdin; non-interactive, `""` like a closed stdin. */
  stdin?: string;
  homedir?: string | undefined;
  /** Cancels running requests, like Ctrl+C. */
  signal?: AbortSignal;
};

/**
 * An environment in which the login is stored under `<dir>/kiste/config.json`: `XDG_CONFIG_HOME` applies on Linux and
 * macOS, `APPDATA` on Windows (`configFilePath`).
 */
export const configHome = (dir: string) => ({ XDG_CONFIG_HOME: dir, APPDATA: dir });

/** Runs `kiste <argv>` with fakes. */
export async function kiste(argv: string[], options: TestOptions = {}) {
  const dir = options.dir ?? tempDir();
  const stdout: string[] = [];
  const stderr: string[] = [];
  /** Lines on stderr (`stderr: <line>`) and requests (`<METHOD> <path>`) in the order in which they happen. */
  const timeline: string[] = [];
  const fetch = options.fetch ?? stubServer().fetch;
  const rt: Runtime = {
    env: { ...configHome(dir), ...options.env },
    stdin: Readable.from(options.stdin === undefined ? [] : [options.stdin]),
    stdout: { write: (chunk) => stdout.push(chunk) },
    stderr: {
      write: (chunk) => {
        stderr.push(chunk);
        for (const line of chunk.split("\n")) if (line !== "") timeline.push(`stderr: ${line}`);
      },
    },
    fetch: (input, init) => {
      // Without a new `Request`: it would take over a body stream.
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      const url = input instanceof Request ? input.url : String(input);
      timeline.push(`${method.toUpperCase()} ${new URL(url).pathname}`);
      return fetch(input, init);
    },
    platform: process.platform,
    homedir: "homedir" in options ? options.homedir : dir,
    signal: options.signal,
  };
  const code = await run(argv, rt);
  return {
    code,
    dir,
    stdout: stdout.join(""),
    stderr: stderr.join(""),
    timeline,
    configFile: join(dir, "kiste", "config.json"),
    /** The file with the state of started uploads (see `state.ts`); lies under `dir`, never in the real home. */
    stateFile: stateFilePath(rt.env, rt.platform, rt.homedir),
  };
}
