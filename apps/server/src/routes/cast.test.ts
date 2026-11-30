// Besetzung und Marke „gesehen bis“ über die API (ADR 0025, #347): Rechte, Blättern, Filter, Zähler.
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

type Item = { assetId: string; slug: string; state: string; type: string; url: string };

/** Projekt Space Boys mit einem Agenten, Betrachter Vera, Bearbeiter Rainer und Anna ohne Mitgliedschaft. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  await t.api("POST", "/projects", { name: "Andere" });
  const bot = t.token(t.agent("comfy-bot").id);
  const vera = t.user("vera", { projects: { "space-boys": "viewer" } });
  const rainer = t.user("rainer", { projects: { "space-boys": "editor" } });
  const anna = t.user("anna", { projects: { andere: "viewer" } });
  const png = await t.upload("png", "image/png");
  const wav = await t.upload("RIFF....WAVEfmt ", "audio/wav");
  async function asset(name: string, sha256: string, path: string) {
    const res = await bot.request("POST", "/assets", {
      project: "space-boys",
      name,
      version: { files: [{ path, sha256, role: "main" }] },
    });
    expect(res.status).toBe(201);
    return res.body as { id: string; slug: string; type: string };
  }
  return { ...t, bot, vera, rainer, anna, png, wav, asset };
}

describe("GET /projects/{project}/cast", () => {
  test("Betrachter liest die Besetzung mit url, Zählern und asOf; Blättern, state und type", async () => {
    const { vera, asset, png, wav } = await setup();
    const a = await asset("Anker", png, "anker.png");
    const b = await asset("Bug", png, "bug.png");
    const c = await asset("Knall", wav, "knall.wav");

    const all = await vera.request("GET", "/projects/space-boys/cast");
    expect(all.status).toBe(200);
    expect((all.body.items as Item[]).map((i) => i.assetId).sort()).toEqual(
      [a.id, b.id, c.id].sort(),
    );
    expect((all.body.items as Item[]).every((i) => i.state === "new")).toBe(true);
    expect(all.body.items[0].url).toMatch(/^http:\/\/localhost:3000\/p\/space-boys\/a\//);
    // `waitingRef` gibt es nur bei `waiting`.
    expect(all.body.items[0].waitingRef).toBeNull();
    expect(all.body.counts).toEqual({
      waiting: 0,
      new: 3,
      in_game: 0,
      needed: 0,
      left_game: 0,
      never: 0,
    });
    expect(all.body.nextCursor).toBeNull();
    expect(all.body.seenAt).toBeNull();
    expect(typeof all.body.asOf).toBe("string");

    // Blättern: zwei Seiten, jedes Asset einmal.
    const first = await vera.request("GET", "/projects/space-boys/cast?limit=2");
    expect(first.body.items).toHaveLength(2);
    expect(typeof first.body.nextCursor).toBe("string");
    const second = await vera.request(
      "GET",
      `/projects/space-boys/cast?limit=2&cursor=${first.body.nextCursor}`,
    );
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    expect([...first.body.items, ...second.body.items].map((i: Item) => i.assetId).sort()).toEqual(
      [a.id, b.id, c.id].sort(),
    );

    // Filter: `state` lässt die Zähler unberührt, `type` beschränkt sie.
    const never = await vera.request("GET", "/projects/space-boys/cast?state=never");
    expect(never.body.items).toEqual([]);
    expect(never.body.counts.new).toBe(3);
    const audio = await vera.request("GET", "/projects/space-boys/cast?type=audio");
    expect(audio.body.items.map((i: Item) => i.assetId)).toEqual([c.id]);
    expect(audio.body.counts.new).toBe(1);

    expect((await vera.request("GET", "/projects/space-boys/cast?state=bogus")).status).toBe(400);
    expect((await vera.request("GET", "/projects/space-boys/cast?cursor=xx")).status).toBe(422);
  });

  test("ohne Mitgliedschaft und für ein unbekanntes Projekt 404", async () => {
    const { anna, vera } = await setup();
    const hidden = await anna.request("GET", "/projects/space-boys/cast");
    const unknown = await vera.request("GET", "/projects/gibt-es-nicht/cast");
    expect([hidden.status, unknown.status]).toEqual([404, 404]);
    expect(hidden.body.error.code).toBe("not_found");
    expect(unknown.body.error.code).toBe("not_found");
  });

  test("ein Token mit `read` liest, eines ohne den Scope nicht, das Admin-Token hat keinen Benutzer", async () => {
    const { bot, token, agent, api } = await setup();
    expect((await bot.request("GET", "/projects/space-boys/cast")).status).toBe(200);
    const writeOnly = token(agent("schreiber").id, { scopes: ["write"] });
    const denied = await writeOnly.request("GET", "/projects/space-boys/cast");
    expect([denied.status, denied.body.error.code]).toEqual([403, "insufficient_scope"]);
    expect((await api("GET", "/projects/space-boys/cast")).status).toBe(403);
  });

  test("ein auf ein anderes Projekt beschränktes Token: 404", async () => {
    const { token, agent } = await setup();
    const limited = token(agent("nur-andere").id, { projects: ["andere"] });
    const res = await limited.request("GET", "/projects/space-boys/cast");
    expect([res.status, res.body.error.code]).toEqual([404, "not_found"]);
  });
});

describe("PUT /projects/{project}/seen", () => {
  test("Betrachter setzt die Marke; sie senkt `new`, geht nie rückwärts und steht nicht im Audit-Log", async () => {
    const { vera, asset, png, api } = await setup();
    await asset("Anker", png, "anker.png");
    const before = await vera.request("GET", "/projects/space-boys/cast");
    expect(before.body.counts.new).toBe(1);
    const auditBefore = (await api("GET", "/audit?limit=200")).body.items.length;

    const set = await vera.request("PUT", "/projects/space-boys/seen", {
      until: before.body.asOf,
    });
    expect(set.status).toBe(200);
    expect(set.body.seenAt).toBe(before.body.asOf);

    const after = await vera.request("GET", "/projects/space-boys/cast");
    expect(after.body.counts.new).toBe(0);
    expect(after.body.items[0].state).toBe("never");
    expect(after.body.seenAt).toBe(before.body.asOf);

    // Rückwärts ändert nichts, die Zukunft zählt als jetzt.
    const back = await vera.request("PUT", "/projects/space-boys/seen", {
      until: "2020-01-01T00:00:00.000Z",
    });
    expect(back.body.seenAt).toBe(before.body.asOf);
    const future = await vera.request("PUT", "/projects/space-boys/seen", {
      until: "2999-01-01T00:00:00.000Z",
    });
    expect(Date.parse(future.body.seenAt)).toBeLessThanOrEqual(Date.now());

    expect((await api("GET", "/audit?limit=200")).body.items).toHaveLength(auditBefore);
    const counts = await vera.request("GET", "/cast/counts");
    expect(counts.body.items).toEqual([
      expect.objectContaining({
        projectSlug: "space-boys",
        counts: expect.objectContaining({ new: 0 }),
      }),
    ]);
  });

  test("`until` muss ein ISO-Zeitpunkt sein", async () => {
    const { vera } = await setup();
    for (const body of [{}, { until: "gestern" }, { until: "2026-11-28T09:00:00Z", x: 1 }]) {
      expect((await vera.request("PUT", "/projects/space-boys/seen", body)).status).toBe(400);
    }
  });

  test("ohne Mitgliedschaft 404 wie bei einem unbekannten Projekt, ohne Spur", async () => {
    const { anna, vera, db } = await setup();
    const until = new Date().toISOString();
    const hidden = await anna.request("PUT", "/projects/space-boys/seen", { until });
    const unknown = await vera.request("PUT", "/projects/gibt-es-nicht/seen", { until });
    expect([hidden.status, unknown.status]).toEqual([404, 404]);
    expect(hidden.body.error.code).toBe("not_found");
    expect(db.$client.prepare("SELECT count(*) AS n FROM project_seen").get()).toEqual({ n: 0 });
  });

  test("jedes API-Token: 403 token_not_allowed, auch mit allen Scopes; das Admin-Token hat keinen Benutzer", async () => {
    const { bot, token, rainer, api } = await setup();
    const until = new Date().toISOString();
    const res = await bot.request("PUT", "/projects/space-boys/seen", { until });
    expect([res.status, res.body.error.code]).toEqual([403, "token_not_allowed"]);
    const personal = token(rainer.id);
    const mine = await personal.request("PUT", "/projects/space-boys/seen", { until });
    expect([mine.status, mine.body.error.code]).toEqual([403, "token_not_allowed"]);
    expect((await api("PUT", "/projects/space-boys/seen", { until })).status).toBe(403);
  });
});

describe("GET /cast/counts", () => {
  const NONE = { waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 };

  test("je Benutzer und Projekt jeder Zustand und der Abgleich: dieselben Zahlen wie die Besetzung des Projekts", async () => {
    const { vera, rainer, asset, png, wav } = await setup();
    const anker = await asset("Anker", png, "anker.png");
    const bug = await asset("Bug", png, "bug.png");
    const knall = await asset("Knall", wav, "knall.wav");

    // Ohne Abgleich: alles Unbeurteilte ist neu, `syncedAt` fehlt.
    const first = await vera.request("GET", "/cast/counts");
    expect(first.status).toBe(200);
    expect(first.body.items).toEqual([
      {
        projectId: expect.any(String),
        projectSlug: "space-boys",
        counts: { ...NONE, new: 3 },
        syncedAt: null,
      },
    ]);

    // Anker und Bug kommen ins Spiel, Bug fällt wieder heraus; Knall wird freigegeben.
    const sync = (...inGame: { slug: string }[]) =>
      rainer.request("PUT", "/projects/space-boys/usage", {
        entries: inGame.map((a) => ({ asset: a.slug, version: 1, path: `${a.slug}.png` })),
      });
    expect((await sync(anker, bug)).status).toBe(200);
    const synced = await sync(anker);
    expect(synced.status).toBe(200);
    const approved = await rainer.request("POST", `/assets/${knall.id}/versions/1/status`, {
      status: "approved",
    });
    expect(approved.status).toBe(200);
    // Vera macht den Durchgang; `asOf` liegt 1 ms vor der Abfrage und muss hinter dem Abgleich liegen.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const before = await vera.request("GET", "/projects/space-boys/cast");
    await vera.request("PUT", "/projects/space-boys/seen", { until: before.body.asOf });
    await asset("Neu", png, "neu.png");

    const forVera = await vera.request("GET", "/cast/counts");
    expect(forVera.body.items).toEqual([
      {
        projectId: expect.any(String),
        projectSlug: "space-boys",
        counts: { waiting: 0, new: 1, in_game: 1, needed: 0, left_game: 1, never: 1 },
        syncedAt: synced.body.syncedAt,
      },
    ]);
    const cast = await vera.request("GET", "/projects/space-boys/cast");
    expect(forVera.body.items[0].counts).toEqual(cast.body.counts);
    expect(forVera.body.items[0].syncedAt).toBe(cast.body.syncedAt);
    expect(typeof forVera.body.items[0].syncedAt).toBe("string");

    // Die Zahlen sind die des Benutzers: Rainer hat keinen Durchgang gemacht, ihm ist alles Unbeurteilte neu (Knall hat er
    // selbst freigegeben).
    const forRainer = await rainer.request("GET", "/cast/counts");
    const castForRainer = await rainer.request("GET", "/projects/space-boys/cast");
    expect(forRainer.body.items[0].counts).toEqual(castForRainer.body.counts);
    expect(forRainer.body.items[0].counts).toEqual({ ...NONE, new: 3, never: 1 });
    expect(forRainer.body.items[0].syncedAt).toBe(forVera.body.items[0].syncedAt);
  });

  test("nur sichtbare Projekte, mit Token wie beim Eingang; ohne Benutzer oder ohne `read` 403", async () => {
    const { vera, rainer, anna, bot, token, agent, asset, png, api } = await setup();
    await asset("Anker", png, "anker.png");
    await asset("Bug", png, "bug.png");

    const cast = await vera.request("GET", "/projects/space-boys/cast");
    // Die Marke ist persönlich: Vera sieht danach 0, Rainer weiter 2.
    await vera.request("PUT", "/projects/space-boys/seen", { until: cast.body.asOf });
    expect((await vera.request("GET", "/cast/counts")).body.items[0].counts.new).toBe(0);
    expect((await rainer.request("GET", "/cast/counts")).body.items[0].counts.new).toBe(2);

    expect((await anna.request("GET", "/cast/counts")).body.items).toEqual([
      expect.objectContaining({ projectSlug: "andere", counts: NONE, syncedAt: null }),
    ]);

    // Ein Agent-Token sieht alle Projekte, ein beschränktes nur seine.
    expect((await bot.request("GET", "/cast/counts")).body.items).toHaveLength(2);
    const limited = token(agent("nur-andere").id, { projects: ["andere"] });
    expect((await limited.request("GET", "/cast/counts")).body.items).toEqual([
      expect.objectContaining({ projectSlug: "andere" }),
    ]);
    const writeOnly = token(agent("schreiber").id, { scopes: ["write"] });
    expect((await writeOnly.request("GET", "/cast/counts")).status).toBe(403);
    // Das Admin-Token hat keinen Benutzer, dem die Zahlen gehören könnten.
    expect((await api("GET", "/cast/counts")).status).toBe(403);
  });
});
