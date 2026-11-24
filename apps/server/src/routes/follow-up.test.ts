// Folge-Sets über die API (ADR 0014, 0020): die Herkunftskette, „Keiner passt“ bis zum Folge-Set in Feedback und
// Eingang, und dass die Routen des alten Ausgangs und der Markierungen weg sind (#295).
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

/**
 * Projekt Space Boys, der Agent `comfy-bot` und die Menschen Anna und Ben; Anna und der Agent mit Token (für Header und
 * Antwort), Anna auch mit Session. Ein Set „Anker-Lauf“ mit `n` Kandidaten des Agenten.
 */
async function setup(n = 3) {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  const bot = t.user("comfy-bot", { kind: "agent" });
  const anna = t.user("anna", { projects: { "space-boys": "editor" } });
  const ben = t.user("ben", { projects: { "space-boys": "editor" } });
  const botToken = t.token(bot.id);
  const annaToken = t.token(anna.id);
  const sha = await t.upload("hallo", "text/plain");
  const files = [{ path: "anker.txt", sha256: sha, role: "main" }];

  /** Anfrage mit eigenen Headern; liefert Status, Body und die Antwort. */
  const call = async (
    client: ReturnType<typeof t.token>,
    method: string,
    path: string,
    body?: unknown,
    key?: string,
  ) => {
    const res = await client.raw(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(key === undefined ? {} : { "Idempotency-Key": key }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as any, res };
  };

  /** Neues Set des Agenten mit `count` Kandidaten und eventueller Herkunft. */
  async function run(name: string, count = n, provenance?: Record<string, unknown>) {
    const created = await botToken.request("POST", "/projects/space-boys/candidate-sets", {
      name,
      provenance,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    let candidates: { id: string; number: number }[] = [];
    if (count > 0) {
      const added = await botToken.request(
        "POST",
        `/candidate-sets/${created.body.id}/candidates`,
        {
          candidates: Array.from({ length: count }, () => ({ files })),
        },
      );
      expect(added.status).toBe(201);
      candidates = added.body.items;
    }
    return { set: created.body, candidates };
  }
  const first = await run("Anker-Lauf");

  /** „Keiner passt“ als Anna, mit Gründen und Notiz. */
  const none = async (setId: string, body: { reasons?: string[]; note?: string } = {}) => {
    const res = await annaToken.request("PUT", `/candidate-sets/${setId}/decision`, {
      kind: "none",
      ...body,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };

  return { ...t, bot, anna, ben, botToken, annaToken, call, run, first, none };
}

describe("Entfernte Routen und Filter (#295)", () => {
  test("Markieren und der Ausgang eines Laufs: Die Routen gibt es nicht mehr, auch nicht für das Admin-Token", async () => {
    const { api, annaToken, call, first } = await setup(3);
    const id = first.set.id;
    const candidate = first.candidates[0]?.id;
    for (const [method, path, body] of [
      ["PATCH", `/candidate-sets/${id}/candidates`, { ids: [candidate], mark: "favorite" }],
      ["PUT", `/candidate-sets/${id}/outcome`, { outcome: "refine" }],
      ["PUT", `/candidate-sets/${id}/outcome`, { outcome: "none" }],
      ["DELETE", `/candidate-sets/${id}/outcome`, undefined],
    ] as const) {
      const viaToken = await call(annaToken, method, path, body, `k-${method}`);
      expect([viaToken.status, viaToken.body?.error?.code], `${method} ${path}`).toEqual([
        404,
        "not_found",
      ]);
      const viaAdmin = await api(method, path, body);
      expect(viaAdmin.status, `${method} ${path} (Admin)`).toBe(404);
    }
    // Nichts hat sich geändert: Das Set ist offen, ohne Entscheidung.
    const detail = (await annaToken.request("GET", `/candidate-sets/${id}`)).body;
    expect(detail.decision).toBeNull();
    expect(detail).not.toHaveProperty("outcome");
    // Die OpenAPI-Beschreibung kennt sie auch nicht mehr.
    const paths = (await api("GET", "/openapi.json")).body.paths;
    expect(Object.keys(paths["/candidate-sets/{id}/candidates"] ?? {})).toEqual(["post"]);
    expect(paths["/candidate-sets/{id}/outcome"]).toBeUndefined();
  });

  test("`?mark=` filtert nicht mehr: alle Kandidaten, ohne Markierungen, und `counts` nur mit total und kept", async () => {
    const { annaToken, first } = await setup(3);
    const res = await annaToken.request("GET", `/candidate-sets/${first.set.id}?mark=favorite`);
    expect(res.status).toBe(200);
    expect(res.body.candidates.map((c: { number: number }) => c.number)).toEqual([1, 2, 3]);
    for (const c of res.body.candidates) {
      for (const key of ["mark", "markedBy", "markedAt"]) expect(c).not.toHaveProperty(key);
    }
    expect(res.body.counts).toEqual({ total: 3, kept: 0 });
  });

  test("Behalten nimmt nur `new-asset`: `new-version` scheitert an der Validierung und legt nichts an", async () => {
    const { api, annaToken, call, first } = await setup(3);
    const anchor = (await api("POST", "/assets", { project: "space-boys", name: "Anker" })).body;
    const ids = [first.candidates[0]?.id];
    const rejected = await call(
      annaToken,
      "POST",
      `/candidate-sets/${first.set.id}/promote`,
      { ids, target: { kind: "new-version", assetId: anchor.id } },
      "k-new-version",
    );
    expect([rejected.status, rejected.body.error.code]).toEqual([400, "validation_failed"]);
    expect((await api("GET", `/assets/${anchor.id}`)).body.currentVersion).toBeNull();
    expect((await annaToken.request("GET", `/candidate-sets/${first.set.id}`)).body.counts).toEqual(
      { total: 3, kept: 0 },
    );

    const kept = await call(
      annaToken,
      "POST",
      `/candidate-sets/${first.set.id}/promote`,
      { ids, target: { kind: "new-asset", name: "Anker 1" } },
      "k-new-asset",
    );
    expect(kept.status).toBe(201);
    expect(kept.body.asset).toMatchObject({ ref: "space-boys/anker-1", currentVersion: 1 });
    expect((await annaToken.request("GET", `/candidate-sets/${first.set.id}`)).body.counts).toEqual(
      { total: 3, kept: 1 },
    );
  });
});

describe("Feedback an den Agenten", () => {
  test("Keiner passt: Gründe und Notiz stehen in /feedback/open; ein Folge-Set mit derivedFrom beendet den Punkt", async () => {
    const { botToken, first, run, none } = await setup(3);
    await none(first.set.id, {
      reasons: ["proportions", "detail"],
      note: "Die Proportionen stimmen nicht",
    });
    await sleep(2);

    const open = (await botToken.request("GET", "/feedback/open")).body;
    expect(open.items).toHaveLength(1);
    expect(open.items[0]).toMatchObject({
      kind: "candidate_set",
      ref: "space-boys/anker-lauf",
      url: "http://localhost:3000/p/space-boys/sets/anker-lauf",
      decision: {
        kind: "none",
        pick: null,
        favorite: null,
        reasons: ["proportions", "detail"],
        note: "Die Proportionen stimmen nicht",
        by: { handle: "anna" },
      },
    });
    // Markierungen und den Ausgang eines Laufs gibt es nicht mehr.
    expect(open.items[0]).not.toHaveProperty("marks");
    expect(open.items[0]).not.toHaveProperty("outcome");

    // Ein Folge-Set ohne Verweis beendet nichts, eines mit Verweis schon.
    await run("Irgendein Lauf", 1);
    expect((await botToken.request("GET", "/feedback/open")).body.items).toHaveLength(1);
    await run("Anker-Lauf 2", 1, {
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 1 }],
    });
    expect((await botToken.request("GET", "/feedback/open")).body.items).toEqual([]);
  });

  test("Kette über zwei Stufen: jede Entscheidung bleibt offen, bis ihr Folge-Set da ist", async () => {
    const { botToken, first, run, none } = await setup(3);
    const open = async () =>
      (await botToken.request("GET", "/feedback/open")).body.items
        .filter((g: { decision: unknown }) => g.decision)
        .map((g: { ref: string }) => g.ref);

    await none(first.set.id, { note: "Lauf 1" });
    await sleep(2);
    expect(await open()).toEqual(["space-boys/anker-lauf"]);

    const second = await run("Lauf 2", 2, {
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 3 }],
    });
    expect(await open()).toEqual([]);
    await none(second.set.id, { note: "Lauf 2" });
    await sleep(2);
    expect(await open()).toEqual(["space-boys/lauf-2"]);

    await run("Lauf 3", 1, { derivedFrom: [{ ref: "space-boys/lauf-2", number: 1 }] });
    expect(await open()).toEqual([]);
  });
});

describe("Herkunftskette beim Anlegen eines Sets", () => {
  test("die Antwort liefert die Kette mit Name und Web-Link; Detail und Liste auch", async () => {
    const { annaToken, run, first } = await setup(3);
    const second = await run("Anker-Lauf 2", 2, {
      tool: "comfyui",
      derivedFrom: [
        { ref: "space-boys/anker-lauf", number: 3 },
        { ref: "space-boys/anker-lauf", number: 1 },
      ],
    });
    const chain = [
      {
        assetId: first.set.id,
        ref: "space-boys/anker-lauf",
        name: "Anker-Lauf",
        number: 3,
        url: "http://localhost:3000/p/space-boys/sets/anker-lauf?c=3",
      },
      {
        assetId: first.set.id,
        ref: "space-boys/anker-lauf",
        name: "Anker-Lauf",
        number: 1,
        url: "http://localhost:3000/p/space-boys/sets/anker-lauf?c=1",
      },
    ];
    expect(second.set.derivedFrom).toEqual(chain);
    // Die Herkunft bleibt, wie sie ankam, dazu die ID des Sets in jedem Verweis.
    expect(second.set.provenance).toEqual({
      tool: "comfyui",
      derivedFrom: chain.map((c) => ({ ref: c.ref, number: c.number, set: c.assetId })),
    });
    const detail = (await annaToken.request("GET", `/candidate-sets/${second.set.id}`)).body;
    expect(detail.derivedFrom).toEqual(chain);
    // Jeder Kandidat des Folge-Sets trägt sie in seiner Herkunft.
    expect(detail.candidates[0].provenance.derivedFrom).toEqual(second.set.provenance.derivedFrom);
    const list = (await annaToken.request("GET", "/projects/space-boys/candidate-sets")).body;
    expect(list.items.map((s: { name: string }) => s.name)).toEqual(["Anker-Lauf 2", "Anker-Lauf"]);
    expect(list.items[0].derivedFrom).toEqual(chain);
    expect(list.items[1].derivedFrom).toEqual([]);
  });

  test("Kette über zwei Stufen; ein umbenanntes Set bleibt in ihr, mit seinem heutigen Namen", async () => {
    const { api, annaToken, run, first } = await setup(3);
    const second = await run("Lauf 2", 2, {
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 2 }],
    });
    const third = await run("Lauf 3", 1, {
      derivedFrom: [{ ref: "space-boys/lauf-2", number: 1 }],
    });
    expect(third.set.derivedFrom).toMatchObject([
      { ref: "space-boys/lauf-2", name: "Lauf 2", number: 1 },
    ]);
    await api("PATCH", `/assets/${first.set.id}`, { name: "Erster Lauf", slug: "erster-lauf" });
    const detail = (await annaToken.request("GET", `/candidate-sets/${second.set.id}`)).body;
    expect(detail.derivedFrom).toMatchObject([
      {
        ref: "space-boys/erster-lauf",
        name: "Erster Lauf",
        number: 2,
        url: "http://localhost:3000/p/space-boys/sets/erster-lauf?c=2",
      },
    ]);
  });

  test("ein Vorgänger, der in ein anderes Projekt verschoben wurde, bleibt auch für ein beschränktes Token verborgen", async () => {
    const { api, anna, token, run, first } = await setup(3);
    const second = await run("Lauf 2", 2, {
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 1 }],
    });
    const home = (await api("GET", "/projects/space-boys")).body;
    await api("POST", "/projects", { name: "Geheim" });
    // Anna ohne Mitgliedschaft in Geheim: Das Projekt ist für sie fremd.
    // Das Token darf nur das Projekt des Folge-Sets sehen.
    const restricted = token(anna.id, { projects: [home.id] });
    const read = async () =>
      (await restricted.request("GET", `/candidate-sets/${second.set.id}`)).body;
    expect((await read()).derivedFrom).toHaveLength(1);

    const moved = await api("POST", `/assets/${first.set.id}/move`, { project: "geheim" });
    expect(moved.status).toBe(200);
    const after = await read();
    expect(after.derivedFrom).toEqual([]);
    const list = (await restricted.request("GET", "/projects/space-boys/candidate-sets")).body;
    expect(list.items.flatMap((s: { derivedFrom: unknown[] }) => s.derivedFrom)).toEqual([]);
    // Weder Ref noch Name noch Link des verschobenen Sets stehen irgendwo in den Antworten.
    expect(JSON.stringify([after, list])).not.toContain("geheim");
  });

  test("ungültige Verweise ergeben 422 und legen nichts an; die Meldung nennt die gültigen Nummern", async () => {
    const { api, annaToken, first } = await setup(3);
    await api("POST", "/projects", { name: "Geheim" });
    // Anna ohne Mitgliedschaft in Geheim: Das Projekt ist für sie fremd.
    await api("POST", "/projects/geheim/candidate-sets", { name: "Tresor" });
    const create = (derivedFrom: unknown) =>
      annaToken.request("POST", "/projects/space-boys/candidate-sets", {
        name: "Folge",
        provenance: { derivedFrom },
      });

    const tooHigh = await create([{ ref: "space-boys/anker-lauf", number: 99 }]);
    expect([tooHigh.status, tooHigh.body.error.code]).toEqual([422, "invalid"]);
    expect(tooHigh.body.error.message).toContain("vorhanden sind 1 bis 3");
    const unknown = await create([{ ref: "space-boys/gibt-es-nicht", number: 1 }]);
    const foreign = await create([{ ref: "geheim/tresor", number: 1 }]);
    expect([unknown.status, foreign.status]).toEqual([422, 422]);
    // Ein Set eines anderen Projekts sieht aus wie ein unbekanntes: gleiche Meldung bis auf die Ref.
    expect(foreign.body.error.message.replace("geheim/tresor", "x")).toBe(
      unknown.body.error.message.replace("space-boys/gibt-es-nicht", "x"),
    );
    for (const bad of [
      "x",
      [{ ref: "space-boys/anker-lauf" }],
      [{ ref: "space-boys/anker-lauf", number: 0 }],
    ]) {
      expect((await create(bad)).status, JSON.stringify(bad)).toBe(422);
    }
    expect(
      (await annaToken.request("GET", "/projects/space-boys/candidate-sets")).body.items.map(
        (s: { id: string }) => s.id,
      ),
    ).toEqual([first.set.id]);
  });
});

