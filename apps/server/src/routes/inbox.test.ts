import type { InboxSide } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

type Entry = {
  kind: string;
  assetId: string;
  ref: string;
  reasons: string[];
  counts: unknown;
};

/**
 * Projekt Space Boys, der Agent `comfy-bot` mit einem Token (alle Scopes), die Menschen Rainer und Anna (Sessions) und
 * ein Bild als Blob.
 */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  const agent = t.agent("comfy-bot");
  const bot = t.token(agent.id);
  const rainer = t.user("rainer", { projects: { "space-boys": "editor" } });
  const anna = t.user("anna", { projects: { "space-boys": "editor" } });
  const sha256 = await t.upload("png", "image/png");
  const files = [{ path: "anker.png", sha256, role: "main" }];
  /** Asset mit einer Version, angelegt von `client`. */
  async function asset(client: typeof bot | typeof rainer, name: string, project = "space-boys") {
    const { status, body } = await client.request("POST", "/assets", {
      project,
      name,
      version: { files },
    });
    expect(status).toBe(201);
    return body as { id: string; slug: string };
  }
  /** Alle drei Listen und die Zähler des Benutzers; die Zähler müssen so lang sein wie die Listen. */
  async function inbox(client: typeof rainer | typeof bot, query = "") {
    const side = async (name: InboxSide) => {
      const res = await client.request("GET", `/inbox?side=${name}&limit=200${query}`);
      expect(res.status, name).toBe(200);
      return res.body.items as Entry[];
    };
    const [me, pile, agents] = [await side("me"), await side("pile"), await side("agents")];
    const counts = await client.request("GET", `/inbox/counts${query.replace(/^&/, "?")}`);
    expect(counts.status).toBe(200);
    if (!query)
      expect(counts.body).toEqual({ me: me.length, pile: pile.length, agents: agents.length });
    return {
      me,
      pile,
      agents,
      counts: counts.body as { me: number; pile: number; agents: number },
    };
  }
  const summary = (entries: Entry[]) => entries.map((e) => [e.ref, ...e.reasons]);
  /** Ein Thread Rainers an der aktuellen Version, den der Agent in `version` erledigt: `fix_reported` bei Rainer. */
  async function reportFix(assetId: string, version = 1) {
    const comment = await rainer.request("POST", `/assets/${assetId}/comments`, {
      body: "Rost heller",
    });
    expect(comment.status).toBe(201);
    const resolved = await bot.request("POST", `/comments/${comment.body.id}/resolve`, { version });
    expect(resolved.status).toBe(200);
  }
  return { ...t, agent, bot, rainer, anna, files, asset, inbox, summary, reportFix };
}

