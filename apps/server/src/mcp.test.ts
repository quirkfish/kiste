// Der MCP-Endpunkt (F-63, #56) mit dem MCP-Client des SDK, ohne Netzwerk: Der Client schickt seine Requests an
// `app.fetch`. Über echtes HTTP mit `curl`-artigem Upload: `mcp.e2e.test.ts`.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { minRole, PROJECT_COLORS, TOKEN_SCOPES, type TokenScope } from "@kiste/core";
import { createComment } from "@kiste/core/db";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, afterEach, describe, expect, test } from "vitest";
import { APP_SHELL_CSP } from "./app.ts";
import { HINTS } from "./mcp-tools.ts";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "./testing.ts";

const png = readFileSync(
  new URL("../../../packages/core/test/fixtures/comfyui.png", import.meta.url),
);

const TOOLS = [
  "add_candidates",
  "add_comment",
  "create_asset",
  "create_candidate_set",
  "create_project",
  "get_asset",
  "get_download_url",
  "list_comments",
  "list_open_feedback",
  "list_versions",
  "resolve_comment",
  "search_assets",
  "set_built",
  "set_favorite",
  "set_needed",
  "set_status",
  "suggest_deletion",
  "update_asset",
  "upload_rendition",
  "upload_version",
];

/** Ein gültiger erster Request eines MCP-Clients, für Requests ohne SDK. */
const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
});
const MCP_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

const apps: ReturnType<typeof testApp>[] = [];
const clients: Client[] = [];
const webDir = mkdtempSync(join(tmpdir(), "kiste-mcp-web-"));
writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Kiste</title>");

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

afterAll(() => {
  for (const t of apps) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
  rmSync(webDir, { recursive: true, force: true });
});

const errorCode = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

/** Pfad und Query einer absoluten URL, für `app.request`. */
const local = (url: string) => {
  const { pathname, search } = new URL(url);
  return pathname + search;
};

/**
 * Projekt Space Boys, der Agent `comfy-bot` mit einem Token (Standard: alle Scopes, alle Projekte) und `mcp`, das einen
 * MCP-Client mit einem Token verbindet.
 */
async function setup(options: Parameters<typeof testApp>[0] = {}) {
  const t = testApp(options);
  apps.push(t);
  const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
  const bot = t.agent("comfy-bot");

  async function mcp(token: string) {
    const client = new Client({ name: "kiste-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${TEST_PUBLIC_URL}/mcp`), {
        fetch: async (url, init) => t.app.fetch(new Request(url, init)),
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    clients.push(client);
    /**
     * Ruft ein Werkzeug auf; `value` ist das JSON-Ergebnis, `error` der Text eines Fehlers und `partial` das Ergebnis
     * eines Teilerfolgs (zweiter Inhalt eines Fehlers).
     */
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      const [content, extra] = result.content as { type: string; text: string }[];
      if (!content) throw new Error(`${name}: leere Antwort`);
      // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Ergebnisse.
      const parse = (json: string) => JSON.parse(json) as any;
      return result.isError
        ? { error: content.text, partial: extra && parse(extra.text) }
        : { value: parse(content.text) };
    };
    /** Ergebnis eines Werkzeugs, das gelingen muss. */
    const ok = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await call(name, args);
      expect(result.error, name).toBeUndefined();
      return result.value;
    };
    /** Fehlertext eines Werkzeugs, das scheitern muss. */
    const fails = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await call(name, args);
      expect(result.value, name).toBeUndefined();
      return result.error ?? "";
    };
    return { client, call, ok, fails };
  }

  /** Token für den Agenten und ein MCP-Client damit. */
  const agentMcp = (options: { scopes?: TokenScope[]; projects?: string[] } = {}) =>
    mcp(t.token(bot.id, options).token);

  /** PUT an eine vorsignierte URL wie `curl -T`: ohne Anmeldung und Content-Type. */
  const put = (url: string, body: Uint8Array | string) =>
    t.app.request(local(url), { method: "PUT", body });

  return { ...t, project, bot, mcp, agentMcp, put };
}

/** Zwei Millisekunden warten: Offenes Feedback meldet nur, was vor dem Abruf geschah (siehe feedback.test.ts). */
const tick = () => sleep(2);

type Setup = Awaited<ReturnType<typeof setup>>;

/** Der Agent legt das Set `space-boys/anker-lauf` mit `n` Kandidaten an (Nummern 1 bis n); dazu die IDs der Kandidaten. */
async function setWithCandidates(
  t: Setup,
  ok: Awaited<ReturnType<Setup["agentMcp"]>>["ok"],
  n: number,
) {
  const set = await ok("create_candidate_set", { project: "space-boys", name: "Anker-Lauf" });
  const sha = await t.upload(png, "image/png");
  const added = await t.token(t.bot.id).request("POST", `/candidate-sets/${set.id}/candidates`, {
    candidates: Array.from({ length: n }, (_, i) => ({
      files: [{ path: `${i + 1}.png`, sha256: sha, role: "main" }],
    })),
  });
  expect(added.status).toBe(201);
  return { set, ids: added.body.items.map((c: { id: string }) => c.id) as string[] };
}

