// Ausgang eines Laufs und Herkunftskette (F-25, ADR 0014) über die API.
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

  /** Markiert Kandidaten (Nummern) als Anna. */
  const mark = async (setId: string, numbers: number[], to: string) => {
    const detail = (await annaToken.request("GET", `/candidate-sets/${setId}`)).body;
    const ids = detail.candidates
      .filter((c: { number: number }) => numbers.includes(c.number))
      .map((c: { id: string }) => c.id);
    const res = await annaToken.request("PATCH", `/candidate-sets/${setId}/candidates`, {
      ids,
      mark: to,
    });
    expect(res.status).toBe(200);
  };
  const marks = async (setId: string) =>
    (await annaToken.request("GET", `/candidate-sets/${setId}`)).body.candidates.map(
      (c: { mark: string }) => c.mark,
    );

  return { ...t, bot, anna, ben, botToken, annaToken, call, run, first, mark, marks };
}

describe("PUT und DELETE /candidate-sets/{id}/outcome", () => {
  test("Keiner passt mit rejectAll: die Antwort ist das Set mit Ausgang; Detail und Liste zeigen ihn auch", async () => {
    const { annaToken, first, marks } = await setup(3);
    const res = await annaToken.request("PUT", `/candidate-sets/${first.set.id}/outcome`, {
      outcome: "none",
      reasons: ["style", "prompt"],
      note: "Alles zu bunt",
      rejectAll: true,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: first.set.id,
      ref: "space-boys/anker-lauf",
      derivedFrom: [],
      counts: { none: 0, favorite: 0, rejected: 3, total: 3, promoted: 0 },
      outcome: {
        kind: "none",
        reasons: ["style", "prompt"],
        note: "Alles zu bunt",
        basis: [],
        by: { handle: "anna", kind: "human" },
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      },
    });
    expect(await marks(first.set.id)).toEqual(["rejected", "rejected", "rejected"]);

    const detail = (await annaToken.request("GET", `/candidate-sets/${first.set.id}`)).body;
    expect(detail.outcome).toEqual(res.body.outcome);
    const list = (await annaToken.request("GET", "/projects/space-boys/candidate-sets")).body;
    expect(list.items[0].outcome).toEqual(res.body.outcome);
  });

  test("Neuer Lauf trägt die Favoriten als Basis; Gründe und Notiz sind optional, rejectAll ist aus", async () => {
    const { annaToken, first, mark, marks } = await setup(4);
    await mark(first.set.id, [2, 4], "favorite");
    const res = await annaToken.request("PUT", `/candidate-sets/${first.set.id}/outcome`, {
      outcome: "refine",
    });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toMatchObject({
      kind: "refine",
      reasons: [],
      note: "",
      basis: [2, 4],
    });
    // Die Basis bleibt, auch wenn die Favoriten danach anders markiert werden.
    await mark(first.set.id, [4], "rejected");
    expect(
      (await annaToken.request("GET", `/candidate-sets/${first.set.id}`)).body.outcome.basis,
    ).toEqual([2, 4]);
    expect(await marks(first.set.id)).toEqual(["none", "favorite", "none", "rejected"]);
  });

  test("ändern ersetzt den Ausgang; zurücknehmen entfernt ihn, die Markierungen bleiben; ein zweites Mal ist harmlos", async () => {
    const { annaToken, ben, first, marks } = await setup(2);
    const url = `/candidate-sets/${first.set.id}/outcome`;
    await annaToken.request("PUT", url, { outcome: "none", note: "erst", rejectAll: true });
    const changed = await ben.request("PUT", url, { outcome: "refine", note: "dann" });
    expect(changed.body.outcome).toMatchObject({
      kind: "refine",
      note: "dann",
      by: { handle: "ben" },
    });

    const cleared = await annaToken.request("DELETE", url);
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({ id: first.set.id, outcome: null });
    expect(await marks(first.set.id)).toEqual(["rejected", "rejected"]);
    const again = await annaToken.request("DELETE", url);
    expect([again.status, again.body.outcome]).toEqual([200, null]);
  });

  test("Sets ohne Ausgang tragen `outcome: null` und `derivedFrom: []`", async () => {
    const { annaToken, first } = await setup(1);
    const detail = (await annaToken.request("GET", `/candidate-sets/${first.set.id}`)).body;
    expect([detail.outcome, detail.derivedFrom]).toEqual([null, []]);
  });

  test("ungültige Bodys: 400 und nichts ändert sich", async () => {
    const { annaToken, first, marks } = await setup(2);
    const url = `/candidate-sets/${first.set.id}/outcome`;
    for (const body of [
      {},
      { outcome: "vielleicht" },
      { outcome: "none", reasons: ["bunt"] },
      { outcome: "none", reasons: "style" },
      { outcome: "none", note: "x".repeat(2001) },
      { outcome: "none", note: 5 },
      { outcome: "none", rejectAll: "ja" },
      { outcome: "none", surprise: true },
    ]) {
      const res = await annaToken.request("PUT", url, body);
      expect([res.status, res.body.error.code], JSON.stringify(body).slice(0, 60)).toEqual([
        400,
        "validation_failed",
      ]);
    }
    // Die Grenze gilt: genau 2000 Zeichen gehen.
    expect(
      (await annaToken.request("PUT", url, { outcome: "none", note: "x".repeat(2000) })).status,
    ).toBe(200);
    await annaToken.request("DELETE", url);
    expect(await marks(first.set.id)).toEqual(["none", "none"]);
  });

  test("unbekanntes Set und Asset: 404; archiviertes Set: 409 `set_archived` wie beim Übernehmen", async () => {
    const { api, annaToken, first } = await setup(1);
    const asset = (await api("POST", "/assets", { project: "space-boys", name: "Anker" })).body;
    for (const method of ["PUT", "DELETE"]) {
      for (const id of ["gibt-es-nicht", asset.id]) {
        const res = await annaToken.request(
          method,
          `/candidate-sets/${id}/outcome`,
          method === "PUT" ? { outcome: "none" } : undefined,
        );
        expect([res.status, res.body.error.code], `${method} ${id}`).toEqual([404, "not_found"]);
      }
    }

    const url = `/candidate-sets/${first.set.id}/outcome`;
    await annaToken.request("PUT", url, { outcome: "none" });
    await api("POST", `/assets/${first.set.id}/archive`);
    for (const [method, body] of [
      ["PUT", { outcome: "refine", rejectAll: true }],
      ["DELETE", undefined],
    ] as const) {
      const res = await annaToken.request(method, url, body);
      expect([res.status, res.body.error.code], method).toEqual([409, "set_archived"]);
    }
    await api("POST", `/assets/${first.set.id}/unarchive`);
    const detail = (await annaToken.request("GET", `/candidate-sets/${first.set.id}`)).body;
    expect([detail.outcome.kind, detail.counts.rejected]).toEqual(["none", 0]);
  });
});

