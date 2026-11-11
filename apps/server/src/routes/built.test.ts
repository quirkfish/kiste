// Rohmaterial-Sets (ADR 0021, #307) über die API: `raw` beim Anlegen, gebaute Versionen melden (`PUT …/built`),
// Favorit und Entscheidungen, ohne dass Kiste einen Kandidaten ins Ziel kopiert.
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, testApp } from "../testing.ts";

const apps: ReturnType<typeof testApp>[] = [];
afterEach(() => {
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

// biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
type Body = any;

/**
 * Projekt Space Boys mit dem Asset „Durst“ (eine Version, der geschnittene Ton), der Agent `comfy-bot` mit Token, Anna
 * (Bearbeiterin, Session und Token) und ein Rohmaterial-Set des Agenten „Durst, Aufnahmen“ mit `n` Kandidaten, mit Ziel
 * `space-boys/durst` oder ohne.
 */
async function setup(options: { n?: number; target?: boolean } = {}) {
  const t = testApp();
  apps.push(t);
  await t.api("POST", "/projects", { name: "Space Boys" });
  const bot = t.user("comfy-bot", { kind: "agent" });
  const anna = t.user("anna", { projects: { "space-boys": "editor" } });
  const botToken = t.token(bot.id);
  const annaToken = t.token(anna.id);
  const sha = await t.upload("geschnitten", "audio/wav");
  const durst = (
    await t.api("POST", "/assets", {
      project: "space-boys",
      name: "Durst",
      version: { files: [{ path: "durst.wav", sha256: sha, role: "main" }] },
    })
  ).body;

  /** Ein Set des Agenten mit `count` Kandidaten (Seed = Nummer) und den Angaben in `body`. */
  async function run(body: Record<string, unknown>, count = options.n ?? 3) {
    const created = await botToken.request("POST", "/projects/space-boys/candidate-sets", body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    if (count > 0) {
      const raw = await t.upload(`roh-${body.name}`, "audio/wav");
      const added = await botToken.request(
        "POST",
        `/candidate-sets/${created.body.id}/candidates`,
        {
          candidates: Array.from({ length: count }, (_, i) => ({
            files: [{ path: `aufnahme_${i + 1}.wav`, sha256: raw, role: "main" }],
            provenance: { seed: i + 1 },
          })),
        },
      );
      expect(added.status, JSON.stringify(added.body)).toBe(201);
    }
    return created.body;
  }
  const set = await run({
    name: "Durst, Aufnahmen",
    raw: true,
    ...(options.target === false ? {} : { target: "space-boys/durst" }),
  });

  /** Der Agent lädt eine gebaute Version ins Asset `assetId` hoch (sie wird aktuell); liefert ihre Nummer. */
  const upload = async (assetId: string, number: number) => {
    const built = await t.upload(`gebaut-${number}-${Math.random()}`, "audio/wav");
    const res = await botToken.request("POST", `/assets/${assetId}/versions`, {
      files: [{ path: "durst.wav", sha256: built, role: "main" }],
      provenance: { sources: [`${set.ref}#${number}`] },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.number as number;
  };
  const built = (setId: string, body: Record<string, unknown>) =>
    botToken.request("PUT", `/candidate-sets/${setId}/built`, body);
  const favorite = (setId: string, number: number) =>
    botToken.request("PUT", `/candidate-sets/${setId}/favorite`, { number });
  const decide = (setId: string, body: unknown) =>
    anna.request("PUT", `/candidate-sets/${setId}/decision`, body);
  const detail = async (setId: string) =>
    (await t.api("GET", `/candidate-sets/${setId}`)).body as Body;
  const targetVersions = async (setId: string) =>
    (await detail(setId)).candidates.map(
      (c: { targetVersion: { version: number } | null }) => c.targetVersion?.version ?? null,
    );
  const versions = async (assetId: string) =>
    (
      (await t.api("GET", `/assets/${assetId}/versions`)).body.items as {
        number: number;
        status: string;
      }[]
    ).map((v) => [v.number, v.status]);
  const current = async (assetId: string) =>
    (await t.api("GET", `/assets/${assetId}`)).body.currentVersion as number;
  const openThreads = async (assetId: string) =>
    (
      (await t.api("GET", `/assets/${assetId}/comments?state=open`)).body.items as {
        parentId: string | null;
        version: number;
        body: string;
      }[]
    )
      .filter((c) => c.parentId === null)
      .map((c) => [c.version, c.body]);
  /** Eine Anfrage mit `Idempotency-Key`; liefert Status, Body und Antwort. */
  const withKey = async (method: string, path: string, body: unknown, key: string) => {
    const res = await botToken.raw(path, {
      method,
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Body, res };
  };

  return {
    t,
    bot,
    anna,
    botToken,
    annaToken,
    durst,
    set,
    run,
    upload,
    built,
    favorite,
    decide,
    detail,
    targetVersions,
    versions,
    current,
    openThreads,
    withKey,
  };
}

describe("POST /projects/{project}/candidate-sets mit raw", () => {
  test("raw: true steht am Set; ohne Angabe false; ein Folge-Set erbt es; uneinige Vorgänger: 422", async () => {
    const s = await setup({ n: 1 });
    expect(s.set.raw).toBe(true);
    expect((await s.detail(s.set.id)).raw).toBe(true);
    const plain = await s.run({ name: "Durst, normal" }, 1);
    expect(plain.raw).toBe(false);

    const next = await s.run(
      { name: "Durst, Aufnahmen 2", provenance: { derivedFrom: [{ ref: s.set.ref, number: 1 }] } },
      0,
    );
    expect(next.raw).toBe(true);
    const notRaw = await s.run(
      {
        name: "Durst, Aufnahmen 3",
        raw: false,
        provenance: { derivedFrom: [{ ref: s.set.ref, number: 1 }] },
      },
      0,
    );
    expect(notRaw.raw).toBe(false);

    const both = {
      derivedFrom: [
        { ref: s.set.ref, number: 1 },
        { ref: plain.ref, number: 1 },
      ],
    };
    const mixed = await s.botToken.request("POST", "/projects/space-boys/candidate-sets", {
      name: "Beides",
      provenance: both,
    });
    expect(mixed.status, JSON.stringify(mixed.body)).toBe(422);
    expect(mixed.body.error).toMatchObject({ code: "invalid", details: { field: "raw" } });
    expect(mixed.body.error.message).toContain("raw");
    const explicit = await s.run({ name: "Beides", raw: true, provenance: both }, 0);
    expect(explicit.raw).toBe(true);
  });
});

describe("PUT /candidate-sets/{id}/built", () => {
  test("gebaut melden, dann Favorit: die gebaute Version wird aktuell, ohne Kopie", async () => {
    const s = await setup();
    const v2 = await s.upload(s.durst.id, 1);
    const res = await s.built(s.set.id, { number: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      number: 1,
      version: v2,
      isPick: false,
      set: {
        id: s.set.id,
        raw: true,
        favorite: null,
        pick: null,
        decision: null,
        target: { ref: "space-boys/durst", version: null, currentVersion: v2 },
      },
    });
    const candidate = (await s.detail(s.set.id)).candidates[0];
    expect(candidate.targetVersion).toEqual({
      version: v2,
      url: `${TEST_PUBLIC_URL}/p/space-boys/a/durst?v=${v2}`,
    });

    // Eine spätere Version des Agenten verdrängt die gebaute; der Favorit macht sie wieder aktuell.
    const v3 = await s.upload(s.durst.id, 2);
    const fav = await s.favorite(s.set.id, 1);
    expect(fav.status, JSON.stringify(fav.body)).toBe(200);
    expect(fav.body).toMatchObject({
      favorite: 1,
      pick: 1,
      target: { version: v2, currentVersion: v2 },
    });
    expect(await s.versions(s.durst.id)).toEqual([
      [1, "draft"],
      [v2, "draft"],
      [v3, "draft"],
    ]);
  });

  test("Favorit auf einen nicht gebauten Kandidaten: 422 not_built, nichts ändert sich", async () => {
    const s = await setup();
    const res = await s.favorite(s.set.id, 2);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.error.code).toBe("not_built");
    expect(await s.detail(s.set.id)).toMatchObject({ favorite: null, pick: null });
    expect(await s.versions(s.durst.id)).toEqual([[1, "draft"]]);
  });

  test("Mensch und Admin-Token: 403 agent_only; ohne Scope write: 403 insufficient_scope", async () => {
    const s = await setup();
    const path = `/candidate-sets/${s.set.id}/built`;
    for (const res of [
      await s.annaToken.request("PUT", path, { number: 1 }),
      await s.anna.request("PUT", path, { number: 1 }),
      await s.t.api("PUT", path, { number: 1 }),
    ]) {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(res.body.error.code).toBe("agent_only");
    }
    const reader = s.t.token(s.bot.id, { scopes: ["read"] });
    const res = await reader.request("PUT", path, { number: 1 });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("insufficient_scope");
    expect(await s.targetVersions(s.set.id)).toEqual([null, null, null]);
  });

  test("Fehler: set_not_raw, target_mismatch, version_taken, unbekannter Kandidat oder Version, set_archived", async () => {
    const s = await setup();
    // Ein normales Set mit demselben Ziel: Sein Favorit #1 wird Version 2 von Durst.
    const plain = await s.run({ name: "Durst, normal", target: "space-boys/durst" }, 1);
    expect((await s.favorite(plain.id, 1)).status).toBe(200);
    const notRaw = await s.built(plain.id, { number: 1 });
    expect(notRaw.status, JSON.stringify(notRaw.body)).toBe(409);
    expect(notRaw.body.error.code).toBe("set_not_raw");

    const taken = await s.built(s.set.id, { number: 1, version: 2 });
    expect(taken.status, JSON.stringify(taken.body)).toBe(409);
    expect(taken.body.error.code).toBe("version_taken");

    await s.t.api("POST", "/assets", { project: "space-boys", name: "Kompass" });
    const mismatch = await s.built(s.set.id, { number: 1, asset: "space-boys/kompass" });
    expect(mismatch.status, JSON.stringify(mismatch.body)).toBe(422);
    expect(mismatch.body.error.code).toBe("target_mismatch");
    // Das Ziel selbst, als Ref oder ID, ist erlaubt.
    expect((await s.built(s.set.id, { number: 1, asset: s.durst.id, version: 1 })).status).toBe(
      200,
    );

    for (const body of [{ number: 7 }, { number: 1, version: 9 }]) {
      const res = await s.built(s.set.id, body);
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(res.body.error.code).toBe("invalid");
    }
    const wrong = await s.built(s.set.id, { number: 1, extra: true });
    expect(wrong.status).toBe(400);

    expect((await s.t.api("POST", `/assets/${s.set.id}/archive`)).status).toBe(200);
    const archived = await s.built(s.set.id, { number: 2, version: 1 });
    expect(archived.status, JSON.stringify(archived.body)).toBe(409);
    expect(archived.body.error.code).toBe("set_archived");
    expect(await s.targetVersions(s.set.id)).toEqual([1, null, null]);
  });

  test("eine Version wandert zum zuletzt gemeldeten Kandidaten desselben Sets", async () => {
    const s = await setup();
    const v2 = await s.upload(s.durst.id, 1);
    expect((await s.built(s.set.id, { number: 1 })).status).toBe(200);
    const res = await s.built(s.set.id, { number: 2, version: v2 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await s.targetVersions(s.set.id)).toEqual([null, v2, null]);
  });

  test("ohne Ziel: asset ist nötig und wird das Ziel; ein unsichtbares ist wie ein unbekanntes", async () => {
    const s = await setup({ target: false });
    expect(s.set.target).toBeNull();
    const missing = await s.built(s.set.id, { number: 1 });
    expect(missing.status, JSON.stringify(missing.body)).toBe(422);
    expect(missing.body.error.code).toBe("invalid");

    await s.t.api("POST", "/projects", { name: "Geheim" });
    const hidden = (await s.t.api("POST", "/assets", { project: "geheim", name: "Tresor" })).body;
    const limited = s.t.token(s.bot.id, { projects: ["space-boys"] });
    const answers = [];
    for (const asset of [hidden.id, "geheim/tresor", "space-boys/gibt-es-nicht"]) {
      const res = await limited.request("PUT", `/candidate-sets/${s.set.id}/built`, {
        number: 1,
        asset,
      });
      answers.push([res.status, res.body.error.code, res.body.error.message]);
    }
    expect(answers).toEqual([
      [422, "invalid", "asset: Ziel-Asset nicht gefunden"],
      [422, "invalid", "asset: Ziel-Asset nicht gefunden"],
      [422, "invalid", "asset: Ziel-Asset nicht gefunden"],
    ]);
    // Wer das Projekt sieht, erfährt den wahren Grund.
    const all = await s.built(s.set.id, { number: 1, asset: "geheim/tresor" });
    expect(all.status).toBe(422);
    expect(all.body.error.message).toContain("im Projekt des Sets");

    const res = await s.built(s.set.id, { number: 1, asset: "space-boys/durst" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      version: 1,
      set: { target: { id: s.durst.id, ref: "space-boys/durst", currentVersion: 1 } },
    });
    // Jetzt hat das Set ein Ziel: Ein unsichtbares Asset ist wie ein unbekanntes ein anderes.
    for (const asset of [hidden.id, "space-boys/gibt-es-nicht"]) {
      const other = await limited.request("PUT", `/candidate-sets/${s.set.id}/built`, {
        number: 2,
        asset,
      });
      expect(other.status, JSON.stringify(other.body)).toBe(422);
      expect(other.body.error.code).toBe("target_mismatch");
    }
  });

  test("nach einer Entscheidung: Favorit, Wahl, Entscheidung, aktuelle Version und Thread bleiben; isPick", async () => {
    const s = await setup();
    const v2 = await s.upload(s.durst.id, 1);
    await s.built(s.set.id, { number: 1 });
    await s.favorite(s.set.id, 1);
    expect(
      (await s.decide(s.set.id, { kind: "picked", number: 2, makeCurrent: true })).status,
    ).toBe(200);
    const thread = [[2, "Gewählt: #2 statt deines Favoriten #1. Bau daraus eine neue Version."]];
    expect(await s.openThreads(s.set.id)).toEqual(thread);

    // Der Agent baut #2 und meldet es; ein später gemeldetes #3 ist nicht die Wahl.
    const v3 = await s.upload(s.durst.id, 2);
    const res = await s.built(s.set.id, { number: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      number: 2,
      version: v3,
      isPick: true,
      set: {
        favorite: 1,
        pick: 2,
        decision: { kind: "picked", pick: { number: 2 } },
        target: { version: v3, currentVersion: v3 },
      },
    });
    const v4 = await s.upload(s.durst.id, 3);
    const other = await s.built(s.set.id, { number: 3 });
    expect(other.body).toMatchObject({ number: 3, version: v4, isPick: false });
    expect(await s.current(s.durst.id)).toBe(v4);
    expect(await s.targetVersions(s.set.id)).toEqual([v2, v3, v4]);
    expect(await s.openThreads(s.set.id)).toEqual(thread);
  });

  test("mit Idempotency-Key: die Wiederholung liefert die erste Antwort und schreibt keine zweite Audit-Zeile", async () => {
    const s = await setup();
    const v2 = await s.upload(s.durst.id, 1);
    const path = `/candidate-sets/${s.set.id}/built`;
    const first = await s.withKey("PUT", path, { number: 1 }, "built-1");
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    // Inzwischen gehört die Version einem anderen Kandidaten; die Wiederholung antwortet trotzdem wie beim ersten Mal.
    expect((await s.built(s.set.id, { number: 2, version: v2 })).status).toBe(200);
    const again = await s.withKey("PUT", path, { number: 1 }, "built-1");
    expect(again.status).toBe(200);
    expect(again.res.headers.get("Idempotent-Replayed")).toBe("true");
    expect(again.body).toEqual(first.body);
    expect(await s.targetVersions(s.set.id)).toEqual([null, v2, null]);
    const audit = (await s.t.api("GET", "/audit?action=set.built")).body.items;
    expect(
      audit.map((e: { details: { number: number; versionNumber: number } }) => [
        e.details.number,
        e.details.versionNumber,
      ]),
    ).toEqual([
      [2, v2],
      [1, v2],
    ]);
  });
});

describe("PUT /candidate-sets/{id}/decision in Rohmaterial-Sets", () => {
  test("Nehmen eines nicht gebauten #3: keine Version, die aktuelle bleibt, der Thread bittet ums Bauen", async () => {
    const s = await setup();
    const v2 = await s.upload(s.durst.id, 1);
    await s.built(s.set.id, { number: 1 });
    await s.favorite(s.set.id, 1);
    const res = await s.decide(s.set.id, { kind: "picked", number: 3, makeCurrent: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      favorite: 1,
      pick: 3,
      target: { version: null, currentVersion: v2 },
      decision: {
        kind: "picked",
        pick: { number: 3, ref: "space-boys/durst", version: null, url: null },
        favorite: 1,
      },
    });
    expect(await s.versions(s.durst.id)).toEqual([
      [1, "draft"],
      [v2, "draft"],
    ]);
    expect(await s.current(s.durst.id)).toBe(v2);
    expect(await s.openThreads(s.set.id)).toEqual([
      [3, "Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version."],
    ]);
    const group = (await s.botToken.request("GET", "/feedback/open")).body.items.find(
      (g: { assetId: string }) => g.assetId === s.set.id,
    );
    expect(group?.raw).toBe(true);
    expect(group?.decision).toMatchObject({
      kind: "picked",
      pick: { number: 3, ref: "space-boys/durst", version: null, url: null },
    });

    // Ein gebauter Kandidat wirkt wie immer: Nehmen #1 macht seine gebaute Version wieder aktuell, ohne Kopie.
    await s.upload(s.durst.id, 2);
    const back = await s.decide(s.set.id, { kind: "picked", number: 1, makeCurrent: true });
    expect(back.body).toMatchObject({ pick: 1, target: { version: v2, currentVersion: v2 } });
    expect(await s.current(s.durst.id)).toBe(v2);
    expect((await s.versions(s.durst.id)).length).toBe(3);
    expect(await s.openThreads(s.set.id)).toEqual([]);
  });

  test("ohne Favorit und Ziel: Nehmen legt kein Ziel an; Passt geht ohne not_in_target", async () => {
    const s = await setup({ target: false });
    const assets = async () =>
      (await s.t.api("GET", "/assets?project=space-boys")).body.items.map(
        (a: { slug: string }) => a.slug,
      );
    const take = await s.decide(s.set.id, { kind: "picked", number: 2, makeCurrent: true });
    expect(take.status, JSON.stringify(take.body)).toBe(200);
    expect(take.body).toMatchObject({
      pick: 2,
      target: null,
      decision: { pick: { number: 2, ref: null, version: null, url: null }, favorite: null },
    });
    expect(await assets()).toEqual(["durst"]);
    expect(await s.openThreads(s.set.id)).toEqual([
      [2, "Gewählt: #2. Bau daraus eine neue Version."],
    ]);

    const pass = await s.decide(s.set.id, { kind: "picked", number: 3 });
    expect(pass.status, JSON.stringify(pass.body)).toBe(200);
    expect(pass.body).toMatchObject({ pick: 3, decision: { pick: { number: 3, version: null } } });
    expect(await s.openThreads(s.set.id)).toEqual([
      [3, "Gewählt: #3. Bau daraus eine neue Version."],
    ]);
    expect(await assets()).toEqual(["durst"]);
  });

  test("Keiner passt mit nicht gebauter Wahl verwirft die Version des Favoriten", async () => {
    const s = await setup();
    const v2 = await s.upload(s.durst.id, 1);
    await s.built(s.set.id, { number: 1 });
    await s.favorite(s.set.id, 1);
    await s.decide(s.set.id, { kind: "picked", number: 2, makeCurrent: true });
    const res = await s.decide(s.set.id, { kind: "none", reasons: ["technical"], note: "Rauscht" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.decision).toMatchObject({
      kind: "none",
      pick: { number: 2, version: null, url: null },
    });
    expect(await s.versions(s.durst.id)).toEqual([
      [1, "draft"],
      [v2, "rejected"],
    ]);
    expect(await s.openThreads(s.set.id)).toEqual([]);
  });
});