describe("Endpunkt /mcp", () => {
  test("Cookie ohne Bearer → 401, auch mit eigenem Origin; ungültiges Token → 401", async () => {
    const t = await setup();
    const rainer = t.user("rainer", { isAdmin: true });
    for (const headers of [
      { Cookie: rainer.cookie, Origin: TEST_PUBLIC_URL },
      { Cookie: rainer.cookie },
      // Ein gültiges Cookie rettet kein ungültiges Token.
      {
        Cookie: rainer.cookie,
        Origin: TEST_PUBLIC_URL,
        Authorization: "Bearer kiste_gibt-es-nicht",
      },
      {},
      { Authorization: "Bearer kiste_gibt-es-nicht" },
      { Authorization: `Basic ${Buffer.from("rainer:x").toString("base64")}` },
    ]) {
      const res = await t.app.request("/mcp", {
        method: "POST",
        headers: { ...MCP_HEADERS, ...headers },
        body: INITIALIZE,
      });
      expect(res.status, JSON.stringify(headers)).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe('Bearer realm="kiste"');
      expect(await errorCode(res)).toBe("unauthorized");
    }
    // Auch der SDK-Client scheitert beim Verbinden.
    await expect(t.mcp("kiste_gibt-es-nicht")).rejects.toThrow();
  });

  test("ein widerrufenes Token kommt nicht mehr hinein", async () => {
    const t = await setup();
    const token = t.token(t.bot.id);
    const { ok } = await t.mcp(token.token);
    await ok("search_assets");
    await t.api("POST", `/agents/${t.bot.id}/tokens/${token.id}/revoke`);
    const res = await t.app.request("/mcp", {
      method: "POST",
      headers: { ...MCP_HEADERS, Authorization: `Bearer ${token.token}` },
      body: INITIALIZE,
    });
    expect(res.status).toBe(401);
  });

  test("Admin-Token → 403 api_token_required", async () => {
    const t = await setup();
    const res = await t.app.request("/mcp", {
      method: "POST",
      headers: { ...MCP_HEADERS, Authorization: `Bearer ${TEST_TOKEN}` },
      body: INITIALIZE,
    });
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("api_token_required");
  });

  test("ohne Sitzung nur POST: GET und DELETE → 405", async () => {
    const t = await setup();
    const { token } = t.token(t.bot.id);
    for (const method of ["GET", "DELETE", "PUT"]) {
      const res = await t.app.request("/mcp", {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
      });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
    // Erst die Anmeldung, dann die Methode; auch ein CORS-Preflight bekommt 401 und keine CORS-Header.
    expect((await t.app.request("/mcp")).status).toBe(401);
    const preflight = await t.app.request("/mcp", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
    });
    expect(preflight.status).toBe(401);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("Body über 2 MB → 413, bevor etwas geparst wird", async () => {
    const t = await setup();
    const { token } = t.token(t.bot.id);
    const big = JSON.stringify({ ...JSON.parse(INITIALIZE), padding: "x".repeat(2 * 1024 * 1024) });
    const res = await t.app.request("/mcp", {
      method: "POST",
      headers: { ...MCP_HEADERS, Authorization: `Bearer ${token}` },
      body: big,
    });
    expect(res.status).toBe(413);
  });

  test("geht vor dem SPA-Fallback: JSON, nie index.html, ohne CSP der App-Shell", async () => {
    const t = await setup({ webDir });
    const { token } = t.token(t.bot.id);
    const ok = await t.app.request("/mcp", {
      method: "POST",
      headers: { ...MCP_HEADERS, Authorization: `Bearer ${token}` },
      body: INITIALIZE,
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("application/json");
    const initialized = (await ok.json()) as { result: { serverInfo: { name: string } } };
    expect(initialized.result.serverInfo.name).toBe("kiste");
    for (const res of [
      ok,
      await t.app.request("/mcp"),
      await t.app.request("/mcp", { headers: { Authorization: `Bearer ${token}` } }),
    ]) {
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("content-security-policy")).toBeNull();
    }
    // Die Web-App hat ihre CSP weiterhin.
    expect((await t.app.request("/")).headers.get("content-security-policy")).toBe(APP_SHELL_CSP);
  });

  test("/.well-known/ → 404 als JSON, nie die App-Shell (OAuth-Suche von MCP-Clients nach einem 401)", async () => {
    const t = await setup({ webDir });
    for (const [method, path] of [
      ["GET", "/.well-known/oauth-protected-resource"],
      ["GET", "/.well-known/oauth-protected-resource/mcp"],
      ["GET", "/.well-known/oauth-authorization-server"],
      ["GET", "/.well-known/openid-configuration"],
      ["POST", "/.well-known/oauth-authorization-server"],
      ["GET", "/.well-known/"],
      ["GET", "/.well-known"],
    ] as const) {
      const res = await t.app.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("content-security-policy")).toBeNull();
      expect(await errorCode(res)).toBe("not_found");
    }
    // Der 401 von /mcp bleibt eine schlichte Bearer-Aufforderung, ohne Verweis auf OAuth-Metadaten.
    const res = await t.app.request("/mcp", {
      method: "POST",
      headers: MCP_HEADERS,
      body: INITIALIZE,
    });
    expect(res.headers.get("www-authenticate")).toBe('Bearer realm="kiste"');
  });

  test("listet genau die Werkzeuge des Issues, alle mit Beschreibung, keine Verwaltung", async () => {
    const t = await setup();
    const { client } = await t.agentMcp();
    expect(client.getServerVersion()?.name).toBe("kiste");
    expect(client.getInstructions()).toContain("curl -sS --fail-with-body -T");
    expect(client.getInstructions()).toContain("list_comments");
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(TOOLS);
    for (const tool of tools) {
      expect(tool.description, tool.name).toBeTruthy();
      const properties = Object.entries(tool.inputSchema.properties ?? {});
      for (const [name, schema] of properties) {
        expect(
          (schema as { description?: string }).description,
          `${tool.name}.${name}`,
        ).toBeTruthy();
      }
    }
    const upload = tools.find((tool) => tool.name === "upload_version");
    expect(upload?.description).toContain('curl -sS --fail-with-body -T <file> "<url>"');
    expect(upload?.description).toContain("url_used");
    expect(upload?.inputSchema.required).toEqual(["asset", "path", "mime"]);
    expect(tools.find((tool) => tool.name === "set_status")?.description).toContain(
      "Agents may only set draft or review",
    );
    // `anchor` ist optional, und ein Agent liest an ihm, was zu welcher Datei passt.
    const comment = tools.find((tool) => tool.name === "add_comment");
    expect(comment?.inputSchema.required).toEqual(["asset", "body"]);
    const properties = (comment?.inputSchema.properties ?? {}) as Record<
      string,
      { description?: string }
    >;
    expect(Object.keys(properties)).toContain("anchor");
    for (const kind of ["point", "rect", "time", "lines", "surface"]) {
      expect(properties.anchor?.description).toContain(kind);
    }
    expect(properties.anchor?.description).toContain("anchor_invalid");
    expect(tools.find((tool) => tool.name === "list_open_feedback")?.description).toContain(
      "anchorPx",
    );
    // `list_comments` sagt, wie man blättert, und dass Antworten auf der nächsten Seite stehen können.
    const listing = tools.find((tool) => tool.name === "list_comments");
    expect(listing?.inputSchema.required).toEqual(["asset"]);
    for (const text of ["nextCursor", "replies", "candidate number", "Needs scope read"]) {
      expect(JSON.stringify(listing), text).toContain(text);
    }
  });

  test("Uploads per curl nie mit -f: Anleitung, Werkzeuge und OpenAPI nennen --fail-with-body", async () => {
    const t = await setup();
    const { client } = await t.agentMcp();
    const openapi: unknown = await (await t.app.request("/api/v1/openapi.json")).json();
    /** Alle Zeichenketten eines JSON-Werts, z. B. jede Beschreibung im OpenAPI-Dokument. */
    const strings = (value: unknown): string[] =>
      typeof value === "string"
        ? [value]
        : typeof value === "object" && value !== null
          ? Object.values(value).flatMap(strings)
          : [];
    const texts = [
      client.getInstructions() ?? "",
      ...strings((await client.listTools()).tools),
      ...strings(openapi),
    ];
    // Ein Upload: curl mit -T, bis zur URL in Anführungszeichen.
    const uploads = texts.flatMap((text) => text.match(/curl [^\n`]*?-T \S+ "[^"]*"/g) ?? []);
    // Anleitung, upload_version, add_candidates und die beiden Routen der vorsignierten Uploads.
    expect(uploads.length).toBeGreaterThanOrEqual(5);
    for (const upload of uploads) {
      expect(upload).toContain("--fail-with-body");
      // Kein -f, auch nicht in einer Gruppe kurzer Optionen wie -fsS.
      expect(upload).not.toMatch(/(^|\s)-[a-zA-Z]*f/);
    }
    expect(texts.join("\n")).not.toContain("curl -fsS -T");
  });
});

test("„Im Spiel“ (ADR 0023): get_asset nennt Versionen und Pfade, search_assets filtert", async () => {
  const t = await setup();
  const files = [{ path: "anker.png", sha256: await t.upload(png, "image/png"), role: "main" }];
  await t.api("POST", "/assets", { project: "space-boys", name: "Anker", version: { files } });
  await t.api("POST", "/assets", { project: "space-boys", name: "Boje", version: { files } });
  await t.api("PUT", "/projects/space-boys/usage", {
    entries: [{ asset: "anker", version: 1, path: "assets/anker.png" }],
  });
  // Ein zweites Spiel meldet unter seinem Namen (ADR 0026): get_asset hält die beiden auseinander.
  await t.api("PUT", "/projects/space-boys/usage", {
    consumer: "kritzel",
    entries: [{ asset: "anker", version: 1, path: "sprites/anker.png" }],
  });
  const agent = await t.agentMcp({ scopes: ["read"] });
  const anker = await agent.ok("get_asset", { asset: "space-boys/anker" });
  expect(anker.inGame).toMatchObject({
    state: "in_game",
    versions: [1],
  });
  expect(
    anker.inGame.usedAs.map((r: { consumer: string; path: string }) => [r.consumer, r.path]).sort(),
  ).toEqual([
    ["default", "assets/anker.png"],
    ["kritzel", "sprites/anker.png"],
  ]);
  expect(anker.inGame.syncedAt).toEqual(expect.any(String));
  expect((await agent.ok("get_asset", { asset: "space-boys/boje" })).inGame).toBeUndefined();
  const hits = await agent.ok("search_assets", { inGame: "never" });
  expect(hits.items.map((h: { ref: string }) => h.ref)).toEqual(["space-boys/boje"]);
});

test("„Gebraucht für“ (ADR 0028): set_needed markiert und nimmt weg, get_asset zeigt den Zweck", async () => {
  const t = await setup();
  const files = [{ path: "itch.png", sha256: await t.upload(png, "image/png"), role: "main" }];
  await t.api("POST", "/assets", { project: "space-boys", name: "Itch Cover", version: { files } });
  const agent = await t.agentMcp();
  expect(
    await agent.ok("set_needed", { asset: "space-boys/itch-cover", purpose: "itch" }),
  ).toMatchObject({
    asset: "space-boys/itch-cover",
    needed: "itch",
  });
  expect((await agent.ok("get_asset", { asset: "space-boys/itch-cover" })).needed).toBe("itch");
  expect(
    await agent.fails("suggest_deletion", { asset: "space-boys/itch-cover", reason: "alt" }),
  ).toMatch(/needed/);
  expect(await agent.fails("set_needed", { asset: "space-boys/itch-cover" })).toMatch(
    /purpose is required/,
  );
  expect(
    (await agent.ok("set_needed", { asset: "space-boys/itch-cover", withdraw: true })).needed,
  ).toBeNull();
});

describe("Rechte wie bei der API", () => {
  test("Werkzeug ohne passenden Scope → verständlicher Fehler mit Code; erlaubte gehen", async () => {
    const t = await setup();
    const files = [{ path: "anker.png", sha256: await t.upload(png, "image/png"), role: "main" }];
    const anker = (
      await t.api("POST", "/assets", { project: "space-boys", name: "Anker", version: { files } })
    ).body;
    const reader = await t.agentMcp({ scopes: ["read"] });
    const error = await reader.fails("create_asset", { project: "space-boys", name: "Rumpf" });
    expect(error).toContain("Error insufficient_scope (HTTP 403)");
    expect(error).toContain("„write“");
    expect(error).toContain("Ask a human for a token with that scope");
    expect(
      await reader.fails("update_asset", { asset: "space-boys/anker", addTags: ["schiff"] }),
    ).toContain("Error insufficient_scope (HTTP 403)");
    expect((await t.api("GET", `/assets/${anker.id}`)).body.tags).toEqual([]);
    expect((await reader.ok("get_asset", { asset: "space-boys/anker" })).name).toBe("Anker");
    expect(await reader.fails("add_comment", { asset: "space-boys/anker", body: "x" })).toContain(
      "insufficient_scope",
    );

    // Nur `comment`: Erledigen geht (eine Route), Kommentieren über eine Referenz braucht auch `read` (Auflösen).
    const thread = (await t.api("POST", `/assets/${anker.id}/comments`, { body: "Hm" })).body;
    // Lesen der Kommentare braucht nur `read`.
    expect(
      (await reader.ok("list_comments", { asset: "space-boys/anker" })).items.map(
        (c: { id: string }) => c.id,
      ),
    ).toEqual([thread.id]);
    const commenter = await t.agentMcp({ scopes: ["comment"] });
    expect(
      await commenter.fails("add_comment", { asset: "space-boys/anker", body: "x" }),
    ).toContain("insufficient_scope");
    // `list_comments` braucht schon zum Auflösen `read`, mit der ID wie mit der Referenz.
    for (const asset of ["space-boys/anker", anker.id]) {
      expect(await commenter.fails("list_comments", { asset })).toContain(
        "Error insufficient_scope (HTTP 403)",
      );
    }
    expect((await commenter.ok("resolve_comment", { commentId: thread.id })).state).toBe(
      "resolved",
    );
  });

  test("Projektbeschränkung: Fremdes sieht aus wie Unbekanntes", async () => {
    const t = await setup();
    const other = (await t.api("POST", "/projects", { name: "Andere" })).body;
    const foreign = (await t.api("POST", "/assets", { project: other.id, name: "Fremd" })).body;
    await t.api("POST", "/assets", { project: "space-boys", name: "Anker" });
    await t.api("POST", `/projects/${other.slug}/candidate-sets`, { name: "Lauf" });
    const { ok, fails } = await t.agentMcp({ projects: [t.project.id] });

    expect((await ok("search_assets")).items.map((a: { ref: string }) => a.ref)).toEqual([
      "space-boys/anker",
    ]);
    for (const [tool, args] of [
      ["get_asset", { asset: "andere/fremd" }],
      ["get_asset", { asset: foreign.id }],
      ["list_versions", { asset: foreign.id }],
      ["upload_version", { asset: foreign.id, path: "a.png", mime: "image/png" }],
      ["set_status", { asset: "andere/fremd", version: 1, status: "review" }],
      ["add_comment", { asset: "andere/fremd", body: "x" }],
      [
        "add_candidates",
        { set: "andere/lauf", candidates: [{ path: "a.png", mime: "image/png" }] },
      ],
      ["update_asset", { asset: "andere/fremd", name: "X" }],
      ["update_asset", { asset: foreign.id, addTags: ["x"] }],
      ["create_asset", { project: other.slug, name: "X" }],
      ["create_candidate_set", { project: other.slug, name: "X" }],
      ["set_built", { set: "andere/lauf", number: 1 }],
      ["list_open_feedback", { project: other.slug }],
      ["list_comments", { asset: "andere/fremd" }],
      ["list_comments", { asset: foreign.id }],
    ] as const) {
      const error = await fails(tool, args);
      expect(error, `${tool} ${JSON.stringify(args)}`).toMatch(/^Error not_found \(HTTP 404\)/);
    }
  });

  test("ein Cookie neben dem Token zählt nicht: Die Werkzeuge haben die Rechte des Tokens", async () => {
    const t = await setup();
    const other = (await t.api("POST", "/projects", { name: "Andere" })).body;
    await t.api("POST", "/assets", { project: other.id, name: "Fremd" });
    const admin = t.user("rainer", { isAdmin: true });
    const { token } = t.token(t.bot.id, { projects: [t.project.id], scopes: ["read"] });
    const client = new Client({ name: "kiste-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${TEST_PUBLIC_URL}/mcp`), {
        fetch: async (url, init) => t.app.fetch(new Request(url, init)),
        requestInit: {
          headers: {
            Authorization: `Bearer ${token}`,
            Cookie: admin.cookie,
            Origin: TEST_PUBLIC_URL,
          },
        },
      }),
    );
    clients.push(client);
    const result = await client.callTool({
      name: "get_asset",
      arguments: { asset: "andere/fremd" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("not_found");
  });

  test("Agent setzt approved → agent_status_forbidden; review geht", async () => {
    const t = await setup();
    const { ok, fails } = await t.agentMcp();
    await ok("create_asset", { project: "space-boys", name: "Anker" });
    expect(await fails("set_status", { asset: "space-boys/anker", status: "review" })).toBe(
      "Error no_version: space-boys/anker has no version yet; upload one with upload_version.",
    );
    const { url } = await ok("upload_version", {
      asset: "space-boys/anker",
      path: "anker.png",
      mime: "image/png",
    });
    expect((await t.put(url, png)).status).toBe(201);
    for (const status of ["approved", "rejected"]) {
      const error = await fails("set_status", { asset: "space-boys/anker", status });
      expect(error).toContain("Error agent_status_forbidden (HTTP 403)");
      expect(error).toContain("approving and rejecting is up to a human");
    }
    expect(await ok("set_status", { asset: "space-boys/anker", status: "review" })).toEqual({
      asset: "space-boys/anker",
      version: 1,
      status: "review",
      url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker?v=1`,
    });
    // Ein Mensch mit persönlichem Token darf freigeben: Die Regel hängt am Benutzer, nicht an MCP.
    const rainer = t.user("rainer", { projects: { "space-boys": "editor" } });
    const human = await t.mcp(t.token(rainer.id).token);
    expect(
      (await human.ok("set_status", { asset: "space-boys/anker", status: "approved" })).status,
    ).toBe("approved");
    // Danach nimmt der Agent das Urteil nicht zurück (ADR 0025, Nachtrag); der Hinweis nennt den Weg.
    const error = await fails("set_status", { asset: "space-boys/anker", status: "review" });
    expect(error).toContain("Error agent_status_forbidden (HTTP 403)");
    expect(error).toContain("upload a new version instead");
  });
});

describe("Rollen erklären (F-72, #188)", () => {
  /** „Needs scope(s) … and at least the role … in the project.“ – die Scopes als Liste, die Rolle als Wort. */
  const NEEDS =
    /Needs scopes? ([a-z]+(?:(?:, | and )[a-z]+)*) and at least the role ([a-z_]+) in the project\./g;

  test("jede Beschreibung nennt Scopes und die Rolle, die minRole zu genau diesen Scopes ergibt", async () => {
    const t = await setup();
    const { client } = await t.agentMcp();
    const { tools } = await client.listTools();
    expect(tools.length).toBe(TOOLS.length);
    for (const tool of tools) {
      const matches = [...(tool.description ?? "").matchAll(NEEDS)];
      if (tool.name === "create_project") {
        // Das Projekt gibt es noch nicht, also keine Rolle darin: Es zählt, ob das Token in alle Projekte reicht.
        expect(matches, tool.name).toHaveLength(0);
        expect(tool.description).toContain(
          "Needs scope write and an agent token without a project list.",
        );
        continue;
      }
      // Genau ein Satz: Ein neues Werkzeug ohne ihn fällt hier durch, ein doppelter wäre widersprüchlich.
      expect(matches, tool.name).toHaveLength(1);
      const [, list = "", role] = matches[0] ?? [];
      const scopes = list.split(/, | and /);
      for (const scope of scopes) expect(TOKEN_SCOPES, `${tool.name}: ${scope}`).toContain(scope);
      expect(role, tool.name).toBe(minRole(scopes as TokenScope[]));
    }
    const about = (name: string) => tools.find((tool) => tool.name === name)?.description;
    expect(about("update_asset")).toContain(
      "Needs scopes read and write and at least the role editor in the project.",
    );
    expect(about("add_comment")).toContain("at least the role commenter");
    expect(about("search_assets")).toContain("at least the role viewer");
    expect(about("resolve_comment")).toContain(
      "Needs scope comment and at least the role commenter",
    );
    // Was davor steht, bleibt: set_status erklärt weiter die Regel für Agenten.
    expect(about("set_status")).toContain("Agents may only set draft or review");
  });

  test("Anleitung und HINTS.not_found nennen Rollen und Mitgliedschaft", async () => {
    const t = await setup();
    const { client } = await t.agentMcp();
    const instructions = client.getInstructions() ?? "";
    for (const text of [
      "role its user has in each project",
      "editor at most",
      "agent tokens act as editor",
      "membership",
      "Error insufficient_role (HTTP 403)",
      "ask a project admin",
      "Neither changes by retrying",
    ]) {
      expect(instructions, text).toContain(text);
    }
    expect(HINTS.not_found).toContain("not a member");
    expect(HINTS.not_found).toContain("ask a project admin for access");
  });

  test("Hinweise der M5-Codes: je ein nicht leerer englischer Satz", () => {
    for (const code of [
      "insufficient_role",
      "token_not_allowed",
      "already_rejected",
      "not_found",
      "slug_taken",
    ]) {
      const hint = HINTS[code] ?? "";
      // Englisch wie alle Texte für Agenten (nur ASCII, keine Umlaute), ganzer Satz mit Großbuchstabe und Punkt.
      expect(hint, code).toMatch(/^[A-Z][\x20-\x7e]+\.$/);
    }
    // Wer weiterhilft, steht im Hinweis: bei der Rolle ein Projekt-Admin.
    expect(HINTS.insufficient_role).toContain("Ask a project admin.");
  });

  test("persönliches Token eines Betrachters: Ändern und Kommentieren → insufficient_role mit Hinweis, Lesen geht", async () => {
    const t = await setup();
    const files = [{ path: "anker.png", sha256: await t.upload(png, "image/png"), role: "main" }];
    await t.api("POST", "/assets", { project: "space-boys", name: "Anker", version: { files } });
    const other = (await t.api("POST", "/projects", { name: "Andere" })).body;
    await t.api("POST", "/assets", { project: other.id, name: "Fremd" });
    const vera = t.user("vera", { projects: { "space-boys": "viewer" } });
    // Alle Scopes, alle Projekte: Es bremst nur die Rolle (und für „andere“ die fehlende Mitgliedschaft).
    const { call, ok } = await t.mcp(t.token(vera.id).token);

    for (const [tool, args] of [
      ["update_asset", { asset: "space-boys/anker", addTags: ["schiff"] }],
      ["update_asset", { asset: "space-boys/anker", name: "Neu" }],
      ["add_comment", { asset: "space-boys/anker", body: "Zu dunkel" }],
    ] as const) {
      const result = await call(tool, args);
      expect(result.value, tool).toBeUndefined();
      expect(result.error, tool).toMatch(/^Error insufficient_role \(HTTP 403\): /);
      expect(result.error, tool).toContain(HINTS.insufficient_role);
      expect(result.error, tool).toContain('"required":');
    }
    const anker = await ok("get_asset", { asset: "space-boys/anker" });
    expect(anker).toMatchObject({ name: "Anker", tags: [] });
    expect((await ok("search_assets")).items.map((a: { ref: string }) => a.ref)).toEqual([
      "space-boys/anker",
    ]);
    expect((await t.api("GET", `/assets/${anker.id}/comments`)).body.items).toEqual([]);

    // Ein Projekt ohne Mitgliedschaft sieht aus wie Unbekanntes; der Hinweis nennt beides.
    const foreign = await call("get_asset", { asset: "andere/fremd" });
    expect(foreign.error).toMatch(/^Error not_found \(HTTP 404\): /);
    expect(foreign.error).toContain(HINTS.not_found);
  });
});

describe("Werkzeuge", () => {
  test("Wiederholung mit demselben idempotencyKey legt nichts doppelt an", async () => {
    const t = await setup();
    const { ok, fails } = await t.agentMcp();
    const asset = { project: "space-boys", name: "Anker", idempotencyKey: "asset-1" };
    const first = await ok("create_asset", asset);
    expect((await ok("create_asset", asset)).id).toBe(first.id);
    expect((await t.api("GET", "/assets")).body.items).toHaveLength(1);
    expect(await fails("create_asset", { ...asset, name: "Rumpf" })).toContain(
      "idempotency_key_reused",
    );

    const upload = {
      asset: "space-boys/anker",
      path: "a.png",
      mime: "image/png",
      idempotencyKey: "upload-1",
    };
    expect((await ok("upload_version", upload)).url).toBe((await ok("upload_version", upload)).url);

    const set = { project: "space-boys", name: "Lauf", idempotencyKey: "set-1" };
    const created = await ok("create_candidate_set", set);
    expect(await ok("create_candidate_set", set)).toEqual(created);
    const sets = await t.api("GET", "/projects/space-boys/candidate-sets");
    expect(sets.body.items.map((s: { slug: string }) => s.slug)).toEqual(["lauf"]);

    const candidates = {
      set: created.ref,
      candidates: [
        { path: "1.png", mime: "image/png", provenance: { seed: 1 } },
        { path: "2.png", mime: "image/png", provenance: { seed: 2 } },
      ],
      idempotencyKey: "kandidaten-1",
    };
    const urls = (await ok("add_candidates", candidates)).uploads.map(
      (u: { url: string }) => u.url,
    );
    expect(new Set(urls).size).toBe(2);
    expect(
      (await ok("add_candidates", candidates)).uploads.map((u: { url: string }) => u.url),
    ).toEqual(urls);
  });

  describe("create_project (ADR 0020)", () => {
    test("ein Agenten-Token für alle Projekte legt an und arbeitet sofort darin; die Beschreibung nennt Scope, Token und 409", async () => {
      const t = await setup();
      const { client, ok } = await t.agentMcp();
      const description =
        (await client.listTools()).tools.find((tool) => tool.name === "create_project")
          ?.description ?? "";
      for (const text of [
        "scope write",
        "agent token without a project list",
        "slug_taken",
        "409",
      ]) {
        expect(description, text).toContain(text);
      }
      const project = await ok("create_project", {
        name: "Moon Base",
        description: "Alles für den Mond",
      });
      expect(project).toEqual({
        id: expect.any(String),
        slug: "moon-base",
        name: "Moon Base",
        description: "Alles für den Mond",
        // Das Projekt Space Boys aus `setup` hat `amber`; Moon Base bekommt die nächste freie Farbe.
        color: "teal",
        role: "editor",
        url: `${TEST_PUBLIC_URL}/p/moon-base`,
      });
      const set = await ok("create_candidate_set", { project: "moon-base", name: "Lauf 1" });
      expect(set.ref).toBe("moon-base/lauf-1");
      const asset = await ok("create_asset", { project: project.slug, name: "Krater" });
      expect(asset.ref).toBe("moon-base/krater");
      // Der Agent steht als Akteur im Audit-Log.
      const audit = (await t.api("GET", "/audit?action=project.created")).body.items;
      expect(audit[0]).toMatchObject({
        actor: { auth: "token", handle: "comfy-bot", kind: "agent" },
        project: { id: project.id, slug: "moon-base" },
      });
    });

    test("color (ADR 0029): ohne Angabe die nächste freie Farbe, mit Angabe genau diese; das Schema nennt die zehn Schlüssel", async () => {
      const t = await setup();
      const { client, ok, fails } = await t.agentMcp();
      const tool = (await client.listTools()).tools.find((tool) => tool.name === "create_project");
      if (!tool) throw new Error("create_project fehlt");
      const { properties, required } = tool.inputSchema as {
        properties: Record<string, { enum?: string[] }>;
        required?: string[];
      };
      expect(properties.color?.enum).toEqual([...PROJECT_COLORS]);
      // Optional: Ein Aufruf ohne `color` (jeder bisherige Agent) gilt weiter.
      expect(required).not.toContain("color");
      expect(tool.description).toContain("color");

      // Space Boys (aus `setup`) trägt `amber`.
      expect((await ok("create_project", { name: "Ohne Farbe" })).color).toBe("teal");
      const chosen = await ok("create_project", { name: "Mit Farbe", color: "orchid" });
      expect(chosen.color).toBe("orchid");
      expect((await ok("create_project", { name: "Wieder ohne" })).color).toBe("violet");
      // Die Farbe steht beim Projekt, nicht nur in der Antwort des Werkzeugs.
      expect((await t.api("GET", `/projects/${chosen.slug}`)).body.color).toBe("orchid");

      // Eine unbekannte Farbe lehnt schon das Werkzeug ab; es entsteht nichts.
      const before = (await t.api("GET", "/projects")).body.items.length;
      const error = await fails("create_project", { name: "Falsch", color: "pink" });
      // Die Meldung nennt das Feld und die gültigen Schlüssel.
      expect(error).toContain("color");
      expect(error).toContain("brick");
      expect((await t.api("GET", "/projects")).body.items).toHaveLength(before);
    });

    test("idempotencyKey: dieselbe Antwort, kein zweites Projekt; ohne Schlüssel slug_taken mit dem vorhandenen Projekt", async () => {
      const t = await setup();
      const { ok, fails } = await t.agentMcp();
      const args = { name: "Moon Base", slug: "moon", idempotencyKey: "projekt-1" };
      const first = await ok("create_project", args);
      expect(await ok("create_project", args)).toEqual(first);
      const projects = async () =>
        (await t.api("GET", "/projects")).body.items.map((p: { slug: string }) => p.slug);
      expect(await projects()).toEqual(["moon", "space-boys"]);

      for (const again of [{ name: "Moon Base", slug: "moon" }, { name: "Space Boys" }]) {
        const error = await fails("create_project", again);
        expect(error, JSON.stringify(again)).toMatch(/^Error slug_taken \(HTTP 409\): /);
        expect(error).toContain(HINTS.slug_taken);
      }
      const taken = await fails("create_project", { name: "Space Boys" });
      expect(taken).toContain(
        `Details: ${JSON.stringify({ project: { id: t.project.id, slug: "space-boys", name: "Space Boys" } })}`,
      );
      expect(await projects()).toEqual(["moon", "space-boys"]);
    });

    test("ein beschränktes Agenten-Token und ein persönliches Token: token_not_allowed mit Hinweis, nichts angelegt", async () => {
      const t = await setup();
      const restricted = await t.agentMcp({ projects: [t.project.id] });
      const rainer = t.user("rainer", { isAdmin: true });
      const personal = await t.mcp(t.token(rainer.id).token);
      for (const { fails } of [restricted, personal]) {
        const error = await fails("create_project", { name: "Neu" });
        expect(error).toMatch(/^Error token_not_allowed \(HTTP 403\): /);
        expect(error).toContain(HINTS.token_not_allowed);
      }
      const reader = await t.agentMcp({ scopes: ["read"] });
      expect(await reader.fails("create_project", { name: "Neu" })).toContain(
        "Error insufficient_scope (HTTP 403)",
      );
      expect((await t.api("GET", "/projects")).body.items).toHaveLength(1);
    });
  });

  test("Schlüssel je Werkzeug: upload_version und add_candidates teilen sich keine", async () => {
    const t = await setup();
    const { ok } = await t.agentMcp();
    await ok("create_asset", { project: "space-boys", name: "Anker" });
    const set = await ok("create_candidate_set", { project: "space-boys", name: "Lauf" });
    // Beide rufen POST /upload-intents auf; ohne Werkzeugname wäre `x-1` hier der erste Eintrag von `x` dort.
    for (const key of ["x-1", "x:1"]) {
      const version = await ok("upload_version", {
        asset: "space-boys/anker",
        path: "a.png",
        mime: "image/png",
        idempotencyKey: key,
      });
      const candidates = await ok("add_candidates", {
        set: set.ref,
        candidates: [{ path: "1.png", mime: "image/png" }],
        idempotencyKey: "x",
      });
      expect(candidates.uploads[0].url).not.toBe(version.url);
    }
    // Auch dieselbe Zeichenkette in zwei Werkzeugen sind zwei Vorgänge.
    const asset = await ok("create_asset", {
      project: "space-boys",
      name: "B",
      idempotencyKey: "k",
    });
    const other = await ok("create_candidate_set", {
      project: "space-boys",
      name: "C",
      idempotencyKey: "k",
    });
    expect([asset.ref, other.ref]).toEqual(["space-boys/b", "space-boys/c"]);
  });

  test("add_candidates nimmt `metadata` je Kandidat, etwa ein Sprite-Sheet; ein ungültiges Raster fällt schon beim Ausstellen auf", async () => {
    const t = await setup();
    const { call, ok } = await t.agentMcp();
    const set = await ok("create_candidate_set", { project: "space-boys", name: "VFX" });
    const sheet = { columns: 4, rows: 4, frames: 16, fps: 12 };
    const { uploads } = await ok("add_candidates", {
      set: set.ref,
      candidates: [
        { path: "boom.png", mime: "image/png", metadata: { spritesheet: sheet } },
        { path: "still.png", mime: "image/png" },
      ],
    });
    for (const { url } of uploads) expect((await t.put(url, png)).status).toBe(201);
    const { candidates } = (await t.api("GET", `/candidate-sets/${set.id}`)).body;
    expect(candidates.map((c: { metadata: object }) => c.metadata)).toEqual([
      expect.objectContaining({ spritesheet: sheet }),
      expect.not.objectContaining({ spritesheet: expect.anything() }),
    ]);

    const bad = await call("add_candidates", {
      set: set.ref,
      candidates: [{ path: "x.png", mime: "image/png", metadata: { spritesheet: { columns: 0 } } }],
    });
    expect(bad.error).toMatch(
      /^Error invalid \(HTTP 422\): File 1 \(x\.png\): Ungültiges metadata\.spritesheet/,
    );
  });

  test("ein abgelehnter Eintrag: Fehler samt den schon ausgestellten URLs; mit demselben Schlüssel weiter", async () => {
    const t = await setup();
    const { call, ok } = await t.agentMcp();
    const set = await ok("create_candidate_set", { project: "space-boys", name: "Lauf" });
    const list = [
      { path: "1.png", mime: "image/png" },
      { path: "2.png", mime: "image/png" },
      { path: "../böse.png", mime: "image/png" },
    ];

    // Ohne Schlüssel: Die ausgestellten URLs kommen mit dem Fehler und gelten.
    const failed = await call("add_candidates", { set: set.ref, candidates: list });
    expect(failed.error).toMatch(/^Error invalid \(HTTP 422\): File 3 \(\.\.\/böse\.png\): /);
    expect(failed.partial).toMatchObject({
      set: set.ref,
      failed: { file: 3, path: "../böse.png" },
      next: expect.stringContaining("call again with the remaining files only"),
    });
    expect(failed.partial.uploads.map((u: { path: string }) => u.path)).toEqual(["1.png", "2.png"]);
    expect((await t.put(failed.partial.uploads[0].url, png)).status).toBe(201);

    // Mit Schlüssel: den Eintrag berichtigen und mit demselben Schlüssel noch einmal, die ersten URLs bleiben.
    const first = await call("add_candidates", {
      set: set.ref,
      candidates: list,
      idempotencyKey: "lauf-2",
    });
    expect(first.partial.next).toContain("call again with the same idempotencyKey");
    const issued = first.partial.uploads.map((u: { url: string }) => u.url);
    const fixed = await ok("add_candidates", {
      set: set.ref,
      candidates: [...list.slice(0, 2), { path: "3.png", mime: "image/png" }],
      idempotencyKey: "lauf-2",
    });
    expect(fixed.uploads.map((u: { path: string }) => u.path)).toEqual(["1.png", "2.png", "3.png"]);
    expect(fixed.uploads.slice(0, 2).map((u: { url: string }) => u.url)).toEqual(issued);
    for (const { url } of fixed.uploads) expect((await t.put(url, png)).status).toBe(201);
    expect((await t.api("GET", `/candidate-sets/${set.id}`)).body.counts.total).toBe(4);

    // Scheitert schon der erste Eintrag, gibt es nichts mitzuliefern.
    const none = await call("add_candidates", { set: set.ref, candidates: list.slice(2) });
    expect(none.error).toContain("File 1 (../böse.png)");
    expect(none.partial).toBeUndefined();
  });

  test("Kandidaten: Set anlegen, eine URL je Datei, hochladen; Sets und Assets nicht verwechseln", async () => {
    const t = await setup();
    const { ok, fails } = await t.agentMcp();
    const set = await ok("create_candidate_set", {
      project: "space-boys",
      name: "Lauf 7",
      provenance: { tool: "comfyui" },
    });
    expect(set).toMatchObject({
      ref: "space-boys/lauf-7",
      name: "Lauf 7",
      url: `${TEST_PUBLIC_URL}/p/space-boys/sets/lauf-7`,
    });
    const { uploads } = await ok("add_candidates", {
      set: set.ref,
      candidates: [
        { path: "1.png", mime: "image/png", provenance: { seed: 1 } },
        { path: "2.png", mime: "image/png", provenance: { seed: 2 } },
      ],
    });
    expect(uploads.map((u: { path: string }) => u.path)).toEqual(["1.png", "2.png"]);
    // Solange das Set keine Kandidaten hat, braucht ein Download die Nummer; danach gilt wie bei `kiste pull` der jüngste.
    expect(await fails("get_download_url", { asset: set.ref })).toBe(
      "Error no_version: space-boys/lauf-7 is a candidate set without candidates yet; add some with add_candidates.",
    );
    for (const { url } of uploads) expect((await t.put(url, png)).status).toBe(201);

    const versions = await ok("list_versions", { asset: set.ref });
    expect(versions).toMatchObject({
      asset: set.ref,
      kind: "candidate_set",
      currentVersion: 2,
      counts: { total: 2, kept: 0 },
      url: `${TEST_PUBLIC_URL}/p/space-boys/sets/lauf-7`,
    });
    expect(versions.items).toEqual([
      {
        number: 1,
        seed: 1,
        thumbnail: false,
        url: `${TEST_PUBLIC_URL}/p/space-boys/sets/lauf-7?c=1`,
      },
      {
        number: 2,
        seed: 2,
        thumbnail: false,
        url: `${TEST_PUBLIC_URL}/p/space-boys/sets/lauf-7?c=2`,
      },
    ]);

    expect(await ok("get_download_url", { asset: set.ref, version: 1 })).toMatchObject({
      asset: set.ref,
      version: 1,
      path: "1.png",
    });

    await ok("create_asset", { project: "space-boys", name: "Anker" });
    expect(
      await fails("upload_version", { asset: set.ref, path: "a.png", mime: "image/png" }),
    ).toContain("add_candidates");
    expect(
      await fails("add_candidates", {
        set: "space-boys/anker",
        candidates: [{ path: "a.png", mime: "image/png" }],
      }),
    ).toContain("not_a_candidate_set");

    // Eine ID bleibt ein Pfadsegment, auch `..` führt nicht zu einer anderen Route.
    for (const id of ["..", ".", "%2e%2E"]) {
      expect(await fails("resolve_comment", { commentId: id })).toContain("Error invalid_id");
      expect(await fails("create_candidate_set", { project: id, name: "X" })).toContain(
        "Error invalid_id",
      );
    }
    expect(await fails("get_asset", { asset: "a%2Fb" })).toContain("Error not_found");
  });

  test("search_assets: Suche nach Bedarf mit match, sort und kind", async () => {
    const t = await setup();
    const { ok } = await t.agentMcp();
    const sha = await t.upload("notiz", "text/plain");
    const make = async (name: string, description: string) =>
      (
        await t.api("POST", "/assets", {
          project: "space-boys",
          name,
          description,
          version: { files: [{ path: "notiz.txt", sha256: sha, role: "main" }] },
        })
      ).body;
    await make("Weite", "Ruhige Hintergrundmusik für das Weltraum-Level");
    const nebel = await make("Nebel", "Ruhig und weit, wie im Weltraum");
    await t.api("POST", `/assets/${nebel.id}/versions/1/status`, { status: "approved" });
    for (let i = 0; i < 8; i++) await make(`Füller ${i}`, "Explosion, Schwert und Brücke");
    await ok("create_candidate_set", { project: "space-boys", name: "Weltraum-Lauf" });

    const refs = async (args: Record<string, unknown>) =>
      (await ok("search_assets", args)).items.map((a: { ref: string }) => a.ref);
    const q = "hintergrundmusik ruhig weltraum";
    expect(await refs({ q })).toEqual(["space-boys/weite"]);
    expect(await refs({ q, match: "any" })).toEqual(["space-boys/weite", "space-boys/nebel"]);
    expect(await refs({ q, match: "any", sort: "approved" })).toEqual([
      "space-boys/nebel",
      "space-boys/weite",
    ]);
    const both = await ok("search_assets", { q: "weltraum", kind: "any", sort: "name" });
    expect(both.items.map((a: { ref: string; kind: string }) => [a.ref, a.kind])).toEqual([
      ["space-boys/nebel", "asset"],
      ["space-boys/weite", "asset"],
      ["space-boys/weltraum-lauf", "candidate_set"],
    ]);
  });

  test("kompakte Ausgaben: ohne auto.raw, mit absoluten Links in die Web-UI", async () => {
    const t = await setup();
    const { ok } = await t.agentMcp();
    const asset = await ok("create_asset", {
      project: "space-boys",
      name: "Anker",
      description: "Ein Anker",
    });
    expect(asset).toEqual({
      ref: "space-boys/anker",
      id: asset.id,
      kind: "asset",
      name: "Anker",
      type: "other",
      status: null,
      currentVersion: null,
      tags: [],
      openComments: 0,
      archived: false,
      url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker`,
      updatedAt: asset.updatedAt,
      description: "Ein Anker",
    });
    const workflow = {
      nodes: Array.from({ length: 100 }, (_, i) => ({ id: i, type: "KSampler" })),
    };
    const { url } = await ok("upload_version", {
      asset: asset.ref,
      path: "anker.png",
      mime: "image/png",
      note: "erster Wurf",
      provenance: { seed: 42, workflow },
      metadata: { stil: "lowpoly" },
    });
    expect((await t.put(url, png)).status).toBe(201);
    await t.drain();

    // Die REST-Route für eine Version liefert die rohen PNG-Textchunks (ComfyUI-Workflow), das Werkzeug nie.
    const full = (await t.api("GET", `/assets/${asset.id}/versions/1`)).body;
    expect(full.metadata.auto.raw).toBeDefined();
    const { items } = await ok("list_versions", { asset: asset.ref });
    expect(items).toHaveLength(1);
    const [version] = items;
    expect(version).toMatchObject({
      number: 1,
      status: "draft",
      note: "erster Wurf",
      creator: "comfy-bot",
      files: [{ path: "anker.png", role: "main", size: png.length, mime: "image/png" }],
      url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker?v=1`,
    });
    // Lange freie Werte (hier ein ganzer Workflow) werden zu einem Hinweis, kurze bleiben.
    const length = JSON.stringify(workflow).length;
    expect(length).toBeGreaterThan(2000);
    expect(version.provenance).toEqual({
      seed: 42,
      workflow: `[${length} characters omitted, see the web link]`,
    });
    expect(version.metadata.stil).toBe("lowpoly");
    expect(version.metadata.auto).toMatchObject({
      image: { format: "png" },
      generator: { tool: "comfyui" },
    });
    expect(JSON.stringify(items)).not.toContain('"raw"');

    const found = await ok("search_assets", { q: "anker" });
    expect(Object.keys(found.items[0]).sort()).toEqual(
      [
        "archived",
        "currentVersion",
        "description",
        "id",
        "kind",
        "name",
        "openComments",
        "ref",
        "status",
        "tags",
        "type",
        "updatedAt",
        "url",
      ].sort(),
    );
    expect(found.items[0]).toMatchObject({
      ref: "space-boys/anker",
      type: "image",
      currentVersion: 1,
    });

    // Download: Standard ist die Hauptdatei der aktuellen Version; oder eine Rendition.
    const download = await ok("get_download_url", { asset: asset.ref });
    expect(download).toMatchObject({ asset: asset.ref, version: 1, path: "anker.png" });
    const file = await t.app.request(local(download.url));
    expect(Buffer.from(await file.arrayBuffer()).equals(png)).toBe(true);
    const thumb = await ok("get_download_url", { asset: asset.id, rendition: "thumb-256" });
    expect((await t.app.request(local(thumb.url))).headers.get("content-type")).toBe("image/webp");
  });

  test("Feedback lesen, antworten, erledigen", async () => {
    const t = await setup();
    const { ok } = await t.agentMcp();
    await ok("create_asset", { project: "space-boys", name: "Anker" });
    const { url } = await ok("upload_version", {
      asset: "space-boys/anker",
      path: "anker.png",
      mime: "image/png",
    });
    const version = (await (await t.put(url, png)).json()) as { assetId: string };
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const comment = await anna.request("POST", `/assets/${version.assetId}/comments`, {
      body: "Der Rost ist zu **orange**",
    });
    expect(comment.status).toBe(201);

    await tick();
    const feedback = await ok("list_open_feedback");
    expect(feedback.items).toHaveLength(1);
    const [group] = feedback.items;
    expect(group).toMatchObject({
      kind: "asset",
      ref: "space-boys/anker",
      url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker`,
    });
    expect(group.threads).toMatchObject([
      {
        id: comment.body.id,
        version: 1,
        reasons: ["own_version"],
        url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker?v=1&thread=${comment.body.id}`,
        comments: [{ author: "anna", body: "Der Rost ist zu **orange**" }],
      },
    ]);

    const reply = await ok("add_comment", {
      asset: "space-boys/anker",
      parentId: comment.body.id,
      body: "Ist in Version 2 heller. @anna",
    });
    expect(reply).toMatchObject({
      asset: "space-boys/anker",
      version: 1,
      parentId: comment.body.id,
      author: "comfy-bot",
      state: null,
      mentions: ["anna"],
      url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker?v=1`,
    });
    expect(await ok("resolve_comment", { commentId: comment.body.id })).toMatchObject({
      id: comment.body.id,
      state: "resolved",
    });

    await tick();
    expect((await ok("list_open_feedback", { since: feedback.nextSince })).items).toEqual([]);
    expect((await ok("list_open_feedback")).items).toEqual([]);
  });

  test("list_open_feedback zeigt „Keiner passt“ mit Gründen und Notiz, bis ein Folge-Set mit derivedFrom da ist", async () => {
    const t = await setup();
    const { ok } = await t.agentMcp();
    const set = await ok("create_candidate_set", { project: "space-boys", name: "Anker-Lauf" });
    const sha = await t.upload(png, "image/png");
    const added = await t.token(t.bot.id).request("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [{ files: [{ path: "1.png", sha256: sha, role: "main" }] }],
    });
    expect(added.status).toBe(201);
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const decided = await anna.request("PUT", `/candidate-sets/${set.id}/decision`, {
      kind: "none",
      reasons: ["prompt", "style"],
      note: "Alles zu bunt",
    });
    expect(decided.status).toBe(200);

    await tick();
    const [group] = (await ok("list_open_feedback")).items;
    // Kompakt: der Urheber als Handle; Markierungen und den Ausgang eines Laufs gibt es nicht mehr (#295).
    expect(group).toMatchObject({
      kind: "candidate_set",
      ref: "space-boys/anker-lauf",
      decision: {
        kind: "none",
        pick: null,
        favorite: null,
        reasons: ["style", "prompt"],
        note: "Alles zu bunt",
        by: "anna",
        at: decided.body.decision.at,
      },
    });
    expect(group).not.toHaveProperty("marks");
    expect(group).not.toHaveProperty("outcome");

    // Ein Asset hat keine Entscheidung.
    await ok("create_asset", { project: "space-boys", name: "Anker" });
    const { url } = await ok("upload_version", {
      asset: "space-boys/anker",
      path: "a.png",
      mime: "image/png",
    });
    const version = (await (await t.put(url, png)).json()) as { assetId: string };
    await anna.request("POST", `/assets/${version.assetId}/comments`, { body: "Zu dunkel" });
    await tick();
    const items = (await ok("list_open_feedback")).items as { kind: string; decision: unknown }[];
    expect(items.map((g) => [g.kind, g.decision === null])).toEqual([
      ["candidate_set", false],
      ["asset", true],
    ]);

    // Ein Folge-Set, das den Lauf als Ursprung nennt, beendet den Punkt.
    await ok("create_candidate_set", {
      project: "space-boys",
      name: "Anker-Lauf 2",
      provenance: { derivedFrom: [{ ref: "space-boys/anker-lauf", number: 1 }] },
    });
    await tick();
    expect((await ok("list_open_feedback")).items.map((g: { kind: string }) => g.kind)).toEqual([
      "asset",
    ]);
  });

  test("create_candidate_set mit derivedFrom: die Antwort nennt die Kette, der Server legt sie ab, und die offene Entscheidung entfällt", async () => {
    const t = await setup();
    const { ok } = await t.agentMcp();
    const { set } = await setWithCandidates(t, ok, 2);
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    await anna.request("PUT", `/candidate-sets/${set.id}/decision`, {
      kind: "none",
      reasons: ["style"],
      note: "Alles zu bunt",
    });
    await tick();
    expect((await ok("list_open_feedback")).items[0].decision).toMatchObject({ kind: "none" });

    const follow = await ok("create_candidate_set", {
      project: "space-boys",
      name: "Anker-Lauf 2",
      provenance: { tool: "comfyui" },
      derivedFrom: [
        { ref: "space-boys/anker-lauf", number: 2 },
        { ref: "space-boys/anker-lauf", number: 1 },
      ],
    });
    expect(follow).toEqual({
      ref: "space-boys/anker-lauf-2",
      id: expect.any(String),
      name: "Anker-Lauf 2",
      url: `${TEST_PUBLIC_URL}/p/space-boys/sets/anker-lauf-2`,
      derivedFrom: [2, 1].map((number) => ({
        ref: "space-boys/anker-lauf",
        number,
        name: "Anker-Lauf",
        url: `${TEST_PUBLIC_URL}/p/space-boys/sets/anker-lauf?c=${number}`,
      })),
    });
    // Der Server hat die Kette geprüft und abgelegt; die übrige Herkunft bleibt.
    const stored = (await t.api("GET", `/candidate-sets/${follow.id}`)).body;
    expect(stored.provenance).toMatchObject({ tool: "comfyui" });
    expect(stored.derivedFrom.map((d: { number: number }) => d.number)).toEqual([2, 1]);

    // Die Entscheidung ist beantwortet: Für den Agenten ist nichts mehr offen.
    await tick();
    expect((await ok("list_open_feedback")).items).toEqual([]);
    // Ohne derivedFrom bleibt die Antwort, wie sie war: kein Feld `derivedFrom`.
    const plain = await ok("create_candidate_set", { project: "space-boys", name: "Ganz neu" });
    expect(Object.keys(plain)).toEqual(["ref", "id", "name", "url"]);
  });

  test("create_candidate_set: ein Verweis, den es nicht gibt (#99), nennt die gültigen Nummern, ein Hinweis erklärt ihn, und es entsteht kein Set", async () => {
    const t = await setup();
    const { ok, fails } = await t.agentMcp();
    await setWithCandidates(t, ok, 2);
    const before = (await t.api("GET", "/projects/space-boys/candidate-sets")).body.items.length;

    const number = await fails("create_candidate_set", {
      project: "space-boys",
      name: "Anker-Lauf 2",
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 99 }],
    });
    expect(number).toMatch(
      /^Error invalid \(HTTP 422\): provenance\.derivedFrom: „space-boys\/anker-lauf“ hat keinen Kandidaten 99; vorhanden sind 1 bis 2\n/,
    );
    expect(number).toContain("it lists the candidate numbers that exist");
    const unknownSet = await fails("create_candidate_set", {
      project: "space-boys",
      name: "Anker-Lauf 2",
      derivedFrom: [{ ref: "space-boys/gibtsnicht", number: 1 }],
    });
    expect(unknownSet).toContain(
      "„space-boys/gibtsnicht“ ist kein Kandidaten-Set in diesem Projekt",
    );

    // Form und Wert prüft schon die Eingabe des SDK: Nummern sind ganze Zahlen ab 1, die Referenz ist nicht leer.
    for (const bad of [
      { ref: "space-boys/anker-lauf", number: 0 },
      { ref: "space-boys/anker-lauf", number: 1.5 },
      { ref: "", number: 1 },
    ]) {
      const error = await fails("create_candidate_set", {
        project: "space-boys",
        name: "Anker-Lauf 2",
        derivedFrom: [bad],
      });
      expect(error).toContain("derivedFrom");
    }
    expect((await t.api("GET", "/projects/space-boys/candidate-sets")).body.items).toHaveLength(
      before,
    );
  });

  test("create_candidate_set: derivedFrom und provenance.derivedFrom zugleich sind ein Fehler statt eines stillen Überschreibens", async () => {
    const t = await setup();
    const { ok, fails } = await t.agentMcp();
    await setWithCandidates(t, ok, 1);
    const error = await fails("create_candidate_set", {
      project: "space-boys",
      name: "Anker-Lauf 2",
      provenance: { derivedFrom: [] },
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 1 }],
    });
    expect(error).toMatch(
      /^Error invalid: derivedFrom and provenance\.derivedFrom both name the origin\. Use one of them\./,
    );
    expect((await t.api("GET", "/projects/space-boys/candidate-sets")).body.items).toHaveLength(1);
  });

  test("Beschreibungen und Anleitung nennen die Entscheidung und derivedFrom, nicht mehr Ausgang und Markierungen", async () => {
    const t = await setup();
    const { client } = await t.agentMcp();
    const { tools } = await client.listTools();
    const description = (name: string) => tools.find((tool) => tool.name === name)?.description;
    expect(description("list_open_feedback")).toContain("decision");
    expect(description("list_open_feedback")).toContain("derivedFrom");
    // ADR 0020: kein Ausgang „refine“, keine Basis, keine Markierungen und Übernahmen mehr.
    for (const tool of tools) {
      for (const gone of ["outcome", "refine", "basis", "marks and promotions", "mark (none"]) {
        expect(tool.description, `${tool.name}: ${gone}`).not.toContain(gone);
      }
    }
    for (const gone of ["outcome", "marks on your candidates", "refine"]) {
      expect(client.getInstructions(), gone).not.toContain(gone);
    }
    expect(description("create_candidate_set")).toContain("derivedFrom");
    const create = tools.find((tool) => tool.name === "create_candidate_set");
    expect(create?.inputSchema.properties?.derivedFrom).toMatchObject({
      type: "array",
      maxItems: 100,
      items: { type: "object", required: ["ref", "number"] },
    });
    expect(client.getInstructions()).toContain("derivedFrom");
  });
});

describe("Selbstprüfung (metadata.checks, #282)", () => {
  test("list_versions und get_asset nennen die Checks kompakt; ungültige fallen schon beim Ausstellen auf", async () => {
    const t = await setup();
    const { call, ok } = await t.agentMcp();
    const asset = await ok("create_asset", { project: "space-boys", name: "Geschütz" });
    const checks = [
      { name: "triangles", pass: true, value: 1840, rendition: "preview-glb" },
      { name: "scale", pass: false, value: "0.8 m", detail: "x".repeat(400) },
      { name: "uv", pass: false },
    ];
    const { url } = await ok("upload_version", {
      asset: asset.ref,
      path: "geschuetz.png",
      mime: "image/png",
      metadata: { stil: "lowpoly", checks },
    });
    expect((await t.put(url, png)).status).toBe(201);

    const expected = {
      passed: 1,
      total: 3,
      failed: [
        {
          name: "scale",
          value: "0.8 m",
          detail: `${"x".repeat(300)}… [400 characters, see the web link]`,
        },
        { name: "uv" },
      ],
    };
    const [version] = (await ok("list_versions", { asset: asset.ref })).items;
    expect(version.checks).toEqual(expected);
    // Nicht doppelt in den Metadaten; die übrigen freien Werte bleiben.
    expect(version.metadata).toEqual({ stil: "lowpoly" });
    expect((await ok("get_asset", { asset: asset.ref })).checks).toEqual(expected);

    // Ohne Checks fehlt das Feld.
    const plain = await ok("create_asset", { project: "space-boys", name: "Ohne" });
    expect((await ok("get_asset", { asset: plain.ref })).checks).toBeUndefined();

    const bad = await call("upload_version", {
      asset: asset.ref,
      path: "x.png",
      mime: "image/png",
      metadata: { checks: [checks[0], checks[0]] },
    });
    expect(bad.error).toMatch(/^Error invalid \(HTTP 422\): Ungültiges metadata\.checks: /);
  });
});

describe("Renditions über MCP (#182)", () => {
  const glb = new TextEncoder().encode("glTF-vorschau");
  const glbSha = createHash("sha256").update(glb).digest("hex");

  test("upload_rendition: eine URL je Datei, der Upload nennt den SHA-256; nur write nötig, mit read allein insufficient_scope", async () => {
    const t = await setup();
    const writer = await t.agentMcp({ scopes: ["write"] });
    const { uploads } = await writer.ok("upload_rendition", {
      files: [
        { path: "anker.glb", mime: "model/gltf-binary" },
        { path: "anker-256.webp", mime: "image/webp" },
      ],
    });
    expect(uploads.map((u: { path: string }) => u.path)).toEqual(["anker.glb", "anker-256.webp"]);
    expect(new Set(uploads.map((u: { url: string }) => u.url)).size).toBe(2);
    const res = await t.put(uploads[0].url, glb);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      sha256: glbSha,
      size: glb.length,
      mime: "model/gltf-binary",
    });

    const reader = await t.agentMcp({ scopes: ["read"] });
    const error = await reader.fails("upload_rendition", {
      files: [{ path: "a.glb", mime: "model/gltf-binary" }],
    });
    expect(error).toContain("Error insufficient_scope (HTTP 403)");
    expect(error).toContain("„write“");
  });

  test("upload_version mit renditions: die Version trägt preview-glb", async () => {
    const t = await setup();
    const { ok } = await t.agentMcp();
    await ok("create_asset", { project: "space-boys", name: "Anker" });
    const [rendition] = (
      await ok("upload_rendition", { files: [{ path: "anker.glb", mime: "model/gltf-binary" }] })
    ).uploads;
    const { sha256 } = (await (await t.put(rendition.url, glb)).json()) as { sha256: string };
    const { url } = await ok("upload_version", {
      asset: "space-boys/anker",
      path: "anker.blend",
      mime: "application/x-blender",
      renditions: [{ kind: "preview-glb", sha256 }],
    });
    expect((await t.put(url, "blend-datei")).status).toBe(201);
    const asset = (await t.api("GET", "/assets/by-ref?ref=space-boys/anker")).body;
    const renditions = (await t.api("GET", `/assets/${asset.id}/versions/1/renditions`)).body;
    expect(renditions.items).toContainEqual(
      expect.objectContaining({ kind: "preview-glb", sha256: glbSha, source: "uploaded" }),
    );
  });

  test("add_candidates mit renditions je Kandidat: jeder trägt seine", async () => {
    const t = await setup();
    const { ok } = await t.agentMcp();
    const set = await ok("create_candidate_set", { project: "space-boys", name: "Lauf" });
    const previews = ["eins", "zwei"].map((n) => new TextEncoder().encode(`glb-${n}`));
    const { uploads } = await ok("upload_rendition", {
      files: previews.map((_, i) => ({ path: `${i + 1}.glb`, mime: "model/gltf-binary" })),
    });
    const shas: string[] = [];
    for (const [i, u] of uploads.entries()) {
      const res = await t.put(u.url, previews[i] as Uint8Array);
      shas.push(((await res.json()) as { sha256: string }).sha256);
    }
    const added = await ok("add_candidates", {
      set: set.ref,
      candidates: shas.map((sha256, i) => ({
        path: `${i + 1}.blend`,
        mime: "application/x-blender",
        renditions: [{ kind: "preview-glb", sha256 }],
      })),
    });
    for (const [i, u] of added.uploads.entries()) {
      expect((await t.put(u.url, `blend ${i}`)).status).toBe(201);
    }
    for (const [i, sha256] of shas.entries()) {
      const renditions = (await t.api("GET", `/assets/${set.id}/versions/${i + 1}/renditions`))
        .body;
      expect(renditions.items, `Kandidat ${i + 1}`).toContainEqual(
        expect.objectContaining({ kind: "preview-glb", sha256 }),
      );
    }
  });

  test("unbekannter SHA-256 in renditions: 422 invalid mit Hinweis auf upload_rendition, bevor eine URL entsteht", async () => {
    const t = await setup();
    const { fails, call, ok } = await t.agentMcp();
    await ok("create_asset", { project: "space-boys", name: "Anker" });
    const unknown = [{ kind: "preview-glb", sha256: "f".repeat(64) }];
    const error = await fails("upload_version", {
      asset: "space-boys/anker",
      path: "anker.blend",
      mime: "application/x-blender",
      renditions: unknown,
    });
    expect(error).toMatch(/^Error invalid \(HTTP 422\): Unbekannte Blobs/);
    expect(error).toContain("upload_rendition");
    const set = await ok("create_candidate_set", { project: "space-boys", name: "Lauf" });
    const failed = await call("add_candidates", {
      set: set.ref,
      candidates: [
        { path: "1.blend", mime: "application/x-blender" },
        { path: "2.blend", mime: "application/x-blender", renditions: unknown },
      ],
    });
    expect(failed.error).toMatch(
      /^Error invalid \(HTTP 422\): File 2 \(2\.blend\): Unbekannte Blobs/,
    );
    expect(failed.error).toContain("upload_rendition");
    expect(failed.partial.uploads.map((u: { path: string }) => u.path)).toEqual(["1.blend"]);
    expect(t.db.$client.prepare("select count(*) as n from upload_intents").get()).toEqual({
      n: 1,
    });
    // Jede Art nur einmal, schon in der Eingabe des Werkzeugs.
    const twice = await fails("upload_version", {
      asset: "space-boys/anker",
      path: "anker.blend",
      mime: "application/x-blender",
      renditions: [unknown[0], unknown[0]],
    });
    expect(twice).toContain("at most once");
  });

  test("Teilerfolg: lehnt die API einen Eintrag von upload_rendition ab, kommen die URLs davor mit dem Fehler", async () => {
    const t = await setup();
    const { call } = await t.agentMcp();
    const failed = await call("upload_rendition", {
      files: [
        { path: "1.glb", mime: "model/gltf-binary" },
        { path: "../2.glb", mime: "model/gltf-binary" },
      ],
      idempotencyKey: "vorschau-1",
    });
    expect(failed.error).toMatch(/^Error invalid \(HTTP 422\): File 2 \(\.\.\/2\.glb\): /);
    expect(failed.partial).toMatchObject({
      failed: { file: 2, path: "../2.glb" },
      next: expect.stringContaining("same idempotencyKey"),
    });
    expect(failed.partial.uploads.map((u: { path: string }) => u.path)).toEqual(["1.glb"]);
    expect((await t.put(failed.partial.uploads[0].url, glb)).status).toBe(201);
  });
});