describe("Idempotency-Key", () => {
  test("eine Wiederholung antwortet wie beim ersten Mal und verwirft nicht noch einmal", async () => {
    const { annaToken, call, first, marks, mark } = await setup(3);
    const url = `/candidate-sets/${first.set.id}/outcome`;
    const body = { outcome: "none", reasons: ["style"], note: "zu bunt", rejectAll: true };
    const one = await call(annaToken, "PUT", url, body, "k-1");
    expect(one.status).toBe(200);
    expect(one.res.headers.get("idempotent-replayed")).toBeNull();

    // Die Antwort ging verloren; zwischendurch gibt Anna einen Kandidaten wieder frei.
    await mark(first.set.id, [2], "none");
    const two = await call(annaToken, "PUT", url, body, "k-1");
    expect(two.status).toBe(200);
    expect(two.res.headers.get("idempotent-replayed")).toBe("true");
    expect(two.body).toEqual(one.body);
    expect(await marks(first.set.id)).toEqual(["rejected", "none", "rejected"]);
    expect(
      (await annaToken.request("GET", `/candidate-sets/${first.set.id}`)).body.outcome.at,
    ).toBe(one.body.outcome.at);

    // Derselbe Schlüssel mit anderem Body ist ein Fehler, kein neuer Lauf.
    const other = await call(annaToken, "PUT", url, { ...body, note: "anders" }, "k-1");
    expect([other.status, other.body.error.code]).toEqual([422, "idempotency_key_reused"]);
  });

  test("DELETE: eigene Wiederholung je Schlüssel; derselbe Schlüssel auf PUT und DELETE sind zwei Vorgänge", async () => {
    const { annaToken, call, first } = await setup(2);
    const url = `/candidate-sets/${first.set.id}/outcome`;
    await call(annaToken, "PUT", url, { outcome: "none" }, "k-1");
    const del = await call(annaToken, "DELETE", url, undefined, "k-1");
    expect([del.status, del.body.outcome, del.res.headers.get("idempotent-replayed")]).toEqual([
      200,
      null,
      null,
    ]);

    // Anna entscheidet neu; die Wiederholung des DELETE nimmt es nicht noch einmal zurück.
    await annaToken.request("PUT", url, { outcome: "refine" });
    const replay = await call(annaToken, "DELETE", url, undefined, "k-1");
    expect([replay.status, replay.res.headers.get("idempotent-replayed")]).toEqual([200, "true"]);
    expect(
      (await annaToken.request("GET", `/candidate-sets/${first.set.id}`)).body.outcome.kind,
    ).toBe("refine");
  });

  test("ein Fehler gibt den Schlüssel wieder frei: nach dem Wiederherstellen geht derselbe Aufruf", async () => {
    const { api, annaToken, call, first } = await setup(1);
    const url = `/candidate-sets/${first.set.id}/outcome`;
    await api("POST", `/assets/${first.set.id}/archive`);
    const failed = await call(annaToken, "PUT", url, { outcome: "none" }, "k-1");
    expect([failed.status, failed.body.error.code]).toEqual([409, "set_archived"]);
    await api("POST", `/assets/${first.set.id}/unarchive`);
    const ok = await call(annaToken, "PUT", url, { outcome: "none" }, "k-1");
    expect([ok.status, ok.res.headers.get("idempotent-replayed")]).toEqual([200, null]);
  });
});

