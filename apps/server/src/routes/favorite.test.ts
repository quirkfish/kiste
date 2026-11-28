// Favorit des Agenten, Ziel und Entscheidung eines Menschen (ADR 0020, #296) über die API.
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

const apps: ReturnType<typeof testApp>[] = [];
afterEach(() => {
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

/**
 * Projekt Space Boys mit dem Asset „Anker“ (eine Version), der Agent `comfy-bot` mit Token, Anna (Bearbeiterin, Session und
 * Token) und ein Set des Agenten mit `n` Kandidaten, mit Ziel `space-boys/anker` oder ohne.
 */
async function setup(options: { n?: number; target?: boolean; name?: string } = {}) {
  const t = testApp();
  apps.push(t);
  await t.api("POST", "/projects", { name: "Space Boys" });
  const bot = t.user("comfy-bot", { kind: "agent" });
  const anna = t.user("anna", { projects: { "space-boys": "editor" } });
  const botToken = t.token(bot.id);
  const annaToken = t.token(anna.id);
  const shas = [await t.upload("eins", "image/png"), await t.upload("zwei", "image/png")];
  const sha = shas[0] as string;
  const anchor = (
    await t.api("POST", "/assets", {
      project: "space-boys",
      name: "Anker",
      version: { files: [{ path: "anker.png", sha256: sha, role: "main" }] },
    })
  ).body;

  /** Ein Set des Agenten mit `count` Kandidaten (Seed = Nummer) und den Angaben in `body`. */
  async function run(body: Record<string, unknown>, count = options.n ?? 3) {
    const created = await botToken.request("POST", "/projects/space-boys/candidate-sets", body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    if (count > 0) {
      const added = await botToken.request(
        "POST",
        `/candidate-sets/${created.body.id}/candidates`,
        {
          candidates: Array.from({ length: count }, (_, i) => ({
            files: [{ path: `anker_${i + 1}.png`, sha256: shas[i % 2], role: "main" }],
            provenance: { seed: i + 1 },
          })),
        },
      );
      expect(added.status, JSON.stringify(added.body)).toBe(201);
    }
    return created.body;
  }
  const set = await run({
    name: options.name ?? "Anker, Lauf 1",
    ...(options.target === false ? {} : { target: "space-boys/anker" }),
  });

  /** Eine Anfrage mit `Idempotency-Key`; liefert Status, Body und Antwort. */
  const withKey = async (
    client: { raw: (path: string, init?: RequestInit) => Promise<Response> | Response },
    method: string,
    path: string,
    body: unknown,
    key: string,
  ) => {
    const res = await client.raw(path, {
      method,
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body),
    });
    // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
    return { status: res.status, body: (await res.json()) as any, res };
  };
  const versions = async (assetId: string) =>
    (await t.api("GET", `/assets/${assetId}/versions`)).body.items as {
      number: number;
      status: string;
      provenance: Record<string, unknown>;
      createdBy: string | null;
    }[];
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
  const feedback = async () => (await botToken.request("GET", "/feedback/open")).body;
  const favorite = (setId: string, number: number) =>
    botToken.request("PUT", `/candidate-sets/${setId}/favorite`, { number });
  const decide = (setId: string, body: unknown) =>
    anna.request("PUT", `/candidate-sets/${setId}/decision`, body);

  return {
    t,
    bot,
    anna,
    botToken,
    annaToken,
    anchor,
    set,
    run,
    withKey,
    versions,
    openThreads,
    feedback,
    favorite,
    decide,
  };
}

describe("PUT /candidate-sets/{id}/favorite", () => {
  test("Favorit #2 mit Ziel: neue aktuelle Version aus #2 mit provenance.candidate, die Antwort nennt sie", async () => {
    const s = await setup();
    const res = await s.favorite(s.set.id, 2);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      id: s.set.id,
      favorite: 2,
      pick: 2,
      decision: null,
      target: {
        id: s.anchor.id,
        ref: "space-boys/anker",
        name: "Anker",
        version: 2,
        currentVersion: 2,
        url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker?v=2`,
      },
    });
    const anchor = (await s.t.api("GET", `/assets/${s.anchor.id}`)).body;
    expect(anchor).toMatchObject({ currentVersion: 2, status: "draft" });
    expect((await s.versions(s.anchor.id))[1]).toMatchObject({
      number: 2,
      status: "draft",
      provenance: { seed: 2, candidate: { set: s.set.id, number: 2 } },
      createdBy: s.bot.id,
    });
    // Der Kandidat nennt seine Version im Ziel.
    const detail = (await s.botToken.request("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(detail.candidates.map((c: { targetVersion: unknown }) => c.targetVersion)).toEqual([
      null,
      { version: 2, url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker?v=2` },
      null,
    ]);
  });

  test("ohne Ziel: ein neues Asset mit dem Namen des Sets ohne „Lauf N“ wird das Ziel", async () => {
    const s = await setup({ target: false });
    expect(s.set.target).toBeNull();
    const res = await s.favorite(s.set.id, 1);
    expect(res.body.target).toMatchObject({ ref: "space-boys/anker-2", name: "Anker", version: 1 });
    const target = (await s.t.api("GET", "/assets/by-ref?ref=space-boys/anker-2")).body;
    expect(target).toMatchObject({ kind: "asset", currentVersion: 1 });
  });

  test("ein neuer Favorit #3 wird aktuell; #2 wieder macht seine Version aktuell, ohne Duplikat", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const third = await s.favorite(s.set.id, 3);
    expect(third.body).toMatchObject({ favorite: 3, target: { version: 3 } });
    const again = await s.favorite(s.set.id, 2);
    expect(again.body).toMatchObject({ favorite: 2, pick: 2, target: { version: 2 } });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body.currentVersion).toBe(2);
    expect((await s.versions(s.anchor.id)).map((v) => v.number)).toEqual([1, 2, 3]);
  });

  test("die Wahl lässt sich nicht behalten (409), ein verdrängter Favorit schon; `counts.kept` zählt nur ihn", async () => {
    const s = await setup();
    const ids = (
      await s.botToken.request("GET", `/candidate-sets/${s.set.id}`)
    ).body.candidates.map((c: { id: string }) => c.id);
    const keep = (n: number, name: string) =>
      s.botToken.request("POST", `/candidate-sets/${s.set.id}/promote`, {
        ids: [ids[n - 1]],
        target: { kind: "new-asset", name },
      });
    await s.favorite(s.set.id, 2);
    const pick = await keep(2, "Kopie");
    expect(pick.status, JSON.stringify(pick.body)).toBe(409);
    expect(pick.body.error.code).toBe("conflict");

    await s.favorite(s.set.id, 3);
    expect((await keep(2, "Zweiter")).status).toBe(201);
    const detail = (await s.botToken.request("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(detail).toMatchObject({ pick: 3, counts: { total: 3, kept: 1 } });
    const slugs = (await s.t.api("GET", "/assets?project=space-boys")).body.items.map(
      (a: { slug: string }) => a.slug,
    );
    expect(slugs.sort()).toEqual(["anker", "zweiter"]);
  });

  test("mit Idempotency-Key: die Wiederholung liefert die erste Antwort und legt nichts an", async () => {
    const s = await setup({ target: false });
    const path = `/candidate-sets/${s.set.id}/favorite`;
    const first = await s.withKey(s.botToken, "PUT", path, { number: 1 }, "fav-1");
    const second = await s.withKey(s.botToken, "PUT", path, { number: 1 }, "fav-1");
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    const assets = (await s.t.api("GET", "/assets?project=space-boys")).body.items;
    expect(assets.map((a: { slug: string }) => a.slug).sort()).toEqual(["anker", "anker-2"]);
  });

  test("Mensch und Admin-Token: 403 agent_only; nach einer Entscheidung 409 set_decided", async () => {
    const s = await setup();
    for (const res of [
      await s.annaToken.request("PUT", `/candidate-sets/${s.set.id}/favorite`, { number: 1 }),
      await s.anna.request("PUT", `/candidate-sets/${s.set.id}/favorite`, { number: 1 }),
      await s.t.api("PUT", `/candidate-sets/${s.set.id}/favorite`, { number: 1 }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("agent_only");
    }
    expect(
      (await s.decide(s.set.id, { kind: "picked", number: 1, makeCurrent: true })).status,
    ).toBe(200);
    const late = await s.favorite(s.set.id, 2);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe("set_decided");
  });

  test("ein unbekannter Kandidat ist 422, eine falsche Eingabe 400", async () => {
    const s = await setup();
    const unknown = await s.favorite(s.set.id, 7);
    expect(unknown.status).toBe(422);
    const wrong = await s.botToken.request("PUT", `/candidate-sets/${s.set.id}/favorite`, {
      number: 0,
    });
    expect(wrong.status).toBe(400);
  });
});

describe("PUT /candidate-sets/{id}/decision", () => {
  test("version, die nicht passt: 409 version_changed, weder Entscheidung noch Status", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const res = await s.decide(s.set.id, { kind: "picked", number: 2, version: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe("version_changed");
    expect((await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body.decision).toBeNull();
    expect((await s.versions(s.anchor.id)).map((v) => v.status)).toEqual(["draft", "draft"]);
    const ok = await s.decide(s.set.id, { kind: "picked", number: 2, version: 2 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await s.versions(s.anchor.id)).map((v) => v.status)).toEqual(["draft", "approved"]);
  });

  test("none mit version, die nicht passt: 409 version_changed, weder Entscheidung noch Status", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const res = await s.decide(s.set.id, { kind: "none", note: "nein", version: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe("version_changed");
    expect((await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body.decision).toBeNull();
    expect((await s.versions(s.anchor.id)).map((v) => v.status)).toEqual(["draft", "draft"]);
    const ok = await s.decide(s.set.id, { kind: "none", note: "nein", version: 2 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await s.versions(s.anchor.id)).map((v) => v.status)).toEqual(["draft", "rejected"]);
  });

  test("mit Idempotency-Key: die Wiederholung schreibt keinen zweiten Verlaufseintrag und keine zweite Audit-Zeile", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const path = `/candidate-sets/${s.set.id}/decision`;
    const body = { kind: "picked", number: 2 };
    const first = await s.withKey(s.annaToken, "PUT", path, body, "dec-1");
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await s.withKey(s.annaToken, "PUT", path, body, "dec-1");
    expect(again.status).toBe(200);
    expect(again.res.headers.get("Idempotent-Replayed")).toBe("true");
    expect(again.body).toEqual(first.body);
    const history = await s.t.api("GET", `/assets/${s.anchor.id}/versions/2/status-history`);
    expect(history.body.items).toHaveLength(1);
    expect((await s.t.api("GET", "/audit?action=set.decided")).body.items).toHaveLength(1);
    expect(
      (await s.t.api("GET", "/audit?action=version.status_changed")).body.items.filter(
        (e: { details: { to: string } }) => e.details.to === "approved",
      ),
    ).toHaveLength(1);
  });

  test("Nehmen #3 statt Favorit #2: #3 aktuell, der Thread an Kandidat 3, der Agent sieht ihn in der Gruppe des Sets", async () => {
    const s = await setup({ n: 4 });
    await s.favorite(s.set.id, 2);
    const res = await s.decide(s.set.id, { kind: "picked", number: 3, makeCurrent: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      favorite: 2,
      pick: 3,
      target: { version: 3, currentVersion: 3 },
      decision: {
        kind: "picked",
        pick: {
          number: 3,
          ref: "space-boys/anker",
          version: 3,
          url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker?v=3`,
        },
        favorite: 2,
        by: { handle: "anna" },
      },
    });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body.currentVersion).toBe(3);
    expect(await s.openThreads(s.set.id)).toEqual([[3, "Gewählt: #3 statt deines Favoriten #2."]]);
    expect(await s.openThreads(s.anchor.id)).toEqual([]);
    const groups = (await s.feedback()).items;
    const group = groups.find((g: { assetId: string }) => g.assetId === s.set.id);
    expect(
      group?.threads.map(
        (t: { version: number; reasons: string[]; comments: { body: string }[] }) => [
          t.version,
          t.reasons,
          t.comments[0]?.body,
        ],
      ),
    ).toEqual([[3, ["own_version"], "Gewählt: #3 statt deines Favoriten #2."]]);
    expect(group?.decision).toMatchObject({
      kind: "picked",
      pick: { number: 3, version: 3 },
      favorite: 2,
    });
    expect(groups.find((g: { assetId: string }) => g.assetId === s.anchor.id)).toBeUndefined();

    // #4 erledigt den Thread und öffnet einen neuen; #2 (der Favorit) erledigt ihn ohne neuen.
    await s.decide(s.set.id, { kind: "picked", number: 4, makeCurrent: true });
    expect(await s.openThreads(s.set.id)).toEqual([[4, "Gewählt: #4 statt deines Favoriten #2."]]);
    await s.decide(s.set.id, { kind: "picked", number: 2, makeCurrent: true });
    expect(await s.openThreads(s.set.id)).toEqual([]);
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body.currentVersion).toBe(2);
  });

  test("Passt nach einem neueren Upload des Agenten: die aktuelle Version bleibt; Nehmen holt die Wahl ohne Kopie zurück", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const sha = await s.t.upload("neuer", "image/png");
    const upload = await s.botToken.request("POST", `/assets/${s.anchor.id}/versions`, {
      files: [{ path: "anker.png", sha256: sha, role: "main" }],
    });
    expect(upload.status, JSON.stringify(upload.body)).toBe(201);
    const before = (await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(before.target).toMatchObject({ version: 2, currentVersion: 3 });

    // „Passt“ ohne makeCurrent: Die Entscheidung gilt, die aktuelle Version bleibt v3.
    const pass = await s.decide(s.set.id, { kind: "picked", number: 2 });
    expect(pass.status, JSON.stringify(pass.body)).toBe(200);
    expect(pass.body).toMatchObject({
      pick: 2,
      decision: { kind: "picked", pick: { number: 2, version: 2 }, favorite: 2 },
      target: {
        version: 2,
        currentVersion: 3,
        url: `${TEST_PUBLIC_URL}/p/space-boys/a/anker?v=2`,
      },
    });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body.currentVersion).toBe(3);
    expect(await s.openThreads(s.set.id)).toEqual([]);

    // „Nehmen“ auf die verdrängte Wahl: v2 wird wieder aktuell, ohne vierte Version.
    const take = await s.decide(s.set.id, { kind: "picked", number: 2, makeCurrent: true });
    expect(take.status, JSON.stringify(take.body)).toBe(200);
    expect(take.body.target).toMatchObject({ version: 2, currentVersion: 2 });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body.currentVersion).toBe(2);
    expect((await s.versions(s.anchor.id)).map((v) => v.number)).toEqual([1, 2, 3]);
  });

  test("Passt auf einen Kandidaten ohne Version im Ziel: 409 not_in_target; makeCurrent kein Boolean: 400", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const res = await s.decide(s.set.id, { kind: "picked", number: 3 });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe("not_in_target");
    const explicit = await s.decide(s.set.id, { kind: "picked", number: 3, makeCurrent: false });
    expect(explicit.status).toBe(409);
    const wrong = await s.decide(s.set.id, { kind: "picked", number: 3, makeCurrent: "ja" });
    expect(wrong.status).toBe(400);
    const set = (await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(set).toMatchObject({ pick: 2, decision: null });
    expect((await s.versions(s.anchor.id)).map((v) => v.number)).toEqual([1, 2]);
  });

  test("Passt auf ein archiviertes oder verschobenes Ziel: 409 target_archived bzw. target_moved, ohne Entscheidung", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    await s.favorite(s.set.id, 3);
    expect((await s.t.api("POST", `/assets/${s.anchor.id}/archive`)).status).toBe(200);
    const archived = await s.decide(s.set.id, { kind: "picked", number: 2 });
    expect(archived.status, JSON.stringify(archived.body)).toBe(409);
    expect(archived.body.error.code).toBe("target_archived");

    expect((await s.t.api("POST", `/assets/${s.anchor.id}/unarchive`)).status).toBe(200);
    await s.t.api("POST", "/projects", { name: "Andere" });
    const moved = await s.t.api("POST", `/assets/${s.anchor.id}/move`, { project: "andere" });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const res = await s.decide(s.set.id, { kind: "picked", number: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe("target_moved");

    const set = (await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(set).toMatchObject({ favorite: 3, pick: 3, decision: null });
    expect(await s.openThreads(s.set.id)).toEqual([]);
  });

  test("none erledigt den offenen Thread; Passt derselben Wahl danach öffnet einen neuen", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    await s.decide(s.set.id, { kind: "picked", number: 3, makeCurrent: true });
    expect(await s.openThreads(s.set.id)).toEqual([[3, "Gewählt: #3 statt deines Favoriten #2."]]);
    expect((await s.decide(s.set.id, { kind: "none" })).status).toBe(200);
    expect(await s.openThreads(s.set.id)).toEqual([]);
    expect((await s.decide(s.set.id, { kind: "picked", number: 3 })).status).toBe(200);
    expect(await s.openThreads(s.set.id)).toEqual([[3, "Gewählt: #3 statt deines Favoriten #2."]]);
  });

  test("none mit Wahl: verworfen mit der Notiz, der Agent sieht beides; picked derselben Nummer: freigegeben", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const res = await s.decide(s.set.id, {
      kind: "none",
      reasons: ["style"],
      note: "Zu viel Rost",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.decision).toMatchObject({
      kind: "none",
      pick: { number: 2, version: 2 },
      reasons: ["style"],
      note: "Zu viel Rost",
    });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body).toMatchObject({
      currentVersion: 2,
      status: "rejected",
    });
    const groups = (await s.feedback()).items;
    expect(groups.find((g: { assetId: string }) => g.assetId === s.set.id)?.decision).toMatchObject(
      { kind: "none", note: "Zu viel Rost" },
    );
    expect(
      groups.find((g: { assetId: string }) => g.assetId === s.anchor.id)?.rejection,
    ).toMatchObject({ version: 2, reason: "Zu viel Rost" });

    await s.decide(s.set.id, { kind: "picked", number: 2 });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body).toMatchObject({
      currentVersion: 2,
      status: "approved",
    });
  });

  test("Agenten-Token: 403 agent_decision_forbidden; none ohne Scope comment: 403 insufficient_scope", async () => {
    const s = await setup();
    const agent = await s.botToken.request("PUT", `/candidate-sets/${s.set.id}/decision`, {
      kind: "picked",
      number: 1,
    });
    expect(agent.status).toBe(403);
    expect(agent.body.error.code).toBe("agent_decision_forbidden");
    // Auch bei none ohne Scope comment: Ein breiteres Token hülfe dem Agenten nicht.
    const agentWriter = s.t.token(s.bot.id, { scopes: ["read", "write"] });
    const agentNone = await agentWriter.request("PUT", `/candidate-sets/${s.set.id}/decision`, {
      kind: "none",
    });
    expect(agentNone.status).toBe(403);
    expect(agentNone.body.error.code).toBe("agent_decision_forbidden");
    expect(agentNone.res.headers.get("WWW-Authenticate")).toBeNull();

    const writer = s.t.token(s.anna.id, { scopes: ["read", "write"] });
    const none = await writer.request("PUT", `/candidate-sets/${s.set.id}/decision`, {
      kind: "none",
    });
    expect(none.status).toBe(403);
    expect(none.body.error.code).toBe("insufficient_scope");
    expect(none.res.headers.get("WWW-Authenticate")).toContain('scope="write comment"');
    expect((await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body.decision).toBeNull();
    // `picked` braucht nur `write`.
    const picked = await writer.request("PUT", `/candidate-sets/${s.set.id}/decision`, {
      kind: "picked",
      number: 1,
      makeCurrent: true,
    });
    expect(picked.status).toBe(200);
  });

  test("ein Betrachter darf nicht entscheiden; das Admin-Token schon", async () => {
    const s = await setup();
    const vera = s.t.user("vera", { projects: { "space-boys": "viewer" } });
    const res = await vera.request("PUT", `/candidate-sets/${s.set.id}/decision`, {
      kind: "picked",
      number: 1,
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("insufficient_role");
    const admin = await s.t.api("PUT", `/candidate-sets/${s.set.id}/decision`, { kind: "none" });
    expect(admin.status).toBe(200);
    expect(admin.body.decision).toMatchObject({ kind: "none", by: null });
  });
});

describe("entschiedene Sets", () => {
  test("Kandidaten hinzufügen: 409 set_decided auf allen drei Wegen", async () => {
    const s = await setup();
    const sha = await s.t.upload("neu", "image/png");
    const files = [{ path: "neu.png", sha256: sha, role: "main" }];
    // Die Upload-Absicht vor der Entscheidung: Eingelöst wird danach.
    const intent = await s.botToken.request("POST", "/upload-intents", {
      target: { kind: "candidate", setId: s.set.id },
      path: "neu.png",
      mime: "image/png",
    });
    expect(intent.status, JSON.stringify(intent.body)).toBe(201);
    expect((await s.decide(s.set.id, { kind: "none" })).status).toBe(200);

    const direct = await s.botToken.request("POST", `/candidate-sets/${s.set.id}/candidates`, {
      candidates: [{ files }],
    });
    const version = await s.botToken.request("POST", `/assets/${s.set.id}/versions`, { files });
    const { pathname, search } = new URL(intent.body.url);
    const upload = await s.t.app.request(pathname + search, { method: "PUT", body: "neu-2" });
    for (const res of [direct, version, { status: upload.status, body: await upload.json() }]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("set_decided");
    }
    const detail = (await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(detail.candidates).toHaveLength(3);
  });
});

describe("POST /projects/{project}/candidate-sets mit target", () => {
  test("ein Folge-Set mit derivedFrom erbt das Ziel; zwei verschiedene Ziele: 422", async () => {
    const s = await setup();
    const next = await s.run(
      { name: "Anker, Lauf 2", provenance: { derivedFrom: [{ ref: s.set.ref, number: 1 }] } },
      0,
    );
    expect(next.target).toMatchObject({
      ref: "space-boys/anker",
      version: null,
      currentVersion: 1,
    });

    await s.t.api("POST", "/assets", { project: "space-boys", name: "Kompass" });
    const other = await s.run({ name: "Kompass, Lauf 1", target: "space-boys/kompass" }, 1);
    const both = await s.botToken.request("POST", "/projects/space-boys/candidate-sets", {
      name: "Beides",
      provenance: {
        derivedFrom: [
          { ref: s.set.ref, number: 1 },
          { ref: other.ref, number: 1 },
        ],
      },
    });
    expect(both.status).toBe(422);
    expect(both.body.error.message).toContain("target");
  });

  test("ein Ziel in einem Projekt, das das Token nicht sieht, ist wie ein unbekanntes", async () => {
    const s = await setup();
    await s.t.api("POST", "/projects", { name: "Geheim" });
    const hidden = (await s.t.api("POST", "/assets", { project: "geheim", name: "Tresor" })).body;
    const limited = s.t.token(s.bot.id, { projects: ["space-boys"] });
    const answers = [];
    for (const target of [hidden.id, "geheim/tresor", "space-boys/gibt-es-nicht"]) {
      const res = await limited.request("POST", "/projects/space-boys/candidate-sets", {
        name: "Lauf",
        target,
      });
      answers.push([res.status, res.body.error.message]);
    }
    expect(answers).toEqual([
      [422, "target: Ziel-Asset nicht gefunden"],
      [422, "target: Ziel-Asset nicht gefunden"],
      [422, "target: Ziel-Asset nicht gefunden"],
    ]);
    // Wer das Projekt sieht, erfährt den wahren Grund.
    const all = await s.t.api("POST", "/projects/space-boys/candidate-sets", {
      name: "Lauf",
      target: "geheim/tresor",
    });
    expect(all.status).toBe(422);
    expect(all.body.error.message).toContain("im Projekt des Sets");
  });

  test("ein Ziel eines Vorgängers, das in ein anderes Projekt verschoben wurde, zählt nicht und bleibt ungenannt", async () => {
    const s = await setup();
    await s.t.api("POST", "/projects", { name: "Geheim" });
    await s.t.api("POST", "/assets", { project: "space-boys", name: "Kompass" });
    const other = await s.run({ name: "Kompass, Lauf 1", target: "space-boys/kompass" }, 1);
    const moved = await s.t.api("POST", `/assets/${s.anchor.id}/move`, { project: "geheim" });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const limited = s.t.token(s.bot.id, { projects: ["space-boys"] });
    const res = await limited.request("POST", "/projects/space-boys/candidate-sets", {
      name: "Beides",
      provenance: {
        derivedFrom: [
          { ref: s.set.ref, number: 1 },
          { ref: other.ref, number: 1 },
        ],
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.target).toMatchObject({ ref: "space-boys/kompass" });
    expect(JSON.stringify(res.body)).not.toContain("geheim");
  });

  test("das Admin-Token sieht Ziel und Entscheidung in Liste und Detail", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 1);
    const list = (await s.t.api("GET", "/projects/space-boys/candidate-sets")).body.items;
    expect(list[0]).toMatchObject({ favorite: 1, pick: 1, target: { ref: "space-boys/anker" } });
    const res = await fetchWithAdmin(s.t, `/candidate-sets/${s.set.id}`);
    expect(res).toMatchObject({ favorite: 1, target: { version: 2 } });
  });
});

async function fetchWithAdmin(t: ReturnType<typeof testApp>, path: string) {
  const res = await t.app.request(`/api/v1${path}`, {
    headers: { Authorization: `Bearer ${TEST_TOKEN}` },
  });
  return res.json();
}
