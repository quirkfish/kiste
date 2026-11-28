// Scopes, Projektbeschränkung und Rollen (ADR 0008, ADR 0016): dieselbe Prüfung für Tokens und Sessions.
import { setTimeout as sleep } from "node:timers/promises";
import { owningProjectId, removeMember } from "@kiste/core/db";
import { beforeAll, describe, expect, test } from "vitest";
import { isApiRoute, pathObject, routeKey } from "./access.ts";
import { PUBLIC_ROUTES, RAW_BODY_ROUTES, ROUTE_ACCESS } from "./scopes.ts";
import { requestFor, testApp } from "./testing.ts";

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
    // Mit Pfadparameter nur die vorsignierten URLs, die ihre Signatur selbst prüfen (ADR 0009), und die Gast-Routen, die
    // ihr Token selbst prüfen (ADR 0019).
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
      ["GET", "/account-links/redeem"],
      ["PUT", "/account-links/lookup"],
      ["POST", "/account-links/lookup/x"],
      // Gast-Routen (ADR 0019): nur die drei GET-Routen sind öffentlich.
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
    // HEAD folgt GET, wie bei jeder Route.
    expect((await app.request("/api/v1/health", { method: "HEAD" })).status).toBe(200);
    expect((await app.request("/api/v1/downloads/x?sig=x", { method: "HEAD" })).status).toBe(403);
    expect((await app.request("/api/v1/shared/x", { method: "HEAD" })).status).toBe(404);
  });

  test("jede Route: ohne alle ihre Scopes 403 vor allem anderen, mit ihnen weiter zum Handler", async () => {
    const t = testApp();
    const bot = t.agent("comfy-bot");
    // Jedes Token einzeln und eines mit zwei Scopes: Eine Route mit zwei Scopes braucht beide. Die Tokens reichen in
    // alle Projekte; `tokens: "unrestricted-agent"` lässt sie also durch.
    const tokens = ([["read"], ["write"], ["comment"], ["write", "comment"]] as const).map(
      (scopes) => ({ scopes, client: t.token(bot.id, { scopes: [...scopes] }) }),
    );
    for (const [key, access] of ROUTE_ACCESS) {
      const { method, path, body } = requestFor(key);
      for (const { scopes, client } of tokens) {
        const res = await client.request(method, path, body);
        const code = res.body?.error?.code;
        const label = `${key} mit ${scopes.join("+")}`;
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

  test("die Routen des alten Ausgangs gibt es nicht mehr: 404 für jedes Token, ohne Prüfung des Scopes (#295)", async () => {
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

  test("nur Admin-Token und globaler Admin gehen an Scope, Rolle und Tabelle vorbei; ein Mitglied wird geprüft", async () => {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const sha = await t.upload("hallo", "text/plain");
    const version = { files: [{ path: "a.txt", sha256: sha, role: "main" }] };
    const anker = (
      await t.api("POST", "/assets", { project: project.slug, name: "Anker", version })
    ).body;
    const rainer = t.user("rainer", { isAdmin: true });
    const all = [...DENIED, "insufficient_role", "route_not_registered"];
    for (const [key, access] of ROUTE_ACCESS) {
      if (access === "public") continue;
      const { method, path, body } = requestFor(key);
      for (const res of [
        await rainer.request(method, path, body),
        await t.api(method, path, body),
      ]) {
        expect(all, key).not.toContain(res.body?.error?.code);
      }
    }
    // Die Session eines Mitglieds prüft dieselbe Tabelle: Als Betrachter liest sie, schreibt und kommentiert aber nicht.
    const vera = t.user("vera", { projects: { [project.slug]: "viewer" } });
    expect((await vera.request("GET", `/assets/${anker.id}`)).status).toBe(200);
    for (const [method, path, body] of [
      ["PATCH", `/assets/${anker.id}`, { name: "X" }],
      ["POST", `/assets/${anker.id}/comments`, { body: "Hallo" }],
      ["PUT", `/assets/${anker.id}/tags`, { tags: ["x"] }],
    ] as const) {
      const res = await vera.request(method, path, body);
      expect([res.status, res.body.error.code], `${method} ${path}`).toEqual([
        403,
        "insufficient_role",
      ]);
    }
  });

  test("fehlt der Eintrag einer Route, ist sie für alle außer dem Admin-Token gesperrt (fail closed)", async () => {
    const t = testApp();
    t.app.get("/api/v1/neu", (c) => c.json({ ok: true }));
    const client = t.token(t.agent("comfy-bot").id);
    const res = await client.request("GET", "/neu");
    expect([res.status, res.body.error.code]).toEqual([403, "token_not_allowed"]);
    for (const session of [t.user("anna"), t.user("rainer", { isAdmin: true })]) {
      const denied = await session.request("GET", "/neu");
      expect([denied.status, denied.body.error]).toEqual([
        403,
        {
          code: "route_not_registered",
          message: "Diese Route steht nicht in der Zugriffstabelle und ist deshalb gesperrt",
        },
      ]);
      expect((await session.request("GET", "/gibts-nicht")).status).toBe(404);
    }
    expect((await t.api("GET", "/neu")).status).toBe(200);
    // Eine unbekannte Adresse bleibt 404.
    expect((await client.request("GET", "/gibts-nicht")).status).toBe(404);
    expect((await t.api("GET", "/gibts-nicht")).status).toBe(404);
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
    // Projekte legen nur Agenten-Tokens ohne Projektbeschränkung an (ADR 0020), auch nicht mit dem Slug eines fremden.
    for (const body of [{ name: "Neu" }, { name: "Geheim" }, { name: "X", slug: foreign.slug }]) {
      const created = await client.request("POST", "/projects", body);
      expect([created.status, created.body.error.code], JSON.stringify(body)).toEqual([
        403,
        "token_not_allowed",
      ]);
      expect(created.body.error).not.toHaveProperty("details");
    }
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

    // Verschieben geht mit keinem Token (Projekt-Admin der Quelle, ADR 0016); ein fremdes Asset bleibt unbekannt.
    const out = await client.request("POST", `/assets/${anker.id}/move`, { project: foreign.slug });
    expect([out.status, out.body.error.code]).toEqual([403, "insufficient_role"]);
    const into = await client.request("POST", `/assets/${tresor.id}/move`, { project: own.slug });
    expect(into.status).toBe(404);
    expect((await api("GET", `/assets/${anker.id}`)).body.projectId).toBe(own.id);
    expect((await api("GET", `/assets/${tresor.id}`)).body.projectId).toBe(foreign.id);

    // Behalten legt das neue Asset im Projekt des Sets an (ADR 0020); ein Ziel im Body, etwa ein fremdes Asset, gibt
    // es nicht mehr.
    const kept = await client.request("POST", `/candidate-sets/${ownSet.id}/promote`, {
      ids: [candidate.id],
      target: { kind: "new-asset", name: "Behalten" },
    });
    expect([kept.status, kept.body.asset.projectId]).toEqual([201, own.id]);
    const versionsOf = async (id: string) =>
      (await api("GET", `/assets/${id}/versions`)).body.items.length;
    const tresorVersions = await versionsOf(tresor.id);
    const intoForeign = await client.request("POST", `/candidate-sets/${ownSet.id}/promote`, {
      ids: [candidate.id],
      target: { kind: "new-version", assetId: tresor.id },
    });
    expect([intoForeign.status, intoForeign.body.error.code]).toEqual([400, "validation_failed"]);
    expect(await versionsOf(tresor.id)).toBe(tresorVersions);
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

/** Ein Client wie `bearer` oder `user` aus `testing.ts`. */
type Client = {
  // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
  request: (method: string, path: string, body?: unknown) => Promise<any>;
};

/**
 * Sweep über die Scope-Tabelle (#106, ADR 0016): Für jede Route mit Projektbezug fragt ein auf das eigene Projekt
 * beschränkter Akteur nach einem Objekt eines fremden Projekts, einmal ein Token (alle Scopes, Projektliste `[own]`),
 * einmal die Session eines Menschen, der in `own` Bearbeiter ist. Die Routen kommen aus `ROUTE_ACCESS`, eine neue ist
 * also von selbst dabei:
 *
 * - Regel `path`: ohne Zutun. Erwartet wird das 404 der Projektprüfung, gleich dem für ein unbekanntes Objekt; dasselbe
 *   Token kommt beim eigenen Objekt an ihr vorbei (sonst prüfte der Sweep nur eine falsch gebaute URL).
 * - Regel `handler`: Wie ein Request das Projekt nennt (Query, Body, Liste), weiß nur die Route; `HANDLER_PROBES` braucht
 *   deshalb für jede einen Eintrag, sonst schlägt der Sweep fehl.
 * - Regel `none`: Die Liste unten muss bewusst ergänzt werden.
 */
describe.each(["token", "session"] as const)(
  "Sweep (%s): fremdes Projekt auf jeder Route mit Projektbezug",
  (via) => {
    /**
     * Das beschränkte Konto (`client`) und dasselbe Konto ohne Beschränkung (`everywhere`): So sieht der Sweep, was der
     * beschränkte Akteur nicht sieht. Beim Token ist das ein zweites Token ohne Projektliste, bei der Session tritt der
     * Mensch für jeden Request von `everywhere` dem fremden Projekt bei und danach wieder aus.
     */
    function actors(t: ReturnType<typeof testApp>, own: { id: string }, foreign: { id: string }) {
      if (via === "token") {
        const bot = t.agent("comfy-bot");
        return {
          handle: "comfy-bot",
          everywhere: t.token(bot.id) as Client,
          client: t.token(bot.id, { projects: [own.id] }) as Client,
          inForeign: <T>(run: () => Promise<T>) => run(),
        };
      }
      const ben = t.user("ben", { projects: { [own.id]: "editor" } });
      /** Führt `run` aus, während ben dem fremden Projekt als Bearbeiter angehört. */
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
      return { handle: "ben", everywhere, client: ben as Client, inForeign };
    }

    async function seed() {
      const t = testApp();
      const own = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
      const foreign = (await t.api("POST", "/projects", { name: "Geheim" })).body;
      const sha = await t.upload("hallo", "text/plain");
      const version = { files: [{ path: "a.txt", sha256: sha, role: "main" }] };
      const { handle, everywhere, client, inForeign } = actors(t, own, foreign);
      const create = async (project: string, name: string) =>
        (await everywhere.request("POST", "/assets", { project, name, version })).body;
      const anker = await create(own.slug, "Anker");
      const tresor = await create(foreign.slug, "Tresor");
      await t.api("PUT", `/assets/${anker.id}/tags`, { tags: ["schiff"] });
      await t.api("PUT", `/assets/${tresor.id}/tags`, { tags: ["tresor-tag"] });
      const set = async (project: string) => {
        const created = (
          await everywhere.request("POST", `/projects/${project}/candidate-sets`, { name: "Lauf" })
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
      // Kommentare eines Menschen an Versionen des Akteurs: offenes Feedback in beiden Projekten. Er erwähnt den Akteur,
      // der damit in beiden Projekten etwas in seinem Eingang hat (`mentioned`); im fremden Projekt wirkt die Erwähnung
      // nur, solange der Akteur dort mitwirkt (ADR 0016).
      const anna = t.user("anna", { projects: { [own.slug]: "editor", [foreign.slug]: "editor" } });
      const comment = async (assetId: string) =>
        (await anna.request("POST", `/assets/${assetId}/comments`, { body: `@${handle} Hm` })).body;
      const foreignComment = await inForeign(() => comment(tresor.id));
      await comment(anker.id);
      // Offenes Feedback meldet nur, was vor dem Abruf geschah (siehe feedback.test.ts).
      await sleep(2);
      return {
        ...t,
        own,
        foreign,
        anker,
        tresor,
        ownSet,
        foreignSet,
        foreignComment,
        everywhere,
        client,
        /** Das Objekt einer Art im eigenen Projekt; ein Kommentar jedes Mal neu, denn `DELETE` löscht ihn. */
        ownObject: async (kind: string) =>
          ({
            project: own.slug,
            asset: anker.id,
            candidate_set: ownSet.id,
            comment: kind === "comment" ? (await comment(anker.id)).id : "",
          })[kind] ?? "",
        foreignObject: (kind: string) =>
          ({
            project: foreign.slug,
            asset: tresor.id,
            candidate_set: foreignSet.id,
            comment: foreignComment.id,
          })[kind] ?? "",
      };
    }
    type Seed = Awaited<ReturnType<typeof seed>>;
    type Request = [method: string, path: string, body?: unknown];

    /**
     * Das fremde Ziel ergibt dieselbe Antwort wie ein unbekanntes (bis auf das Ziel selbst, das eine Meldung nennen
     * darf), das eigene geht durch. `targets`: eigenes, fremdes und unbekanntes Ziel, wie der Request es nennt.
     */
    async function sameAsUnknown(
      s: Seed,
      request: (target: string) => Request,
      targets: { own: string; foreign: string; unknown: string },
    ) {
      const send = (target: string) => s.client.request(...request(target));
      const neutral = (body: unknown, target: string) =>
        JSON.parse(JSON.stringify(body).replaceAll(target, "<ziel>"));
      const foreign = await send(targets.foreign);
      const unknown = await send(targets.unknown);
      const label = JSON.stringify(request(targets.foreign));
      expect(foreign.status, label).toBeGreaterThanOrEqual(400);
      expect([foreign.status, neutral(foreign.body, targets.foreign)], label).toEqual([
        unknown.status,
        neutral(unknown.body, targets.unknown),
      ]);
      const own = await send(targets.own);
      expect(own.status, `${label} mit eigenem Ziel: ${JSON.stringify(own.body)}`).toBeLessThan(
        300,
      );
    }

    /** Eine Liste ohne Projektangabe: Das beschränkte Token sieht das Fremde nicht, dasselbe Konto ohne Beschränkung schon. */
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
      unknown: "gibts-nicht",
    });
    const asset = (s: Seed) => ({ own: s.anker.id, foreign: s.tresor.id, unknown: "gibts-nicht" });

    /**
     * Routen, deren Projekt der Handler prüft (Regel `handler`), und `path`-Routen, die im Body ein zweites Objekt mit
     * Projekt nennen: Wie ein fremdes Projekt in den Request kommt und was dann gilt.
     */
    const HANDLER_PROBES: Record<string, (s: Seed) => Promise<void>> = {
      "GET /api/v1/projects": (s) => listHides(s, "/projects?archive=all", s.foreign.id, s.own.id),
      "GET /api/v1/assets": async (s) => {
        await listHides(s, "/assets", s.tresor.id, s.anker.id);
        await listHides(s, "/assets?kind=candidate_set", s.foreignSet.id, s.ownSet.id);
        await sameAsUnknown(s, (p) => ["GET", `/assets?project=${p}`], project(s));
      },
      "POST /api/v1/assets": (s) =>
        sameAsUnknown(s, (p) => ["POST", "/assets", { project: p, name: "Neu" }], project(s)),
      "GET /api/v1/assets/by-ref": (s) =>
        sameAsUnknown(s, (ref) => ["GET", `/assets/by-ref?ref=${encodeURIComponent(ref)}`], {
          own: `${s.own.slug}/${s.anker.slug}`,
          foreign: `${s.foreign.slug}/${s.tresor.slug}`,
          unknown: "gibts/nicht",
        }),
      "GET /api/v1/tags": async (s) => {
        await listHides(s, "/tags", "tresor-tag", "schiff");
        expect((await s.client.request("GET", "/tags?prefix=tresor")).body.items).toEqual([]);
      },
      "GET /api/v1/search": async (s) => {
        await listHides(s, "/search", s.tresor.id, s.anker.id);
        await listHides(s, "/search?kind=candidate_set", s.foreignSet.id, s.ownSet.id);
        await sameAsUnknown(s, (p) => ["GET", `/search?project=${p}`], project(s));
      },
      "GET /api/v1/feedback/open": async (s) => {
        await listHides(s, "/feedback/open", s.tresor.id, s.anker.id);
        await sameAsUnknown(s, (p) => ["GET", `/feedback/open?project=${p}`], project(s));
      },
      "GET /api/v1/inbox": async (s) => {
        await listHides(s, "/inbox", s.tresor.id, s.anker.id);
        await sameAsUnknown(s, (p) => ["GET", `/inbox?project=${p}`], project(s));
        await sameAsUnknown(s, (p) => ["GET", `/inbox?side=agents&project=${p}`], project(s));
      },
      // Die Zähler folgen den Listen: Das beschränkte Token zählt nur sein Projekt.
      "GET /api/v1/inbox/counts": async (s) => {
        const counts = async (client: Client) =>
          (await client.request("GET", "/inbox/counts")).body;
        const lengths = async (client: Client) => ({
          me: (await client.request("GET", "/inbox?side=me&limit=200")).body.items.length,
          pile: (await client.request("GET", "/inbox?side=pile&limit=200")).body.items.length,
          agents: (await client.request("GET", "/inbox?side=agents&limit=200")).body.items.length,
        });
        for (const client of [s.everywhere, s.client]) {
          expect(await counts(client)).toEqual(await lengths(client));
        }
        expect((await counts(s.client)).me).toBeLessThan((await counts(s.everywhere)).me);
        // Rollenachse (#184): `candidates` nur ab Bearbeiter, die Zähler folgen den Listen auch dann. Dafür ein eigenes
        // Set ohne Favorit (andere Proben ändern Anker und das Set).
        const sha256 = await s.upload("prüfen", "text/plain");
        const lauf = await s.api("POST", `/projects/${s.own.slug}/candidate-sets`, {
          name: `Prüflauf ${via}`,
        });
        expect(lauf.status).toBe(201);
        const added = await s.api("POST", `/candidate-sets/${lauf.body.id}/candidates`, {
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
              expect.objectContaining({ assetId: lauf.body.id, reasons: ["candidates"] }),
            );
          } else {
            expect(
              entries.flatMap((e) => e.reasons),
              role,
            ).toEqual([]);
          }
        }
      },
      // Besetzung (ADR 0025): Die Zähler nennen nur das eigene Projekt, auch wenn der Akteur sonst alle erreichen würde.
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
          (p) => intent({ kind: "asset", project: p, name: "Neu" }),
          project(s),
        );
        await sameAsUnknown(s, (setId) => intent({ kind: "candidate", setId }), {
          own: s.ownSet.id,
          foreign: s.foreignSet.id,
          unknown: "gibts-nicht",
        });
        // Ziel `blob` (#182): kein Projekt, also nichts zu verbergen; die Boden-Regel genügt. Das beschränkte Konto ist in
        // seinem Projekt Bearbeiter und kommt durch; Betrachter und wer nirgends Mitglied ist, bekommen 403.
        const blob = intent({ kind: "blob" });
        const passed = await s.client.request(...blob);
        expect(passed.status, JSON.stringify(passed.body)).toBe(201);
        for (const [label, client] of [
          ["Betrachter", s.user(`blob-viewer-${via}`, { projects: { [s.own.id]: "viewer" } })],
          ["ohne Mitgliedschaft", s.user(`blob-niemand-${via}`)],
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
      // Quelle aus dem Pfad (prüft der Sweep wie jede `path`-Route), das Zielprojekt im Body. Verschieben braucht den
      // Projekt-Admin der Quelle: Ein Token kommt nie so weit (Obergrenze), der Mensch wird es für die Probe.
      "POST /api/v1/assets/:id/move": async (s) => {
        const move = (p: string): Request => ["POST", `/assets/${s.anker.id}/move`, { project: p }];
        if (via === "token") {
          for (const p of Object.values(project(s))) {
            const res = await s.client.request(...move(p));
            expect([res.status, res.body.error.code], p).toEqual([403, "insufficient_role"]);
          }
          return;
        }
        // Ein zweiter Mensch, in `own` Projekt-Admin statt Bearbeiter wie `ben`, in `foreign` ohne Rolle.
        const pia = s.user("pia", { projects: { [s.own.id]: "project_admin" } });
        await sameAsUnknown({ ...s, client: pia }, move, project(s));
      },
      // Projekt aus dem Pfad (prüft der Sweep wie jede `path`-Route), im Body nennt `provenance.derivedFrom` ein Set: Eines
      // aus einem fremden Projekt sieht aus wie ein unbekanntes, mit derselben Meldung; Name und Link bleiben verborgen.
      "POST /api/v1/projects/:project/candidate-sets": (s) =>
        sameAsUnknown(
          s,
          (ref) => [
            "POST",
            `/projects/${s.own.slug}/candidate-sets`,
            { name: "Folge", provenance: { derivedFrom: [{ ref, number: 1 }] } },
          ],
          {
            own: `${s.own.slug}/${s.ownSet.slug}`,
            foreign: `${s.foreign.slug}/${s.foreignSet.slug}`,
            unknown: "gibts/nicht",
          },
        ),
      // Gast-Links (ADR 0019): nie mit einem Token, also für jedes Ziel dieselbe 403; per Session das Asset aus dem Body.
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
      // Das Projekt kommt aus der Link-Zeile: Ein Link im fremden Projekt sieht aus wie ein unbekannter.
      "POST /api/v1/share-links/:id/revoke": async (s) => {
        const revoke = (id: string): Request => ["POST", `/share-links/${id}/revoke`, {}];
        const linkOf = async (client: Client, assetId: string) => {
          const res = await client.request("POST", "/share-links", { assetId });
          expect(res.status, JSON.stringify(res.body)).toBe(201);
          return res.body.id as string;
        };
        const stranger = s.user(`gast-fremd-${via}`, { projects: { [s.foreign.id]: "editor" } });
        const foreign = await linkOf(stranger, s.tresor.id);
        if (via === "token") {
          const owner = s.user(`gast-eigen-${via}`, { projects: { [s.own.id]: "editor" } });
          for (const id of [foreign, "gibts-nicht", await linkOf(owner, s.anker.id)]) {
            const res = await s.client.request(...revoke(id));
            expect([res.status, res.body.error.code], id).toEqual([403, "token_not_allowed"]);
          }
          return;
        }
        const own = await linkOf(s.client, s.anker.id);
        await sameAsUnknown(s, revoke, { own, foreign, unknown: "gibts-nicht" });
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
      if (typeof access !== "object") throw new Error(`${key}: keine Projektregel`);
      if (access.project === "path" && access.noToken && via === "token") {
        // Ein Token kommt nie bis zur Projektprüfung: dieselbe 403 für fremd, unbekannt und eigen, also kein Orakel.
        const { kind } = pathObject(key.split(" ")[1] ?? "");
        for (const object of [s.foreignObject(kind), "gibts-nicht", await s.ownObject(kind)]) {
          const probe = requestFor(key, object);
          const res = await s.client.request(probe.method, probe.path, probe.body);
          expect([res.status, res.body?.error?.code], key).toEqual([403, "token_not_allowed"]);
        }
      } else if (access.project === "path") {
        const { kind, notFound } = pathObject(key.split(" ")[1] ?? "");
        const foreign = s.foreignObject(kind);
        // Das fremde Objekt gibt es: Das 404 kommt von der Projektprüfung, nicht davon, dass es fehlt.
        expect(owningProjectId(s.db, kind, foreign)).toBe(s.foreign.id);
        const probe = requestFor(key, foreign);
        const res = await s.client.request(probe.method, probe.path, probe.body);
        expect([res.status, res.body]).toEqual([
          404,
          { error: { code: "not_found", message: notFound } },
        ]);
        const unknown = requestFor(key, "gibts-nicht");
        expect((await s.client.request(unknown.method, unknown.path, unknown.body)).body).toEqual(
          res.body,
        );
        const own = requestFor(key, await s.ownObject(kind));
        const passed = await s.client.request(own.method, own.path, own.body);
        expect(passed.body, `${key} mit eigenem Objekt`).not.toEqual(res.body);
      }
      const probe = HANDLER_PROBES[key];
      if (access.project === "handler") {
        expect(
          probe,
          `${key}: Wie fremde Projekte geprüft werden, fehlt in HANDLER_PROBES`,
        ).toBeDefined();
      }
      await probe?.(s);
    });

    test("jeder Eintrag in HANDLER_PROBES ist eine Route mit Projektbezug", () => {
      for (const key of Object.keys(HANDLER_PROBES)) {
        const access = ROUTE_ACCESS.get(key);
        expect(typeof access === "object" && access.project !== "none", key).toBe(true);
      }
    });

    test("Routen ohne Projekt sind genau diese (eine neue muss hier bewusst dazu)", () => {
      const none = [...ROUTE_ACCESS]
        .filter(([, access]) => typeof access === "object" && access.project === "none")
        .map(([key]) => key);
      expect(none.sort()).toEqual([
        "ALL /api/v1/uploads",
        "ALL /api/v1/uploads/*",
        "GET /api/v1/blobs/:sha256",
        "GET /api/v1/users",
        // Projekte anlegen (ADR 0020): Das neue Projekt gibt es noch nicht; wer darf, prüfen Tabelle und Route.
        "POST /api/v1/projects",
        "PUT /api/v1/blobs",
      ]);
    });
  },
);