describe("Auffindbarkeit (F-46)", () => {
  test("create_asset mit Beschreibung und Tags: normalisiert und sofort auffindbar; ein ungültiger Tag legt nichts an", async () => {
    const t = await setup();
    const { ok, fails } = await t.agentMcp();
    const asset = await ok("create_asset", {
      project: "space-boys",
      name: "Nebel",
      description: "Ruhig und weit",
      tags: ["Stil/Rost", "Schiff", "schiff"],
    });
    expect(asset).toMatchObject({
      ref: "space-boys/nebel",
      description: "Ruhig und weit",
      tags: ["schiff", "stil/rost"],
    });
    const found = await ok("search_assets", { q: "rost" });
    expect(found.items.map((a: { ref: string }) => a.ref)).toEqual(["space-boys/nebel"]);

    const error = await fails("create_asset", {
      project: "space-boys",
      name: "Kaputt",
      tags: ["gut", "kaputt?"],
    });
    expect(error).toContain("Error invalid (HTTP 422)");
    expect((await ok("search_assets", { q: "kaputt" })).items).toEqual([]);
    expect((await t.api("GET", "/assets?project=space-boys")).body.items).toHaveLength(1);
  });

  test("search_assets zeigt Beschreibung (einzeilig, gekürzt) und Tags der Treffer", async () => {
    const t = await setup();
    const { ok } = await t.agentMcp();
    await ok("create_asset", {
      project: "space-boys",
      name: "Weite",
      description: "Ruhige Hintergrundmusik\nfür das Weltraum-Level",
      tags: ["musik", "stil/ruhig"],
    });
    const long = "Ruhig und weit. ".repeat(40);
    await ok("create_asset", { project: "space-boys", name: "Lang", description: long });
    await ok("create_asset", { project: "space-boys", name: "Leer" });

    const { items } = await ok("search_assets", { sort: "name" });
    const by = (name: string) => items.find((a: { name: string }) => a.name === name);
    expect(by("Weite")).toMatchObject({
      description: "Ruhige Hintergrundmusik für das Weltraum-Level",
      tags: ["musik", "stil/ruhig"],
    });
    expect(by("Leer").description).toBe("");
    // Gekürzt auf 200 Zeichen mit `…`; den ganzen Text liefert get_asset.
    expect(by("Lang").description.length).toBeLessThanOrEqual(200);
    expect(by("Lang").description.length).toBeGreaterThan(190);
    expect(by("Lang").description.endsWith("…")).toBe(true);
    expect(long.startsWith(by("Lang").description.slice(0, -1))).toBe(true);
    expect((await ok("get_asset", { asset: "space-boys/lang" })).description).toBe(long);
  });

  describe("update_asset", () => {
    test("Name, Beschreibung und Tags in einem Aufruf: addTags und removeTags ändern genau diese", async () => {
      const t = await setup();
      const { ok } = await t.agentMcp();
      const asset = await ok("create_asset", {
        project: "space-boys",
        name: "Anker",
        description: "Alt",
        tags: ["schiff", "stil/rost"],
      });

      // Nur ein Tag fällt weg, der andere bleibt.
      expect(
        await ok("update_asset", { asset: "space-boys/anker", removeTags: ["schiff"] }),
      ).toMatchObject({ ref: "space-boys/anker", name: "Anker", tags: ["stil/rost"] });

      // Alles zusammen; die Namen der Tags werden wie am Server normalisiert (`SCHIFF` ist `schiff`).
      const updated = await ok("update_asset", {
        asset: asset.id,
        name: "Großer Anker",
        description: "Rostig",
        addTags: ["Stil/Eisen", "SCHIFF"],
        removeTags: ["stil/ROST"],
      });
      expect(updated).toMatchObject({
        ref: "space-boys/anker",
        name: "Großer Anker",
        description: "Rostig",
        tags: ["schiff", "stil/eisen"],
      });
      expect((await ok("search_assets", { q: "eisen" })).items).toHaveLength(1);
      expect((await ok("search_assets", { q: "rost" })).items).toHaveLength(1); // „Rostig“

      // Ein leerer Text leert die Beschreibung; ein Tag, der schon da ist, ist kein Fehler.
      expect(
        await ok("update_asset", { asset: asset.id, description: "", addTags: ["schiff"] }),
      ).toMatchObject({ description: "", tags: ["schiff", "stil/eisen"] });
      // Ein Tag, den es nicht gibt, zu entfernen ändert nichts.
      expect(
        (await ok("update_asset", { asset: asset.id, removeTags: ["gibtsnicht"] })).tags,
      ).toEqual(["schiff", "stil/eisen"]);
    });

    test("ein Fehler ändert nichts: ungültiger Tag, derselbe Tag in beiden Listen, nichts zu ändern", async () => {
      const t = await setup();
      const { ok, fails } = await t.agentMcp();
      const asset = await ok("create_asset", {
        project: "space-boys",
        name: "Anker",
        description: "Alt",
        tags: ["schiff"],
      });
      const unchanged = async () => {
        const now = (await t.api("GET", `/assets/${asset.id}`)).body;
        expect(now).toMatchObject({ name: "Anker", description: "Alt", tags: ["schiff"] });
        expect(now.updatedAt).toBe(asset.updatedAt);
      };

      const invalid = await fails("update_asset", {
        asset: asset.id,
        name: "Neu",
        addTags: ["gut", "kaputt?"],
      });
      expect(invalid).toContain('Error invalid_tag: "kaputt?" is not a valid tag');
      await unchanged();

      // „Schiff“ ist nach dem Normalisieren `schiff`: Der Agent wollte die Schreibweise ändern, der Tag fiele weg.
      const both = await fails("update_asset", {
        asset: asset.id,
        name: "Neu",
        addTags: ["Schiff"],
        removeTags: ["schiff"],
      });
      expect(both).toContain('Error tags_conflict: "schiff" is in both addTags and removeTags');
      await unchanged();

      expect(await fails("update_asset", { asset: asset.id })).toContain(
        "Error nothing_to_update:",
      );
      expect(
        await fails("update_asset", { asset: asset.id, addTags: [], removeTags: [] }),
      ).toContain("Error nothing_to_update:");
      await unchanged();
    });

    test("mehr als 100 Tags insgesamt lehnt der Server ab (400), und der Name ändert sich nicht", async () => {
      const t = await setup();
      const { ok, fails } = await t.agentMcp();
      const full = Array.from({ length: 100 }, (_, i) => `t${i}`);
      const asset = await ok("create_asset", { project: "space-boys", name: "Voll", tags: full });
      expect(asset.tags).toHaveLength(100);
      const error = await fails("update_asset", {
        asset: asset.id,
        name: "Neu",
        addTags: ["noch-einer"],
      });
      expect(error).toContain("Error validation_failed (HTTP 400)");
      const now = (await t.api("GET", `/assets/${asset.id}`)).body;
      expect(now).toMatchObject({ name: "Voll" });
      expect(now.tags).toHaveLength(100);
    });

    test("ein Kandidaten-Set: Name, Beschreibung und Tags ändern sich wie bei einem Asset; die Referenz bleibt", async () => {
      const t = await setup();
      const { ok } = await t.agentMcp();
      const set = await ok("create_candidate_set", {
        project: "space-boys",
        name: "Lauf 1",
        description: "Sounds für die UI",
        tags: ["Sound", "ui"],
      });
      const created = (await t.api("GET", `/candidate-sets/${set.id}`)).body;
      expect(created).toMatchObject({ description: "Sounds für die UI", tags: ["sound", "ui"] });

      const changed = await ok("update_asset", {
        asset: set.ref,
        name: "UI-Sounds Arcade",
        description: "Bestätigungstöne für das Hauptmenü",
        addTags: ["Arcade"],
        removeTags: ["ui"],
      });
      expect(changed).toMatchObject({
        ref: set.ref,
        name: "UI-Sounds Arcade",
        description: "Bestätigungstöne für das Hauptmenü",
        tags: ["arcade", "sound"],
      });
      const now = (await t.api("GET", `/candidate-sets/${set.id}`)).body;
      expect(now).toMatchObject({
        ref: set.ref,
        kind: "candidate_set",
        name: "UI-Sounds Arcade",
        description: "Bestätigungstöne für das Hauptmenü",
        tags: ["arcade", "sound"],
      });
      // Mit der ID statt der Referenz: nur die Beschreibung, die Tags bleiben.
      await ok("update_asset", { asset: set.id, description: "" });
      expect((await t.api("GET", `/assets/${set.id}`)).body).toMatchObject({
        description: "",
        tags: ["arcade", "sound"],
      });
    });

    test("ein unbekanntes Asset: Fehler mit Hinweis", async () => {
      const t = await setup();
      const { fails } = await t.agentMcp();
      expect(await fails("update_asset", { asset: "space-boys/nix", name: "X" })).toContain(
        "Error not_found (HTTP 404)",
      );
    });
  });
});