describe("Feedback an den Agenten", () => {
  test("Keiner passt: Gründe und Notiz stehen in /feedback/open; ein Folge-Set mit derivedFrom beendet den Punkt", async () => {
    const { annaToken, botToken, first, run } = await setup(3);
    await annaToken.request("PUT", `/candidate-sets/${first.set.id}/outcome`, {
      outcome: "none",
      reasons: ["proportions", "detail"],
      note: "Die Proportionen stimmen nicht",
      rejectAll: true,
    });
    await sleep(2);

    const open = (await botToken.request("GET", "/feedback/open")).body;
    expect(open.items).toHaveLength(1);
    expect(open.items[0]).toMatchObject({
      kind: "candidate_set",
      ref: "space-boys/anker-lauf",
      url: "http://localhost:3000/p/space-boys/sets/anker-lauf",
      outcome: {
        kind: "none",
        reasons: ["proportions", "detail"],
        note: "Die Proportionen stimmen nicht",
        basis: [],
        by: { handle: "anna" },
      },
    });
    // rejectAll: Die Markierungen kommen wie bisher als Sichtung dazu.
    expect(open.items[0].marks.map((m: { mark: string }) => m.mark)).toEqual([
      "rejected",
      "rejected",
      "rejected",
    ]);

    // Ein Folge-Set ohne Verweis beendet nichts, eines mit Verweis schon.
    await run("Irgendein Lauf", 1);
    expect((await botToken.request("GET", "/feedback/open")).body.items).toHaveLength(1);
    await run("Anker-Lauf 2", 1, {
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 1 }],
    });
    // Der Ausgang ist weg; die Sichtung (rejectAll) bleibt in der Gruppe, wie sie war.
    const after = (await botToken.request("GET", "/feedback/open")).body;
    const group = after.items.find((g: { ref: string }) => g.ref === "space-boys/anker-lauf");
    expect([group?.outcome, group?.marks.length]).toEqual([null, 3]);
  });

  test("Neuer Lauf: die Basis steht im Feedback; zurücknehmen beendet den Punkt, auch für `since`", async () => {
    const { annaToken, botToken, first, mark } = await setup(3);
    await mark(first.set.id, [1, 3], "favorite");
    await annaToken.request("PUT", `/candidate-sets/${first.set.id}/outcome`, {
      outcome: "refine",
      reasons: ["detail"],
      note: "mehr wie #3",
    });
    await sleep(2);
    const open = (await botToken.request("GET", "/feedback/open")).body;
    expect(open.items[0].outcome).toMatchObject({
      kind: "refine",
      basis: [1, 3],
      note: "mehr wie #3",
    });
    // Wer ihn kennt, bekommt ihn mit `since` nicht noch einmal.
    expect(
      (await botToken.request("GET", `/feedback/open?since=${encodeURIComponent(open.nextSince)}`))
        .body.items,
    ).toEqual([]);

    await annaToken.request("DELETE", `/candidate-sets/${first.set.id}/outcome`);
    const after = (await botToken.request("GET", "/feedback/open")).body.items;
    expect(after.filter((g: { outcome: unknown }) => g.outcome)).toEqual([]);
  });

  test("Kette über zwei Stufen: jeder Ausgang bleibt offen, bis sein Folge-Set da ist", async () => {
    const { annaToken, botToken, first, run } = await setup(3);
    const open = async () =>
      (await botToken.request("GET", "/feedback/open")).body.items
        .filter((g: { outcome: unknown }) => g.outcome)
        .map((g: { ref: string }) => g.ref);

    await annaToken.request("PUT", `/candidate-sets/${first.set.id}/outcome`, {
      outcome: "refine",
      note: "Lauf 1",
    });
    await sleep(2);
    expect(await open()).toEqual(["space-boys/anker-lauf"]);

    const second = await run("Lauf 2", 2, {
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 3 }],
    });
    expect(await open()).toEqual([]);
    await annaToken.request("PUT", `/candidate-sets/${second.set.id}/outcome`, {
      outcome: "none",
      note: "Lauf 2",
    });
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
  test("Wartet auf Agenten zeigt den Ausgang des Aufrufers bis zum Folge-Set; Wartet auf dich nicht mehr", async () => {
    const { annaToken, first, run } = await setup(3);
    const inbox = async (side: string) =>
      (await annaToken.request("GET", `/inbox?side=${side}`)).body.items.map(
        (e: { ref: string; reasons: string[] }) => [e.ref, ...e.reasons],
      );
    expect(await inbox("me")).toEqual([["space-boys/anker-lauf", "candidates"]]);

    await annaToken.request("PUT", `/candidate-sets/${first.set.id}/outcome`, {
      outcome: "refine",
      note: "mehr wie #2",
    });
    expect(await inbox("me")).toEqual([]);
    expect(await inbox("agents")).toEqual([["space-boys/anker-lauf", "outcome"]]);
    expect((await annaToken.request("GET", "/inbox/counts")).body).toEqual({ me: 0, agents: 1 });

    await sleep(2);
    await run("Anker-Lauf 2", 2, { derivedFrom: [{ ref: "space-boys/anker-lauf", number: 2 }] });
    expect(await inbox("agents")).toEqual([]);
    // Das Folge-Set wartet nun auf Annas Urteil.
    expect(await inbox("me")).toEqual([["space-boys/anker-lauf-2", "candidates"]]);
  });
});