describe("GET /inbox", () => {
  test("Agent liefert review → Mensch kommentiert → Agent erledigt in v2 → Mensch kommentiert v2 → Agent erledigt in v3 → Mensch gibt frei", async () => {
    const { bot, rainer, files, asset, inbox, summary } = await setup();
    const anker = await asset(bot, "Anker");
    expect((await inbox(rainer)).counts).toEqual({ me: 0, pile: 0, agents: 0 });

    // Eine Version in Prüfung allein wartet auf niemanden (ADR 0021); sie steht im Projekt unter „Status: In Prüfung“.
    const review = await bot.request("POST", `/assets/${anker.id}/versions/1/status`, {
      status: "review",
    });
    expect(review.status).toBe(200);
    const vorgelegt = await inbox(rainer);
    expect([vorgelegt.me, vorgelegt.agents]).toEqual([[], []]);
    expect(vorgelegt.pile.map((e) => [e.ref, ...e.reasons])).toEqual([
      ["space-boys/anker", "review"],
    ]);
    expect(vorgelegt.counts).toEqual({ me: 0, pile: 1, agents: 0 });
    const listed = await rainer.request(
      "GET",
      "/search?project=space-boys&status=review&sort=updated",
    );
    expect(listed.body.items.map((a: { id: string }) => a.id)).toEqual([anker.id]);

    // Rainer kommentiert statt freizugeben: Der Ball liegt beim Agenten.
    const comment = await rainer.request("POST", `/assets/${anker.id}/comments`, {
      body: "Der Rost ist zu **orange**",
    });
    expect(comment.status).toBe(201);
    const afterComment = await inbox(rainer);
    expect(afterComment.me).toEqual([]);
    expect(summary(afterComment.agents)).toEqual([["space-boys/anker", "open_thread"]]);
    expect(afterComment.counts).toEqual({ me: 0, pile: 0, agents: 1 });

    // Der Agent liefert v2 in Prüfung und erledigt den Thread dort: als gemeldete Korrektur bei Rainer, beim Agenten weg.
    const v2 = await bot.request("POST", `/assets/${anker.id}/versions`, { files });
    expect(v2.status).toBe(201);
    const review2 = await bot.request("POST", `/assets/${anker.id}/versions/2/status`, {
      status: "review",
    });
    expect(review2.status).toBe(200);
    const resolved = await bot.request("POST", `/comments/${comment.body.id}/resolve`, {
      version: 2,
    });
    expect(resolved.status).toBe(200);
    const first = await rainer.request("GET", "/inbox?side=me");
    expect(first.status).toBe(200);
    expect(first.body.nextCursor).toBeUndefined();
    expect(first.body.items).toHaveLength(1);
    const [entry] = first.body.items;
    expect(entry).toMatchObject({
      kind: "asset",
      assetId: anker.id,
      ref: "space-boys/anker",
      projectSlug: "space-boys",
      slug: "anker",
      name: "Anker",
      type: "image",
      currentVersion: 2,
      status: "review",
      reasons: ["fix_reported"],
      thumbnailSha256: null,
      counts: null,
      creator: { handle: "comfy-bot", kind: "agent" },
    });
    for (const time of [entry.since, entry.changedAt]) {
      expect(new Date(time).toISOString()).toBe(time);
    }
    // Ohne `side` gilt `me`.
    expect((await rainer.request("GET", "/inbox")).body).toEqual(first.body);
    const afterFix = await inbox(rainer);
    expect(afterFix.agents).toEqual([]);
    expect(afterFix.counts).toEqual({ me: 1, pile: 0, agents: 0 });

    // Rainer kommentiert v2 (Leiste: Kommentieren): Der Eintrag verlässt „Wartet auf dich“ und liegt beim Agenten.
    const again = await rainer.request("POST", `/assets/${anker.id}/comments`, {
      body: "Jetzt zu hell",
    });
    expect(again.status).toBe(201);
    const afterAgain = await inbox(rainer);
    expect(afterAgain.me).toEqual([]);
    expect(summary(afterAgain.agents)).toEqual([["space-boys/anker", "open_thread"]]);
    expect(afterAgain.counts).toEqual({ me: 0, pile: 0, agents: 1 });

    // Der Agent liefert v3 und erledigt dort; Rainer gibt frei, und nichts wartet mehr.
    expect((await bot.request("POST", `/assets/${anker.id}/versions`, { files })).status).toBe(201);
    const resolved3 = await bot.request("POST", `/comments/${again.body.id}/resolve`, {
      version: 3,
    });
    expect(resolved3.status).toBe(200);
    expect(summary((await inbox(rainer)).me)).toEqual([["space-boys/anker", "fix_reported"]]);
    const approved = await rainer.request("POST", `/assets/${anker.id}/versions/3/status`, {
      status: "approved",
    });
    expect(approved.status).toBe(200);
    expect((await inbox(rainer)).counts).toEqual({ me: 0, pile: 0, agents: 0 });
  });

  test("Set ohne Favorit steht im Eingang, bis ein Mensch entscheidet; ein neuerer Lauf mit demselben Ziel überholt es, ein Favorit nimmt es heraus", async () => {
    const { bot, rainer, files, asset, inbox } = await setup();
    const anker = await asset(bot, "Anker");
    /** Ein Lauf für Anker mit `n` Kandidaten des Agenten. */
    async function run(name: string, n: number) {
      const created = await bot.request("POST", "/projects/space-boys/candidate-sets", {
        name,
        target: anker.id,
      });
      expect(created.status).toBe(201);
      const added = await bot.request("POST", `/candidate-sets/${created.body.id}/candidates`, {
        candidates: Array.from({ length: n }, (_, seed) => ({ files, provenance: { seed } })),
      });
      expect(added.status).toBe(201);
      return {
        id: created.body.id as string,
        ids: (added.body.items as { id: string }[]).map((c) => c.id),
      };
    }
    const set = await run("Anker-Lauf", 41);
    expect(set.ids).toHaveLength(41);

    /** Der Eintrag des Sets, mit den Zählern von `GET /candidate-sets/{id}` verglichen. */
    async function entry(id: string = set.id) {
      const { me, agents } = await inbox(rainer);
      expect(agents).toEqual([]);
      const found = me.find((e) => e.assetId === id);
      const detail = await rainer.request("GET", `/candidate-sets/${id}`);
      if (found) expect(found.counts).toEqual(detail.body.counts);
      return found;
    }

    expect(await entry()).toMatchObject({
      kind: "candidate_set",
      ref: "space-boys/anker-lauf",
      currentVersion: null,
      status: null,
      reasons: ["candidates"],
      creator: { handle: "comfy-bot" },
      counts: { total: 41, kept: 0 },
    });
    // „Behalten“ ist keine Entscheidung.
    const kept = await rainer.request("POST", `/candidate-sets/${set.id}/promote`, {
      ids: set.ids.slice(40),
      target: { kind: "new-asset", name: "Anker extra" },
    });
    expect(kept.status).toBe(201);
    expect(await entry()).toMatchObject({
      reasons: ["candidates"],
      counts: { total: 41, kept: 1 },
    });

    // Ein neuerer Lauf mit demselben Ziel: Nur er wartet, der alte ist überholt und weiter lesbar.
    const next = await run("Anker-Lauf 2", 2);
    expect(await entry()).toBeUndefined();
    expect(await entry(next.id)).toMatchObject({ reasons: ["candidates"] });
    expect((await rainer.request("GET", `/candidate-sets/${set.id}`)).status).toBe(200);

    // Setzt der Agent im neueren Lauf einen Favoriten, wartet keiner mehr (ADR 0021): Der Favorit gilt, bis ein Mensch
    // anders entscheidet, und der ältere Lauf bleibt überholt. Angesehen hat ihn aber noch niemand, also steht er
    // als `set_open` unter „Vorgelegt“ (ADR 0022) — dort wartet er auf niemanden.
    const favorite = await bot.request("PUT", `/candidate-sets/${next.id}/favorite`, { number: 2 });
    expect(favorite.status).toBe(200);
    expect(await entry(next.id)).toBeUndefined();
    expect(await entry()).toBeUndefined();
    const mitFavorit = await inbox(rainer);
    expect(mitFavorit.pile.map((e) => [e.ref, ...e.reasons])).toEqual([
      ["space-boys/anker-lauf-2", "set_open"],
    ]);
    expect(mitFavorit.counts).toEqual({ me: 0, pile: 1, agents: 0 });

    // Ein dritter Lauf ohne Favorit fragt wieder; die Entscheidung eines Menschen beendet das Warten.
    const third = await run("Anker-Lauf 3", 1);
    expect(await entry(third.id)).toMatchObject({ reasons: ["candidates"] });
    const decided = await rainer.request("PUT", `/candidate-sets/${third.id}/decision`, {
      kind: "picked",
      number: 1,
      makeCurrent: true,
    });
    expect(decided.status).toBe(200);
    expect(await entry(third.id)).toBeUndefined();
    expect((await inbox(rainer)).counts).toEqual({ me: 0, pile: 0, agents: 0 });
  });

  test("beide Sichten gehören dem Benutzer: Annas Thread steht bei ihr, nicht bei Rainer", async () => {
    const { bot, rainer, anna, asset, inbox, summary } = await setup();
    const anker = await asset(bot, "Anker");
    await anna.request("POST", `/assets/${anker.id}/comments`, { body: "Zu dunkel" });
    await rainer.request("POST", `/assets/${anker.id}/comments`, { body: "@anna was meinst du?" });
    expect(summary((await inbox(anna)).agents)).toEqual([["space-boys/anker", "open_thread"]]);
    // Rainers Kommentar erwähnt Anna: bei ihr, und sein eigener Thread steht in seiner Sicht „Agenten“.
    expect(summary((await inbox(anna)).me)).toEqual([["space-boys/anker", "mentioned"]]);
    expect(summary((await inbox(rainer)).agents)).toEqual([["space-boys/anker", "open_thread"]]);
    expect((await inbox(rainer)).me).toEqual([]);
  });

  test("braucht den Scope `read`; ein beschränktes Token sieht nur seine Projekte, ein fremdes ist unbekannt", async () => {
    const { api, join, rainer, asset, token, bot, inbox, reportFix } = await setup();
    await api("POST", "/projects", { name: "Anderes" });
    join(rainer, "anderes", "editor");
    const anker = await asset(bot, "Anker");
    const boje = await asset(bot, "Boje", "anderes");
    for (const a of [anker, boje]) await reportFix(a.id);
    // Ein Token mit Benutzer: Rainers Token sieht seinen Eingang.
    const rainerToken = token(rainer.id, { scopes: ["read"] });
    expect((await inbox(rainerToken)).me).toHaveLength(2);

    for (const path of ["/inbox", "/inbox/counts"]) {
      const writeOnly = await token(rainer.id, { scopes: ["write", "comment"] }).request(
        "GET",
        path,
      );
      expect(writeOnly.status, path).toBe(403);
      expect(writeOnly.body.error.code).toBe("insufficient_scope");
    }

    const restricted = token(rainer.id, { scopes: ["read"], projects: ["anderes"] });
    const own = await restricted.request("GET", "/inbox?side=me");
    expect(own.body.items.map((e: Entry) => e.ref)).toEqual(["anderes/boje"]);
    expect((await restricted.request("GET", "/inbox/counts")).body).toEqual({
      me: 1,
      pile: 0,
      agents: 0,
    });
    expect((await restricted.request("GET", "/inbox?project=anderes")).status).toBe(200);
    const foreign = await restricted.request("GET", "/inbox?project=space-boys");
    const unknown = await restricted.request("GET", "/inbox?project=gibts-nicht");
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(unknown.body);
    expect(foreign.body.error.message).toBe("Projekt nicht gefunden");
    // Ohne Beschränkung filtert `project`.
    const filtered = await rainer.request("GET", "/inbox?project=space-boys");
    expect(filtered.body.items.map((e: Entry) => e.ref)).toEqual(["space-boys/anker"]);
  });

  test("archivierte Assets und Projekte erscheinen nicht", async () => {
    const { api, join, rainer, bot, asset, inbox, reportFix } = await setup();
    await api("POST", "/projects", { name: "Anderes" });
    join(rainer, "anderes", "project_admin");
    const anker = await asset(bot, "Anker");
    const boje = await asset(bot, "Boje", "anderes");
    for (const a of [anker, boje]) await reportFix(a.id);
    const refs = async () => (await inbox(rainer)).me.map((e) => e.ref).sort();
    expect(await refs()).toEqual(["anderes/boje", "space-boys/anker"]);
    expect((await rainer.request("POST", `/assets/${anker.id}/archive`)).status).toBe(200);
    expect(await refs()).toEqual(["anderes/boje"]);
    expect((await rainer.request("POST", "/projects/anderes/archive")).status).toBe(200);
    expect(await refs()).toEqual([]);
  });

  test("Seiten per Cursor; Eingaben werden geprüft", async () => {
    const { bot, rainer, asset, reportFix } = await setup();
    for (const name of ["Anker", "Boje", "Kabine"]) await reportFix((await asset(bot, name)).id);
    const first = await rainer.request("GET", "/inbox?side=me&limit=2");
    expect(first.body.items).toHaveLength(2);
    expect(typeof first.body.nextCursor).toBe("string");
    const second = await rainer.request(
      "GET",
      `/inbox?side=me&limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`,
    );
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeUndefined();
    const seen = [...first.body.items, ...second.body.items].map((e: Entry) => e.assetId);
    expect(new Set(seen).size).toBe(3);

    for (const query of ["side=alle", "limit=0", "limit=201", "limit=x"]) {
      const { status, body } = await rainer.request("GET", `/inbox?${query}`);
      expect(status, query).toBe(400);
      expect(body.error.code, query).toBe("validation_failed");
    }
    const bad = await rainer.request("GET", "/inbox?cursor=kaputt");
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toBe("Ungültiger Cursor");
  });

  test("das Admin-Token hat keinen Benutzer und damit keinen Eingang; ohne Anmeldung 401", async () => {
    const { api, app } = await setup();
    for (const path of ["/inbox", "/inbox?side=agents", "/inbox/counts"]) {
      const { status, body } = await api("GET", path);
      expect(status, path).toBe(403);
      expect(body.error.code).toBe("forbidden");
      expect(body.error.message).toContain("Admin-Token");
      expect((await app.request(`/api/v1${path}`)).status, path).toBe(401);
    }
  });
});