/** Ein Asset mit einem PNG von 64 × 48 Pixeln; die Größe trägt der Metadaten-Job ein. */
async function imageAsset() {
  const t = await setup();
  const agent = await t.agentMcp();
  await agent.ok("create_asset", { project: "space-boys", name: "Anker" });
  const { url } = await agent.ok("upload_version", {
    asset: "space-boys/anker",
    path: "anker.png",
    mime: "image/png",
  });
  const version = (await (await t.put(url, png)).json()) as { assetId: string };
  await t.drain();
  return { t, ...agent, assetId: version.assetId };
}

describe("Verortete Kommentare (F-53)", () => {
  test("list_open_feedback nennt den Ort eines Threads samt Pixeln; ohne Ort fehlen anchor und anchorPx", async () => {
    const { t, ok, assetId } = await imageAsset();
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const pinned = await anna.request("POST", `/assets/${assetId}/comments`, {
      body: "Rost zu orange",
      anchor: { kind: "point", x: 0.61, y: 0.56 },
    });
    expect(pinned.status).toBe(201);
    const general = await anna.request("POST", `/assets/${assetId}/comments`, {
      body: "Insgesamt zu dunkel",
    });
    await tick();

    const { items } = await ok("list_open_feedback");
    const threads = Object.fromEntries(
      items[0].threads.map((thread: { id: string }) => [thread.id, thread]),
    );
    // 0.61 × 64 und 0.56 × 48, gerundet.
    expect(threads[pinned.body.id]).toMatchObject({
      anchor: { kind: "point", x: 0.61, y: 0.56 },
      anchorPx: { x: 39, y: 27 },
    });
    // Kompakt: Was es nicht gibt, steht nicht da.
    expect(Object.keys(threads[general.body.id])).not.toContain("anchor");
    expect(Object.keys(threads[general.body.id])).not.toContain("anchorPx");
  });

  test("add_comment mit anchor: der Thread ist verortet, das Ergebnis nennt Ort und Pixel", async () => {
    const { t, ok } = await imageAsset();
    const comment = await ok("add_comment", {
      asset: "space-boys/anker",
      body: "Hier fehlt die Kante",
      anchor: { kind: "point", x: 0.25, y: 0.5 },
    });
    expect(comment).toMatchObject({
      anchor: { kind: "point", x: 0.25, y: 0.5 },
      anchorPx: { x: 16, y: 24 },
    });
    expect((await t.api("GET", `/comments/${comment.id}`)).body).toMatchObject({
      anchor: { kind: "point", x: 0.25, y: 0.5 },
      anchorPx: { x: 16, y: 24 },
    });
    // Ohne Ort fehlen die Felder im Ergebnis.
    const plain = await ok("add_comment", { asset: "space-boys/anker", body: "ohne Ort" });
    expect(Object.keys(plain)).not.toContain("anchor");
    expect(Object.keys(plain)).not.toContain("anchorPx");
  });

  test("ein Anker, der nicht zur Datei passt, oder an einer Antwort: anchor_invalid (422) mit Hinweis, nichts angelegt", async () => {
    const { t, ok, fails, assetId } = await imageAsset();
    const wrongKind = await fails("add_comment", {
      asset: "space-boys/anker",
      body: "x",
      anchor: { kind: "lines", from: 1 },
    });
    expect(wrongKind).toMatch(/^Error anchor_invalid \(HTTP 422\): /);
    expect(wrongKind).toContain("must fit the file type");

    const thread = await ok("add_comment", { asset: "space-boys/anker", body: "Thread" });
    const reply = await fails("add_comment", {
      asset: "space-boys/anker",
      body: "x",
      parentId: thread.id,
      anchor: { kind: "point", x: 0.5, y: 0.5 },
    });
    expect(reply).toMatch(/^Error anchor_invalid \(HTTP 422\): /);
    expect(reply).toContain("must fit the file type");

    const listed = (await t.api("GET", `/assets/${assetId}/comments`)).body;
    expect(listed.items.map((c: { id: string }) => c.id)).toEqual([thread.id]);
  });

  test("ein Anker mit falschen Werten (x über 1) scheitert verständlich, bevor etwas angelegt wird", async () => {
    const { t, fails, assetId } = await imageAsset();
    const error = await fails("add_comment", {
      asset: "space-boys/anker",
      body: "x",
      anchor: { kind: "point", x: 2, y: 0.5 },
    });
    expect(error).toContain("anchor");
    expect(error).toContain("0 und 1");
    expect((await t.api("GET", `/assets/${assetId}/comments`)).body.items).toEqual([]);
  });

  test("get_asset nennt, wie viele der offenen Threads verortet sind; Antworten und erledigte zählen nicht", async () => {
    const { t, ok, assetId } = await imageAsset();
    expect(await ok("get_asset", { asset: "space-boys/anker" })).toMatchObject({
      openComments: 0,
      openAnchored: 0,
    });
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const pin = (body: string) =>
      anna.request("POST", `/assets/${assetId}/comments`, {
        body,
        anchor: { kind: "point", x: 0.1, y: 0.1 },
      });
    const first = await pin("Punkt 1");
    const done = await pin("Punkt 2");
    await anna.request("POST", `/assets/${assetId}/comments`, { body: "Allgemein" });
    await anna.request("POST", `/assets/${assetId}/comments`, {
      body: "Antwort",
      parentId: first.body.id,
    });
    expect((await anna.request("POST", `/comments/${done.body.id}/resolve`, {})).status).toBe(200);
    expect(await ok("get_asset", { asset: "space-boys/anker" })).toMatchObject({
      openComments: 2,
      openAnchored: 1,
    });
  });

  // Großzügiges Zeitlimit: Der CI-Runner auf dem NAS hängt zeitweise mehrere Sekunden (siehe mcp.e2e.test.ts).
  test("get_asset zählt über alle Seiten der Kommentare", { timeout: 30_000 }, async () => {
    const { t, ok, assetId } = await imageAsset();
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const actor = { userId: anna.id, mayModerate: false };
    // Mehr als eine Seite (200): Der einzige verortete Thread ist der jüngste und steht auf der letzten. Direkt über
    // den Kern angelegt, nicht in 200 Anfragen: Der CI-Runner ist langsam.
    for (let i = 0; i < 200; i++) createComment(t.db, actor, { assetId, body: `Thread ${i}` });
    createComment(t.db, actor, {
      assetId,
      body: "Der letzte",
      anchor: { kind: "point", x: 0.9, y: 0.9 },
    });
    expect(await ok("get_asset", { asset: "space-boys/anker" })).toMatchObject({
      openComments: 201,
      openAnchored: 1,
    });
  });
});

