// Scopes und Projektbeschränkung von API-Tokens (ADR 0008).
import { describe, expect, test } from "vitest";
import { isApiRoute, pathObject, routeKey } from "./access.ts";
import { PUBLIC_ROUTES, RAW_BODY_ROUTES, ROUTE_ACCESS } from "./scopes.ts";
import { testApp } from "./testing.ts";

/** Ein Request auf eine Route der Tabelle, mit Platzhaltern für die Parameter. */
function requestFor(key: string) {
  const [registered = "", path = ""] = key.split(" ");
  const method = registered === "ALL" ? (path.endsWith("*") ? "PATCH" : "POST") : registered;
  const filled = path
    .replace(/^\/api\/v1/, "")
    .replace(/:n\{[^}]+\}/g, "1")
    .replace(/:path\{[^}]+\}/g, "a.txt")
    .replace(/:\w+/g, "x")
    .replace(/\*$/, "x");
  return { method, path: filled, body: method === "GET" ? undefined : {} };
}

const DENIED = ["insufficient_scope", "token_not_allowed"];

describe("Scope-Tabelle", () => {
  test("jede registrierte API-Route hat einen Eintrag und jeder Eintrag eine Route", () => {
    const { app } = testApp();
    const registered = new Set(app.routes.filter(isApiRoute).map(routeKey));
    expect([...registered].filter((key) => !ROUTE_ACCESS.has(key))).toEqual([]);
    expect([...ROUTE_ACCESS.keys()].filter((key) => !registered.has(key))).toEqual([]);
    // Auch die handregistrierten Routen: Dateien einer Version und tus.
    expect(registered).toContain("GET /api/v1/assets/:id/versions/:n{[0-9]+}/files/:path{.+}");
    expect(registered).toContain("ALL /api/v1/uploads");
    expect(registered).toContain("ALL /api/v1/uploads/*");
    // Auch die Ausnahmen vom JSON-Limit sind registrierte Routen.
    expect([...RAW_BODY_ROUTES].filter((key) => !registered.has(key))).toEqual([]);
  });

  test("`path` nur, wo der Pfad ein Projekt nennt; öffentlich nur diese Routen", () => {
    for (const [key, access] of ROUTE_ACCESS) {
      if (typeof access === "object" && access.project === "path") {
        expect(() => pathObject(key.split(" ")[1] ?? ""), key).not.toThrow();
      }
    }
    expect(() => pathObject("/api/v1/blobs/:sha256")).toThrow();
    // Mit Pfadparameter nur die vorsignierten URLs, die ihre Signatur selbst prüfen (ADR 0009).
    expect([...PUBLIC_ROUTES].sort()).toEqual([
      "GET /api/v1/downloads/:id",
      "GET /api/v1/health",
      "GET /api/v1/openapi.json",
      "GET /api/v1/setup",
      "POST /api/v1/auth/login",
      "POST /api/v1/auth/logout",
      "PUT /api/v1/upload-intents/:id",
    ]);
  });

  test("öffentlich ist genau die Route, nicht ihr Pfad: Nachbarn und andere Methoden brauchen Anmeldung", async () => {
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
    ] as const) {
      const res = await app.request(`/api/v1${path}?sig=x`, {
        method,
        body: method === "GET" ? undefined : "x",
      });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    // HEAD folgt GET, wie bei jeder Route.
    expect((await app.request("/api/v1/health", { method: "HEAD" })).status).toBe(200);
    expect((await app.request("/api/v1/downloads/x?sig=x", { method: "HEAD" })).status).toBe(403);
  });

  test("jede Route: ohne Scope 403 vor allem anderen, mit Scope weiter zum Handler", async () => {
    const t = testApp();
    const bot = t.agent("comfy-bot");
    const tokens = {
      read: t.token(bot.id, { scopes: ["read"] }),
      write: t.token(bot.id, { scopes: ["write"] }),
      comment: t.token(bot.id, { scopes: ["comment"] }),
    };
    for (const [key, access] of ROUTE_ACCESS) {
      const { method, path, body } = requestFor(key);
      for (const [scope, client] of Object.entries(tokens)) {
        const res = await client.request(method, path, body);
        const code = res.body?.error?.code;
        const label = `${key} mit ${scope}`;
        if (access === "no-token") {
          expect([res.status, code], label).toEqual([403, "token_not_allowed"]);
        } else if (typeof access === "object" && access.scope !== scope) {
          expect([res.status, code], label).toEqual([403, "insufficient_scope"]);
          expect(res.res.headers.get("www-authenticate"), label).toBe(
            `Bearer realm="kiste", error="insufficient_scope", scope="${access.scope}"`,
          );
        } else {
          expect(DENIED, label).not.toContain(code);
          expect(res.status, label).not.toBe(401);
        }
      }
    }
  });

  test("Session und Admin-Token prüft die Tabelle nicht", async () => {
    const t = testApp();
    const human = t.user("rainer");
    for (const [key, access] of ROUTE_ACCESS) {
      if (access === "public") continue;
      const { method, path, body } = requestFor(key);
      for (const res of [
        await human.request(method, path, body),
        await t.api(method, path, body),
      ]) {
        expect(DENIED, key).not.toContain(res.body?.error?.code);
      }
    }
  });

  test("fehlt der Eintrag einer Route, ist sie für Tokens gesperrt (fail closed)", async () => {
    const t = testApp();
    t.app.get("/api/v1/neu", (c) => c.json({ ok: true }));
    const client = t.token(t.agent("comfy-bot").id);
    const res = await client.request("GET", "/neu");
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("token_not_allowed");
    expect((await t.api("GET", "/neu")).status).toBe(200);
    // Eine unbekannte Adresse bleibt 404.
    expect((await client.request("GET", "/gibts-nicht")).status).toBe(404);
  });

  test("Matrix: read darf nicht hochladen, kommentieren, Status setzen; comment kommentiert, lädt aber nicht hoch", async () => {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const sha = await t.upload("hallo", "text/plain");
    const files = [{ path: "a.txt", sha256: sha, role: "main" }];
    const asset = (await t.api("POST", "/assets", { project: project.id, name: "Anker" })).body;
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
      (await read.request("POST", `/assets/${asset.id}/comments`, { body: "Hallo" })).status,
    ).toBe(403);
    const written = await comment.request("POST", `/assets/${asset.id}/comments`, {
      body: "Hallo",
    });
    expect(written.status).toBe(201);
    expect(written.body.author).toMatchObject({ handle: "comfy-bot", kind: "agent" });

    // Lesen geht mit read, nicht mit comment allein.
    expect((await read.request("GET", `/assets/${asset.id}/comments`)).status).toBe(200);
    expect((await read.raw(`/blobs/${sha}`)).status).toBe(200);
    expect((await comment.request("GET", `/assets/${asset.id}`)).status).toBe(403);
  });
});

