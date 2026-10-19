// Hilfen für Tests: eine `Runtime` mit Attrappen für Prozess und Netz, damit `run` ohne Kindprozess läuft.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { Me } from "@kiste/api";
import { onTestFinished } from "vitest";
import type { Runtime } from "./context.ts";
import { run } from "./run.ts";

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
  projectIds: [],
  token: null,
} satisfies Me;

export const ME_TOKEN = {
  auth: "token",
  user: { id: "u1", handle: "bot", name: "Bot", kind: "agent", isAdmin: false },
  isAdmin: false,
  scopes: ["read"],
  projectIds: ["p1", "p2"],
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
};

/** Führt `kiste <argv>` mit Attrappen aus. */
export async function kiste(argv: string[], options: TestOptions = {}) {
  const dir = options.dir ?? tempDir();
  const stdout: string[] = [];
  const stderr: string[] = [];
  const rt: Runtime = {
    env: { XDG_CONFIG_HOME: dir, ...options.env },
    stdin: Readable.from(options.stdin === undefined ? [] : [options.stdin]),
    stdout: { write: (chunk) => stdout.push(chunk) },
    stderr: { write: (chunk) => stderr.push(chunk) },
    fetch: options.fetch ?? stubServer().fetch,
    platform: process.platform,
    homedir: "homedir" in options ? options.homedir : dir,
  };
  const code = await run(argv, rt);
  return {
    code,
    dir,
    stdout: stdout.join(""),
    stderr: stderr.join(""),
    configFile: join(dir, "kiste", "config.json"),
  };
}
