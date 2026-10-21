// Audit-Log für Projekte, Assets, Tags und das Anlegen von Versionen und Kandidaten (#181, F-75, ADR 0018): je Route
// eine Szenario-Zeile mit Fixture, Request und den erwarteten Zeilen, gelaufen mit Admin-Token, Session und (wo die
// Route Tokens annimmt) einem Agenten-Token. #205 erweitert dieselbe Tabelle um Versionen, Status, Sets und Kommentare.
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { AUDIT_CATALOG, type AuditAction } from "@kiste/core";
import { removeMember } from "@kiste/core/db";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, test } from "vitest";
import { ROUTE_AUDIT, type RouteAudit } from "./audit-routes.ts";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "./testing.ts";

const apps: ReturnType<typeof testApp>[] = [];

afterEach(() => {
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

type Auth = "admin" | "session" | "token";
// biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
type Body = any;
type Reply = { status: number; body: Body; res: Response };
type Send = (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<Reply>;

/** Eine Zeile von `audit_events`, wie SQLite sie liefert (`details` geparst). */
type Row = {
  id: string;
  action: string;
  auth: string;
  actor_id: string | null;
  actor_handle: string | null;
  token_id: string | null;
  token_prefix: string | null;
  via: string;
  project_id: string | null;
  target_type: string | null;
  target_id: string | null;
  target_ref: string | null;
  details: Record<string, unknown>;
  request_id: string | null;
};

const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");

/**
 * App mit Projekt `space-boys` und Zielprojekt `ziel`, dem globalen Admin `rainer` (Session), dem Agenten `comfy-bot`
 * mit einem Token und je einem Client für Admin-Token, Session und Token. `rows()` liest das Audit-Log in Reihenfolge.
 */
async function fixture() {
  const t = testApp();
  apps.push(t);
  const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
  const target = (await t.api("POST", "/projects", { name: "Ziel" })).body;
  const rainer = t.user("rainer", { isAdmin: true });
  const bot = t.agent("comfy-bot");
  const botToken = t.token(bot.id);
  const prefix = (
    t.db.$client.prepare("SELECT prefix FROM api_tokens WHERE id = ?").get(botToken.id) as {
      prefix: string;
    }
  ).prefix;
  const main = await t.upload("bild", "image/png");
  const extra = await t.upload("extra");

  const send =
    (auth: Record<string, string>): Send =>
    async (method, path, body, headers = {}) => {
      const res = await t.app.request(`/api/v1${path}`, {
        method,
        headers: { ...auth, "Content-Type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : undefined, res };
    };
  const clients: Record<Auth, Send> = {
    admin: send({ Authorization: `Bearer ${TEST_TOKEN}` }),
    session: send({ Cookie: rainer.cookie, Origin: TEST_PUBLIC_URL }),
    token: send({ Authorization: `Bearer ${botToken.token}` }),
  };
  /** Wer in den Zeilen stehen muss, je Anmeldung. */
  const actors: Record<Auth, Partial<Row>> = {
    admin: {
      auth: "admin",
      actor_id: null,
      actor_handle: null,
      token_id: null,
      token_prefix: null,
    },
    session: {
      auth: "session",
      actor_id: rainer.id,
      actor_handle: "rainer",
      token_id: null,
      token_prefix: null,
    },
    token: {
      auth: "token",
      actor_id: bot.id,
      actor_handle: "comfy-bot",
      token_id: botToken.id,
      token_prefix: prefix,
    },
  };

  const rows = (): Row[] =>
    (t.db.$client.prepare("SELECT * FROM audit_events ORDER BY id").all() as Row[]).map((r) => ({
      ...r,
      details: JSON.parse(r.details as unknown as string),
    }));
  const count = () =>
    (t.db.$client.prepare("SELECT count(*) AS n FROM audit_events").get() as { n: number }).n;

  /** Asset im Projekt (ohne Version), über das Admin-Token. */
  const asset = async (name = "Anker", extraBody: Record<string, unknown> = {}) =>
    (await t.api("POST", "/assets", { project: project.id, name, ...extraBody })).body;
  const set = async () =>
    (await t.api("POST", `/projects/${project.id}/candidate-sets`, { name: "Lauf" })).body;
  const version = (path = "bild.png") => ({ files: [{ path, sha256: main, role: "main" }] });

  return {
    ...t,
    project,
    target,
    rainer,
    bot,
    botToken,
    prefix,
    main,
    extra,
    clients,
    actors,
    rows,
    count,
    asset,
    set,
    version,
    local: (url: string) => {
      const { pathname, search } = new URL(url);
      return pathname + search;
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Erwartete Zeile: Aktion und Ziel, dazu ausgewählte `details` (Teilmenge). */
type Expected = {
  action: AuditAction;
  project_id: string;
  target_ref: string;
  target_id?: string;
  details?: Record<string, unknown>;
  via?: "direct" | "presigned";
};

type Scenario = {
  /** Schlüssel in `ROUTE_AUDIT`. */
  route: string;
  name: string;
  /** Anmeldungen, mit denen die Route gelingt; Routen ab Projekt-Admin nehmen keine Tokens. */
  auth: readonly Auth[];
  /**
   * Vorbereitung; was sie ins Audit-Log schreibt, zählt nicht. `send` ist der Client des Laufs (bei
   * `PUT /upload-intents/:id` stellt er die URL aus).
   */
  // biome-ignore lint/suspicious/noExplicitAny: Jedes Szenario reicht seine eigene Vorbereitung an `run` und `expect`.
  setup?: (f: Fixture, send: Send) => Promise<any>;
  /** Der Request; `headers` gehen auch an Requests ohne Anmeldung (Einlösen einer URL). */
  // biome-ignore lint/suspicious/noExplicitAny: siehe `setup`.
  run: (f: Fixture, send: Send, ctx: any, headers: Record<string, string>) => Promise<Reply>;
  // biome-ignore lint/suspicious/noExplicitAny: siehe `setup`.
  expect: (f: Fixture, ctx: any, reply: Reply) => Expected[];
  /** Schreibt bewusst keine Zeile (ADR 0018); ohne Audit-Tabelle gelingt er also, „fail closed“ gilt nicht. */
  silent?: true;
};

const ALL: readonly Auth[] = ["admin", "session", "token"];
const NO_TOKEN: readonly Auth[] = ["admin", "session"];

/** Stellt mit `send` eine Upload-URL aus; Ausstellen schreibt nichts ins Audit-Log. */
async function issueUpload(send: Send, target: Record<string, unknown>) {
  const intent = await send("POST", "/upload-intents", { target, path: "bild.png" });
  expect(intent.status, JSON.stringify(intent.body)).toBe(201);
  return intent.body as { id: string; url: string };
}

/** Löst eine Upload-URL ohne Anmeldung ein, wie `curl -T`. */
async function redeem(f: Fixture, url: string, headers: Record<string, string>): Promise<Reply> {
  const res = await f.app.request(f.local(url), { method: "PUT", body: "hochgeladen", headers });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined, res };
}

const SCENARIOS: Scenario[] = [
  {
    route: "POST /api/v1/projects",
    name: "Projekt anlegen",
    auth: NO_TOKEN,
    run: (_f, send) => send("POST", "/projects", { name: "Neu" }),
    expect: (_f, _ctx, reply) => [
      {
        action: "project.created",
        project_id: reply.body.id,
        target_ref: "neu",
        details: { name: "Neu", slug: "neu" },
      },
    ],
  },
  {
    route: "PATCH /api/v1/projects/:project",
    name: "Projekt ändern",
    auth: NO_TOKEN,
    run: (f, send) =>
      send("PATCH", `/projects/${f.project.id}`, { name: "Space Girls", description: "neu" }),
    expect: (f) => [
      {
        action: "project.updated",
        project_id: f.project.id,
        target_ref: "space-boys",
        details: { name: { from: "Space Boys", to: "Space Girls" }, description: true },
      },
    ],
  },
  {
    route: "POST /api/v1/projects/:project/archive",
    name: "Projekt archivieren",
    auth: NO_TOKEN,
    run: (f, send) => send("POST", `/projects/${f.project.slug}/archive`),
    expect: (f) => [
      { action: "project.archived", project_id: f.project.id, target_ref: "space-boys" },
    ],
  },
  {
    route: "POST /api/v1/projects/:project/unarchive",
    name: "Projekt wiederherstellen",
    auth: NO_TOKEN,
    setup: async (f) => f.api("POST", `/projects/${f.project.id}/archive`),
    run: (f, send) => send("POST", `/projects/${f.project.id}/unarchive`),
    expect: (f) => [
      { action: "project.unarchived", project_id: f.project.id, target_ref: "space-boys" },
    ],
  },
  {
    route: "POST /api/v1/assets",
    name: "Asset ohne Version, mit Tags",
    auth: ALL,
    run: (f, send) =>
      send("POST", "/assets", { project: f.project.id, name: "Anker", tags: ["schiff", "rost"] }),
    expect: (f, _ctx, reply) => [
      {
        action: "asset.created",
        project_id: f.project.id,
        target_ref: "space-boys/anker",
        target_id: reply.body.id,
        details: { name: "Anker", type: "other" },
      },
    ],
  },
  {
    route: "POST /api/v1/assets",
    name: "Asset mit Version",
    auth: ALL,
    run: (f, send) =>
      send("POST", "/assets", { project: f.project.id, name: "Anker", version: f.version() }),
    expect: (f, _ctx, reply) => [
      {
        action: "asset.created",
        project_id: f.project.id,
        target_ref: "space-boys/anker",
        target_id: reply.body.id,
        details: { name: "Anker", type: "image" },
      },
      {
        action: "version.created",
        project_id: f.project.id,
        target_ref: "space-boys/anker@1",
        details: { number: 1, mainPath: "bild.png", sha256: f.main, size: 4 },
      },
    ],
  },
  {
    route: "PATCH /api/v1/assets/:id",
    name: "Asset ändern",
    auth: ALL,
    setup: (f) => f.asset(),
    run: (_f, send, asset) => send("PATCH", `/assets/${asset.id}`, { name: "Boje", slug: "boje" }),
    expect: (f, asset) => [
      {
        action: "asset.updated",
        project_id: f.project.id,
        target_ref: "space-boys/boje",
        target_id: asset.id,
        details: { name: { from: "Anker", to: "Boje" }, slug: { from: "anker", to: "boje" } },
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/archive",
    name: "Asset archivieren",
    auth: ALL,
    setup: (f) => f.asset(),
    run: (_f, send, asset) => send("POST", `/assets/${asset.id}/archive`),
    expect: (f, asset) => [
      {
        action: "asset.archived",
        project_id: f.project.id,
        target_ref: "space-boys/anker",
        target_id: asset.id,
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/unarchive",
    name: "Asset wiederherstellen",
    auth: ALL,
    setup: async (f) => {
      const asset = await f.asset();
      await f.api("POST", `/assets/${asset.id}/archive`);
      return asset;
    },
    run: (_f, send, asset) => send("POST", `/assets/${asset.id}/unarchive`),
    expect: (f, asset) => [
      {
        action: "asset.unarchived",
        project_id: f.project.id,
        target_ref: "space-boys/anker",
        target_id: asset.id,
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/move",
    name: "Asset verschieben",
    auth: NO_TOKEN,
    setup: (f) => f.asset(),
    run: (f, send, asset) => send("POST", `/assets/${asset.id}/move`, { project: f.target.slug }),
    expect: (f, asset) => {
      const details = {
        from: { projectId: f.project.id, projectSlug: "space-boys" },
        to: { projectId: f.target.id, projectSlug: "ziel" },
        slugBefore: "anker",
        slugAfter: "anker",
      };
      return [
        {
          action: "asset.moved",
          project_id: f.project.id,
          target_ref: "space-boys/anker",
          target_id: asset.id,
          details: { direction: "out", ...details },
        },
        {
          action: "asset.moved",
          project_id: f.target.id,
          target_ref: "ziel/anker",
          target_id: asset.id,
          details: { direction: "in", ...details },
        },
      ];
    },
  },
  {
    route: "PUT /api/v1/assets/:id/tags",
    name: "Tags ersetzen",
    auth: ALL,
    setup: (f) => f.asset("Anker", { tags: ["alt", "bleibt"] }),
    run: (_f, send, asset) => send("PUT", `/assets/${asset.id}/tags`, { tags: ["Bleibt", "neu"] }),
    expect: (f, asset) => [
      {
        action: "asset.tags_changed",
        project_id: f.project.id,
        target_ref: "space-boys/anker",
        target_id: asset.id,
        details: { added: ["neu"], removed: ["alt"], addedCount: 1, removedCount: 1 },
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/versions",
    name: "Version anlegen",
    auth: ALL,
    setup: (f) => f.asset(),
    run: (f, send, asset) =>
      send("POST", `/assets/${asset.id}/versions`, {
        files: [
          { path: "bild.png", sha256: f.main, role: "main" },
          { path: "extra.bin", sha256: f.extra, role: "extra" },
        ],
      }),
    expect: (f, _asset, reply) => [
      {
        action: "version.created",
        project_id: f.project.id,
        target_ref: "space-boys/anker@1",
        target_id: reply.body.id,
        details: { number: 1, mainPath: "bild.png", sha256: f.main, size: 4 },
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/versions",
    name: "Kandidat über die Versions-Route",
    auth: ALL,
    setup: (f) => f.set(),
    run: (f, send, set) => send("POST", `/assets/${set.id}/versions`, f.version()),
    expect: (f, set) => [
      {
        action: "candidates.added",
        project_id: f.project.id,
        target_ref: "space-boys/lauf",
        target_id: set.id,
        details: { count: 1, firstNumber: 1, lastNumber: 1 },
      },
    ],
  },
  {
    route: "POST /api/v1/candidate-sets/:id/candidates",
    name: "Kandidaten anlegen",
    auth: ALL,
    setup: (f) => f.set(),
    run: (f, send, set) =>
      send("POST", `/candidate-sets/${set.id}/candidates`, {
        candidates: [f.version("a.png"), f.version("b.png"), f.version("c.png")],
      }),
    expect: (f, set) => [
      {
        action: "candidates.added",
        project_id: f.project.id,
        target_ref: "space-boys/lauf",
        target_id: set.id,
        details: { count: 3, firstNumber: 1, lastNumber: 3 },
      },
    ],
  },
  {
    route: "PUT /api/v1/upload-intents/:id",
    name: "Version über eine vorsignierte URL",
    auth: ALL,
    setup: async (f, send) => issueUpload(send, { kind: "version", assetId: (await f.asset()).id }),
    run: (f, _send, intent, headers) => redeem(f, intent.url, headers),
    expect: (f, intent, reply) => [
      {
        action: "version.created",
        project_id: f.project.id,
        target_ref: "space-boys/anker@1",
        target_id: reply.body.id,
        via: "presigned",
        details: {
          number: 1,
          mainPath: "bild.png",
          sha256: sha256("hochgeladen"),
          size: "hochgeladen".length,
          intentId: intent.id,
        },
      },
    ],
  },
  {
    route: "PUT /api/v1/upload-intents/:id",
    name: "Neues Asset über eine vorsignierte URL",
    auth: ALL,
    setup: (f, send) => issueUpload(send, { kind: "asset", project: f.project.id, name: "Boje" }),
    run: (f, _send, intent, headers) => redeem(f, intent.url, headers),
    expect: (f, intent) => [
      {
        action: "asset.created",
        project_id: f.project.id,
        target_ref: "space-boys/boje",
        via: "presigned",
        details: { name: "Boje" },
      },
      {
        action: "version.created",
        project_id: f.project.id,
        target_ref: "space-boys/boje@1",
        via: "presigned",
        details: { number: 1, intentId: intent.id },
      },
    ],
  },
  {
    route: "PUT /api/v1/upload-intents/:id",
    name: "Kandidat über eine vorsignierte URL",
    auth: ALL,
    setup: async (f, send) => {
      const set = await f.set();
      return { set, intent: await issueUpload(send, { kind: "candidate", setId: set.id }) };
    },
    run: (f, _send, { intent }, headers) => redeem(f, intent.url, headers),
    expect: (f, { set }) => [
      {
        action: "candidates.added",
        project_id: f.project.id,
        target_ref: "space-boys/lauf",
        target_id: set.id,
        via: "presigned",
        details: { count: 1, firstNumber: 1, lastNumber: 1 },
      },
    ],
  },
  {
    // ADR 0018 (#182): Ein Blob ohne Version kommt nicht ins Log, wie bei `PUT /blobs`; erst die Version, die ihn als
    // Rendition nennt, protokolliert ihre Datei.
    route: "PUT /api/v1/upload-intents/:id",
    name: "Blob über eine vorsignierte URL",
    auth: ALL,
    setup: (_f, send) => issueUpload(send, { kind: "blob" }),
    run: (f, _send, intent, headers) => redeem(f, intent.url, headers),
    expect: () => [],
    silent: true,
  },
];

/** Führt ein Szenario mit `auth` in einer frischen App aus; liefert die neuen Zeilen und den Erwartungswert. */
async function play(scenario: Scenario, auth: Auth, headers: Record<string, string> = {}) {
  const f = await fixture();
  const send: Send = (method, path, body, extra = {}) =>
    f.clients[auth](method, path, body, { ...headers, ...extra });
  const ctx = await scenario.setup?.(f, send);
  const before = f.count();
  const reply = await scenario.run(f, send, ctx, headers);
  expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
  return { f, rows: f.rows().slice(before), expected: scenario.expect(f, ctx, reply) };
}

describe("Szenarien je Route", () => {
  for (const scenario of SCENARIOS) {
    for (const auth of scenario.auth) {
      test(`${scenario.route} (${scenario.name}) mit ${auth}`, async () => {
        const { f, rows, expected } = await play(scenario, auth, { "X-Request-Id": "req-181" });
        expect(rows.map((r) => r.action)).toEqual(expected.map((e) => e.action));
        rows.forEach((row, i) => {
          const want = expected[i] as Expected;
          expect(row).toMatchObject({
            ...f.actors[auth],
            action: want.action,
            via: want.via ?? "direct",
            project_id: want.project_id,
            target_type: AUDIT_CATALOG[want.action].target,
            target_ref: want.target_ref,
            ...(want.target_id ? { target_id: want.target_id } : {}),
            request_id: "req-181",
          });
          expect(row.details).toMatchObject(want.details ?? {});
          if (!want.details) expect(row.details).toEqual({});
        });
      });
    }
  }

  test("jede Route mit Inhaltsaktionen hat ein Szenario, und jedes Szenario eine Route mit Aktionen", () => {
    const covered = new Set(SCENARIOS.map((s) => s.route));
    const actionsOf = (entry: RouteAudit): readonly AuditAction[] =>
      Array.isArray(entry) ? entry : [];
    const contentRoutes = [...ROUTE_AUDIT]
      .filter(([, entry]) => actionsOf(entry).some((a) => AUDIT_CATALOG[a].class === "content"))
      .map(([key]) => key);
    expect(contentRoutes.filter((key) => !covered.has(key))).toEqual([]);
    for (const scenario of SCENARIOS) {
      const entry = ROUTE_AUDIT.get(scenario.route);
      expect(Array.isArray(entry), scenario.route).toBe(true);
    }
  });

  test("die Aktionen der Szenarien stehen im Eintrag ihrer Route", async () => {
    // Je Szenario ein Lauf mit dem Admin-Token genügt: Die Aktionen hängen nicht von der Anmeldung ab.
    for (const scenario of SCENARIOS) {
      const { rows } = await play(scenario, "admin");
      const entry = ROUTE_AUDIT.get(scenario.route) as readonly AuditAction[];
      for (const row of rows) expect(entry, scenario.route).toContain(row.action);
    }
  });
});

describe("genau eine Zeile je Vorgang", () => {
  test("100 Kandidaten in einem Request ergeben eine Zeile `candidates.added`", async () => {
    const f = await fixture();
    const set = await f.set();
    const before = f.count();
    const res = await f.api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: Array.from({ length: 100 }, (_, i) => f.version(`k${i}.png`)),
    });
    expect(res.status).toBe(201);
    const rows = f.rows().slice(before);
    expect(rows.map((r) => [r.action, r.details])).toEqual([
      ["candidates.added", { count: 100, firstNumber: 1, lastNumber: 100 }],
    ]);
  });

  test("Verschieben ergibt beide Zeilen im selben Request", async () => {
    const f = await fixture();
    const asset = await f.asset();
    const before = f.count();
    await f.clients.admin(
      "POST",
      `/assets/${asset.id}/move`,
      { project: "ziel" },
      {
        "X-Request-Id": "umzug",
      },
    );
    const rows = f.rows().slice(before);
    expect(rows.map((r) => [r.project_id, r.request_id])).toEqual([
      [f.project.id, "umzug"],
      [f.target.id, "umzug"],
    ]);
  });
});

describe("No-ops schreiben nichts", () => {
  test("Archivieren eines Archivierten, unveränderter PATCH, gleiche Tags, eigenes Projekt", async () => {
    const f = await fixture();
    const asset = await f.asset("Anker", { tags: ["a", "b"], description: "d" });
    await f.api("POST", `/projects/${f.project.id}/archive`);
    await f.api("POST", `/assets/${asset.id}/archive`);
    const before = f.count();
    for (const auth of NO_TOKEN) {
      const send = f.clients[auth];
      const replies = [
        await send("POST", `/projects/${f.project.id}/archive`),
        await send("POST", `/assets/${asset.id}/archive`),
        await send("PATCH", `/projects/${f.project.id}`, {
          name: "Space Boys",
          slug: "space-boys",
          description: "",
        }),
        await send("PATCH", `/assets/${asset.id}`, {
          name: "Anker",
          slug: "anker",
          description: "d",
        }),
        await send("PUT", `/assets/${asset.id}/tags`, { tags: ["B", "a"] }),
        await send("POST", `/assets/${asset.id}/move`, { project: "space-boys" }),
      ];
      for (const reply of replies) expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    }
    expect(f.count()).toBe(before);
  });
});

describe("Idempotenz", () => {
  /** Je Route: ein scheiternder erster Aufruf, ein gelingender mit demselben Schlüssel und die Zahl seiner Zeilen. */
  const cases: {
    route: string;
    fail: (f: Fixture, ctx: Body) => [string, string, unknown, number];
    ok: (f: Fixture, ctx: Body) => [string, string, unknown];
    setup?: (f: Fixture) => Promise<Body>;
    rows: number;
  }[] = [
    {
      route: "POST /assets",
      setup: (f) => f.asset("Anker"),
      fail: (f) => ["POST", "/assets", { project: f.project.id, name: "X", slug: "anker" }, 409],
      ok: (f) => ["POST", "/assets", { project: f.project.id, name: "X", slug: "x" }],
      rows: 1,
    },
    {
      route: "POST /assets/{id}/versions",
      setup: (f) => f.asset(),
      fail: (_f, asset) => [
        "POST",
        `/assets/${asset.id}/versions`,
        { files: [{ path: "a.png", sha256: "0".repeat(64), role: "main" }] },
        422,
      ],
      ok: (f, asset) => ["POST", `/assets/${asset.id}/versions`, f.version()],
      rows: 1,
    },
    {
      route: "POST /candidate-sets/{id}/candidates",
      setup: (f) => f.set(),
      fail: (_f, set) => [
        "POST",
        `/candidate-sets/${set.id}/candidates`,
        { candidates: [{ files: [{ path: "a.png", sha256: "0".repeat(64), role: "main" }] }] },
        422,
      ],
      ok: (f, set) => [
        "POST",
        `/candidate-sets/${set.id}/candidates`,
        { candidates: [f.version()] },
      ],
      rows: 1,
    },
    {
      // Ausstellen schreibt nichts, weder beim ersten Mal noch bei der Wiederholung.
      route: "POST /upload-intents",
      setup: (f) => f.asset(),
      fail: () => [
        "POST",
        "/upload-intents",
        { target: { kind: "version", assetId: "gibt-es-nicht" }, path: "a.png" },
        404,
      ],
      ok: (_f, asset) => [
        "POST",
        "/upload-intents",
        { target: { kind: "version", assetId: asset.id }, path: "a.png" },
      ],
      rows: 0,
    },
  ];

  for (const c of cases) {
    test(`${c.route}: Wiederholung schreibt nichts, ein Fehlschlag gibt den Schlüssel frei`, async () => {
      const f = await fixture();
      const ctx = await c.setup?.(f);
      const key = { "Idempotency-Key": "0f8c4c4e-2f0b-4b52-9a59-5f6d2d1b7e10" };
      const send = f.clients.session;
      const before = f.count();
      const [fm, fp, fb, status] = c.fail(f, ctx);
      expect((await send(fm, fp, fb, key)).status).toBe(status);
      expect(f.count()).toBe(before);
      const [m, p, b] = c.ok(f, ctx);
      const first = await send(m, p, b, key);
      expect(first.status, JSON.stringify(first.body)).toBeLessThan(300);
      expect(first.res.headers.get("Idempotent-Replayed")).toBeNull();
      expect(f.count()).toBe(before + c.rows);
      const again = await send(m, p, b, key);
      expect(again.status).toBe(first.status);
      expect(again.res.headers.get("Idempotent-Replayed")).toBe("true");
      expect(f.count()).toBe(before + c.rows);
    });
  }
});

describe("fail closed", () => {
  /** Inhalt aller Tabellen außer denen, die ein Request ohnehin ändert (Session, letzte Nutzung, Schlüssel, Jobs). */
  function snapshot(f: Fixture) {
    const tables = (
      f.db.$client
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[]
    )
      .map((t) => t.name)
      .filter((name) => !["sessions", "idempotency_keys", "jobs"].includes(name))
      .sort();
    return Object.fromEntries(
      tables.map((name) => {
        const rows = (f.db.$client.prepare(`SELECT * FROM "${name}"`).all() as object[]).map(
          (row) => {
            const { last_used_at: _, ...rest } = row as Record<string, unknown>;
            return JSON.stringify(name === "api_tokens" ? rest : row, (_k, v) =>
              Buffer.isBuffer(v) ? v.toString("hex") : v,
            );
          },
        );
        return [name, rows.sort()];
      }),
    );
  }

  for (const scenario of SCENARIOS.filter((s) => !s.silent)) {
    test(`${scenario.route} (${scenario.name}): ohne Tabelle 500 und keine Änderung`, async () => {
      const f = await fixture();
      const ctx = await scenario.setup?.(f, f.clients.admin);
      f.db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_weg");
      const before = snapshot(f);
      const reply = await scenario.run(f, f.clients.admin, ctx, {});
      expect(reply.status).toBe(500);
      expect(snapshot(f)).toEqual(before);
    });
  }
});

describe("Fehlerfälle schreiben nichts", () => {
  test("404, 403 (Rolle, Scope), 400/422 (Validierung) und eine Version ohne Hauptdatei", async () => {
    const f = await fixture();
    const asset = await f.asset();
    const viewer = f.user("vera", { projects: { "space-boys": "viewer" } });
    const stranger = f.user("fremd", { projects: { ziel: "project_admin" } });
    const reader = f.token(f.bot.id, { scopes: ["read"] });
    const unknownBlob = { files: [{ path: "a.png", sha256: "0".repeat(64), role: "main" }] };
    const before = f.count();
    const checks: [string, () => Promise<{ status: number }>, number][] = [
      ["unbekanntes Asset", () => f.api("PATCH", "/assets/gibt-es-nicht", { name: "X" }), 404],
      ["unbekanntes Asset", () => f.api("POST", "/assets/gibt-es-nicht/archive"), 404],
      ["unbekanntes Asset", () => f.api("PUT", "/assets/gibt-es-nicht/tags", { tags: ["a"] }), 404],
      ["unbekanntes Projekt", () => f.api("POST", "/assets", { project: "nein", name: "X" }), 404],
      ["fremdes Asset", () => stranger.request("PATCH", `/assets/${asset.id}`, { name: "X" }), 404],
      [
        "fremdes Asset",
        () => stranger.request("POST", `/assets/${asset.id}/move`, { project: "ziel" }),
        404,
      ],
      ["Rolle", () => viewer.request("PATCH", `/assets/${asset.id}`, { name: "X" }), 403],
      ["Rolle", () => viewer.request("POST", `/projects/${f.project.id}/archive`), 403],
      ["Rolle", () => viewer.request("POST", "/projects", { name: "X" }), 403],
      ["Scope", () => reader.request("POST", `/assets/${asset.id}/versions`, f.version()), 403],
      ["Scope", () => reader.request("PUT", `/assets/${asset.id}/tags`, { tags: ["a"] }), 403],
      ["Schema", () => f.api("PATCH", `/projects/${f.project.id}`, { slug: "Kein Slug" }), 400],
      ["Schema", () => f.api("POST", "/projects", { name: "" }), 400],
      ["Blob", () => f.api("POST", `/assets/${asset.id}/versions`, unknownBlob), 422],
      [
        "Blob",
        () => f.api("POST", "/assets", { project: "space-boys", name: "X", version: unknownBlob }),
        422,
      ],
      [
        "ohne Hauptdatei",
        () =>
          f.api("POST", `/assets/${asset.id}/versions`, {
            files: [{ path: "a.bin", sha256: f.extra, role: "extra" }],
          }),
        422,
      ],
    ];
    for (const [name, request, status] of checks)
      expect((await request()).status, name).toBe(status);
    expect(f.count()).toBe(before);
  });
});

describe("keine Texte im Protokoll", () => {
  test("Beschreibungen, Notiz, Metadaten und Prompt kommen in keiner Spalte vor", async () => {
    const f = await fixture();
    const markers = ["MARKE-PROJEKT", "MARKE-ASSET", "MARKE-NOTIZ", "MARKE-META", "MARKE-PROMPT"];
    const project = await f.api("POST", "/projects", { name: "Neu", description: markers[0] });
    const asset = await f.api("POST", "/assets", {
      project: project.body.id,
      name: "Anker",
      description: markers[1],
      version: {
        ...f.version(),
        note: markers[2],
        metadata: { info: markers[3] },
        provenance: { prompt: markers[4] },
      },
    });
    expect(asset.status).toBe(201);
    await f.api("PATCH", `/projects/${project.body.id}`, { description: `${markers[0]}-2` });
    await f.api("PATCH", `/assets/${asset.body.id}`, { description: `${markers[1]}-2` });
    await f.api("POST", `/assets/${asset.body.id}/versions`, {
      ...f.version(),
      note: markers[2],
      metadata: { info: markers[3] },
      provenance: { prompt: markers[4] },
    });
    const all = JSON.stringify(f.db.$client.prepare("SELECT * FROM audit_events").all());
    expect(f.count()).toBeGreaterThanOrEqual(6);
    for (const marker of markers) expect(all).not.toContain(marker);
  });
});

describe("vorsignierte URLs", () => {
  test("Einlösen mit Token: Aussteller mit Präfix, `via = presigned`, `intentId`; Ausstellen schreibt nichts", async () => {
    const f = await fixture();
    const asset = await f.asset();
    const before = f.count();
    const intent = await f.clients.token("POST", "/upload-intents", {
      target: { kind: "version", assetId: asset.id },
      path: "bild.png",
    });
    expect(intent.status).toBe(201);
    expect(f.count()).toBe(before);
    const res = await f.app.request(f.local(intent.body.url), {
      method: "PUT",
      body: "daten",
      headers: { "X-Request-Id": "curl-1" },
    });
    expect(res.status).toBe(201);
    expect(f.rows().slice(before)).toEqual([
      expect.objectContaining({
        action: "version.created",
        via: "presigned",
        auth: "token",
        actor_handle: "comfy-bot",
        token_prefix: f.prefix,
        request_id: "curl-1",
        details: expect.objectContaining({ intentId: intent.body.id }),
      }),
    ]);
  });

  test("gescheitertes Einlösen schreibt nichts: abgelaufen, benutzt, falsche Signatur, Aussteller ohne Recht", async () => {
    const f = await fixture();
    const asset = await f.asset();
    const editor = f.user("eddi", { projects: { "space-boys": "editor" } });
    const issue = async (client: (m: string, p: string, b?: unknown) => Promise<Body>) => {
      const res = await client("POST", "/upload-intents", {
        target: { kind: "version", assetId: asset.id },
        path: "bild.png",
      });
      expect(res.status).toBe(201);
      return res.body as { id: string; url: string };
    };
    const put = (url: string) => f.app.request(f.local(url), { method: "PUT", body: "daten" });

    const used = await issue(f.api);
    expect((await put(used.url)).status).toBe(201);
    const before = f.count();
    expect((await put(used.url)).status).toBe(403);

    const expired = await issue(f.api);
    f.db.$client
      .prepare("UPDATE upload_intents SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 60_000, expired.id);
    expect((await put(expired.url)).status).toBe(403);

    const forged = await issue(f.api);
    const url = new URL(forged.url);
    url.searchParams.set("sig", "x".repeat(43));
    expect((await put(url.href)).status).toBe(403);

    const revoked = await issue(editor.request);
    removeMember(f.db, f.project.id, editor.id);
    expect((await put(revoked.url)).status).toBeGreaterThanOrEqual(403);

    expect(f.count()).toBe(before);
  });
});

describe("Request-ID", () => {
  test("über MCP: Request-ID des MCP-Aufrufs und Präfix des Agenten-Tokens", async () => {
    const f = await fixture();
    const client = new Client({ name: "kiste-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${TEST_PUBLIC_URL}/mcp`), {
        fetch: async (url, init) => f.app.fetch(new Request(url, init)),
        requestInit: {
          headers: { Authorization: `Bearer ${f.botToken.token}`, "X-Request-Id": "mcp-181" },
        },
      }),
    );
    try {
      const before = f.count();
      const result = await client.callTool({
        name: "create_asset",
        arguments: { project: "space-boys", name: "Boje" },
      });
      expect(result.isError).toBeFalsy();
      expect(f.rows().slice(before)).toEqual([
        expect.objectContaining({
          action: "asset.created",
          auth: "token",
          actor_handle: "comfy-bot",
          token_prefix: f.prefix,
          request_id: "mcp-181",
          target_ref: "space-boys/boje",
        }),
      ]);
    } finally {
      await client.close();
    }
  });
});