describe("GET /inbox nach Rolle (ADR 0016, #184)", () => {
  /**
   * Im Projekt Space Boys: Anker des Agenten in Prüfung (bringt ihn in keiner Rolle in den Eingang, ADR 0021), ein Set
   * mit einem Kandidaten ohne Favorit (`candidates`) und eine Erwähnung von Betrachterin, Kommentator und Bearbeiterin
   * durch Anna an Anker (`mentioned`).
   */
  async function roles() {
    const s = await setup();
    const anker = await s.asset(s.bot, "Anker");
    await s.bot.request("POST", `/assets/${anker.id}/versions/1/status`, { status: "review" });
    const created = await s.bot.request("POST", "/projects/space-boys/candidate-sets", {
      name: "Lauf",
    });
    await s.bot.request("POST", `/candidate-sets/${created.body.id}/candidates`, {
      candidates: [{ files: s.files }],
    });
    const vera = s.user("vera", { projects: { "space-boys": "viewer" } });
    const kurt = s.user("kurt", { projects: { "space-boys": "commenter" } });
    const eddi = s.user("eddi", { projects: { "space-boys": "editor" } });
    const mention = await s.anna.request("POST", `/assets/${anker.id}/comments`, {
      body: "@vera @kurt @eddi bitte ansehen",
    });
    expect(mention.body.mentions).toEqual(["eddi", "kurt", "vera"]);
    const reasons = (entries: Entry[]) => [...new Set(entries.flatMap((e) => e.reasons))].sort();
    return { ...s, anker, vera, kurt, eddi, reasons };
  }

  test("Betrachter und Kommentator ohne `candidates`, ein Bearbeiter mit; `mentioned` für alle; die Version in Prüfung bei niemandem", async () => {
    const { vera, kurt, eddi, inbox, reasons, summary } = await roles();
    for (const client of [vera, kurt]) {
      const { me, agents, counts } = await inbox(client);
      expect(reasons(me)).toEqual(["mentioned"]);
      expect(agents).toEqual([]);
      expect(counts).toEqual({ me: 1, pile: 0, agents: 0 });
    }
    const { me, counts } = await inbox(eddi);
    expect(reasons(me)).toEqual(["candidates", "mentioned"]);
    // Anker steht nur wegen der Erwähnung da, nicht weil er in Prüfung ist.
    expect(summary(me)).toContainEqual(["space-boys/anker", "mentioned"]);
    expect(counts).toEqual({ me: 2, pile: 0, agents: 0 });
  });

  test("mit `?project=` gilt dieselbe Regel", async () => {
    const { vera, kurt, eddi, inbox, reasons } = await roles();
    for (const [client, expected] of [
      [vera, ["mentioned"]],
      [kurt, ["mentioned"]],
      [eddi, ["candidates", "mentioned"]],
    ] as const) {
      const { me } = await inbox(client, "&project=space-boys");
      expect(reasons(me)).toEqual(expected);
    }
  });

  test("die Rolle zählt, nicht der Scope: ein `read`-Token eines Bearbeiters sieht `candidates`", async () => {
    const { eddi, vera, inbox, reasons, token } = await roles();
    const { me, counts } = await inbox(token(eddi.id, { scopes: ["read"] }));
    expect(reasons(me)).toEqual(["candidates", "mentioned"]);
    expect(counts.me).toBe(2);
    // Ein Token mit allen Scopes macht aus einer Betrachterin keine Bearbeiterin.
    expect(reasons((await inbox(token(vera.id))).me)).toEqual(["mentioned"]);
  });

  test("ein Mensch ohne Mitgliedschaft bekommt in beiden Sichten und in den Zählern 0", async () => {
    const { user, inbox, anna, anker } = await roles();
    const nobody = user("niemand");
    // Auch eine Erwähnung macht ihn nicht zum Mitwirkenden.
    await anna.request("POST", `/assets/${anker.id}/comments`, { body: "@niemand hallo" });
    const { me, pile, agents, counts } = await inbox(nobody);
    expect([me, pile, agents, counts]).toEqual([[], [], [], { me: 0, pile: 0, agents: 0 }]);
  });
});