describe("list_comments (#169)", () => {
  type Core = Parameters<typeof createComment>[2];
  type Item = { id: string };
  const ids = (items: Item[]) => items.map((c) => c.id);

  /** Ein Kommentar direkt über den Kern: schnell, auch bei langem Text. Die IDs sind zeitlich geordnet (UUIDv7). */
  const post = (t: Setup, userId: string, input: Core) =>
    createComment(t.db, { userId, mayModerate: false }, input);

  test("Threads mit vollem Text, Autor als Handle, Anker samt Pixeln und Erledigung; Felder ohne Wert fehlen", async () => {
    const { t, ok, assetId } = await imageAsset();
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const text = "Der Rost ist zu **orange**. ".repeat(100);
    const root = (await anna.request("POST", `/assets/${assetId}/comments`, { body: text })).body;
    const reply = await ok("add_comment", {
      asset: "space-boys/anker",
      parentId: root.id,
      body: "Kommt in Version 2. @anna",
    });
    const pinned = (
      await anna.request("POST", `/assets/${assetId}/comments`, {
        body: "Hier fehlt die Kante",
        anchor: { kind: "point", x: 0.25, y: 0.5 },
      })
    ).body;
    expect(
      (await anna.request("POST", `/comments/${pinned.id}/resolve`, { version: 1 })).status,
    ).toBe(200);

    const { items, ...head } = await ok("list_comments", { asset: "space-boys/anker" });
    expect(head).toEqual({
      asset: "space-boys/anker",
      kind: "asset",
      url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker`,
    });
    // Wurzel, ihre Antwort, dann der nächste Thread; der Text steht vollständig da.
    expect(ids(items)).toEqual([root.id, reply.id, pinned.id]);
    const url = `${TEST_PUBLIC_URL}/p/space-boys/a/anker?v=1`;
    expect(items[0]).toMatchObject({
      parentId: null,
      version: 1,
      author: "anna",
      state: "open",
      body: text,
      mentions: [],
      editedAt: null,
      url,
    });
    expect(items[1]).toMatchObject({
      parentId: root.id,
      version: 1,
      author: "comfy-bot",
      body: "Kommt in Version 2. @anna",
      mentions: ["anna"],
      url,
    });
    expect(items[2]).toMatchObject({
      state: "resolved",
      anchor: { kind: "point", x: 0.25, y: 0.5 },
      anchorPx: { x: 16, y: 24 },
      resolvedBy: "anna",
      resolvedInVersion: 1,
    });
    expect(typeof items[2].resolvedAt).toBe("string");
    // Kompakt: Was es nicht gibt, steht nicht da (Antworten haben keinen Zustand).
    const keys = (c: object) => Object.keys(c);
    for (const key of ["anchor", "anchorPx", "resolvedBy", "resolvedAt", "resolvedInVersion"]) {
      expect(keys(items[0]), key).not.toContain(key);
    }
    expect(keys(items[1])).not.toContain("state");
  });

  test("ein eigener Wurzelkommentar ist sofort da, auch ohne Antwort eines anderen", async () => {
    const { ok } = await imageAsset();
    const mine = await ok("add_comment", { asset: "space-boys/anker", body: "Angekommen?" });
    await tick();
    // `list_open_feedback` nennt ihn erst, wenn jemand anderes antwortet.
    expect((await ok("list_open_feedback")).items).toEqual([]);
    expect((await ok("list_comments", { asset: "space-boys/anker" })).items).toMatchObject([
      { id: mine.id, author: "comfy-bot", body: "Angekommen?", state: "open" },
    ]);
  });

  test("Blättern: limit, nextCursor und Fortsetzung; ein Thread über die Seitengrenze ist mit beiden Seiten vollständig", async () => {
    const { t, ok, assetId } = await imageAsset();
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const a = post(t, anna.id, { assetId, body: "A" });
    const b = post(t, anna.id, { assetId, body: "B" });
    const reply = post(t, anna.id, { assetId, body: "Antwort auf A", parentId: a.id });
    const c = post(t, anna.id, { assetId, body: "C" });
    const d = post(t, anna.id, { assetId, body: "D" });

    const first = await ok("list_comments", { asset: "space-boys/anker", limit: 2 });
    expect(ids(first.items)).toEqual([a.id, b.id]);
    // Ohne Kürzung durch den Umfang ist es der Cursor der Route.
    const route = (await t.api("GET", `/assets/${assetId}/comments?limit=2`)).body;
    expect(first.nextCursor).toBe(route.nextCursor);

    const second = await ok("list_comments", {
      asset: "space-boys/anker",
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(ids(second.items)).toEqual([reply.id, c.id]);
    expect(second.items[0].parentId).toBe(a.id);
    const third = await ok("list_comments", {
      asset: "space-boys/anker",
      limit: 2,
      cursor: second.nextCursor,
    });
    expect(ids(third.items)).toEqual([d.id]);
    expect(third.nextCursor).toBeUndefined();

    // Ohne `limit` 50: alles auf einer Seite.
    const all = await ok("list_comments", { asset: "space-boys/anker" });
    expect(ids(all.items)).toEqual([a.id, b.id, reply.id, c.id, d.id]);
    expect(all.nextCursor).toBeUndefined();
  });

  test("Seitenumfang: drei Kommentare mit je 15.000 Zeichen ergeben 2 + 1; nichts fehlt oder steht doppelt, der Text bleibt ganz", async () => {
    const { t, ok, call, assetId } = await imageAsset();
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const bodies = ["1", "2", "3"].map((n) => n.repeat(15_000));
    const posted = bodies.map((body) => post(t, anna.id, { assetId, body }));

    const first = await ok("list_comments", { asset: "space-boys/anker", limit: 50 });
    expect(ids(first.items)).toEqual(ids(posted).slice(0, 2));
    expect(first.nextCursor).toBeDefined();
    // Der Cursor ist der der Route: Mit `limit` 2 stünde sie an derselben Stelle.
    expect(first.nextCursor).toBe(
      (await t.api("GET", `/assets/${assetId}/comments?limit=2`)).body.nextCursor,
    );
    const second = await ok("list_comments", {
      asset: "space-boys/anker",
      cursor: first.nextCursor,
    });
    expect(ids(second.items)).toEqual(ids(posted).slice(2));
    expect(second.nextCursor).toBeUndefined();
    expect([...first.items, ...second.items].map((c: { body: string }) => c.body)).toEqual(bodies);
    // Die ganze Antwort bleibt knapp über dem Umfang (Kopf, Rahmen), nicht bei 45.000 Zeichen.
    const result = await call("list_comments", { asset: "space-boys/anker" });
    expect(JSON.stringify(result.value).length).toBeLessThan(40_000 + 2_000);
  });

  test("state filtert Threads samt Antworten, version die Nummer; beide zusammen", async () => {
    const { t, ok, assetId } = await imageAsset();
    const { url } = await ok("upload_version", {
      asset: "space-boys/anker",
      path: "anker.png",
      mime: "image/png",
    });
    expect((await t.put(url, png)).status).toBe(201);
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const open1 = post(t, anna.id, { assetId, version: 1, body: "offen, Version 1" });
    const done1 = post(t, anna.id, { assetId, version: 1, body: "erledigt, Version 1" });
    const open2 = post(t, anna.id, { assetId, version: 2, body: "offen, Version 2" });
    const replyOpen = post(t, anna.id, { assetId, body: "Antwort offen", parentId: open1.id });
    const replyDone = post(t, anna.id, { assetId, body: "Antwort erledigt", parentId: done1.id });
    expect((await anna.request("POST", `/comments/${done1.id}/resolve`, {})).status).toBe(200);

    const list = async (query: Record<string, unknown>) =>
      ids((await ok("list_comments", { asset: "space-boys/anker", ...query })).items);
    expect(await list({})).toEqual(ids([open1, done1, open2, replyOpen, replyDone]));
    // Die Antwort folgt dem Zustand ihrer Wurzel.
    expect(await list({ state: "open" })).toEqual(ids([open1, open2, replyOpen]));
    expect(await list({ state: "resolved" })).toEqual(ids([done1, replyDone]));
    expect(await list({ version: 2 })).toEqual(ids([open2]));
    expect(await list({ version: 1, state: "open" })).toEqual(ids([open1, replyOpen]));
    expect(await list({ version: 3 })).toEqual([]);
  });

  test("bei einem Kandidaten-Set ist version die Kandidatennummer; die Ausgabe nennt das Set", async () => {
    const t = await setup();
    const agent = await t.agentMcp();
    const { set } = await setWithCandidates(t, agent.ok, 3);
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const post = (body: string, version: number) =>
      anna.request("POST", `/assets/${set.id}/comments`, { body, version });
    const one = (await post("Kandidat 1: Kante", 1)).body;
    const three = (await post("Kandidat 3: Farbe", 3)).body;

    const all = await agent.ok("list_comments", { asset: "space-boys/anker-lauf" });
    expect(all).toMatchObject({
      asset: "space-boys/anker-lauf",
      kind: "candidate_set",
      url: `${TEST_PUBLIC_URL}/p/space-boys/sets/anker-lauf`,
    });
    expect(ids(all.items)).toEqual([one.id, three.id]);
    expect(all.items[1].url).toBe(`${TEST_PUBLIC_URL}/p/space-boys/sets/anker-lauf?c=3`);
    // Referenz und ID des Sets gehen gleich.
    const byId = await agent.ok("list_comments", { asset: set.id, version: 3 });
    expect(byId.items).toMatchObject([{ id: three.id, version: 3 }]);
    expect(
      (await agent.ok("list_comments", { asset: "space-boys/anker-lauf", version: 2 })).items,
    ).toEqual([]);
  });

  test("editedBy (#188): Handle, wenn ein anderer als der Autor den Text geändert hat; sonst fehlt das Feld", async () => {
    const { t, ok, assetId } = await imageAsset();
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const rainer = t.user("rainer", { isAdmin: true });
    const byAdmin = (await anna.request("POST", `/assets/${assetId}/comments`, { body: "A" })).body;
    const own = (await anna.request("POST", `/assets/${assetId}/comments`, { body: "B" })).body;
    const untouched = (await anna.request("POST", `/assets/${assetId}/comments`, { body: "C" }))
      .body;
    const patched = await rainer.request("PATCH", `/comments/${byAdmin.id}`, { body: "A, korr." });
    expect(patched.status).toBe(200);
    expect((await anna.request("PATCH", `/comments/${own.id}`, { body: "B, korr." })).status).toBe(
      200,
    );

    const { items } = await ok("list_comments", { asset: "space-boys/anker" });
    expect(ids(items)).toEqual([byAdmin.id, own.id, untouched.id]);
    expect(items[0]).toMatchObject({ author: "anna", editedBy: "rainer", body: "A, korr." });
    // Der Autor selbst und ein unbearbeiteter Kommentar: kein Feld (kompakt).
    expect(Object.keys(items[1])).not.toContain("editedBy");
    expect(items[1].editedAt).not.toBeNull();
    expect(Object.keys(items[2])).not.toContain("editedBy");
    expect(items[2].editedAt).toBeNull();
  });

  test("ein Kommentar des Admin-Tokens hat den Autor null", async () => {
    const { t, ok, assetId } = await imageAsset();
    const posted = await t.api("POST", `/assets/${assetId}/comments`, { body: "vom Admin-Token" });
    expect(posted.status).toBe(201);
    expect((await ok("list_comments", { asset: "space-boys/anker" })).items).toMatchObject([
      { id: posted.body.id, author: null, body: "vom Admin-Token" },
    ]);
  });

  test("unbekanntes Asset und ungültiger Cursor: Fehler wie bei der API; ohne Kommentare eine leere Liste", async () => {
    const { ok, fails } = await imageAsset();
    expect(await fails("list_comments", { asset: "space-boys/gibt-es-nicht" })).toMatch(
      /^Error not_found \(HTTP 404\)/,
    );
    expect(await fails("list_comments", { asset: "space-boys/anker", cursor: "kaputt" })).toMatch(
      /^Error \w+ \(HTTP 422\)/,
    );
    expect((await ok("list_comments", { asset: "space-boys/anker" })).items).toEqual([]);
  });
});

describe("list_versions bei Kandidaten-Sets", () => {
  /** Ein Prompt, wie ihn ein ComfyUI-Lauf allen Kandidaten mitgibt, und ein Workflow knapp unter der Kürzungsgrenze. */
  const PROMPT = `a rusty space anchor, ${"highly detailed, ".repeat(60)}`;
  const WORKFLOW = { nodes: "x".repeat(900) };

  /** Ein Set mit `count` Kandidaten (über REST, je Anfrage höchstens 100), Seed = Nummer, gemeinsamer Prompt. */
  async function setWith(t: Awaited<ReturnType<typeof setup>>, count: number) {
    const set = (
      await t.api("POST", "/projects/space-boys/candidate-sets", {
        name: "Lauf",
        provenance: { tool: "comfyui", prompt: PROMPT, workflow: WORKFLOW },
      })
    ).body;
    const sha = await t.upload(png, "image/png");
    for (let first = 1; first <= count; first += 100) {
      const candidates = Array.from({ length: Math.min(100, count - first + 1) }, (_, i) => ({
        files: [{ path: `${first + i}.png`, sha256: sha, role: "main" }],
        provenance: { seed: first + i },
      }));
      const res = await t.api("POST", `/candidate-sets/${set.id}/candidates`, { candidates });
      expect(res.status).toBe(201);
    }
    return set;
  }

  /**
   * Obergrenze einer Seite mit Standardgröße (50 Kandidaten): je Kandidat rund 120 Zeichen, dazu einmal der Prompt.
   * Ohne Blättern und kompakte Einträge waren es bei 200 Kandidaten rund 240 000 Zeichen.
   */
  const PAGE_BOUND = 10_000;

  test("200 Kandidaten: Seiten unter fester Größe, der gemeinsame Prompt einmal, Blättern lückenlos", async () => {
    const t = await setup();
    const set = await setWith(t, 200);
    // So groß wäre das Ergebnis mit der vollen Herkunft je Kandidat.
    const full = await t.api("GET", `/candidate-sets/${set.id}?limit=200`);
    expect(JSON.stringify(full.body.candidates).length).toBeGreaterThan(200_000);

    const { ok } = await t.agentMcp({ scopes: ["read"] });
    const numbers: number[] = [];
    const sizes: number[] = [];
    let cursor: string | undefined;
    do {
      const page = await ok("list_versions", { asset: "space-boys/lauf", cursor });
      sizes.push(JSON.stringify(page).length);
      expect(page.prompt).toBe(PROMPT);
      expect(JSON.stringify(page.items)).not.toContain("highly detailed");
      expect(page.counts.total).toBe(200);
      numbers.push(...page.items.map((c: { number: number; seed: number }) => c.number));
      for (const c of page.items) expect(c.seed).toBe(c.number);
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    // Jede Nummer genau einmal, in Reihenfolge, auf vier Seiten zu je 50.
    expect(numbers).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    expect(sizes).toHaveLength(4);
    for (const size of sizes) expect(size).toBeLessThan(PAGE_BOUND);

    // Größere Seiten bis 100, mehr nicht.
    const big = await ok("list_versions", { asset: "space-boys/lauf", limit: 100 });
    expect(big.items).toHaveLength(100);
    expect(big.nextCursor).toBe("100");
    expect(JSON.stringify(big).length).toBeLessThan(2 * PAGE_BOUND);
    const { fails } = await t.agentMcp();
    expect(await fails("list_versions", { asset: "space-boys/lauf", limit: 101 })).toContain(
      "limit",
    );
  });

  test("kompakte Einträge: Seed aus Herkunft oder Datei, Thumbnail, Behalten; abweichende Prompts gekürzt", async () => {
    const t = await setup();
    const set = await setWith(t, 2);
    // Ein dritter Kandidat ohne Seed und Prompt in der Herkunft (`null` überschreibt den Prompt des Sets), aber mit
    // beidem im PNG (ComfyUI), und ein vierter mit eigenem langem Prompt und einem Seed über 2^53 als Zeichenkette.
    const { ok } = await t.agentMcp();
    const { uploads } = await ok("add_candidates", {
      set: "space-boys/lauf",
      candidates: [
        { path: "3.png", mime: "image/png", provenance: { prompt: null } },
        {
          path: "4.png",
          mime: "image/png",
          provenance: { prompt: "y".repeat(500), seed: "18446744073709551615" },
        },
      ],
    });
    for (const { url } of uploads) expect((await t.put(url, png)).status).toBe(201);
    await t.drain();
    const fromFile = (await t.api("GET", `/assets/${set.id}/versions/3`)).body.metadata.auto
      .generator;
    expect(fromFile.seed).toBeDefined();
    expect(fromFile.prompt.length).toBeGreaterThan(0);
    expect(fromFile.prompt.length).toBeLessThanOrEqual(300);

    const page = (await t.api("GET", `/candidate-sets/${set.id}`)).body;
    const ids = page.candidates.map((c: { id: string }) => c.id);
    await t.api("POST", `/candidate-sets/${set.id}/promote`, {
      ids: [ids[0]],
      target: { kind: "new-asset", name: "Anker" },
    });

    const result = await ok("list_versions", { asset: set.id });
    // Kein gemeinsamer Prompt mehr: Jeder Kandidat hat seinen eigenen, ein langer gekürzt.
    expect(result.prompt).toBeUndefined();
    expect(result.counts).toEqual({ total: 4, kept: 1 });
    const url = (n: number) => `${TEST_PUBLIC_URL}/p/space-boys/sets/lauf?c=${n}`;
    expect(result.items).toEqual([
      {
        number: 1,
        seed: 1,
        prompt: `${PROMPT.slice(0, 300)}… [${PROMPT.length} characters, see the web link]`,
        thumbnail: true,
        promoted: { ref: "space-boys/anker", version: 1 },
        url: url(1),
      },
      {
        number: 2,
        seed: 2,
        prompt: `${PROMPT.slice(0, 300)}… [${PROMPT.length} characters, see the web link]`,
        thumbnail: true,
        url: url(2),
      },
      // Die Herkunft nennt keinen Prompt und keinen Seed: Beides kommt aus der Datei.
      {
        number: 3,
        seed: fromFile.seed,
        prompt: fromFile.prompt,
        thumbnail: true,
        url: url(3),
      },
      {
        number: 4,
        seed: "18446744073709551615",
        prompt: `${"y".repeat(300)}… [500 characters, see the web link]`,
        thumbnail: true,
        url: url(4),
      },
    ]);
  });

  test("normale Assets: alle Versionen wie bisher, limit und cursor zählen nicht", async () => {
    const t = await setup();
    const { ok } = await t.agentMcp();
    await ok("create_asset", { project: "space-boys", name: "Anker" });
    for (const path of ["a.png", "b.png"]) {
      const { url } = await ok("upload_version", {
        asset: "space-boys/anker",
        path,
        mime: "image/png",
      });
      expect((await t.put(url, png)).status).toBe(201);
    }
    const result = await ok("list_versions", { asset: "space-boys/anker", limit: 1 });
    expect(result.items.map((v: { number: number }) => v.number)).toEqual([1, 2]);
    expect(result.items[0]).toHaveProperty("files");
    expect(result.nextCursor).toBeUndefined();
  });
});

describe("Hinweise zu Fehlercodes", () => {
  test("fixed_in_before_comment: Die behebende Version ist älter als die kommentierte", async () => {
    const t = await setup();
    const { ok, fails } = await t.agentMcp();
    await ok("create_asset", { project: "space-boys", name: "Anker" });
    for (const path of ["a.png", "b.png"]) {
      const { url } = await ok("upload_version", {
        asset: "space-boys/anker",
        path,
        mime: "image/png",
      });
      expect((await t.put(url, png)).status).toBe(201);
    }
    const thread = await ok("add_comment", { asset: "space-boys/anker", body: "Zu dunkel" });
    expect(thread.version).toBe(2);
    const error = await fails("resolve_comment", { commentId: thread.id, version: 1 });
    expect(error).toMatch(/^Error fixed_in_before_comment \(HTTP 422\): /);
    expect(error).toContain("Pass the commented version or a later one.");
  });
});

describe("Favorit und Entscheidung (ADR 0020)", () => {
  /** Das Asset „Anker“ mit einer Version, ein Set des Agenten mit Ziel und `n` Kandidaten über MCP und REST. */
  async function favoriteSetup(n = 3) {
    const t = await setup();
    const agent = await t.agentMcp();
    const sha = await t.upload(png, "image/png");
    await t.api("POST", "/assets", {
      project: "space-boys",
      name: "Anker",
      version: { files: [{ path: "anker.png", sha256: sha, role: "main" }] },
    });
    const set = await agent.ok("create_candidate_set", {
      project: "space-boys",
      name: "Anker, Lauf 1",
      description: "Seeds",
      target: "space-boys/anker",
    });
    if (n > 0) {
      const added = await t
        .token(t.bot.id)
        .request("POST", `/candidate-sets/${set.id}/candidates`, {
          candidates: Array.from({ length: n }, (_, i) => ({
            files: [{ path: `${i + 1}.png`, sha256: sha, role: "main" }],
            provenance: { seed: i + 1 },
          })),
        });
      expect(added.status).toBe(201);
    }
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    return { t, ...agent, set, anna };
  }

  test("create_candidate_set mit target nennt das Ziel; set_favorite macht #2 zur aktuellen Version und nennt sie", async () => {
    const { t, ok, set } = await favoriteSetup();
    expect(set.target).toEqual({
      ref: "space-boys/anker",
      url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker`,
    });
    const result = await ok("set_favorite", { set: "space-boys/anker-lauf-1", number: 2 });
    expect(result).toEqual({
      set: "space-boys/anker-lauf-1",
      favorite: 2,
      pick: 2,
      target: {
        ref: "space-boys/anker",
        version: 2,
        url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker?v=2`,
      },
      url: `${TEST_PUBLIC_URL}/p/space-boys/sets/anker-lauf-1?c=2`,
    });
    // Mit der Ref des Ziels arbeitet der Agent weiter.
    const asset = await ok("get_asset", { asset: "space-boys/anker" });
    expect(asset).toMatchObject({ currentVersion: 2, status: "draft" });
    // Wiederholt mit demselben Schlüssel: keine zweite Version.
    await ok("set_favorite", { set: set.id, number: 3, idempotencyKey: "fav" });
    await ok("set_favorite", { set: set.id, number: 3, idempotencyKey: "fav" });
    const versions = await ok("list_versions", { asset: "space-boys/anker" });
    expect(versions.items.map((v: { number: number }) => v.number)).toEqual([1, 2, 3]);
    // Anker v1, drei Kandidaten, Favorit #2 und #3 (der wiederholte Aufruf legt nichts an).
    expect(t.db.$client.prepare("SELECT count(*) AS n FROM versions").get()).toEqual({ n: 6 });
  });

  test("list_versions eines Sets nennt Favorit, Wahl, Ziel, Entscheidung und die Version je Kandidat", async () => {
    const { ok, set, anna } = await favoriteSetup();
    const before = await ok("list_versions", { asset: set.id });
    for (const key of ["favorite", "pick", "decision"]) {
      expect(before, key).not.toHaveProperty(key);
    }
    // Das Ziel steht seit dem Anlegen fest, ohne Wahl noch ohne Version.
    expect(before.target).toEqual({
      ref: "space-boys/anker",
      url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker`,
    });
    expect(before.items[0]).not.toHaveProperty("targetVersion");
    await ok("set_favorite", { set: set.id, number: 2 });
    expect(
      (
        await anna.request("PUT", `/candidate-sets/${set.id}/decision`, {
          kind: "picked",
          number: 3,
          makeCurrent: true,
        })
      ).status,
    ).toBe(200);
    const after = await ok("list_versions", { asset: set.id });
    expect(after).toMatchObject({
      favorite: 2,
      pick: 3,
      target: { ref: "space-boys/anker", version: 3 },
      decision: { kind: "picked", by: "anna" },
    });
    expect(after.items.map((c: { targetVersion?: number }) => c.targetVersion)).toEqual([
      undefined,
      2,
      3,
    ]);
  });

  test("list_open_feedback reicht die Entscheidung durch, den Urheber als Handle; der Thread steht am Kandidaten in der Gruppe des Sets", async () => {
    const { ok, set, anna } = await favoriteSetup();
    await ok("set_favorite", { set: set.id, number: 2 });
    await anna.request("PUT", `/candidate-sets/${set.id}/decision`, {
      kind: "picked",
      number: 3,
      makeCurrent: true,
    });
    await tick();
    const { items } = await ok("list_open_feedback");
    const group = items.find((g: { ref: string }) => g.ref === "space-boys/anker-lauf-1");
    // Kompakt: Nur ein Rohmaterial-Set trägt `raw`.
    expect(group).not.toHaveProperty("raw");
    expect(group.decision).toMatchObject({
      kind: "picked",
      pick: { number: 3, ref: "space-boys/anker", version: 3 },
      favorite: 2,
      by: "anna",
    });
    expect(group.threads).toHaveLength(1);
    expect(group.threads[0]).toMatchObject({ version: 3, reasons: ["own_version"] });
    expect(group.threads[0].comments[0]).toMatchObject({
      author: "anna",
      body: "Gewählt: #3 statt deines Favoriten #2.",
    });
    expect(items.find((g: { ref: string }) => g.ref === "space-boys/anker")).toBeUndefined();
  });

  test("Fehler mit Hinweis: set_decided nach der Entscheidung, agent_only mit dem Token eines Menschen", async () => {
    const { t, fails, set, anna } = await favoriteSetup();
    await anna.request("PUT", `/candidate-sets/${set.id}/decision`, { kind: "none" });
    const decided = await fails("set_favorite", { set: set.id, number: 1 });
    expect(decided).toMatch(/^Error set_decided \(HTTP 409\): /);
    expect(decided).toContain("Create a follow-up set");
    const human = await t.mcp(t.token(anna.id).token);
    const notAgent = await human.fails("set_favorite", { set: set.id, number: 1 });
    expect(notAgent).toMatch(/^Error agent_only \(HTTP 403\): /);
    const asset = await human.fails("set_favorite", { set: "space-boys/anker", number: 1 });
    expect(asset).toContain("not_a_candidate_set");
    for (const code of ["agent_only", "set_decided", "target_moved", "target_archived"]) {
      expect(HINTS[code], code).toMatch(/^[A-Z][\x20-\x7e]+\.$/);
    }
    // Nur Codes, die ein Werkzeug liefern kann (#295): Entscheiden ruft kein Werkzeug, Mitglieder verwaltet keins, eine
    // Route ohne Eintrag sperrt ein Token mit `token_not_allowed`, und was eine vorsignierte URL meldet, sieht curl.
    for (const code of [
      "agent_decision_forbidden",
      "last_project_admin",
      "route_not_registered",
      "url_used",
      "issuer_not_authorized",
    ]) {
      expect(HINTS, code).not.toHaveProperty(code);
    }
  });

  test("Anleitung und Beschreibungen: Favorit setzen, weiterarbeiten, nie warten, Entscheidung und Thread lesen", async () => {
    const { client } = await favoriteSetup(0);
    const instructions = client.getInstructions() ?? "";
    for (const text of [
      "set_favorite",
      "never wait for a human",
      "decision",
      "Gewählt: #n statt deines Favoriten #m.",
      "resolve_comment",
      "set_decided",
    ]) {
      expect(instructions, text).toContain(text);
    }
    const { tools } = await client.listTools();
    const description = (name: string) => tools.find((tool) => tool.name === name)?.description;
    expect(description("list_open_feedback")).toContain("decision");
    expect(description("create_candidate_set")).toContain("target");
    expect(description("set_favorite")).toContain("Needs scopes read and write");
  });

  test("Anleitung und Beschreibungen (ADR 0021): Nehmen macht aktuell, Passt lässt sie, der Thread hängt am Kandidaten", async () => {
    const { client } = await favoriteSetup(0);
    const instructions = client.getInstructions() ?? "";
    for (const text of [
      'A candidate the human took ("Take") becomes the current version of the target',
      '"Looks good" confirms the pick and leaves the current version as it is',
      "sits on that candidate (in the set's group of list_open_feedback, version = candidate number)",
      "A new pick or none resolves it.",
    ]) {
      expect(instructions, text).toContain(text);
    }
    expect(instructions).not.toContain("that candidate is now the current version of the target");
    const { tools } = await client.listTools();
    const description = (name: string) =>
      tools.find((tool) => tool.name === name)?.description ?? "";
    for (const text of [
      "if they take it, it becomes the current version of the same target",
      '"Looks good" leaves the current version as it is',
      "an open thread on that candidate (in the set's group, version = candidate number)",
    ]) {
      expect(description("set_favorite"), text).toContain(text);
    }
    for (const text of [
      "a candidate the human took is the current version of the target",
      '"Looks good" leaves the current version as it is',
      "sits on that candidate, in threads of the set's group (version = candidate number)",
      "a new pick or none resolves it",
    ]) {
      expect(description("list_open_feedback"), text).toContain(text);
    }
    for (const name of ["set_favorite", "list_open_feedback"]) {
      expect(description(name), name).not.toContain("on that version");
    }
  });

  test("Anleitung und create_candidate_set (ADR 0021): ein Set ohne Favorit ist eine Frage, review wartet auf niemanden, kiste sync ist Pflicht in jedem Repo (ADR 0026), die Beschreibung beginnt mit dem Anlass (ADR 0025)", async () => {
    const { client } = await favoriteSetup(0);
    const instructions = client.getInstructions() ?? "";
    for (const text of [
      "Set a favorite whenever you can choose",
      "A set without a favorite is a question to the human",
      'it waits under "Questions for you" on their start page in the web UI',
      "A set with a favorite never waits there",
      "pass it when that asset exists",
      "names the same target or derivedFrom",
      "A series of different motifs (nothing to choose) does not go into a set",
      "it waits for no one and rings no bell",
      "In every repo that uses assets from Kiste, run kiste init once",
      "This is required, not optional",
      "A repo reports under its own name for every Kiste project it has files from",
      "the token needs write access there",
      // Befunde der Gesamtprüfung von ADR 0026 (#379).
      "kiste init --name <repo> with the repository's name",
      "reload it from /cli/kiste.mjs on this server",
      "kiste pull <project/asset> --version <n> -o <path> --force",
      "it reports the list under the new name first and signs the old one off after",
      "the description of a set starts with one sentence on the occasion",
      "A finished result goes to review, also each motif of a series",
    ]) {
      expect(instructions, text).toContain(text);
    }
    // Der Notbehelf „genau ein Repo meldet je Projekt“ (ADR 0025, Nachtrag) gilt seit ADR 0026 nicht mehr.
    expect(instructions).not.toContain("Exactly one repo");
    expect(instructions).not.toContain("does not run kiste sync");
    // Der Eingang ist keine Seite mehr (ADR 0029): Fragen stehen auf dem Start unter „Questions for you“.
    expect(instructions).not.toMatch(/inbox/i);
    const { tools } = await client.listTools();
    const create = tools.find((tool) => tool.name === "create_candidate_set");
    for (const text of [
      "set_favorite whenever you can choose",
      'A set without a favorite is a question to the human and waits under "Questions for you" on their start page',
      "a set with a favorite never waits there",
      "pass it when the asset exists",
      "name the same target (or derivedFrom) in a follow-up run",
      "A series of different motifs (nothing to choose) does not go into a set",
    ]) {
      expect(create?.description, text).toContain(text);
    }
    expect(create?.description).not.toMatch(/inbox/i);
    expect(create?.inputSchema.properties?.target).toMatchObject({
      description: expect.stringContaining("pass it when the asset exists"),
    });
  });
});

describe("Rohmaterial-Sets (ADR 0021)", () => {
  /**
   * Das Asset „Durst“ (eine Version, der geschnittene Ton) und über MCP ein Rohmaterial-Set des Agenten „Durst,
   * Aufnahmen“ mit drei Kandidaten, mit Ziel `space-boys/durst` oder ohne; Anna ist Bearbeiterin.
   */
  async function rawSetup(options: { target?: boolean } = {}) {
    const t = await setup();
    const agent = await t.agentMcp();
    const bot = t.token(t.bot.id);
    const sha = await t.upload("geschnitten", "audio/wav");
    const durst = (
      await t.api("POST", "/assets", {
        project: "space-boys",
        name: "Durst",
        version: { files: [{ path: "durst.wav", sha256: sha, role: "main" }] },
      })
    ).body;
    const set = await agent.ok("create_candidate_set", {
      project: "space-boys",
      name: "Durst, Aufnahmen",
      description: "Ungeschnittene Aufnahmen",
      raw: true,
      ...(options.target === false ? {} : { target: "space-boys/durst" }),
    });
    const raw = await t.upload("roh", "audio/wav");
    const added = await bot.request("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [1, 2, 3].map((n) => ({
        files: [{ path: `aufnahme_${n}.wav`, sha256: raw, role: "main" }],
      })),
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    /** Der Agent lädt eine aus Kandidat `n` gebaute Version in Durst hoch (sie wird aktuell); liefert ihre Nummer. */
    const upload = async (n: number) => {
      const built = await t.upload(`gebaut-${n}-${Math.random()}`, "audio/wav");
      const res = await bot.request("POST", `/assets/${durst.id}/versions`, {
        files: [{ path: "durst.wav", sha256: built, role: "main" }],
        provenance: { sources: [`space-boys/durst-aufnahmen#${n}`] },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.number as number;
    };
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const decide = (body: Record<string, unknown>) =>
      anna.request("PUT", `/candidate-sets/${set.id}/decision`, body);
    return { t, ...agent, bot, durst, set, upload, anna, decide };
  }

  const durstUrl = (version?: number) =>
    `${TEST_PUBLIC_URL}/p/space-boys/a/durst${version === undefined ? "" : `?v=${version}`}`;

  test("create_candidate_set mit raw; ein Folge-Set erbt es, uneinige Vorgänger scheitern mit Hinweis auf raw", async () => {
    const { t, ok, fails, bot, set } = await rawSetup();
    expect(set).toMatchObject({
      ref: "space-boys/durst-aufnahmen",
      raw: true,
      target: { ref: "space-boys/durst", url: durstUrl() },
    });
    expect((await ok("list_versions", { asset: set.id })).raw).toBe(true);
    // Ein normales Set: Das Feld fehlt (kompakt), in der Antwort wie im Kontaktabzug.
    const plain = await ok("create_candidate_set", { project: "space-boys", name: "Normal" });
    expect(plain).not.toHaveProperty("raw");
    expect(await ok("list_versions", { asset: plain.id })).not.toHaveProperty("raw");

    const next = await ok("create_candidate_set", {
      project: "space-boys",
      name: "Durst, Aufnahmen 2",
      derivedFrom: [{ ref: set.ref, number: 1 }],
    });
    expect(next).toMatchObject({ raw: true, target: { ref: "space-boys/durst" } });

    // Ein normaler und ein Rohmaterial-Vorgänger: Ohne raw entsteht nichts, und die Meldung nennt raw.
    const sha = await t.upload(png, "image/png");
    const added = await bot.request("POST", `/candidate-sets/${plain.id}/candidates`, {
      candidates: [{ files: [{ path: "1.png", sha256: sha, role: "main" }] }],
    });
    expect(added.status).toBe(201);
    const derivedFrom = [
      { ref: set.ref, number: 1 },
      { ref: plain.ref, number: 1 },
    ];
    const mixed = await fails("create_candidate_set", {
      project: "space-boys",
      name: "Gemischt",
      derivedFrom,
    });
    expect(mixed).toMatch(/^Error invalid \(HTTP 422\): .*raw/);
    const explicit = await ok("create_candidate_set", {
      project: "space-boys",
      name: "Gemischt",
      derivedFrom,
      raw: false,
    });
    expect(explicit).not.toHaveProperty("raw");
  });

  test("Favorit erst nach set_built: hochladen, melden, Favorit; die gebaute Version wird aktuell, ohne Kopie", async () => {
    const { t, ok, fails, set } = await rawSetup();
    const notBuilt = await fails("set_favorite", { set: set.id, number: 1 });
    expect(notBuilt).toMatch(/^Error not_built \(HTTP 422\): /);
    expect(notBuilt).toContain(HINTS.not_built);

    // Der Weg der Anleitung: gebaut hochladen (über MCP und curl), melden, dann der Favorit.
    const { url } = await ok("upload_version", {
      asset: "space-boys/durst",
      path: "durst.wav",
      mime: "audio/wav",
      provenance: { sources: ["space-boys/durst-aufnahmen#1"] },
    });
    expect((await t.put(url, "gebaut")).status).toBe(201);
    const built = await ok("set_built", { set: "space-boys/durst-aufnahmen", number: 1 });
    expect(built).toEqual({
      set: "space-boys/durst-aufnahmen",
      number: 1,
      target: { ref: "space-boys/durst", version: 2, url: durstUrl(2) },
      isPick: false,
      url: `${TEST_PUBLIC_URL}/p/space-boys/sets/durst-aufnahmen?c=1`,
    });
    // Eine spätere Version verdrängt die gebaute; der Favorit macht sie wieder aktuell, ohne eine weitere anzulegen.
    const later = await ok("upload_version", {
      asset: "space-boys/durst",
      path: "durst.wav",
      mime: "audio/wav",
    });
    expect((await t.put(later.url, "später")).status).toBe(201);
    expect(await ok("set_favorite", { set: set.id, number: 1 })).toEqual({
      set: "space-boys/durst-aufnahmen",
      favorite: 1,
      pick: 1,
      target: { ref: "space-boys/durst", version: 2, url: durstUrl(2) },
      url: `${TEST_PUBLIC_URL}/p/space-boys/sets/durst-aufnahmen?c=1`,
    });
    expect(await ok("get_asset", { asset: "space-boys/durst" })).toMatchObject({
      currentVersion: 2,
    });
    const versions = await ok("list_versions", { asset: "space-boys/durst" });
    expect(versions.items.map((v: { number: number }) => v.number)).toEqual([1, 2, 3]);
    const page = await ok("list_versions", { asset: set.id });
    expect(page).toMatchObject({ raw: true, favorite: 1, pick: 1, target: { version: 2 } });
    expect(page.items.map((c: { targetVersion?: number }) => c.targetVersion)).toEqual([
      2,
      undefined,
      undefined,
    ]);

    // Meldet der Agent dieselbe Version für #2, wandert sie dorthin: Der Favorit #1 ist dann nicht mehr gebaut.
    expect(await ok("set_built", { set: set.id, number: 2, version: 2 })).toMatchObject({
      number: 2,
      isPick: false,
      target: { version: 2 },
    });
    const moved = await ok("list_versions", { asset: set.id });
    expect(moved).toMatchObject({ favorite: 1, pick: { number: 1, built: false } });
    expect(moved.target).not.toHaveProperty("version");
    expect(moved.items.map((c: { targetVersion?: number }) => c.targetVersion)).toEqual([
      undefined,
      2,
      undefined,
    ]);
  });

  test("set_built: Fehler mit Hinweis (set_not_raw, version_taken, target_mismatch, agent_only); nichts ändert sich", async () => {
    const { t, ok, fails, bot, set, anna } = await rawSetup();
    // Ein normales Set mit demselben Ziel: Sein Favorit #1 wird Durst v2.
    const plain = await ok("create_candidate_set", {
      project: "space-boys",
      name: "Durst, normal",
      target: "space-boys/durst",
    });
    const sha = await t.upload("normal", "audio/wav");
    await bot.request("POST", `/candidate-sets/${plain.id}/candidates`, {
      candidates: [{ files: [{ path: "1.wav", sha256: sha, role: "main" }] }],
    });
    await ok("set_favorite", { set: plain.id, number: 1 });

    const errors = [
      [await fails("set_built", { set: plain.id, number: 1 }), "set_not_raw", 409],
      [await fails("set_built", { set: set.id, number: 1, version: 2 }), "version_taken", 409],
    ] as const;
    await t.api("POST", "/assets", { project: "space-boys", name: "Kompass" });
    const mismatch = await fails("set_built", {
      set: set.id,
      number: 1,
      asset: "space-boys/kompass",
    });
    const human = await t.mcp(t.token(anna.id).token);
    const notAgent = await human.fails("set_built", { set: set.id, number: 1 });
    for (const [error, code, status] of [
      ...errors,
      [mismatch, "target_mismatch", 422],
      [notAgent, "agent_only", 403],
    ] as const) {
      expect(error, code).toMatch(new RegExp(`^Error ${code} \\(HTTP ${status}\\): `));
      expect(error, code).toContain(HINTS[code]);
    }
    expect(await fails("set_built", { set: "space-boys/durst", number: 1 })).toContain(
      "not_a_candidate_set",
    );
    // Englisch (nur ASCII), ganze Sätze; agent_only nennt auch das Melden.
    for (const code of ["not_built", "set_not_raw", "target_mismatch", "version_taken"]) {
      expect(HINTS[code], code).toMatch(/^[A-Z][\x20-\x7e]+\.$/);
    }
    expect(HINTS.agent_only).toContain("report a built version");
    const page = await ok("list_versions", { asset: set.id });
    expect(page.items.map((c: { targetVersion?: number }) => c.targetVersion)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("ohne Ziel: asset wird das Ziel; mit idempotencyKey dieselbe Antwort und nur eine Audit-Zeile", async () => {
    const { t, ok, fails, set, upload } = await rawSetup({ target: false });
    expect(set).not.toHaveProperty("target");
    expect(await fails("set_built", { set: set.id, number: 2 })).toMatch(
      /^Error invalid \(HTTP 422\): /,
    );
    const v2 = await upload(2);
    const args = { set: set.id, number: 2, asset: "space-boys/durst", idempotencyKey: "built-2" };
    const first = await ok("set_built", args);
    expect(first).toEqual({
      set: "space-boys/durst-aufnahmen",
      number: 2,
      target: { ref: "space-boys/durst", version: v2, url: durstUrl(v2) },
      isPick: false,
      url: `${TEST_PUBLIC_URL}/p/space-boys/sets/durst-aufnahmen?c=2`,
    });
    expect(await ok("set_built", args)).toEqual(first);
    const audit = (await t.api("GET", "/audit?action=set.built")).body.items;
    expect(audit).toHaveLength(1);
    // Das Ziel steht jetzt fest, ohne Wahl noch ohne Version.
    expect((await ok("list_versions", { asset: set.id })).target).toEqual({
      ref: "space-boys/durst",
      url: durstUrl(),
    });
  });

  test("Nehmen eines nicht gebauten Kandidaten: list_open_feedback und list_versions zeigen ihn als nicht gebaut", async () => {
    const { ok, set, upload, decide } = await rawSetup();
    const v2 = await upload(1);
    await ok("set_built", { set: set.id, number: 1 });
    await ok("set_favorite", { set: set.id, number: 1 });
    expect((await decide({ kind: "picked", number: 3, makeCurrent: true })).status).toBe(200);
    await tick();
    const { items } = await ok("list_open_feedback");
    const group = items.find((g: { ref: string }) => g.ref === "space-boys/durst-aufnahmen");
    expect(group.raw).toBe(true);
    expect(group.decision).toEqual({
      kind: "picked",
      pick: { number: 3, ref: "space-boys/durst", built: false },
      favorite: 1,
      reasons: [],
      note: "",
      by: "anna",
      at: expect.any(String),
    });
    expect(
      group.threads.map((thread: { version: number; comments: { body: string }[] }) => [
        thread.version,
        thread.comments[0]?.body,
      ]),
    ).toEqual([[3, "Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version."]]);
    const page = await ok("list_versions", { asset: set.id });
    expect(page).toMatchObject({
      raw: true,
      favorite: 1,
      pick: { number: 3, built: false },
      target: { ref: "space-boys/durst", url: durstUrl() },
      decision: { kind: "picked", by: "anna" },
    });
    expect(page.target).not.toHaveProperty("version");
    expect((await ok("get_asset", { asset: "space-boys/durst" })).currentVersion).toBe(v2);

    // Der Agent baut #3, meldet es (die Wahl) und erledigt den Thread; danach ist die Wahl gebaut.
    const v3 = await upload(3);
    expect(await ok("set_built", { set: set.id, number: 3 })).toMatchObject({
      number: 3,
      isPick: true,
      target: { version: v3 },
    });
    expect(await ok("list_versions", { asset: set.id })).toMatchObject({
      pick: 3,
      target: { ref: "space-boys/durst", version: v3, url: durstUrl(v3) },
    });
    expect((await ok("resolve_comment", { commentId: group.threads[0].id })).state).toBe(
      "resolved",
    );
  });

  test("ohne Favorit und Ziel: die Wahl hat weder Ref noch Version, nur built: false", async () => {
    const { ok, set, decide } = await rawSetup({ target: false });
    expect((await decide({ kind: "picked", number: 2, makeCurrent: true })).status).toBe(200);
    await tick();
    const { items } = await ok("list_open_feedback");
    const group = items.find((g: { ref: string }) => g.ref === "space-boys/durst-aufnahmen");
    expect(group.decision.pick).toEqual({ number: 2, built: false });
    expect(group.decision.favorite).toBeNull();
    expect(group.threads[0].comments[0].body).toBe("Gewählt: #2. Bau daraus eine neue Version.");
    const page = await ok("list_versions", { asset: set.id });
    expect(page.pick).toEqual({ number: 2, built: false });
    expect(page).not.toHaveProperty("target");
    expect(page).not.toHaveProperty("favorite");
  });

  test("Anleitung und Beschreibungen: raw anlegen, bauen, set_built, dann Favorit; der Thread bittet ums Bauen", async () => {
    const t = await setup();
    const { client } = await t.agentMcp();
    const instructions = client.getInstructions() ?? "";
    for (const text of [
      "create the set with raw: true",
      "Kiste then never copies a candidate into the target, not even when a human takes one",
      'upload_version with provenance sources: ["<project>/<set>#<n>"]',
      "report it with set_built, then mark that candidate with set_favorite",
      'A thread "Gewählt: … Bau daraus eine neue Version."',
      "first check that the thread is still open",
      "then resolve the thread with resolve_comment",
      "In a raw-material set the pick can be unbuilt (pick has built: false and no version)",
      '"Gewählt: #n. Bau daraus eine neue Version."',
    ]) {
      expect(instructions, text).toContain(text);
    }
    const { tools } = await client.listTools();
    const tool = (name: string) => tools.find((entry) => entry.name === name);
    const description = (name: string) => tool(name)?.description ?? "";
    const built = tool("set_built");
    expect(built?.inputSchema.required).toEqual(["set", "number"]);
    for (const text of [
      "raw: true",
      'provenance sources: ["<project>/<set>#<n>"]',
      "target_mismatch",
      "version_taken",
      "isPick",
      "resolve_comment",
      "agent_only",
      "set_not_raw",
      "Needs scopes read and write and at least the role editor in the project.",
    ]) {
      expect(description("set_built"), text).toContain(text);
    }
    expect(description("set_favorite")).toContain("not_built");
    expect(description("create_candidate_set")).toContain("pass raw: true");
    expect(tool("create_candidate_set")?.inputSchema.properties?.raw).toMatchObject({
      description: expect.stringContaining("set_built"),
    });
    expect(description("list_open_feedback")).toContain("{number, ref, built: false}");
    expect(description("list_open_feedback")).toContain("A raw-material set has raw: true");
    expect(description("list_versions")).toContain("{number, built: false}");
    expect(description("list_versions")).toContain("raw: true");
  });
});
