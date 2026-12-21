// Scopes, project restriction and roles (ADR 0008, ADR 0016): the same check for tokens and sessions.
import { setTimeout as sleep } from "node:timers/promises";
import { owningProjectId, removeMember } from "@kiste/core/db";
import { beforeAll, describe, expect, test } from "vitest";
import { isApiRoute, pathObject, routeKey } from "./access.ts";
import { PUBLIC_ROUTES, RAW_BODY_ROUTES, ROUTE_ACCESS } from "./scopes.ts";
import { requestFor, testApp } from "./testing.ts";

const DENIED = ["insufficient_scope", "token_not_allowed"];

describe("scope table", () => {
  test("every registered API route has an entry and every entry a route", () => {
    const { app } = testApp();
    const registered = new Set(app.routes.filter(isApiRoute).map(routeKey));
    expect([...registered].filter((key) => !ROUTE_ACCESS.has(key))).toEqual([]);
    expect([...ROUTE_ACCESS.keys()].filter((key) => !registered.has(key))).toEqual([]);
    // The hand-registered routes too: files of a version and tus.
    expect(registered).toContain("GET /api/v1/assets/:id/versions/:n{[0-9]+}/files/:path{.+}");
    expect(registered).toContain("ALL /api/v1/uploads");
    expect(registered).toContain("ALL /api/v1/uploads/*");
    // The exceptions to the JSON limit are registered routes too.
    expect([...RAW_BODY_ROUTES].filter((key) => !registered.has(key))).toEqual([]);
  });

  test("`path` only where the path names a project; public only these routes", () => {
    for (const [key, access] of ROUTE_ACCESS) {
      if (typeof access === "object" && access.project === "path") {
        expect(() => pathObject(key.split(" ")[1] ?? ""), key).not.toThrow();
      }
    }
    expect(() => pathObject("/api/v1/blobs/:sha256")).toThrow();
    // With a path parameter only the presigned URLs, which check their signature themselves (ADR 0009), and the guest
    // routes, which check their token themselves (ADR 0019).
    expect([...PUBLIC_ROUTES].sort()).toEqual([
      "GET /api/v1/downloads/:id",
      "GET /api/v1/health",
      "GET /api/v1/openapi.json",
      "GET /api/v1/setup",
      "GET /api/v1/shared/:token",
      "GET /api/v1/shared/:token/files/:path{.+}",
      "GET /api/v1/shared/:token/renditions/:kind",
      "POST /api/v1/account-links/lookup",
      "POST /api/v1/account-links/redeem",
      "POST /api/v1/auth/login",
      "POST /api/v1/auth/logout",
      "PUT /api/v1/upload-intents/:id",
    ]);
  });

  test("public is exactly the route, not its path: neighbors and other methods need sign-in", async () => {
    const { app } = testApp();
    for (const [method, path] of [
      ["PUT", "/upload-intents"],
      ["POST", "/upload-intents/x"],
      ["GET", "/upload-intents/x"],
      ["PUT", "/upload-intents/x/y"],
      ["GET", "/downloads"],
      ["GET", "/downloads/x/y"],
      ["PUT", "/downloads/x"],
      ["GET", "/health/x"],
      ["GET", "/account-links/redeem"],
      ["PUT", "/account-links/lookup"],
      ["POST", "/account-links/lookup/x"],
      // Guest routes (ADR 0019): only the three GET routes are public.
      ["POST", "/shared/x"],
      ["GET", "/shared"],
      ["GET", "/shared/x/files"],
      ["PUT", "/shared/x/files/a.txt"],
      ["GET", "/shared/x/other"],
      ["POST", "/shared/x/renditions/thumb-1024"],
      ["DELETE", "/shared/x"],
    ] as const) {
      const res = await app.request(`/api/v1${path}?sig=x`, {
        method,
        body: method === "GET" ? undefined : "x",
      });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    // HEAD follows GET, as with every route.
    expect((await app.request("/api/v1/health", { method: "HEAD" })).status).toBe(200);
    expect((await app.request("/api/v1/downloads/x?sig=x", { method: "HEAD" })).status).toBe(403);
    expect((await app.request("/api/v1/shared/x", { method: "HEAD" })).status).toBe(404);
  });

  test("every route: without all its scopes 403 before anything else, with them on to the handler", async () => {
    const t = testApp();
    const bot = t.agent("comfy-bot");
    // Every token on its own and one with two scopes: a route with two scopes needs both. The tokens reach all
    // projects; `tokens: "unrestricted-agent"` thus lets them through.
    const tokens = ([["read"], ["write"], ["comment"], ["write", "comment"]] as const).map(
      (scopes) => ({ scopes, client: t.token(bot.id, { scopes: [...scopes] }) }),
    );
    for (const [key, access] of ROUTE_ACCESS) {
      const { method, path, body } = requestFor(key);
      for (const { scopes, client } of tokens) {
        const res = await client.request(method, path, body);
        const code = res.body?.error?.code;
        const label = `${key} with ${scopes.join("+")}`;
        if (access === "no-token" || (typeof access === "object" && access.noToken)) {
          expect([res.status, code], label).toEqual([403, "token_not_allowed"]);
        } else if (
          typeof access === "object" &&
          !access.scopes.every((s) => (scopes as readonly string[]).includes(s))
        ) {
          expect([res.status, code], label).toEqual([403, "insufficient_scope"]);
          expect(res.res.headers.get("www-authenticate"), label).toBe(
            `Bearer realm="kiste", error="insufficient_scope", scope="${access.scopes.join(" ")}"`,
          );
        } else {
          expect(DENIED, label).not.toContain(code);
          expect(res.status, label).not.toBe(401);
        }
      }
    }
  });

  test("the routes of the old outcome no longer exist: 404 for every token, without checking the scope", async () => {
    const t = testApp();
    const bot = t.agent("comfy-bot");
    for (const [method, path] of [
      ["PUT", "/candidate-sets/x/outcome"],
      ["DELETE", "/candidate-sets/x/outcome"],
      ["PATCH", "/candidate-sets/x/candidates"],
    ] as const) {
      expect(ROUTE_ACCESS.has(`${method} /api/v1${path.replace("/x/", "/:id/")}`)).toBe(false);
      for (const scopes of [["read"], ["write", "comment"]] as const) {
        const res = await t.token(bot.id, { scopes: [...scopes] }).request(method, path, {});
        expect([res.status, res.body.error.code], `${method} ${path} ${scopes}`).toEqual([
          404,
          "not_found",
        ]);
      }
    }
  });

  test("only the admin token and a global admin bypass scope, role and table; a member is checked", async () => {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    const sha = await t.upload("hello", "text/plain");
    const version = { files: [{ path: "a.txt", sha256: sha, role: "main" }] };
    const anchor = (
      await t.api("POST", "/assets", { project: project.slug, name: "Anchor", version })
    ).body;
    const robin = t.user("robin", { isAdmin: true });
    const all = [...DENIED, "insufficient_role", "route_not_registered"];
    for (const [key, access] of ROUTE_ACCESS) {
      if (access === "public") continue;
      const { method, path, body } = requestFor(key);
      for (const res of [
        await robin.request(method, path, body),
        await t.api(method, path, body),
      ]) {
        expect(all, key).not.toContain(res.body?.error?.code);
      }
    }
    // A member's session checks the same table: as a viewer it reads, but does not write or comment.
    const vera = t.user("vera", { projects: { [project.slug]: "viewer" } });
    expect((await vera.request("GET", `/assets/${anchor.id}`)).status).toBe(200);
    for (const [method, path, body] of [
      ["PATCH", `/assets/${anchor.id}`, { name: "X" }],
      ["POST", `/assets/${anchor.id}/comments`, { body: "Hello" }],
      ["PUT", `/assets/${anchor.id}/tags`, { tags: ["x"] }],
    ] as const) {
      const res = await vera.request(method, path, body);
      expect([res.status, res.body.error.code], `${method} ${path}`).toEqual([
        403,
        "insufficient_role",
      ]);
    }
  });

  test("if a route's entry is missing, it is blocked for everyone except the admin token (fail closed)", async () => {
    const t = testApp();
    t.app.get("/api/v1/new", (c) => c.json({ ok: true }));
    const client = t.token(t.agent("comfy-bot").id);
    const res = await client.request("GET", "/new");
    expect([res.status, res.body.error.code]).toEqual([403, "token_not_allowed"]);
    for (const session of [t.user("anna"), t.user("robin", { isAdmin: true })]) {
      const denied = await session.request("GET", "/new");
      expect([denied.status, denied.body.error]).toEqual([
        403,
        {
          code: "route_not_registered",
          message: "This route is not in the access table and is therefore blocked",
        },
      ]);
      expect((await session.request("GET", "/does-not-exist")).status).toBe(404);
    }
    expect((await t.api("GET", "/new")).status).toBe(200);
    // An unknown address stays 404.
    expect((await client.request("GET", "/does-not-exist")).status).toBe(404);
    expect((await t.api("GET", "/does-not-exist")).status).toBe(404);
  });

  test("matrix: read may not upload, comment or set the status; comment comments but does not upload", async () => {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    const sha = await t.upload("hello", "text/plain");
    const files = [{ path: "a.txt", sha256: sha, role: "main" }];
    const asset = (await t.api("POST", "/assets", { project: project.id, name: "Anchor" })).body;
    await t.api("POST", `/assets/${asset.id}/versions`, { files });
    const bot = t.agent("comfy-bot");
    const read = t.token(bot.id, { scopes: ["read"] });
    const comment = t.token(bot.id, { scopes: ["comment"] });

    const upload = (client: typeof read) =>
      client.raw("/blobs", { method: "PUT", headers: { "Content-Type": "text/plain" }, body: "x" });
    const tus = (client: typeof read) =>
      client.raw("/uploads", {
        method: "POST",
        headers: { "Tus-Resumable": "1.0.0", "Upload-Length": "1" },
      });

    for (const client of [read, comment]) {
      expect((await upload(client)).status).toBe(403);
      expect((await tus(client)).status).toBe(403);
      expect((await client.request("POST", `/assets/${asset.id}/versions`, { files })).status).toBe(
        403,
      );
      expect(
        (
          await client.request("POST", `/assets/${asset.id}/versions/1/status`, {
            status: "review",
          })
        ).status,
      ).toBe(403);
    }
    expect(
      (await read.request("POST", `/assets/${asset.id}/comments`, { body: "Hello" })).status,
    ).toBe(403);
    const written = await comment.request("POST", `/assets/${asset.id}/comments`, {
      body: "Hello",
    });
    expect(written.status).toBe(201);
    expect(written.body.author).toMatchObject({ handle: "comfy-bot", kind: "agent" });

    // Reading works with read, not with comment alone.
    expect((await read.request("GET", `/assets/${asset.id}/comments`)).status).toBe(200);
    expect((await read.raw(`/blobs/${sha}`)).status).toBe(200);
    expect((await comment.request("GET", `/assets/${asset.id}`)).status).toBe(403);
  });
});

describe("project restriction", () => {
  async function seed() {
    const t = testApp();
    const own = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    const foreign = (await t.api("POST", "/projects", { name: "Secret" })).body;
    const sha = await t.upload("hello", "text/plain");
    const files = [{ path: "a.txt", sha256: sha, role: "main" }];
    const create = async (project: string, name: string) =>
      (await t.api("POST", "/assets", { project, name, version: { files } })).body;
    const anchor = await create(own.slug, "Anchor");
    const vault = await create(foreign.slug, "Vault");
    await t.api("PUT", `/assets/${anchor.id}/tags`, { tags: ["ship"] });
    await t.api("PUT", `/assets/${vault.id}/tags`, { tags: ["secret", "ship"] });
    const secret = (await t.api("POST", `/assets/${vault.id}/comments`, { body: "Psst" })).body;
    const ownSet = (await t.api("POST", `/projects/${own.slug}/candidate-sets`, { name: "Run" }))
      .body;
    const foreignSet = (
      await t.api("POST", `/projects/${foreign.slug}/candidate-sets`, { name: "Run" })
    ).body;
    await t.api("POST", `/candidate-sets/${ownSet.id}/candidates`, { candidates: [{ files }] });
    const candidate = (await t.api("GET", `/candidate-sets/${ownSet.id}`)).body.candidates[0];
    const bot = t.agent("comfy-bot");
    const client = t.token(bot.id, { projects: [own.slug] });
    return {
      ...t,
      own,
      foreign,
      anchor,
      vault,
      secret,
      ownSet,
      foreignSet,
      candidate,
      sha,
      client,
    };
  }

  test("lists, search and tags only show allowed projects", async () => {
    const { client, api, anchor, own } = await seed();
    const ids = (res: { body: { items: { id: string }[] } }) => res.body.items.map((x) => x.id);
    expect(ids(await client.request("GET", "/projects?archive=all"))).toEqual([own.id]);
    expect(ids(await client.request("GET", "/assets"))).toEqual([anchor.id]);
    expect(ids(await client.request("GET", "/search"))).toEqual([anchor.id]);
    expect(ids(await client.request("GET", "/search?q=vault"))).toEqual([]);
    expect((await client.request("GET", "/assets?kind=candidate_set")).body.items).toHaveLength(1);
    expect((await client.request("GET", "/tags")).body.items).toEqual([{ name: "ship", count: 1 }]);
    expect((await client.request("GET", "/tags?prefix=sec")).body.items).toEqual([]);
    // Without restriction everything.
    expect((await api("GET", "/assets")).body.items).toHaveLength(2);
    expect((await api("GET", "/tags")).body.items).toHaveLength(2);
  });

  test("other projects and objects look like unknown ones (404, same response)", async () => {
    const { client, foreign, vault, secret, foreignSet } = await seed();
    const same = async (
      foreignPath: string,
      unknownPath: string,
      method = "GET",
      body?: unknown,
    ) => {
      const a = await client.request(method, foreignPath, body);
      const b = await client.request(method, unknownPath, body);
      expect([a.status, a.body], foreignPath).toEqual([404, b.body]);
      expect(b.status).toBe(404);
    };
    await same(`/projects/${foreign.id}`, "/projects/does-not-exist");
    await same(`/projects/${foreign.slug}`, "/projects/does-not-exist");
    await same(`/projects/${foreign.slug}`, "/projects/does-not-exist", "PATCH", { name: "X" });
    await same(
      `/projects/${foreign.slug}/candidate-sets`,
      "/projects/does-not-exist/candidate-sets",
    );
    await same(`/assets?project=${foreign.slug}`, "/assets?project=does-not-exist");
    await same(`/search?project=${foreign.id}`, "/search?project=does-not-exist");
    const ref = `${foreign.slug}/vault`;
    expect((await client.request("GET", `/assets/by-ref?ref=${ref}`)).body).toEqual({
      error: { code: "not_found", message: `Asset "${ref}" not found` },
    });
    await same(`/assets/${vault.id}`, "/assets/does-not-exist");
    await same(`/assets/${vault.id}/versions/1`, "/assets/does-not-exist/versions/1");
    await same(`/assets/${vault.id}/versions/1/files/a.txt`, "/assets/x/versions/1/files/a.txt");
    await same(`/assets/${vault.id}/comments`, "/assets/does-not-exist/comments", "POST", {
      body: "Hello",
    });
    await same(`/assets/${vault.id}/tags`, "/assets/does-not-exist/tags", "PUT", { tags: [] });
    await same(`/comments/${secret.id}`, "/comments/does-not-exist");
    await same(`/comments/${secret.id}/resolve`, "/comments/does-not-exist/resolve", "POST", {});
    await same(`/candidate-sets/${foreignSet.id}`, "/candidate-sets/does-not-exist");
    // A regular asset is not a candidate set, not even for the path check.
    await same(`/candidate-sets/${vault.id}`, "/candidate-sets/does-not-exist");
  });

  test("restricted tokens create no projects and nothing in other projects", async () => {
    const { client, api, own, foreign, anchor, vault, ownSet, candidate, sha } = await seed();
    // Only agent tokens without project restriction create projects (ADR 0020), not even with the slug of another one.
    for (const body of [{ name: "New" }, { name: "Secret" }, { name: "X", slug: foreign.slug }]) {
      const created = await client.request("POST", "/projects", body);
      expect([created.status, created.body.error.code], JSON.stringify(body)).toEqual([
        403,
        "token_not_allowed",
      ]);
      expect(created.body.error).not.toHaveProperty("details");
    }
    const files = [{ path: "b.txt", sha256: sha, role: "main" }];

    const notFound = { error: { code: "not_found", message: "Project not found" } };
    for (const project of [foreign.slug, foreign.id, "does-not-exist"]) {
      const res = await client.request("POST", "/assets", {
        project,
        name: "X",
        version: { files },
      });
      expect([res.status, res.body]).toEqual([404, notFound]);
    }
    expect((await client.request("POST", "/assets", { project: own.slug, name: "X" })).status).toBe(
      201,
    );

    // Moving works with no token (project admin of the source, ADR 0016); someone else's asset stays unknown.
    const out = await client.request("POST", `/assets/${anchor.id}/move`, {
      project: foreign.slug,
    });
    expect([out.status, out.body.error.code]).toEqual([403, "insufficient_role"]);
    const into = await client.request("POST", `/assets/${vault.id}/move`, { project: own.slug });
    expect(into.status).toBe(404);
    expect((await api("GET", `/assets/${anchor.id}`)).body.projectId).toBe(own.id);
    expect((await api("GET", `/assets/${vault.id}`)).body.projectId).toBe(foreign.id);

    // Keeping creates the new asset in the set's project (ADR 0020); a target in the body, e.g. someone else's asset,
    // no longer exists.
    const kept = await client.request("POST", `/candidate-sets/${ownSet.id}/promote`, {
      ids: [candidate.id],
      target: { kind: "new-asset", name: "Kept" },
    });
    expect([kept.status, kept.body.asset.projectId]).toEqual([201, own.id]);
    const versionsOf = async (id: string) =>
      (await api("GET", `/assets/${id}/versions`)).body.items.length;
    const tresorVersions = await versionsOf(vault.id);
    const intoForeign = await client.request("POST", `/candidate-sets/${ownSet.id}/promote`, {
      ids: [candidate.id],
      target: { kind: "new-version", assetId: vault.id },
    });
    expect([intoForeign.status, intoForeign.body.error.code]).toEqual([400, "validation_failed"]);
    expect(await versionsOf(vault.id)).toBe(tresorVersions);
  });

  test("allowed projects and files without a project work", async () => {
    const { client, own, anchor, ownSet, sha } = await seed();
    expect((await client.request("GET", `/projects/${own.slug}`)).status).toBe(200);
    expect((await client.request("GET", `/assets/${anchor.id}/versions/1`)).status).toBe(200);
    expect((await client.raw(`/assets/${anchor.id}/versions/1/files/a.txt`)).status).toBe(200);
    expect((await client.request("GET", `/assets/by-ref?ref=${own.slug}/anchor`)).status).toBe(200);
    expect((await client.request("GET", `/candidate-sets/${ownSet.id}`)).status).toBe(200);
    expect((await client.raw(`/blobs/${sha}`)).status).toBe(200);
    expect((await client.request("GET", "/users")).status).toBe(200);
  });
});

/** A client like `bearer` or `user` from `testing.ts`. */
type Client = {
  // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
  request: (method: string, path: string, body?: unknown) => Promise<any>;
};

/**
 * Sweep over the scope table (ADR 0016): for every route related to a project, an actor restricted to its own project
 * asks for an object of another project, once a token (all scopes, project list `[own]`), once the session of a human
 * who is editor in `own`. The routes come from `ROUTE_ACCESS`, so a new one is included automatically:
 *
 * - Rule `path`: without any extra work. Expected is the 404 of the project check, equal to the one for an unknown
 *   object; the same token passes it for its own object (otherwise the sweep would only check a wrongly built URL).
 * - Rule `handler`: only the route knows how a request names the project (query, body, list); `HANDLER_PROBES` therefore
 *   needs an entry for each, otherwise the sweep fails.
 * - Rule `none`: the list below must be extended deliberately.
 */
describe.each(["token", "session"] as const)(
  "sweep (%s): another project on every route related to a project",
  (via) => {
    /**
     * The restricted account (`client`) and the same account without restriction (`everywhere`): this way the sweep
     * sees what the restricted actor does not see. For the token this is a second token without a project list, for
     * the session the human joins the other project for every request of `everywhere` and leaves again afterwards.
     */
    function actors(t: ReturnType<typeof testApp>, own: { id: string }, foreign: { id: string }) {
      if (via === "token") {
        const bot = t.agent("comfy-bot");
        const everywhere = t.token(bot.id);
        return {
          handle: "comfy-bot",
          uploader: everywhere as { token: string },
          everywhere: everywhere as Client,
          client: t.token(bot.id, { projects: [own.id] }) as Client,
          inForeign: <T>(run: () => Promise<T>) => run(),
        };
      }
      const ben = t.user("ben", { projects: { [own.id]: "editor" } });
      /** Runs `run` while ben belongs to the other project as editor. */
      const inForeign = async <T>(run: () => Promise<T>) => {
        t.join(ben.id, foreign.id, "editor");
        try {
          return await run();
        } finally {
          removeMember(t.db, foreign.id, ben.id);
        }
      };
      const everywhere: Client = {
        request: (method, path, body) => inForeign(() => ben.request(method, path, body)),
      };
      return { handle: "ben", uploader: ben, everywhere, client: ben as Client, inForeign };
    }

    async function seed() {
      const t = testApp();
      const own = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
      const foreign = (await t.api("POST", "/projects", { name: "Secret" })).body;
      const { handle, uploader, everywhere, client, inForeign } = actors(t, own, foreign);
      // Uploaded by the actor itself, so it may attach the blob in both projects (#34).
      const sha = await t.upload("hello", "text/plain", uploader);
      const version = { files: [{ path: "a.txt", sha256: sha, role: "main" }] };
      const create = async (project: string, name: string) =>
        (await everywhere.request("POST", "/assets", { project, name, version })).body;
      const anchor = await create(own.slug, "Anchor");
      const vault = await create(foreign.slug, "Vault");
      await t.api("PUT", `/assets/${anchor.id}/tags`, { tags: ["ship"] });
      await t.api("PUT", `/assets/${vault.id}/tags`, { tags: ["vault-tag"] });
      const set = async (project: string) => {
        const created = (
          await everywhere.request("POST", `/projects/${project}/candidate-sets`, { name: "Run" })
        ).body;
        const candidates = (
          await everywhere.request("POST", `/candidate-sets/${created.id}/candidates`, {
            candidates: [version],
          })
        ).body.items;
        return { ...created, candidate: candidates[0] };
      };
      const ownSet = await set(own.slug);
      const foreignSet = await set(foreign.slug);
      // Comments of a human on the actor's versions: open feedback in both projects. They mention the actor, who thus
      // has something in their inbox in both projects (`mentioned`); in the other project the mention only counts as
      // long as the actor takes part there (ADR 0016).
      const anna = t.user("anna", { projects: { [own.slug]: "editor", [foreign.slug]: "editor" } });
      const comment = async (assetId: string) =>
        (await anna.request("POST", `/assets/${assetId}/comments`, { body: `@${handle} Hm` })).body;
      const foreignComment = await inForeign(() => comment(vault.id));
      await comment(anchor.id);
      // Open feedback only reports what happened before the request (see feedback.test.ts).
      await sleep(2);
      return {
        ...t,
        own,
        foreign,
        anchor,
        vault,
        ownSet,
        foreignSet,
        foreignComment,
        everywhere,
        client,
        /** The object of a kind in the own project; a comment anew each time, because `DELETE` deletes it. */
        ownObject: async (kind: string) =>
          ({
            project: own.slug,
            asset: anchor.id,
            candidate_set: ownSet.id,
            comment: kind === "comment" ? (await comment(anchor.id)).id : "",
          })[kind] ?? "",
        foreignObject: (kind: string) =>
          ({
            project: foreign.slug,
            asset: vault.id,
            candidate_set: foreignSet.id,
            comment: foreignComment.id,
          })[kind] ?? "",
      };
    }
    type Seed = Awaited<ReturnType<typeof seed>>;
    type Request = [method: string, path: string, body?: unknown];

    /**
     * The other target yields the same response as an unknown one (except for the target itself, which a message may
     * name), the own one passes. `targets`: own, other and unknown target, as the request names it.
     */
    async function sameAsUnknown(
      s: Seed,
      request: (target: string) => Request,
      targets: { own: string; foreign: string; unknown: string },
    ) {
      const send = (target: string) => s.client.request(...request(target));
      const neutral = (body: unknown, target: string) =>
        JSON.parse(JSON.stringify(body).replaceAll(target, "<target>"));
      const foreign = await send(targets.foreign);
      const unknown = await send(targets.unknown);
      const label = JSON.stringify(request(targets.foreign));
      expect(foreign.status, label).toBeGreaterThanOrEqual(400);
      expect([foreign.status, neutral(foreign.body, targets.foreign)], label).toEqual([
        unknown.status,
        neutral(unknown.body, targets.unknown),
      ]);
      const own = await send(targets.own);
      expect(own.status, `${label} with own target: ${JSON.stringify(own.body)}`).toBeLessThan(300);
    }

    /** A list without a project: the restricted token does not see the other one, the same account without restriction does. */
    async function listHides(s: Seed, path: string, foreignMarker: string, ownMarker: string) {
      const restricted = await s.client.request("GET", path);
      const everywhere = await s.everywhere.request("GET", path);
      expect(restricted.status, path).toBe(200);
      expect(JSON.stringify(everywhere.body), path).toContain(foreignMarker);
      expect(JSON.stringify(restricted.body), path).not.toContain(foreignMarker);
      expect(JSON.stringify(restricted.body), path).toContain(ownMarker);
    }

    const project = (s: Seed) => ({
      own: s.own.slug,
      foreign: s.foreign.slug,
      unknown: "does-not-exist",
    });
    const asset = (s: Seed) => ({
      own: s.anchor.id,
      foreign: s.vault.id,
      unknown: "does-not-exist",
    });

    /**
     * Routes whose project the handler checks (rule `handler`), and `path` routes that name a second object with a
     * project in the body: how another project gets into the request and what applies then.
     */
    const HANDLER_PROBES: Record<string, (s: Seed) => Promise<void>> = {
      "GET /api/v1/projects": (s) => listHides(s, "/projects?archive=all", s.foreign.id, s.own.id),
      "GET /api/v1/assets": async (s) => {
        await listHides(s, "/assets", s.vault.id, s.anchor.id);
        await listHides(s, "/assets?kind=candidate_set", s.foreignSet.id, s.ownSet.id);
        await sameAsUnknown(s, (p) => ["GET", `/assets?project=${p}`], project(s));
      },
      "POST /api/v1/assets": (s) =>
        sameAsUnknown(s, (p) => ["POST", "/assets", { project: p, name: "New" }], project(s)),
      "GET /api/v1/assets/by-ref": (s) =>
        sameAsUnknown(s, (ref) => ["GET", `/assets/by-ref?ref=${encodeURIComponent(ref)}`], {
          own: `${s.own.slug}/${s.anchor.slug}`,
          foreign: `${s.foreign.slug}/${s.vault.slug}`,
          unknown: "nope/not",
        }),
      "GET /api/v1/tags": async (s) => {
        await listHides(s, "/tags", "vault-tag", "ship");
        expect((await s.client.request("GET", "/tags?prefix=vault")).body.items).toEqual([]);
      },
      "GET /api/v1/search": async (s) => {
        await listHides(s, "/search", s.vault.id, s.anchor.id);
        await listHides(s, "/search?kind=candidate_set", s.foreignSet.id, s.ownSet.id);
        await sameAsUnknown(s, (p) => ["GET", `/search?project=${p}`], project(s));
      },
      "GET /api/v1/feedback/open": async (s) => {
        await listHides(s, "/feedback/open", s.vault.id, s.anchor.id);
        await sameAsUnknown(s, (p) => ["GET", `/feedback/open?project=${p}`], project(s));
      },
      "GET /api/v1/inbox": async (s) => {
        await listHides(s, "/inbox", s.vault.id, s.anchor.id);
        await sameAsUnknown(s, (p) => ["GET", `/inbox?project=${p}`], project(s));
        await sameAsUnknown(s, (p) => ["GET", `/inbox?side=agents&project=${p}`], project(s));
      },
      // The counters follow the lists: the restricted token only counts its own project.
      "GET /api/v1/inbox/counts": async (s) => {
        const counts = async (client: Client) =>
          (await client.request("GET", "/inbox/counts")).body;
        const lengths = async (client: Client) => ({
          me: (await client.request("GET", "/inbox?side=me&limit=200")).body.items.length,
          agents: (await client.request("GET", "/inbox?side=agents&limit=200")).body.items.length,
        });
        for (const client of [s.everywhere, s.client]) {
          expect(await counts(client)).toEqual(await lengths(client));
        }
        expect((await counts(s.client)).me).toBeLessThan((await counts(s.everywhere)).me);
        // Role axis: `candidates` only from editor, the counters follow the lists then too. For that an own set
        // without a favorite (other probes change Anchor and the set).
        const sha256 = await s.upload("check", "text/plain");
        const runSet = await s.api("POST", `/projects/${s.own.slug}/candidate-sets`, {
          name: `Check run ${via}`,
        });
        expect(runSet.status).toBe(201);
        const added = await s.api("POST", `/candidate-sets/${runSet.body.id}/candidates`, {
          candidates: [{ files: [{ path: "p.txt", sha256, role: "main" }] }],
        });
        expect(added.status).toBe(201);
        const entriesOf = async (client: Client) =>
          (await client.request("GET", "/inbox?side=me&limit=200")).body.items as {
            assetId: string;
            reasons: string[];
          }[];
        for (const role of ["viewer", "commenter", "editor"] as const) {
          const client = s.user(`${role}-${via}`, { projects: { [s.own.id]: role } }) as Client;
          expect(await counts(client), role).toEqual(await lengths(client));
          const entries = await entriesOf(client);
          if (role === "editor") {
            expect(entries, role).toContainEqual(
              expect.objectContaining({ assetId: runSet.body.id, reasons: ["candidates"] }),
            );
          } else {
            expect(
              entries.flatMap((e) => e.reasons),
              role,
            ).toEqual([]);
          }
        }
      },
      // Cast (ADR 0025): the counters only name the own project, even if the actor would otherwise reach all.
      "GET /api/v1/cast/counts": async (s) => {
        const slugs = async (client: Client) =>
          ((await client.request("GET", "/cast/counts")).body.items as { projectSlug: string }[])
            .map((i) => i.projectSlug)
            .sort();
        expect(await slugs(s.client)).toEqual([s.own.slug]);
        expect(await slugs(s.everywhere)).toContain(s.foreign.slug);
      },
      "POST /api/v1/upload-intents": async (s) => {
        const intent = (target: unknown): Request => [
          "POST",
          "/upload-intents",
          { target, path: "b.txt" },
        ];
        await sameAsUnknown(s, (assetId) => intent({ kind: "version", assetId }), asset(s));
        await sameAsUnknown(
          s,
          (p) => intent({ kind: "asset", project: p, name: "New" }),
          project(s),
        );
        await sameAsUnknown(s, (setId) => intent({ kind: "candidate", setId }), {
          own: s.ownSet.id,
          foreign: s.foreignSet.id,
          unknown: "does-not-exist",
        });
        // Target `blob`: no project, so nothing to hide; the floor rule suffices. The restricted account is editor in
        // its project and gets through; viewers and whoever is a member nowhere get 403.
        const blob = intent({ kind: "blob" });
        const passed = await s.client.request(...blob);
        expect(passed.status, JSON.stringify(passed.body)).toBe(201);
        for (const [label, client] of [
          ["viewer", s.user(`blob-viewer-${via}`, { projects: { [s.own.id]: "viewer" } })],
          ["without membership", s.user(`blob-nobody-${via}`)],
        ] as const) {
          const res = await client.request(...blob);
          expect([res.status, res.body.error.code], label).toEqual([403, "insufficient_role"]);
        }
      },
      "POST /api/v1/download-urls": (s) =>
        sameAsUnknown(
          s,
          (assetId) => ["POST", "/download-urls", { assetId, version: 1, path: "a.txt" }],
          asset(s),
        ),
      // Source from the path (checked by the sweep like every `path` route), the target project in the body. Moving
      // needs the project admin of the source: a token never gets that far (ceiling), the human becomes one for the probe.
      "POST /api/v1/assets/:id/move": async (s) => {
        const move = (p: string): Request => [
          "POST",
          `/assets/${s.anchor.id}/move`,
          { project: p },
        ];
        if (via === "token") {
          for (const p of Object.values(project(s))) {
            const res = await s.client.request(...move(p));
            expect([res.status, res.body.error.code], p).toEqual([403, "insufficient_role"]);
          }
          return;
        }
        // A second human, project admin in `own` instead of editor like `ben`, in `foreign` without a role.
        const pia = s.user("pia", { projects: { [s.own.id]: "project_admin" } });
        await sameAsUnknown({ ...s, client: pia }, move, project(s));
      },
      // Project from the path (checked by the sweep like every `path` route), in the body `provenance.derivedFrom` names
      // a set: one from another project looks like an unknown one, with the same message; name and link stay hidden.
      "POST /api/v1/projects/:project/candidate-sets": (s) =>
        sameAsUnknown(
          s,
          (ref) => [
            "POST",
            `/projects/${s.own.slug}/candidate-sets`,
            { name: "Follow-up", provenance: { derivedFrom: [{ ref, number: 1 }] } },
          ],
          {
            own: `${s.own.slug}/${s.ownSet.slug}`,
            foreign: `${s.foreign.slug}/${s.foreignSet.slug}`,
            unknown: "nope/not",
          },
        ),
      // Guest links (ADR 0019): never with a token, so the same 403 for every target; via session the asset from the body.
      "POST /api/v1/share-links": async (s) => {
        const create = (assetId: string): Request => ["POST", "/share-links", { assetId }];
        if (via === "token") {
          for (const assetId of Object.values(asset(s))) {
            const res = await s.client.request(...create(assetId));
            expect([res.status, res.body.error.code], assetId).toEqual([403, "token_not_allowed"]);
          }
          return;
        }
        await sameAsUnknown(s, create, asset(s));
      },
      // The project comes from the link row: a link in another project looks like an unknown one.
      "POST /api/v1/share-links/:id/revoke": async (s) => {
        const revoke = (id: string): Request => ["POST", `/share-links/${id}/revoke`, {}];
        const linkOf = async (client: Client, assetId: string) => {
          const res = await client.request("POST", "/share-links", { assetId });
          expect(res.status, JSON.stringify(res.body)).toBe(201);
          return res.body.id as string;
        };
        const stranger = s.user(`gast-fremd-${via}`, { projects: { [s.foreign.id]: "editor" } });
        const foreign = await linkOf(stranger, s.vault.id);
        if (via === "token") {
          const owner = s.user(`guest-own-${via}`, { projects: { [s.own.id]: "editor" } });
          for (const id of [foreign, "does-not-exist", await linkOf(owner, s.anchor.id)]) {
            const res = await s.client.request(...revoke(id));
            expect([res.status, res.body.error.code], id).toEqual([403, "token_not_allowed"]);
          }
          return;
        }
        const own = await linkOf(s.client, s.anchor.id);
        await sameAsUnknown(s, revoke, { own, foreign, unknown: "does-not-exist" });
      },
    };

    const withProject = [...ROUTE_ACCESS].filter(
      ([, access]) => typeof access === "object" && access.project !== "none",
    );

    let s: Seed;
    beforeAll(async () => {
      s = await seed();
    });

    test.each(withProject)("%s", async (key, access) => {
      if (typeof access !== "object") throw new Error(`${key}: no project rule`);
      if (access.project === "path" && access.noToken && via === "token") {
        // A token never gets to the project check: the same 403 for other, unknown and own, so no oracle.
        const { kind } = pathObject(key.split(" ")[1] ?? "");
        for (const object of [s.foreignObject(kind), "does-not-exist", await s.ownObject(kind)]) {
          const probe = requestFor(key, object);
          const res = await s.client.request(probe.method, probe.path, probe.body);
          expect([res.status, res.body?.error?.code], key).toEqual([403, "token_not_allowed"]);
        }
      } else if (access.project === "path") {
        const { kind, notFound } = pathObject(key.split(" ")[1] ?? "");
        const foreign = s.foreignObject(kind);
        // The other object exists: the 404 comes from the project check, not from it missing.
        expect(owningProjectId(s.db, kind, foreign)).toBe(s.foreign.id);
        const probe = requestFor(key, foreign);
        const res = await s.client.request(probe.method, probe.path, probe.body);
        expect([res.status, res.body]).toEqual([
          404,
          { error: { code: "not_found", message: notFound } },
        ]);
        const unknown = requestFor(key, "does-not-exist");
        expect((await s.client.request(unknown.method, unknown.path, unknown.body)).body).toEqual(
          res.body,
        );
        const own = requestFor(key, await s.ownObject(kind));
        const passed = await s.client.request(own.method, own.path, own.body);
        expect(passed.body, `${key} with own object`).not.toEqual(res.body);
      }
      const probe = HANDLER_PROBES[key];
      if (access.project === "handler") {
        expect(
          probe,
          `${key}: how other projects are checked is missing in HANDLER_PROBES`,
        ).toBeDefined();
      }
      await probe?.(s);
    });

    test("every entry in HANDLER_PROBES is a route related to a project", () => {
      for (const key of Object.keys(HANDLER_PROBES)) {
        const access = ROUTE_ACCESS.get(key);
        expect(typeof access === "object" && access.project !== "none", key).toBe(true);
      }
    });

    test("routes without a project are exactly these (a new one must be added here deliberately)", () => {
      const none = [...ROUTE_ACCESS]
        .filter(([, access]) => typeof access === "object" && access.project === "none")
        .map(([key]) => key);
      expect(none.sort()).toEqual([
        "ALL /api/v1/uploads",
        "ALL /api/v1/uploads/*",
        "GET /api/v1/blobs/:sha256",
        "GET /api/v1/users",
        // Creating projects (ADR 0020): the new project does not exist yet; table and route check who may.
        "POST /api/v1/projects",
        "PUT /api/v1/blobs",
      ]);
    });
  },
);
