// Audit log for projects, assets, tags, versions, status, candidate sets and comments (F-75, ADR 0018): one scenario
// row per route with fixture, request and the expected rows, run with the admin token, a session and (where the route
// allows it) an agent token.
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
// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
type Body = any;
type Reply = { status: number; body: Body; res: Response };
type Send = (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<Reply>;

/** A row of `audit_events` as SQLite returns it (`details` parsed). */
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
 * App with project `moonbase` and target project `target`, the global admin `robin` (session), the agent `comfy-bot`
 * with a token and one client each for admin token, session and token. `rows()` reads the audit log in order.
 */
async function fixture() {
  const t = testApp();
  apps.push(t);
  const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
  const target = (await t.api("POST", "/projects", { name: "Target" })).body;
  const robin = t.user("robin", { isAdmin: true });
  const bot = t.agent("comfy-bot");
  const botToken = t.token(bot.id);
  const prefix = (
    t.db.$client.prepare("SELECT prefix FROM api_tokens WHERE id = ?").get(botToken.id) as {
      prefix: string;
    }
  ).prefix;
  const main = await t.upload("image", "image/png");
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
    session: send({ Cookie: robin.cookie, Origin: TEST_PUBLIC_URL }),
    token: send({ Authorization: `Bearer ${botToken.token}` }),
  };
  /** Who must be in the rows, per kind of authentication. */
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
      actor_id: robin.id,
      actor_handle: "robin",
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

  /** Asset in the project (without a version), via the admin token. */
  const asset = async (name = "Anchor", extraBody: Record<string, unknown> = {}) =>
    (await t.api("POST", "/assets", { project: project.id, name, ...extraBody })).body;
  const set = async () =>
    (await t.api("POST", `/projects/${project.id}/candidate-sets`, { name: "Run" })).body;
  const version = (path = "image.png") => ({ files: [{ path, sha256: main, role: "main" }] });

  return {
    ...t,
    project,
    target,
    robin,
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

/** Expected row: action and target, plus selected `details` (subset). */
type Expected = {
  action: AuditAction;
  project_id: string;
  target_ref: string;
  target_id?: string;
  details?: Record<string, unknown>;
  via?: "direct" | "presigned";
};

type Scenario = {
  /** Key in `ROUTE_AUDIT`. */
  route: string;
  name: string;
  /** Kinds of authentication with which the route succeeds; routes from project admin take no tokens. */
  auth: readonly Auth[];
  /**
   * Preparation; what it writes to the audit log does not count. `send` is the client of the run (for
   * `PUT /upload-intents/:id` it issues the URL).
   */
  // biome-ignore lint/suspicious/noExplicitAny: every scenario passes its own preparation to `run` and `expect`.
  setup?: (f: Fixture, send: Send) => Promise<any>;
  /** The request; `headers` also go to requests without sign-in (redeeming a URL). */
  // biome-ignore lint/suspicious/noExplicitAny: see `setup`.
  run: (f: Fixture, send: Send, ctx: any, headers: Record<string, string>) => Promise<Reply>;
  // biome-ignore lint/suspicious/noExplicitAny: see `setup`.
  expect: (f: Fixture, ctx: any, reply: Reply) => Expected[];
  /** Deliberately writes no row (ADR 0018); so without the audit table it succeeds, "fail closed" does not apply. */
  silent?: true;
};

const ALL: readonly Auth[] = ["admin", "session", "token"];
const NO_TOKEN: readonly Auth[] = ["admin", "session"];

/** Issues an upload URL with `send`; issuing writes nothing to the audit log. */
async function issueUpload(send: Send, target: Record<string, unknown>) {
  const intent = await send("POST", "/upload-intents", { target, path: "image.png" });
  expect(intent.status, JSON.stringify(intent.body)).toBe(201);
  return intent.body as { id: string; url: string };
}

/** Redeems an upload URL without sign-in, like `curl -T`. */
async function redeem(f: Fixture, url: string, headers: Record<string, string>): Promise<Reply> {
  const res = await f.app.request(f.local(url), { method: "PUT", body: "uploaded", headers });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined, res };
}

/** Checks that a preparation step succeeded and returns the body. */
function ok(reply: Reply): Body {
  expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
  return reply.body;
}

/** Asset `anchor` with `count` versions (the last one is current), via the admin token. */
async function assetWithVersions(f: Fixture, count = 1) {
  const asset = await f.asset("Anchor", { version: f.version() });
  for (let i = 1; i < count; i++) {
    ok(await f.clients.admin("POST", `/assets/${asset.id}/versions`, f.version()));
  }
  return asset;
}

/** Set `run` with `count` candidates, via the admin token. */
async function setWithCandidates(f: Fixture, count: number) {
  const set = await f.set();
  const { items } = ok(
    await f.clients.admin("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: Array.from({ length: count }, (_, i) => f.version(`k${i}.png`)),
    }),
  );
  return { set, candidates: items as { id: string; number: number }[] };
}

/** Comment on the current version of `asset`, created with `send`. */
async function comment(send: Send, asset: { id: string }, extra: Record<string, unknown> = {}) {
  return ok(await send("POST", `/assets/${asset.id}/comments`, { body: "Comment", ...extra }));
}