describe("Projektbeschränkung", () => {
  async function seed() {
    const t = testApp();
    const own = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const foreign = (await t.api("POST", "/projects", { name: "Geheim" })).body;
    const sha = await t.upload("hallo", "text/plain");
    const files = [{ path: "a.txt", sha256: sha, role: "main" }];
    const create = async (project: string, name: string) =>
      (await t.api("POST", "/assets", { project, name, version: { files } })).body;
    const anker = await create(own.slug, "Anker");
    const tresor = await create(foreign.slug, "Tresor");
    await t.api("PUT", `/assets/${anker.id}/tags`, { tags: ["schiff"] });
    await t.api("PUT", `/assets/${tresor.id}/tags`, { tags: ["geheim", "schiff"] });
    const secret = (await t.api("POST", `/assets/${tresor.id}/comments`, { body: "Psst" })).body;
    const ownSet = (await t.api("POST", `/projects/${own.slug}/candidate-sets`, { name: "Lauf" }))
      .body;
    const foreignSet = (
      await t.api("POST", `/projects/${foreign.slug}/candidate-sets`, { name: "Lauf" })
    ).body;
    await t.api("POST", `/candidate-sets/${ownSet.id}/candidates`, { candidates: [{ files }] });
    const candidate = (await t.api("GET", `/candidate-sets/${ownSet.id}`)).body.candidates[0];
    const bot = t.agent("comfy-bot");
    const client = t.token(bot.id, { projects: [own.slug] });
    return {
      ...t,
      own,
      foreign,
      anker,
      tresor,
      secret,
      ownSet,
      foreignSet,
      candidate,
      sha,
      client,
    };
  }

  test("Listen, Suche und Tags zeigen nur erlaubte Projekte", async () => {
    const { client, api, anker, own } = await seed();
    const ids = (res: { body: { items: { id: string }[] } }) => res.body.items.map((x) => x.id);
    expect(ids(await client.request("GET", "/projects?archive=all"))).toEqual([own.id]);
    expect(ids(await client.request("GET", "/assets"))).toEqual([anker.id]);
    expect(ids(await client.request("GET", "/search"))).toEqual([anker.id]);
    expect(ids(await client.request("GET", "/search?q=tresor"))).toEqual([]);
    expect((await client.request("GET", "/assets?kind=candidate_set")).body.items).toHaveLength(1);
    expect((await client.request("GET", "/tags")).body.items).toEqual([
      { name: "schiff", count: 1 },
    ]);
    expect((await client.request("GET", "/tags?prefix=geh")).body.items).toEqual([]);
    // Ohne Beschränkung alles.
    expect((await api("GET", "/assets")).body.items).toHaveLength(2);
    expect((await api("GET", "/tags")).body.items).toHaveLength(2);
  });

  test("fremde Projekte und Objekte sehen aus wie unbekannte (404, gleiche Antwort)", async () => {
    const { client, foreign, tresor, secret, foreignSet } = await seed();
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
    await same(`/projects/${foreign.id}`, "/projects/gibts-nicht");
    await same(`/projects/${foreign.slug}`, "/projects/gibts-nicht");
    await same(`/projects/${foreign.slug}`, "/projects/gibts-nicht", "PATCH", { name: "X" });
    await same(`/projects/${foreign.slug}/candidate-sets`, "/projects/gibts-nicht/candidate-sets");
    await same(`/assets?project=${foreign.slug}`, "/assets?project=gibts-nicht");
    await same(`/search?project=${foreign.id}`, "/search?project=gibts-nicht");
    const ref = `${foreign.slug}/tresor`;
    expect((await client.request("GET", `/assets/by-ref?ref=${ref}`)).body).toEqual({
      error: { code: "not_found", message: `Asset „${ref}“ nicht gefunden` },
    });
    await same(`/assets/${tresor.id}`, "/assets/gibts-nicht");
    await same(`/assets/${tresor.id}/versions/1`, "/assets/gibts-nicht/versions/1");
    await same(`/assets/${tresor.id}/versions/1/files/a.txt`, "/assets/x/versions/1/files/a.txt");
    await same(`/assets/${tresor.id}/comments`, "/assets/gibts-nicht/comments", "POST", {
      body: "Hallo",
    });
    await same(`/assets/${tresor.id}/tags`, "/assets/gibts-nicht/tags", "PUT", { tags: [] });
    await same(`/comments/${secret.id}`, "/comments/gibts-nicht");
    await same(`/comments/${secret.id}/resolve`, "/comments/gibts-nicht/resolve", "POST", {});
    await same(`/candidate-sets/${foreignSet.id}`, "/candidate-sets/gibts-nicht");
    // Ein normales Asset ist kein Kandidaten-Set, auch nicht für den Pfad-Check.
    await same(`/candidate-sets/${tresor.id}`, "/candidate-sets/gibts-nicht");
  });

  test("beschränkte Tokens legen keine Projekte an und nichts in fremden Projekten an", async () => {
    const { client, api, own, foreign, anker, tresor, ownSet, candidate, sha } = await seed();
    const created = await client.request("POST", "/projects", { name: "Neu" });
    expect(created.status).toBe(403);
    expect(created.body.error.code).toBe("token_not_allowed");
    const files = [{ path: "b.txt", sha256: sha, role: "main" }];

    const notFound = { error: { code: "not_found", message: "Projekt nicht gefunden" } };
    for (const project of [foreign.slug, foreign.id, "gibts-nicht"]) {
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

    // Verschieben braucht Quelle und Ziel.
    const out = await client.request("POST", `/assets/${anker.id}/move`, { project: foreign.slug });
    expect([out.status, out.body]).toEqual([404, notFound]);
    const into = await client.request("POST", `/assets/${tresor.id}/move`, { project: own.slug });
    expect(into.status).toBe(404);
    expect((await api("GET", `/assets/${anker.id}`)).body.projectId).toBe(own.id);
    expect((await api("GET", `/assets/${tresor.id}`)).body.projectId).toBe(foreign.id);

    // Übernehmen in ein fremdes Asset: wie ein unbekanntes Ziel.
    const promote = (assetId: string) =>
      client.request("POST", `/candidate-sets/${ownSet.id}/promote`, {
        ids: [candidate.id],
        target: { kind: "new-version", assetId },
      });
    const foreignTarget = await promote(tresor.id);
    const unknownTarget = await promote("gibts-nicht");
    expect([foreignTarget.status, foreignTarget.body]).toEqual([422, unknownTarget.body]);
    expect((await promote(anker.id)).status).toBe(201);
  });

  test("erlaubte Projekte und Dateien ohne Projekt gehen", async () => {
    const { client, own, anker, ownSet, sha } = await seed();
    expect((await client.request("GET", `/projects/${own.slug}`)).status).toBe(200);
    expect((await client.request("GET", `/assets/${anker.id}/versions/1`)).status).toBe(200);
    expect((await client.raw(`/assets/${anker.id}/versions/1/files/a.txt`)).status).toBe(200);
    expect((await client.request("GET", `/assets/by-ref?ref=${own.slug}/anker`)).status).toBe(200);
    expect((await client.request("GET", `/candidate-sets/${ownSet.id}`)).status).toBe(200);
    expect((await client.raw(`/blobs/${sha}`)).status).toBe(200);
    expect((await client.request("GET", "/users")).status).toBe(200);
  });
});