describe("Eingang", () => {
  test("Wartet auf Agenten zeigt „Keiner passt“ des Aufrufers bis zum Folge-Set; Wartet auf dich nicht mehr", async () => {
    const { annaToken, first, run, none } = await setup(3);
    const inbox = async (side: string) =>
      (await annaToken.request("GET", `/inbox?side=${side}`)).body.items.map(
        (e: { ref: string; reasons: string[] }) => [e.ref, ...e.reasons],
      );
    expect(await inbox("me")).toEqual([["space-boys/anker-lauf", "candidates"]]);

    await none(first.set.id, { note: "mehr wie #2" });
    expect(await inbox("me")).toEqual([]);
    expect(await inbox("agents")).toEqual([["space-boys/anker-lauf", "outcome"]]);
    expect((await annaToken.request("GET", "/inbox/counts")).body).toEqual({
      me: 0,
      pile: 0,
      agents: 1,
    });

    await sleep(2);
    await run("Anker-Lauf 2", 2, { derivedFrom: [{ ref: "space-boys/anker-lauf", number: 2 }] });
    expect(await inbox("agents")).toEqual([]);
    // Das Folge-Set wartet nun auf Annas Urteil.
    expect(await inbox("me")).toEqual([["space-boys/anker-lauf-2", "candidates"]]);
  });
});