const SCENARIOS: Scenario[] = [
  {
    // With `token`: the agent's token reaches all projects (ADR 0020), the agent is the actor.
    route: "POST /api/v1/projects",
    name: "create project",
    auth: ALL,
    run: (_f, send) => send("POST", "/projects", { name: "New" }),
    expect: (_f, _ctx, reply) => [
      {
        action: "project.created",
        project_id: reply.body.id,
        target_ref: "new",
        details: { name: "New", slug: "new" },
      },
    ],
  },
  {
    route: "PATCH /api/v1/projects/:project",
    name: "change project",
    auth: NO_TOKEN,
    run: (f, send) =>
      send("PATCH", `/projects/${f.project.id}`, { name: "Space Girls", description: "new" }),
    expect: (f) => [
      {
        action: "project.updated",
        project_id: f.project.id,
        target_ref: "moonbase",
        details: { name: { from: "Moonbase", to: "Space Girls" }, description: true },
      },
    ],
  },
  {
    // Moonbase is the first project of the fixture and has `amber` (ADR 0029).
    route: "PATCH /api/v1/projects/:project",
    name: "project: change color",
    auth: NO_TOKEN,
    run: (f, send) => send("PATCH", `/projects/${f.project.id}`, { color: "cobalt" }),
    expect: (f) => [
      {
        action: "project.updated",
        project_id: f.project.id,
        target_ref: "moonbase",
        details: { color: { from: "amber", to: "cobalt" } },
      },
    ],
  },
  {
    route: "POST /api/v1/projects/:project/archive",
    name: "archive project",
    auth: NO_TOKEN,
    run: (f, send) => send("POST", `/projects/${f.project.slug}/archive`),
    expect: (f) => [
      { action: "project.archived", project_id: f.project.id, target_ref: "moonbase" },
    ],
  },
  {
    route: "POST /api/v1/projects/:project/unarchive",
    name: "restore project",
    auth: NO_TOKEN,
    setup: async (f) => f.api("POST", `/projects/${f.project.id}/archive`),
    run: (f, send) => send("POST", `/projects/${f.project.id}/unarchive`),
    expect: (f) => [
      { action: "project.unarchived", project_id: f.project.id, target_ref: "moonbase" },
    ],
  },
  {
    route: "DELETE /api/v1/projects/:project",
    name: "delete archived project for good",
    auth: NO_TOKEN,
    setup: async (f) => {
      await assetWithVersions(f, 2);
      ok(await f.api("POST", `/projects/${f.project.id}/archive`));
    },
    run: (f, send) => send("DELETE", `/projects/${f.project.id}`, { confirm: "moonbase" }),
    expect: (f) => [
      {
        action: "project.deleted",
        project_id: f.project.id,
        target_ref: "moonbase",
        target_id: f.project.id,
        details: {
          name: "Moonbase",
          slug: "moonbase",
          assets: 1,
          candidateSets: 0,
          versions: 2,
          comments: 0,
          guestLinks: 0,
          members: 0,
          inGame: 0,
          needed: 0,
          files: 1,
          bytes: 5,
          tokensRevoked: 0,
          tokensNarrowed: 0,
          invitations: 0,
        },
      },
    ],
  },
  {
    route: "POST /api/v1/assets",
    name: "asset without a version, with tags",
    auth: ALL,
    run: (f, send) =>
      send("POST", "/assets", { project: f.project.id, name: "Anchor", tags: ["ship", "rust"] }),
    expect: (f, _ctx, reply) => [
      {
        action: "asset.created",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: reply.body.id,
        details: { name: "Anchor", type: "other" },
      },
    ],
  },
  {
    route: "POST /api/v1/assets",
    name: "asset with a version",
    auth: ALL,
    run: (f, send) =>
      send("POST", "/assets", { project: f.project.id, name: "Anchor", version: f.version() }),
    expect: (f, _ctx, reply) => [
      {
        action: "asset.created",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: reply.body.id,
        details: { name: "Anchor", type: "image" },
      },
      {
        action: "version.created",
        project_id: f.project.id,
        target_ref: "moonbase/anchor@1",
        details: { number: 1, mainPath: "image.png", sha256: f.main, size: 5 },
      },
    ],
  },
  {
    route: "PATCH /api/v1/assets/:id",
    name: "change asset",
    auth: ALL,
    setup: (f) => f.asset(),
    run: (_f, send, asset) => send("PATCH", `/assets/${asset.id}`, { name: "Buoy", slug: "buoy" }),
    expect: (f, asset) => [
      {
        action: "asset.updated",
        project_id: f.project.id,
        target_ref: "moonbase/buoy",
        target_id: asset.id,
        details: { name: { from: "Anchor", to: "Buoy" }, slug: { from: "anchor", to: "buoy" } },
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/archive",
    name: "archive asset",
    auth: ALL,
    setup: (f) => f.asset(),
    run: (_f, send, asset) => send("POST", `/assets/${asset.id}/archive`),
    expect: (f, asset) => [
      {
        action: "asset.archived",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: asset.id,
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/unarchive",
    name: "restore asset",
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
        target_ref: "moonbase/anchor",
        target_id: asset.id,
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/trash",
    name: "asset into the trash",
    auth: ["admin", "session"],
    setup: (f) => f.asset(),
    run: (_f, send, asset) => send("POST", `/assets/${asset.id}/trash`),
    expect: (f, asset) => [
      {
        action: "asset.trashed",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: asset.id,
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/restore",
    name: "asset out of the trash",
    auth: ["admin", "session"],
    setup: async (f) => {
      const asset = await f.asset();
      await f.api("POST", `/assets/${asset.id}/trash`);
      return asset;
    },
    run: (_f, send, asset) => send("POST", `/assets/${asset.id}/restore`),
    expect: (f, asset) => [
      {
        action: "asset.restored",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: asset.id,
      },
    ],
  },
  {
    // Cleanup (ADR 0027): only a user has a cast, the admin token gets 403.
    route: "POST /api/v1/projects/:project/cast/trash",
    name: 'clean up "left the game"',
    auth: ["session"],
    setup: async (f) => {
      const asset = await assetWithVersions(f);
      const usage = `/projects/${f.project.slug}/usage`;
      ok(
        await f.clients.admin("PUT", usage, {
          entries: [{ asset: "anchor", version: 1, path: "anchor.png" }],
        }),
      );
      ok(await f.clients.admin("PUT", usage, { entries: [] }));
      ok(
        await f.clients.session("PUT", `/projects/${f.project.slug}/seen`, {
          until: new Date().toISOString(),
        }),
      );
      return asset;
    },
    run: (f, send) =>
      send("POST", `/projects/${f.project.slug}/cast/trash`, { state: "left_game" }),
    expect: (f, asset) => [
      {
        action: "asset.trashed",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: asset.id,
      },
    ],
  },
  {
    route: "PUT /api/v1/assets/:id/needed",
    name: "mark as needed",
    auth: ["admin", "session", "token"],
    setup: (f) => f.asset(),
    run: (_f, send, asset) => send("PUT", `/assets/${asset.id}/needed`, { purpose: "itch" }),
    expect: (f, asset) => [
      {
        action: "asset.needed_set",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: asset.id,
        details: { purpose: "itch" },
      },
    ],
  },
  {
    route: "DELETE /api/v1/assets/:id/needed",
    name: "no longer needed",
    auth: ["admin", "session", "token"],
    setup: async (f) => {
      const asset = await f.asset();
      ok(await f.clients.admin("PUT", `/assets/${asset.id}/needed`, { purpose: "itch" }));
      return asset;
    },
    run: (_f, send, asset) => send("DELETE", `/assets/${asset.id}/needed`),
    expect: (f, asset) => [
      {
        action: "asset.needed_cleared",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: asset.id,
        details: { purpose: "itch" },
      },
    ],
  },
  {
    route: "DELETE /api/v1/assets/:id",
    name: "delete asset permanently",
    auth: ["admin", "session"],
    setup: async (f) => {
      const asset = await f.asset();
      await f.api("POST", `/assets/${asset.id}/trash`);
      return asset;
    },
    run: (_f, send, asset) => send("DELETE", `/assets/${asset.id}`),
    expect: (f, asset) => [
      {
        action: "asset.purged",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: asset.id,
        details: { name: "Anchor", versions: 0, reason: "admin" },
      },
    ],
  },
  {
    route: "PUT /api/v1/assets/:id/deletion-suggestion",
    name: "suggest deletion",
    auth: ALL,
    setup: (f) => f.asset(),
    run: (_f, send, asset) =>
      send("PUT", `/assets/${asset.id}/deletion-suggestion`, { reason: "Duplicate" }),
    expect: (f, asset) => [
      {
        action: "asset.deletion_suggested",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: asset.id,
        details: { reason: "Duplicate" },
      },
    ],
  },
  {
    route: "DELETE /api/v1/assets/:id/deletion-suggestion",
    name: "dismiss deletion suggestion",
    auth: ALL,
    setup: async (f) => {
      const asset = await f.asset();
      await f.api("PUT", `/assets/${asset.id}/deletion-suggestion`, { reason: "Duplicate" });
      return asset;
    },
    run: (_f, send, asset) => send("DELETE", `/assets/${asset.id}/deletion-suggestion`),
    expect: (f, asset) => [
      {
        action: "asset.deletion_suggestion_cleared",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: asset.id,
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/move",
    name: "move asset",
    auth: NO_TOKEN,
    setup: (f) => f.asset(),
    run: (f, send, asset) => send("POST", `/assets/${asset.id}/move`, { project: f.target.slug }),
    expect: (f, asset) => {
      const details = {
        from: { projectId: f.project.id, projectSlug: "moonbase" },
        to: { projectId: f.target.id, projectSlug: "target" },
        slugBefore: "anchor",
        slugAfter: "anchor",
      };
      return [
        {
          action: "asset.moved",
          project_id: f.project.id,
          target_ref: "moonbase/anchor",
          target_id: asset.id,
          details: { direction: "out", ...details },
        },
        {
          action: "asset.moved",
          project_id: f.target.id,
          target_ref: "target/anchor",
          target_id: asset.id,
          details: { direction: "in", ...details },
        },
      ];
    },
  },
  {
    route: "PUT /api/v1/assets/:id/tags",
    name: "replace tags",
    auth: ALL,
    setup: (f) => f.asset("Anchor", { tags: ["old", "keeps"] }),
    run: (_f, send, asset) => send("PUT", `/assets/${asset.id}/tags`, { tags: ["Keeps", "new"] }),
    expect: (f, asset) => [
      {
        action: "asset.tags_changed",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: asset.id,
        details: { added: ["new"], removed: ["old"], addedCount: 1, removedCount: 1 },
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/versions",
    name: "create version",
    auth: ALL,
    setup: (f) => f.asset(),
    run: (f, send, asset) =>
      send("POST", `/assets/${asset.id}/versions`, {
        files: [
          { path: "image.png", sha256: f.main, role: "main" },
          { path: "extra.bin", sha256: f.extra, role: "extra" },
        ],
      }),
    expect: (f, _asset, reply) => [
      {
        action: "version.created",
        project_id: f.project.id,
        target_ref: "moonbase/anchor@1",
        target_id: reply.body.id,
        details: { number: 1, mainPath: "image.png", sha256: f.main, size: 5 },
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/versions",
    name: "candidate via the version route",
    auth: ALL,
    setup: (f) => f.set(),
    run: (f, send, set) => send("POST", `/assets/${set.id}/versions`, f.version()),
    expect: (f, set) => [
      {
        action: "candidates.added",
        project_id: f.project.id,
        target_ref: "moonbase/run",
        target_id: set.id,
        details: { count: 1, firstNumber: 1, lastNumber: 1 },
      },
    ],
  },
  {
    route: "POST /api/v1/candidate-sets/:id/candidates",
    name: "create candidates",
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
        target_ref: "moonbase/run",
        target_id: set.id,
        details: { count: 3, firstNumber: 1, lastNumber: 3 },
      },
    ],
  },
  {
    route: "PUT /api/v1/upload-intents/:id",
    name: "version via a presigned URL",
    auth: ALL,
    setup: async (f, send) => issueUpload(send, { kind: "version", assetId: (await f.asset()).id }),
    run: (f, _send, intent, headers) => redeem(f, intent.url, headers),
    expect: (f, intent, reply) => [
      {
        action: "version.created",
        project_id: f.project.id,
        target_ref: "moonbase/anchor@1",
        target_id: reply.body.id,
        via: "presigned",
        details: {
          number: 1,
          mainPath: "image.png",
          sha256: sha256("uploaded"),
          size: "uploaded".length,
          intentId: intent.id,
        },
      },
    ],
  },
  {
    route: "PUT /api/v1/upload-intents/:id",
    name: "new asset via a presigned URL",
    auth: ALL,
    setup: (f, send) => issueUpload(send, { kind: "asset", project: f.project.id, name: "Buoy" }),
    run: (f, _send, intent, headers) => redeem(f, intent.url, headers),
    expect: (f, intent) => [
      {
        action: "asset.created",
        project_id: f.project.id,
        target_ref: "moonbase/buoy",
        via: "presigned",
        details: { name: "Buoy" },
      },
      {
        action: "version.created",
        project_id: f.project.id,
        target_ref: "moonbase/buoy@1",
        via: "presigned",
        details: { number: 1, intentId: intent.id },
      },
    ],
  },
  {
    route: "PUT /api/v1/upload-intents/:id",
    name: "candidate via a presigned URL",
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
        target_ref: "moonbase/run",
        target_id: set.id,
        via: "presigned",
        details: { count: 1, firstNumber: 1, lastNumber: 1 },
      },
    ],
  },
  {
    // ADR 0018: a blob without a version does not go into the log, as with `PUT /blobs`; only the version that names
    // it as a rendition logs its file.
    route: "PUT /api/v1/upload-intents/:id",
    name: "blob via a presigned URL",
    auth: ALL,
    setup: (_f, send) => issueUpload(send, { kind: "blob" }),
    run: (f, _send, intent, headers) => redeem(f, intent.url, headers),
    expect: () => [],
    silent: true,
  },
  // Versions, status, candidate sets and comments
  {
    route: "PATCH /api/v1/assets/:id/versions/:n",
    name: "change note and metadata",
    auth: ALL,
    setup: (f) => assetWithVersions(f),
    run: (_f, send, asset) =>
      send("PATCH", `/assets/${asset.id}/versions/1`, { note: "new", metadata: { color: "red" } }),
    expect: (f, _asset, reply) => [
      {
        action: "version.updated",
        project_id: f.project.id,
        target_ref: "moonbase/anchor@1",
        target_id: reply.body.id,
        details: { number: 1, fields: ["note", "metadata"] },
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/versions/:n/make-current",
    name: "make an older version current",
    auth: ALL,
    setup: (f) => assetWithVersions(f, 2),
    run: (_f, send, asset) => send("POST", `/assets/${asset.id}/versions/1/make-current`),
    expect: (f) => [
      {
        action: "version.made_current",
        project_id: f.project.id,
        target_ref: "moonbase/anchor@1",
        details: { number: 1, previousNumber: 2 },
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/versions/:n/renditions",
    name: "attach a supplied rendition",
    auth: ALL,
    setup: (f) => assetWithVersions(f),
    run: (f, send, asset) =>
      send("POST", `/assets/${asset.id}/versions/1/renditions`, {
        kind: "preview-glb",
        sha256: f.extra,
        mime: "model/gltf-binary",
      }),
    expect: (f) => [
      {
        action: "version.rendition_added",
        project_id: f.project.id,
        target_ref: "moonbase/anchor@1",
        details: { number: 1, kind: "preview-glb", sha256: f.extra, mime: "model/gltf-binary" },
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/versions/:n/renditions/regenerate",
    name: "regenerate renditions",
    auth: ALL,
    setup: (f) => assetWithVersions(f),
    run: (_f, send, asset) => send("POST", `/assets/${asset.id}/versions/1/renditions/regenerate`),
    expect: (f) => [
      {
        action: "version.renditions_regenerated",
        project_id: f.project.id,
        target_ref: "moonbase/anchor@1",
        details: { number: 1 },
      },
    ],
  },
  {
    route: "POST /api/v1/assets/:id/versions/:n/status",
    name: "set status",
    auth: ALL,
    setup: (f) => assetWithVersions(f),
    run: (_f, send, asset) =>
      send("POST", `/assets/${asset.id}/versions/1/status`, { status: "review", reason: "please" }),
    expect: (f, _asset, reply) => [
      {
        action: "version.status_changed",
        project_id: f.project.id,
        target_ref: "moonbase/anchor@1",
        target_id: reply.body.id,
        details: {
          number: 1,
          from: "draft",
          to: "review",
          statusChangeId: (
            f.db.$client.prepare("SELECT id FROM status_changes").get() as { id: string }
          ).id,
        },
      },
    ],
  },
  {
    route: "PATCH /api/v1/comments/:id",
    name: "change someone else's comment",
    auth: NO_TOKEN,
    setup: async (f) => comment(f.clients.token, await assetWithVersions(f)),
    run: (_f, send, c) => send("PATCH", `/comments/${c.id}`, { body: "changed" }),
    expect: (f, c) => [
      {
        action: "comment.edited_by_other",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: c.id,
        details: { assetId: c.assetId, authorId: f.bot.id, authorHandle: "comfy-bot" },
      },
    ],
  },
  {
    route: "DELETE /api/v1/comments/:id",
    name: "delete own comment with its reply",
    auth: ALL,
    setup: async (f, send) => {
      const root = await comment(send, await assetWithVersions(f));
      await comment(send, { id: root.assetId }, { parentId: root.id });
      return root;
    },
    run: (_f, send, root) => send("DELETE", `/comments/${root.id}`),
    expect: (f, root) => [
      {
        action: "comment.deleted",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: root.id,
        details: {
          assetId: root.assetId,
          version: 1,
          authorId: root.author?.id ?? null,
          authorHandle: root.author?.handle ?? null,
          replies: 1,
        },
      },
    ],
  },
  {
    route: "POST /api/v1/comments/:id/reopen",
    name: "reopen a resolved comment",
    auth: ALL,
    setup: async (f) => {
      const c = await comment(f.clients.admin, await assetWithVersions(f));
      ok(await f.clients.session("POST", `/comments/${c.id}/resolve`, {}));
      return c;
    },
    run: (_f, send, c) => send("POST", `/comments/${c.id}/reopen`),
    expect: (f, c) => [
      {
        action: "comment.reopened",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: c.id,
        details: { assetId: c.assetId, previousResolvedById: f.robin.id },
      },
    ],
  },
  {
    route: "POST /api/v1/projects/:project/candidate-sets",
    name: "create set",
    auth: ALL,
    run: (f, send) => send("POST", `/projects/${f.project.id}/candidate-sets`, { name: "Run" }),
    expect: (f, _ctx, reply) => [
      {
        action: "candidate_set.created",
        project_id: f.project.id,
        target_ref: "moonbase/run",
        target_id: reply.body.id,
        details: { name: "Run" },
      },
    ],
  },
  {
    route: "POST /api/v1/projects/:project/candidate-sets",
    name: "follow-up set with derivedFrom",
    auth: ALL,
    setup: (f) => setWithCandidates(f, 2),
    run: (f, send) =>
      send("POST", `/projects/${f.project.slug}/candidate-sets`, {
        name: "Run 2",
        provenance: {
          derivedFrom: [
            { ref: "moonbase/run", number: 1 },
            { ref: "moonbase/run", number: 2 },
          ],
        },
      }),
    expect: (f, _ctx, reply) => [
      {
        action: "candidate_set.created",
        project_id: f.project.id,
        target_ref: "moonbase/run-2",
        target_id: reply.body.id,
        details: { name: "Run 2", derivedFrom: 2 },
      },
    ],
  },
  {
    route: "POST /api/v1/candidate-sets/:id/promote",
    name: "keep as a new asset",
    auth: ALL,
    setup: (f) => setWithCandidates(f, 1),
    run: (_f, send, { set, candidates }) =>
      send("POST", `/candidate-sets/${set.id}/promote`, {
        ids: [candidates[0].id],
        target: { kind: "new-asset", name: "Buoy" },
      }),
    expect: (f, { set }, reply) => [
      {
        action: "asset.created",
        project_id: f.project.id,
        target_ref: "moonbase/buoy",
        target_id: reply.body.asset.id,
        details: { name: "Buoy" },
      },
      {
        action: "candidates.promoted",
        project_id: f.project.id,
        target_ref: "moonbase/run",
        target_id: set.id,
        details: {
          numbers: [1],
          target: { assetId: reply.body.asset.id, ref: "moonbase/buoy", isNew: true },
          versionNumbers: [1],
        },
      },
    ],
  },
  {
    // Only agents set a favorite: the run always goes through the agent's token (also "fail closed").
    route: "PUT /api/v1/candidate-sets/:id/favorite",
    name: "favorite without a target: the target is created",
    auth: ["token"],
    setup: (f) => setWithCandidates(f, 2),
    run: (f, _send, { set }, headers) =>
      f.clients.token("PUT", `/candidate-sets/${set.id}/favorite`, { number: 2 }, headers),
    expect: (f, { set }, reply) => [
      {
        action: "asset.created",
        project_id: f.project.id,
        target_ref: "moonbase/run-2",
        target_id: reply.body.target.id,
        details: { name: "Run" },
      },
      {
        action: "set.favorite_set",
        project_id: f.project.id,
        target_ref: "moonbase/run",
        target_id: set.id,
        details: {
          number: 2,
          target: { assetId: reply.body.target.id, ref: "moonbase/run-2", isNew: true },
          versionNumber: 1,
          created: true,
          previous: null,
        },
      },
    ],
  },
  {
    // Only agents report built versions (ADR 0021): as with the favorite, always via the agent's token.
    route: "PUT /api/v1/candidate-sets/:id/built",
    name: "report a built version of a raw set",
    auth: ["token"],
    setup: async (f) => {
      const anchor = await assetWithVersions(f);
      const set = ok(
        await f.clients.admin("POST", `/projects/${f.project.id}/candidate-sets`, {
          name: "Run",
          raw: true,
          target: anchor.id,
        }),
      );
      ok(
        await f.clients.admin("POST", `/candidate-sets/${set.id}/candidates`, {
          candidates: [f.version("k0.png")],
        }),
      );
      return { set, anchor };
    },
    run: (f, _send, { set }, headers) =>
      f.clients.token("PUT", `/candidate-sets/${set.id}/built`, { number: 1 }, headers),
    expect: (f, { set, anchor }) => [
      {
        action: "set.built",
        project_id: f.project.id,
        target_ref: "moonbase/run",
        target_id: set.id,
        details: {
          number: 1,
          target: { assetId: anchor.id, ref: "moonbase/anchor" },
          versionNumber: 1,
        },
      },
    ],
  },
  {
    // "In game" (ADR 0023): `kiste sync` reports the list; a log row only if it changes.
    route: "PUT /api/v1/projects/:project/usage",
    name: "report what the game uses",
    auth: ALL,
    setup: (f) => assetWithVersions(f),
    run: (f, send) =>
      send("PUT", `/projects/${f.project.slug}/usage`, {
        entries: [{ asset: "anchor", version: 1, path: "anchor.png" }],
      }),
    expect: (f) => [
      {
        action: "usage.synced",
        project_id: f.project.id,
        target_ref: "moonbase",
        details: { consumer: "default", added: 1, removed: 0, changed: 0 },
      },
    ],
  },
  {
    // Unregistering (ADR 0026): closes the open rows of a consumer.
    route: "DELETE /api/v1/projects/:project/consumers/:consumer",
    name: "unregister a consumer",
    auth: ["admin", "session"],
    setup: async (f) => {
      await assetWithVersions(f);
      ok(
        await f.clients.admin("PUT", `/projects/${f.project.slug}/usage`, {
          consumer: "doodle",
          entries: [{ asset: "anchor", version: 1, path: "anchor.png" }],
        }),
      );
    },
    run: (f, send) => send("DELETE", `/projects/${f.project.slug}/consumers/doodle`),
    expect: (f) => [
      {
        action: "usage.consumer_removed",
        project_id: f.project.id,
        target_ref: "moonbase",
        details: { consumer: "doodle", closed: 1 },
      },
    ],
  },
  {
    route: "PUT /api/v1/candidate-sets/:id/decision",
    name: "take a candidate",
    auth: NO_TOKEN,
    setup: async (f) => {
      const { set } = await setWithCandidates(f, 2);
      ok(await f.clients.token("PUT", `/candidate-sets/${set.id}/favorite`, { number: 1 }));
      return set;
    },
    run: (_f, send, set) =>
      send("PUT", `/candidate-sets/${set.id}/decision`, {
        kind: "picked",
        number: 2,
        makeCurrent: true,
      }),
    expect: (f, set, reply) => [
      {
        action: "version.status_changed",
        project_id: f.project.id,
        target_ref: "moonbase/run-2@2",
        details: { number: 2, from: "draft", to: "approved" },
      },
      {
        action: "set.decided",
        project_id: f.project.id,
        target_ref: "moonbase/run",
        target_id: set.id,
        details: {
          kind: "picked",
          number: 2,
          reasons: [],
          makeCurrent: true,
          target: { assetId: reply.body.target.id, ref: "moonbase/run-2", isNew: false },
          versionNumber: 2,
        },
      },
    ],
  },
  {
    route: "PUT /api/v1/candidate-sets/:id/decision",
    name: "None fits: the pick is rejected",
    auth: NO_TOKEN,
    setup: async (f) => {
      const { set } = await setWithCandidates(f, 2);
      ok(await f.clients.token("PUT", `/candidate-sets/${set.id}/favorite`, { number: 1 }));
      return set;
    },
    run: (_f, send, set) =>
      send("PUT", `/candidate-sets/${set.id}/decision`, {
        kind: "none",
        reasons: ["style"],
        note: "too dark",
      }),
    expect: (f, set) => [
      {
        action: "version.status_changed",
        project_id: f.project.id,
        target_ref: "moonbase/run-2@1",
        details: { number: 1, from: "draft", to: "rejected" },
      },
      {
        action: "set.decided",
        project_id: f.project.id,
        target_ref: "moonbase/run",
        target_id: set.id,
        details: { kind: "none", number: 1, reasons: ["style"] },
      },
    ],
  },
];

/** Runs a scenario with `auth` in a fresh app; returns the new rows and the expected value. */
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

describe("scenarios per route", () => {
  for (const scenario of SCENARIOS) {
    for (const auth of scenario.auth) {
      test(`${scenario.route} (${scenario.name}) with ${auth}`, async () => {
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

  test("every route with content actions has a scenario, and every scenario a route with actions", () => {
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

  // One test over all scenarios, each with a fresh app: under load the default 5 s are not enough.
  test("the actions of the scenarios are in the entry of their route", async () => {
    // One run per scenario with the first kind of authentication (usually the admin token) suffices: the actions do not depend on it.
    for (const scenario of SCENARIOS) {
      const { rows } = await play(scenario, scenario.auth[0] ?? "admin");
      const entry = ROUTE_AUDIT.get(scenario.route) as readonly AuditAction[];
      for (const row of rows) expect(entry, scenario.route).toContain(row.action);
    }
  }, 60_000);
});

describe("exactly one row per operation", () => {
  test("100 candidates in one request give one row `candidates.added`", async () => {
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

  test("moving gives both rows in the same request", async () => {
    const f = await fixture();
    const asset = await f.asset();
    const before = f.count();
    await f.clients.admin(
      "POST",
      `/assets/${asset.id}/move`,
      { project: "target" },
      {
        "X-Request-Id": "move",
      },
    );
    const rows = f.rows().slice(before);
    expect(rows.map((r) => [r.project_id, r.request_id])).toEqual([
      [f.project.id, "move"],
      [f.target.id, "move"],
    ]);
  });
});

describe("no-ops write nothing", () => {
  test("archiving an archived one, unchanged PATCH, same tags, own project", async () => {
    const f = await fixture();
    const asset = await f.asset("Anchor", { tags: ["a", "b"], description: "d" });
    await f.api("POST", `/projects/${f.project.id}/archive`);
    await f.api("POST", `/assets/${asset.id}/archive`);
    const before = f.count();
    for (const auth of NO_TOKEN) {
      const send = f.clients[auth];
      const replies = [
        await send("POST", `/projects/${f.project.id}/archive`),
        await send("POST", `/assets/${asset.id}/archive`),
        await send("PATCH", `/projects/${f.project.id}`, {
          name: "Moonbase",
          slug: "moonbase",
          description: "",
        }),
        await send("PATCH", `/assets/${asset.id}`, {
          name: "Anchor",
          slug: "anchor",
          description: "d",
        }),
        await send("PUT", `/assets/${asset.id}/tags`, { tags: ["B", "a"] }),
        await send("POST", `/assets/${asset.id}/move`, { project: "moonbase" }),
      ];
      for (const reply of replies) expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    }
    expect(f.count()).toBe(before);
  });
});

describe("idempotency", () => {
  /** Per route: a failing first call, a succeeding one with the same key and the number of its rows. */
  const cases: {
    route: string;
    fail: (f: Fixture, ctx: Body) => [string, string, unknown, number];
    ok: (f: Fixture, ctx: Body) => [string, string, unknown];
    setup?: (f: Fixture) => Promise<Body>;
    rows: number;
  }[] = [
    {
      route: "POST /projects",
      fail: () => ["POST", "/projects", { name: "X", slug: "moonbase" }, 409],
      ok: () => ["POST", "/projects", { name: "X", slug: "x" }],
      rows: 1,
    },
    {
      route: "POST /assets",
      setup: (f) => f.asset("Anchor"),
      fail: (f) => ["POST", "/assets", { project: f.project.id, name: "X", slug: "anchor" }, 409],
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
      // Issuing writes nothing, neither the first time nor on repetition.
      route: "POST /upload-intents",
      setup: (f) => f.asset(),
      fail: () => [
        "POST",
        "/upload-intents",
        { target: { kind: "version", assetId: "does-not-exist" }, path: "a.png" },
        404,
      ],
      ok: (_f, asset) => [
        "POST",
        "/upload-intents",
        { target: { kind: "version", assetId: asset.id }, path: "a.png" },
      ],
      rows: 0,
    },
    {
      route: "POST /projects/{project}/candidate-sets",
      setup: (f) => f.set(),
      fail: (f) => [
        "POST",
        `/projects/${f.project.id}/candidate-sets`,
        { name: "X", slug: "run" },
        409,
      ],
      ok: (f) => ["POST", `/projects/${f.project.id}/candidate-sets`, { name: "X", slug: "x" }],
      rows: 1,
    },
    {
      // Keeping creates an asset: `asset.created` and `candidates.promoted`. The failure names an unknown candidate
      // (422), with the same key.
      route: "POST /candidate-sets/{id}/promote",
      setup: (f) => setWithCandidates(f, 1),
      fail: (_f, { set }) => [
        "POST",
        `/candidate-sets/${set.id}/promote`,
        { ids: ["does-not-exist"], target: { kind: "new-asset", name: "Buoy" } },
        422,
      ],
      ok: (_f, { set, candidates }) => [
        "POST",
        `/candidate-sets/${set.id}/promote`,
        { ids: [candidates[0].id], target: { kind: "new-asset", name: "Buoy" } },
      ],
      rows: 2,
    },
  ];

  for (const c of cases) {
    test(`${c.route}: repetition writes nothing, a failure frees the key`, async () => {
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
  /** Content of all tables except those a request changes anyway (session, last use, keys, jobs). */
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
    test(`${scenario.route} (${scenario.name}): without the table 500 and no change`, async () => {
      const f = await fixture();
      const send = f.clients[scenario.auth[0] ?? "admin"];
      const ctx = await scenario.setup?.(f, send);
      f.db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_weg");
      const before = snapshot(f);
      const reply = await scenario.run(f, send, ctx, {});
      expect(reply.status).toBe(500);
      expect(snapshot(f)).toEqual(before);
    });
  }
});

describe("error cases write nothing", () => {
  test("404, 403 (role, scope), 400/422 (validation) and a version without a main file", async () => {
    const f = await fixture();
    const asset = await f.asset();
    const viewer = f.user("vera", { projects: { moonbase: "viewer" } });
    const stranger = f.user("stranger", { projects: { target: "project_admin" } });
    const reader = f.token(f.bot.id, { scopes: ["read"] });
    const unknownBlob = { files: [{ path: "a.png", sha256: "0".repeat(64), role: "main" }] };
    const before = f.count();
    const checks: [string, () => Promise<{ status: number }>, number][] = [
      ["unknown asset", () => f.api("PATCH", "/assets/does-not-exist", { name: "X" }), 404],
      ["unknown asset", () => f.api("POST", "/assets/does-not-exist/archive"), 404],
      ["unknown asset", () => f.api("PUT", "/assets/does-not-exist/tags", { tags: ["a"] }), 404],
      ["unknown project", () => f.api("POST", "/assets", { project: "nope", name: "X" }), 404],
      ["fremdes Asset", () => stranger.request("PATCH", `/assets/${asset.id}`, { name: "X" }), 404],
      [
        "fremdes Asset",
        () => stranger.request("POST", `/assets/${asset.id}/move`, { project: "target" }),
        404,
      ],
      ["role", () => viewer.request("PATCH", `/assets/${asset.id}`, { name: "X" }), 403],
      ["role", () => viewer.request("POST", `/projects/${f.project.id}/archive`), 403],
      ["role", () => viewer.request("POST", "/projects", { name: "X" }), 403],
      ["slug taken (agent)", () => f.clients.token("POST", "/projects", { name: "Target" }), 409],
      ["Scope", () => reader.request("POST", "/projects", { name: "X" }), 403],
      ["Scope", () => reader.request("POST", `/assets/${asset.id}/versions`, f.version()), 403],
      ["Scope", () => reader.request("PUT", `/assets/${asset.id}/tags`, { tags: ["a"] }), 403],
      ["schema", () => f.api("PATCH", `/projects/${f.project.id}`, { slug: "Not a slug" }), 400],
      ["Schema", () => f.api("POST", "/projects", { name: "" }), 400],
      ["Blob", () => f.api("POST", `/assets/${asset.id}/versions`, unknownBlob), 422],
      [
        "Blob",
        () => f.api("POST", "/assets", { project: "moonbase", name: "X", version: unknownBlob }),
        422,
      ],
      [
        "without a main file",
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

describe("no texts in the audit log", () => {
  test("descriptions, note, metadata and prompt appear in no column", async () => {
    const f = await fixture();
    const markers = [
      "MARKER-PROJECT",
      "MARKER-ASSET",
      "MARKER-NOTE",
      "MARKER-META",
      "MARKER-PROMPT",
    ];
    const project = await f.api("POST", "/projects", { name: "New", description: markers[0] });
    const asset = await f.api("POST", "/assets", {
      project: project.body.id,
      name: "Anchor",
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

describe("presigned URLs", () => {
  test("redeeming with a token: issuer with prefix, `via = presigned`, `intentId`; issuing writes nothing", async () => {
    const f = await fixture();
    const asset = await f.asset();
    const before = f.count();
    const intent = await f.clients.token("POST", "/upload-intents", {
      target: { kind: "version", assetId: asset.id },
      path: "image.png",
    });
    expect(intent.status).toBe(201);
    expect(f.count()).toBe(before);
    const res = await f.app.request(f.local(intent.body.url), {
      method: "PUT",
      body: "data",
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

  test("failed redemption writes nothing: expired, used, wrong signature, issuer without permission", async () => {
    const f = await fixture();
    const asset = await f.asset();
    const editor = f.user("eddi", { projects: { moonbase: "editor" } });
    const issue = async (client: (m: string, p: string, b?: unknown) => Promise<Body>) => {
      const res = await client("POST", "/upload-intents", {
        target: { kind: "version", assetId: asset.id },
        path: "image.png",
      });
      expect(res.status).toBe(201);
      return res.body as { id: string; url: string };
    };
    const put = (url: string) => f.app.request(f.local(url), { method: "PUT", body: "data" });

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
  test("via MCP: request ID of the MCP call and prefix of the agent token", async () => {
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
        arguments: { project: "moonbase", name: "Buoy" },
      });
      expect(result.isError).toBeFalsy();
      expect(f.rows().slice(before)).toEqual([
        expect.objectContaining({
          action: "asset.created",
          auth: "token",
          actor_handle: "comfy-bot",
          token_prefix: f.prefix,
          request_id: "mcp-181",
          target_ref: "moonbase/buoy",
        }),
      ]);
    } finally {
      await client.close();
    }
  });
});

// ---------------------------------------------------------------- Versions, status, sets and comments

describe("no-ops write nothing (versions, status, sets, comments)", () => {
  test("unchanged version, current version, same status, same text, open comment", async () => {
    const f = await fixture();
    const asset = await f.asset("Anchor", {
      version: { ...f.version(), note: "n", metadata: { color: "red" } },
    });
    const own = await comment(f.clients.session, asset);
    const foreign = await comment(f.clients.token, asset);
    const before = f.count();
    const replies = [
      await f.clients.session("PATCH", `/assets/${asset.id}/versions/1`, {
        note: "n",
        metadata: { color: "red" },
      }),
      await f.clients.session("PATCH", `/assets/${asset.id}/versions/1`, {}),
      await f.clients.session("POST", `/assets/${asset.id}/versions/1/make-current`),
      await f.clients.session("POST", `/assets/${asset.id}/versions/1/status`, {
        status: "draft",
      }),
      await f.clients.session("PATCH", `/comments/${foreign.id}`, { body: foreign.body }),
      await f.clients.admin("PATCH", `/comments/${foreign.id}`, { body: foreign.body }),
      await f.clients.session("POST", `/comments/${own.id}/reopen`),
      // Own comment, changed text: no changing of someone else's.
      await f.clients.session("PATCH", `/comments/${own.id}`, { body: "changed by oneself" }),
      await f.clients.token("PATCH", `/comments/${foreign.id}`, { body: "also by oneself" }),
    ];
    for (const reply of replies) expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(f.rows().slice(before)).toEqual([]);
  });
});

describe("exactly one row per operation (sets)", () => {
  test("creating a set gives only `candidate_set.created`, no `asset.created`", async () => {
    const f = await fixture();
    const before = f.count();
    ok(await f.clients.session("POST", `/projects/${f.project.id}/candidate-sets`, { name: "L" }));
    expect(
      f
        .rows()
        .slice(before)
        .map((r) => r.action),
    ).toEqual(["candidate_set.created"]);
  });
});

describe("deleting comments", () => {
  test("the moderator is in the row, not the author; the row stays when the comment is gone", async () => {
    const f = await fixture();
    const asset = await assetWithVersions(f);
    const pia = f.user("pia", { projects: { moonbase: "project_admin" } });
    const first = await comment(f.clients.token, asset);
    ok(
      await f.clients.admin("POST", `/assets/${asset.id}/comments`, {
        body: "Reply",
        parentId: first.id,
      }),
    );
    const second = await comment(f.clients.token, asset);
    const before = f.count();
    expect((await pia.request("DELETE", `/comments/${first.id}`)).status).toBe(204);
    expect((await f.clients.session("DELETE", `/comments/${second.id}`)).status).toBe(204);
    const count = f.db.$client.prepare("SELECT count(*) AS n FROM comments").get() as { n: number };
    expect(count.n).toBe(0);
    const rows = f.rows().slice(before);
    expect(rows.map((r) => [r.action, r.actor_handle, r.target_id, r.details])).toEqual([
      [
        "comment.deleted",
        "pia",
        first.id,
        {
          assetId: asset.id,
          version: 1,
          authorId: f.bot.id,
          authorHandle: "comfy-bot",
          replies: 1,
        },
      ],
      [
        "comment.deleted",
        "robin",
        second.id,
        {
          assetId: asset.id,
          version: 1,
          authorId: f.bot.id,
          authorHandle: "comfy-bot",
          replies: 0,
        },
      ],
    ]);
  });
});

describe("error cases write nothing (versions, status, sets, comments)", () => {
  test("404 unknown or someone else's, 403 role, scope or permission, 400/422 validation, 409", async () => {
    const f = await fixture();
    const asset = await assetWithVersions(f);
    const { set, candidates } = await setWithCandidates(f, 1);
    ok(
      await f.api("POST", `/candidate-sets/${set.id}/promote`, {
        ids: [candidates[0]?.id],
        target: { kind: "new-asset", name: "Kept" },
      }),
    );
    const foreign = await comment(f.clients.token, asset);
    const viewer = f.user("vera", { projects: { moonbase: "viewer" } });
    const editor = f.user("eddi", { projects: { moonbase: "editor" } });
    const stranger = f.user("stranger", { projects: { target: "project_admin" } });
    const reader = f.token(f.bot.id, { scopes: ["read"] });
    const before = f.count();
    const v1 = `/assets/${asset.id}/versions/1`;
    const checks: [string, () => Promise<{ status: number }>, number][] = [
      [
        "unknown version",
        () => f.api("PATCH", `/assets/${asset.id}/versions/9`, { note: "x" }),
        404,
      ],
      ["unknown asset", () => f.api("POST", "/assets/nope/versions/1/make-current"), 404],
      ["unknown comment", () => f.api("DELETE", "/comments/nope"), 404],
      ["unknown comment", () => f.api("POST", "/comments/nope/reopen"), 404],
      ["unknown set", () => f.api("PUT", "/candidate-sets/nope/decision", { kind: "none" }), 404],
      // The routes of the old outcome no longer exist.
      [
        "dropped route",
        () => f.api("PUT", `/candidate-sets/${set.id}/outcome`, { outcome: "none" }),
        404,
      ],
      ["dropped route", () => f.api("DELETE", `/candidate-sets/${set.id}/outcome`), 404],
      ["fremd", () => stranger.request("PATCH", v1, { note: "x" }), 404],
      ["fremd", () => stranger.request("POST", `${v1}/status`, { status: "review" }), 404],
      ["fremd", () => stranger.request("DELETE", `/comments/${foreign.id}`), 404],
      [
        "fremd",
        () => stranger.request("PUT", `/candidate-sets/${set.id}/decision`, { kind: "none" }),
        404,
      ],
      ["role", () => viewer.request("PATCH", v1, { note: "x" }), 403],
      ["role", () => viewer.request("POST", `${v1}/make-current`), 403],
      [
        "role",
        () => viewer.request("POST", `/projects/${f.project.id}/candidate-sets`, { name: "X" }),
        403,
      ],
      ["role", () => viewer.request("DELETE", `/comments/${foreign.id}`), 403],
      ["Scope", () => reader.request("POST", `${v1}/status`, { status: "review" }), 403],
      [
        "Scope",
        () => reader.request("PUT", `/candidate-sets/${set.id}/decision`, { kind: "none" }),
        403,
      ],
      [
        "not a moderator",
        () => editor.request("PATCH", `/comments/${foreign.id}`, { body: "x" }),
        403,
      ],
      ["not a moderator", () => editor.request("DELETE", `/comments/${foreign.id}`), 403],
      [
        "agent approves",
        () => f.clients.token("POST", `${v1}/status`, { status: "approved" }),
        403,
      ],
      ["Schema", () => f.api("POST", `${v1}/status`, { status: "broken" }), 400],
      ["Schema", () => f.api("PATCH", v1, { status: "approved" }), 400],
      [
        "set instead of asset",
        () => f.api("POST", `/assets/${set.id}/versions/1/make-current`),
        422,
      ],
      [
        "Schema",
        () =>
          f.api("POST", `/candidate-sets/${set.id}/promote`, {
            ids: [candidates[0]?.id],
            target: { kind: "new-asset", name: "X", slug: "Not a slug" },
          }),
        400,
      ],
      [
        "schema (no keeping into an existing asset)",
        () =>
          f.api("POST", `/candidate-sets/${set.id}/promote`, {
            ids: [candidates[0]?.id],
            target: { kind: "new-version", assetId: asset.id },
          }),
        400,
      ],
      [
        "already kept",
        () =>
          f.api("POST", `/candidate-sets/${set.id}/promote`, {
            ids: [candidates[0]?.id],
            target: { kind: "new-asset", name: "X" },
          }),
        409,
      ],
      [
        "derivedFrom invalid",
        () =>
          f.api("POST", `/projects/${f.project.id}/candidate-sets`, {
            name: "X",
            provenance: { derivedFrom: [{ ref: "moonbase/run", number: 99 }] },
          }),
        422,
      ],
    ];
    for (const [name, request, status] of checks) {
      expect((await request()).status, name).toBe(status);
    }
    expect(f.count()).toBe(before);
  });
});

describe("no texts in the audit log (versions, status, sets, comments)", () => {
  test("comment, note, metadata, status reason and note of a decision appear in no column", async () => {
    const f = await fixture();
    const asset = await assetWithVersions(f);
    const { set } = await setWithCandidates(f, 1);
    const markers = [
      "MARKER-COMMENT",
      "MARKER-NOTE",
      "MARKER-META",
      "MARKER-REASON",
      "MARKER-DECISION",
    ];
    const before = f.count();
    const c = await comment(f.clients.token, asset, { body: markers[0] });
    ok(await f.clients.admin("PATCH", `/comments/${c.id}`, { body: `${markers[0]}-2` }));
    ok(await f.clients.session("POST", `/comments/${c.id}/resolve`, {}));
    ok(await f.clients.session("POST", `/comments/${c.id}/reopen`));
    ok(
      await f.clients.session("PATCH", `/assets/${asset.id}/versions/1`, {
        note: markers[1],
        metadata: { info: markers[2] },
      }),
    );
    ok(
      await f.clients.session("POST", `/assets/${asset.id}/versions/1/status`, {
        status: "rejected",
        reason: markers[3],
      }),
    );
    ok(
      await f.clients.session("PUT", `/candidate-sets/${set.id}/decision`, {
        kind: "none",
        note: markers[4],
      }),
    );
    expect((await f.clients.admin("DELETE", `/comments/${c.id}`)).status).toBe(204);
    expect(
      f
        .rows()
        .slice(before)
        .map((r) => r.action),
    ).toEqual([
      "comment.edited_by_other",
      "comment.reopened",
      "version.updated",
      "version.status_changed",
      "set.decided",
      "comment.deleted",
    ]);
    const all = JSON.stringify(f.db.$client.prepare("SELECT * FROM audit_events").all());
    for (const marker of markers) expect(all).not.toContain(marker);
  });
});

describe("Request-ID (Status)", () => {
  test("via MCP (`set_status`): request ID of the MCP call and prefix of the agent token", async () => {
    const f = await fixture();
    await assetWithVersions(f);
    const client = new Client({ name: "kiste-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${TEST_PUBLIC_URL}/mcp`), {
        fetch: async (url, init) => f.app.fetch(new Request(url, init)),
        requestInit: {
          headers: { Authorization: `Bearer ${f.botToken.token}`, "X-Request-Id": "mcp-205" },
        },
      }),
    );
    try {
      const before = f.count();
      const result = await client.callTool({
        name: "set_status",
        arguments: { asset: "moonbase/anchor", status: "review" },
      });
      expect(result.isError).toBeFalsy();
      expect(f.rows().slice(before)).toEqual([
        expect.objectContaining({
          action: "version.status_changed",
          auth: "token",
          actor_handle: "comfy-bot",
          token_prefix: f.prefix,
          request_id: "mcp-205",
          target_ref: "moonbase/anchor@1",
        }),
      ]);
    } finally {
      await client.close();
    }
  });
});
