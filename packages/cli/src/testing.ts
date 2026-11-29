// Hilfen für Tests: eine `Runtime` mit Attrappen für Prozess und Netz, damit `run` ohne Kindprozess läuft.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { Asset, Me, Version } from "@kiste/api";
import { onTestFinished, vi } from "vitest";
import type { Runtime } from "./context.ts";
import { run } from "./run.ts";
import { stateFilePath } from "./state.ts";

export const SERVER = "http://kiste.test:3000";
/** Sieht aus wie ein API-Token; die Tests prüfen, dass es nirgends ausgegeben wird. */
export const TOKEN = "kiste_s3cr3t-T0ken_do-not-print";

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const ME_ADMIN = {
  auth: "admin",
  user: null,
  isAdmin: true,
  scopes: ["read", "write", "comment"],
  allProjects: true,
  projects: [{ id: "p1", slug: "space-boys", role: "project_admin" }],
  token: null,
} satisfies Me;

export const ME_TOKEN = {
  auth: "token",
  user: { id: "u1", handle: "bot", name: "Bot", kind: "agent", isAdmin: false },
  isAdmin: false,
  scopes: ["read"],
  allProjects: false,
  projects: [
    { id: "p1", slug: "space-boys", role: "editor" },
    { id: "p2", slug: "moon", role: "editor" },
  ],
  token: { id: "t1", name: "ci", prefix: "kiste_AbCd", expiresAt: null },
} satisfies Me;

export type Seen = { method: string; url: string; authorization: string | null };
type Handler = (request: Request) => Response | Promise<Response>;

/** `fetch`, das Anfragen nach `<METHODE> <Pfad>` an Handler verteilt und sie in `seen` aufzeichnet. */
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

/** Ein Server, der `/health` und `/auth/me` beantwortet (Standard: Version 0.0.0, Admin-Token). */
export function stubServer(options: { version?: string; me?: unknown; validToken?: string } = {}) {
  return stubFetch({
    "GET /api/v1/health": () => json({ status: "ok", version: options.version ?? "0.0.0" }),
    "GET /api/v1/auth/me": (request) =>
      options.validToken && request.headers.get("authorization") !== `Bearer ${options.validToken}`
        ? json({ error: { code: "unauthorized", message: "Nicht angemeldet" } }, 401)
        : json(options.me ?? ME_ADMIN),
  });
}

export const sha256Of = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

export const ASSET = {
  id: "a1",
  ref: "space/anker",
  projectId: "p1",
  projectSlug: "space",
  slug: "anker",
  name: "Anker",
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
  url: `${SERVER}/p/space/a/anker`,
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
      path: "anker.glb",
      sha256: sha256Of("anker"),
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
 * Wie `stubFetch`, nur dass die Handler die Anfrage samt Body bekommen und alle Anfragen (mit Body) in `requests`
 * stehen. Ein Handler, der nichts liefert, antwortet mit 404. Der Schlüssel `<METHODE> <Pfad>/*` gilt für alles, was
 * unter dem Pfad liegt (ein Teil mehr), wenn es keinen genaueren gibt. Wie das echte `fetch` sendet eine Anfrage mit
 * abgebrochenem Signal nichts und endet eine laufende, sobald ihr Signal abbricht, auch wenn der Handler nie antwortet.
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
    // Hat der Handler selbst abgebrochen (Strg+C mitten in der Anfrage), kommt kein „abort“-Ereignis mehr.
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
/** Der Hash, den die Attrappe `tusRoutes` für jeden fertigen tus-Upload meldet. */
export const TUS_BLOB_SHA = "b".repeat(64);

/**
 * Die Routen eines tus-Servers im Speicher (`POST/HEAD/PATCH /uploads`, dazu `PUT /blobs` für kleine Dateien), für
 * `recordingFetch`. `hooks` greifen nach dem n-ten angenommenen Abschnitt, lassen HEAD und PATCH wie bei abgerissener
 * Leitung scheitern (`down`) oder HEAD mit einem Status antworten (`headStatus`, der Server lehnt die Adresse ab).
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
        return json({ error: { code: "forbidden", message: "Nein" } }, hooks.headStatus);
      }
      const upload = uploads.get(idOf(r));
      if (!upload) return json({ error: { code: "not_found", message: "weg" } }, 404);
      return new Response(null, {
        headers: { "upload-offset": String(upload.offset), "upload-length": String(upload.length) },
      });
    },
    [`PATCH ${TUS_API}/uploads/*`]: (r) => {
      if (hooks.down) throw new TypeError("fetch failed");
      const upload = uploads.get(idOf(r));
      if (!upload) return json({ error: { code: "not_found", message: "weg" } }, 404);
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
 * Führt `run` aus, ohne die Wartezeiten zwischen Wiederholungen (bis zu einer Minute) abzuwarten: Die Zeit läuft nur
 * so schnell, wie `run` sie braucht. Echte Ein- und Ausgabe (Dateien) läuft normal weiter.
 */
export async function withFakeTime<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    let done = false;
    const result = run().finally(() => {
      done = true;
    });
    // Begrenzt nach echter Zeit (die Uhr `Date` läuft weiter), damit ein hängender Lauf den Test nicht endlos im
    // Hintergrund weiterdrehen lässt; eine Zahl von Schritten reichte nicht, denn Dateizugriffe brauchen echte Zeit.
    const giveUp = Date.now() + 120_000;
    while (!done && Date.now() < giveUp) await vi.advanceTimersByTimeAsync(1000);
    return await result;
  } finally {
    vi.useRealTimers();
  }
}

/** Leeres Verzeichnis, das nach dem Test verschwindet. */
export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kiste-cli-test-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type TestOptions = {
  /** Konfigurationsverzeichnis (`XDG_CONFIG_HOME`); Standard: ein neues leeres, zum Teilen zwischen Aufrufen. */
  dir?: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof globalThis.fetch;
  /** Inhalt von stdin; nicht-interaktiv, `""` wie ein geschlossenes stdin. */
  stdin?: string;
  homedir?: string | undefined;
  /** Bricht laufende Anfragen ab, wie Strg+C. */
  signal?: AbortSignal;
};

/**
 * Umgebung, in der die Anmeldung unter `<dir>/kiste/config.json` liegt: `XDG_CONFIG_HOME` gilt unter Linux und macOS,
 * `APPDATA` unter Windows (`configFilePath`).
 */
export const configHome = (dir: string) => ({ XDG_CONFIG_HOME: dir, APPDATA: dir });

/** Führt `kiste <argv>` mit Attrappen aus. */
export async function kiste(argv: string[], options: TestOptions = {}) {
  const dir = options.dir ?? tempDir();
  const stdout: string[] = [];
  const stderr: string[] = [];
  /** Zeilen auf stderr (`stderr: <Zeile>`) und Anfragen (`<METHODE> <Pfad>`) in der Reihenfolge, in der sie geschehen. */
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
      // Ohne neues `Request`: Das nähme einen Body als Stream an sich.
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
    /** Die Datei mit dem Stand angefangener Uploads (siehe `state.ts`); liegt unter `dir`, nie im echten Zuhause. */
    stateFile: stateFilePath(rt.env, rt.platform, rt.homedir),
  };
}
