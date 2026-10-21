// Idempotency-Key für anlegende Routen (ADR 0011).
import { readFileSync } from "node:fs";
import { IDEMPOTENCY_PENDING_MS, schema } from "@kiste/core/db";
import { afterEach, describe, expect, test, vi } from "vitest";
import { TEST_TOKEN, testApp } from "./testing.ts";

const png = readFileSync(
  new URL("../../../packages/core/test/fixtures/comfyui.png", import.meta.url),
);

afterEach(() => {
  vi.useRealTimers();
});

async function setup() {
  const t = testApp();
  const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
  const sha = await t.upload(png, "image/png");
  /** JSON-Request mit `Idempotency-Key` (und Token, Standard: Admin-Token). */
  const send = async (
    method: string,
    path: string,
    body: unknown,
    key: string | undefined,
    token = TEST_TOKEN,
  ) => {
    const res = await t.app.request(`/api/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(key === undefined ? {} : { "Idempotency-Key": key }),
      },
      body: JSON.stringify(body),
    });
    // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
    return { status: res.status, body: (await res.json()) as any, res };
  };
  const assetNames = () =>
    t.db
      .select()
      .from(schema.assets)
      .all()
      .map((a) => a.slug)
      .sort();
  const versionCount = () => t.db.select().from(schema.versions).all().length;
  const main = (path = "anker.png") => ({ files: [{ path, sha256: sha, role: "main" }] });
  return { ...t, project, sha, send, assetNames, versionCount, main };
}

/**
 * Eine Anfrage mit `Idempotency-Key`, deren Body erst nach `release()` ankommt: Sie hat den Schlüssel belegt, ist aber nicht
 * fertig.
 */
function slowRequest(
  app: ReturnType<typeof testApp>["app"],
  path: string,
  json: unknown,
  key: string,
) {
  const body = JSON.stringify(json);
  let release = () => {};
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  let sent = false;
  const slow = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (sent) return controller.close();
        sent = true;
        await open;
        controller.enqueue(new TextEncoder().encode(body));
      },
    },
    { highWaterMark: 0 },
  );
  const response = app.request(`/api/v1${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TEST_TOKEN}`,
      "Content-Type": "application/json",
      "Idempotency-Key": key,
      // Wie jeder Browser und `fetch`: Mit Länge liest das JSON-Limit den Body nicht vorab.
      "Content-Length": String(new TextEncoder().encode(body).length),
    },
    body: slow,
    duplex: "half",
  } as RequestInit);
  return { response, release };
}

/**
 * Wartet, bis die Anfrage den Schlüssel belegt hat (noch ohne Antwort). Großzügig: Auf dem langsamen CI-Runner kann der
 * Weg bis zur Middleware länger als die Standardsekunde dauern.
 */
const claimed = (db: Awaited<ReturnType<typeof setup>>["db"], key: string) =>
  vi.waitFor(
    () =>
      expect(db.select().from(schema.idempotencyKeys).all()).toMatchObject([
        { key, responseStatus: null },
      ]),
    { timeout: 10_000 },
  );

describe("Wiederholung nach verlorener Antwort", () => {
  test("ohne Schlüssel entsteht ein zweites Asset, mit demselben Schlüssel die erste Antwort", async () => {
    const { send, project, assetNames, main } = await setup();
    const body = { project: project.id, name: "Anker", version: main() };

    // Das Problem: Die Wiederholung legt `anker-2` an.
    await send("POST", "/assets", body, undefined);
    await send("POST", "/assets", body, undefined);
    expect(assetNames()).toEqual(["anker", "anker-2"]);

    const first = await send("POST", "/assets", { ...body, name: "Rumpf" }, "k-1");
    expect(first.status).toBe(201);
    expect(first.res.headers.get("idempotent-replayed")).toBeNull();
    // Die Antwort geht verloren, der Client wiederholt mit demselben Schlüssel.
    const again = await send("POST", "/assets", { ...body, name: "Rumpf" }, "k-1");
    expect(again.status).toBe(201);
    expect(again.res.headers.get("idempotent-replayed")).toBe("true");
    expect(again.body).toEqual(first.body);
    expect(assetNames()).toEqual(["anker", "anker-2", "rumpf"]);
  });

  test("neue Version, Kandidaten, Übernehmen: keine zweite Anlage", async () => {
    const { send, api, project, main, versionCount, assetNames } = await setup();
    const asset = (await api("POST", "/assets", { project: project.id, name: "Anker" })).body;
    const version = await send("POST", `/assets/${asset.id}/versions`, main(), "v-1");
    const versionAgain = await send("POST", `/assets/${asset.id}/versions`, main(), "v-1");
    expect([version.status, versionAgain.status]).toEqual([201, 201]);
    expect(versionAgain.body).toEqual(version.body);
    expect(versionCount()).toBe(1);

    const set = (await api("POST", `/projects/${project.id}/candidate-sets`, { name: "Lauf" }))
      .body;
    const candidates = { candidates: [main("1.png"), main("2.png")] };
    const created = await send("POST", `/candidate-sets/${set.id}/candidates`, candidates, "c-1");
    const createdAgain = await send(
      "POST",
      `/candidate-sets/${set.id}/candidates`,
      candidates,
      "c-1",
    );
    expect([created.status, createdAgain.status]).toEqual([201, 201]);
    expect(createdAgain.body).toEqual(created.body);
    expect(versionCount()).toBe(3);

    const ids = created.body.items.map((c: { id: string }) => c.id);
    const promote = { ids, target: { kind: "new-asset", name: "Favorit" } };
    const promoted = await send("POST", `/candidate-sets/${set.id}/promote`, promote, "p-1");
    // Ohne Schlüssel wäre die Wiederholung 409 („Bereits übernommen“); mit Schlüssel die erste Antwort.
    const promotedAgain = await send("POST", `/candidate-sets/${set.id}/promote`, promote, "p-1");
    expect([promoted.status, promotedAgain.status]).toEqual([201, 201]);
    expect(promotedAgain.body).toEqual(promoted.body);
    expect(assetNames()).toEqual(["anker", "favorit", "lauf"]);
    expect(versionCount()).toBe(5);
  });

  test("Set anlegen: ohne Schlüssel entsteht ein zweites Set, mit demselben Schlüssel die erste Antwort", async () => {
    const { send, project, assetNames } = await setup();
    const path = `/projects/${project.id}/candidate-sets`;

    // Das Problem: Die Wiederholung legt `lauf-2` an.
    await send("POST", path, { name: "Lauf" }, undefined);
    await send("POST", path, { name: "Lauf" }, undefined);
    expect(assetNames()).toEqual(["lauf", "lauf-2"]);

    const body = { name: "Rumpf", provenance: { tool: "comfyui" } };
    const first = await send("POST", path, body, "s-1");
    expect(first.status).toBe(201);
    expect(first.res.headers.get("idempotent-replayed")).toBeNull();
    // Die Antwort geht verloren, der Client wiederholt mit demselben Schlüssel.
    const again = await send("POST", path, body, "s-1");
    expect(again.status).toBe(201);
    expect(again.res.headers.get("idempotent-replayed")).toBe("true");
    expect(again.body).toEqual(first.body);
    expect(again.body).toMatchObject({ kind: "candidate_set", slug: "rumpf" });
    expect(assetNames()).toEqual(["lauf", "lauf-2", "rumpf"]);
  });

  test("Upload-Absicht: dieselbe Absicht und URL, ohne Signatur in der Datenbank", async () => {
    const { send, api, project, db } = await setup();
    const asset = (await api("POST", "/assets", { project: project.id, name: "Anker" })).body;
    const body = { target: { kind: "version", assetId: asset.id }, path: "anker.png" };
    const first = await send("POST", "/upload-intents", body, "u-1");
    const again = await send("POST", "/upload-intents", body, "u-1");
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.body).toEqual(first.body);
    expect(first.body.url).toContain("?sig=");
    expect(db.select().from(schema.uploadIntents).all()).toHaveLength(1);

    const sig = new URL(first.body.url).searchParams.get("sig") ?? "";
    const stored = JSON.stringify(db.select().from(schema.idempotencyKeys).all());
    expect(stored).not.toContain(sig);
    expect(stored).not.toContain("upload-intents/");
    expect(db.select().from(schema.idempotencyKeys).all()[0]?.responseBody).toEqual({
      id: first.body.id,
    });
  });
});

describe("Regeln", () => {
  test("derselbe Schlüssel mit anderem Body oder Pfad → 422, nichts angelegt", async () => {
    const { send, api, project, main, versionCount } = await setup();
    const a = (await api("POST", "/assets", { project: project.id, name: "A" })).body;
    const b = (await api("POST", "/assets", { project: project.id, name: "B" })).body;
    expect((await send("POST", `/assets/${a.id}/versions`, main(), "k")).status).toBe(201);
    const otherBody = await send("POST", `/assets/${a.id}/versions`, main("x.png"), "k");
    expect([otherBody.status, otherBody.body.error.code]).toEqual([422, "idempotency_key_reused"]);
    const otherPath = await send("POST", `/assets/${b.id}/versions`, main(), "k");
    expect([otherPath.status, otherPath.body.error.code]).toEqual([422, "idempotency_key_reused"]);
    expect(versionCount()).toBe(1);
    // Ein Set: anderer Body oder anderes Projekt mit demselben Schlüssel ist 422, nichts entsteht.
    const other = (await api("POST", "/projects", { name: "Anderes" })).body;
    expect(
      (await send("POST", `/projects/${project.id}/candidate-sets`, { name: "Lauf" }, "set-k"))
        .status,
    ).toBe(201);
    const setBody = await send(
      "POST",
      `/projects/${project.id}/candidate-sets`,
      { name: "Anders" },
      "set-k",
    );
    expect([setBody.status, setBody.body.error.code]).toEqual([422, "idempotency_key_reused"]);
    const setPath = await send(
      "POST",
      `/projects/${other.id}/candidate-sets`,
      { name: "Lauf" },
      "set-k",
    );
    expect([setPath.status, setPath.body.error.code]).toEqual([422, "idempotency_key_reused"]);
    expect(
      (await api("GET", `/projects/${project.id}/candidate-sets`)).body.items.map(
        (set: { slug: string }) => set.slug,
      ),
    ).toEqual(["lauf"]);
    expect((await api("GET", `/projects/${other.id}/candidate-sets`)).body.items).toEqual([]);
    // Je Route ein eigener Namensraum: Derselbe Schlüssel an einer anderen Route ist ein anderer Vorgang.
    const set = (await api("POST", `/projects/${project.id}/candidate-sets`, { name: "Lauf" }))
      .body;
    const candidates = { candidates: [main()] };
    expect(
      (await send("POST", `/candidate-sets/${set.id}/candidates`, candidates, "k")).status,
    ).toBe(201);
  });

  // Eigenes Test-Timeout: Sonst schneidet das Standard-Timeout (5 s) das `waitFor` unten (10 s) ab.
  test("gleichzeitig mit demselben Schlüssel: die zweite → 409, es entsteht nur ein Asset", {
    timeout: 20_000,
  }, async () => {
    const { app, db, send, project, main, assetNames } = await setup();
    const body = { project: project.id, name: "Anker", version: main() };
    const { response, release } = slowRequest(app, "/assets", body, "gleichzeitig");
    await claimed(db, "gleichzeitig");

    const second = await send("POST", "/assets", body, "gleichzeitig");
    expect([second.status, second.body.error.code]).toEqual([409, "idempotency_in_progress"]);
    expect(assetNames()).toEqual([]);

    release();
    expect((await response).status).toBe(201);
    const third = await send("POST", "/assets", body, "gleichzeitig");
    expect([third.status, third.res.headers.get("idempotent-replayed")]).toEqual([201, "true"]);
    expect(assetNames()).toEqual(["anker"]);
  });

  test("Set anlegen gleichzeitig mit demselben Schlüssel: die zweite → 409, es entsteht nur ein Set", {
    timeout: 20_000,
  }, async () => {
    const { app, db, send, project, assetNames } = await setup();
    const path = `/projects/${project.id}/candidate-sets`;
    const { response, release } = slowRequest(app, path, { name: "Lauf" }, "set-gleichzeitig");
    await claimed(db, "set-gleichzeitig");

    const second = await send("POST", path, { name: "Lauf" }, "set-gleichzeitig");
    expect([second.status, second.body.error.code]).toEqual([409, "idempotency_in_progress"]);
    expect(assetNames()).toEqual([]);

    release();
    expect((await response).status).toBe(201);
    const third = await send("POST", path, { name: "Lauf" }, "set-gleichzeitig");
    expect([third.status, third.res.headers.get("idempotent-replayed")]).toEqual([201, "true"]);
    expect(assetNames()).toEqual(["lauf"]);
  });

  test("ein anderer Akteur hat eigene Schlüssel, auch ein anderes Token desselben Agenten", async () => {
    const { send, user, agent, token, project, main, assetNames } = await setup();
    const bot = agent("comfy-bot");
    const one = token(bot.id, { name: "eins" });
    const two = token(bot.id, { name: "zwei" });
    const anna = user("anna", { projects: { "space-boys": "editor" } });
    const body = { project: project.id, name: "Anker", version: main() };

    const viaOne = await send("POST", "/assets", body, "same", one.token);
    const viaOneAgain = await send("POST", "/assets", body, "same", one.token);
    const viaTwo = await send("POST", "/assets", body, "same", two.token);
    const viaAdmin = await send("POST", "/assets", body, "same");
    expect([viaOne.status, viaOneAgain.status, viaTwo.status, viaAdmin.status]).toEqual([
      201, 201, 201, 201,
    ]);
    expect(viaOneAgain.body.id).toBe(viaOne.body.id);
    // Weder das zweite Token noch das Admin-Token bekommen die Antwort des ersten zu sehen.
    expect(new Set([viaOne.body.id, viaTwo.body.id, viaAdmin.body.id]).size).toBe(3);

    const viaSession = await anna.request("POST", "/assets", body);
    expect(viaSession.status).toBe(201);
    expect(assetNames()).toEqual(["anker", "anker-2", "anker-3", "anker-4"]);
  });

  test("Session: die Web-UI schickt den Schlüssel, der Benutzer bekommt die erste Antwort", async () => {
    const { app, user, project, main, assetNames } = await setup();
    const anna = user("anna", { projects: { "space-boys": "editor" } });
    const post = () =>
      app.request("/api/v1/assets", {
        method: "POST",
        headers: {
          Cookie: anna.cookie,
          Origin: "http://localhost:3000",
          "Content-Type": "application/json",
          "Idempotency-Key": "web-1",
        },
        body: JSON.stringify({ project: project.id, name: "Anker", version: main() }),
      });
    expect((await post()).status).toBe(201);
    expect((await post()).headers.get("idempotent-replayed")).toBe("true");
    expect(assetNames()).toEqual(["anker"]);
  });

  test("Fehlerantworten werden nicht gespeichert: nach dem Beheben legt derselbe Schlüssel an", async () => {
    const { send, upload, project, assetNames, db } = await setup();
    const missing = "c".repeat(64);
    const body = (sha256: string) => ({
      project: project.id,
      name: "Anker",
      version: { files: [{ path: "a.txt", sha256, role: "main" }] },
    });
    const unknownBlob = await send("POST", "/assets", body(missing), "k");
    expect(unknownBlob.status).toBe(422);
    const invalid = await send("POST", "/assets", { project: project.id }, "k");
    expect(invalid.status).toBe(400);
    const unknownProject = await send("POST", "/assets", { ...body(missing), project: "x" }, "k");
    expect(unknownProject.status).toBe(404);
    expect(db.select().from(schema.idempotencyKeys).all()).toEqual([]);

    const sha = await upload("hallo", "text/plain");
    expect((await send("POST", "/assets", body(sha), "k")).status).toBe(201);
    expect(assetNames()).toEqual(["anker"]);
  });

  test("scheitert das Speichern der Antwort nach dem Anlegen, bleibt der Schlüssel belegt: 409 statt Doppel", async () => {
    const { send, db, project, main, assetNames } = await setup();
    const body = { project: project.id, name: "Anker", version: main() };
    db.$client.exec(
      "CREATE TRIGGER idem_fail BEFORE UPDATE ON idempotency_keys BEGIN SELECT RAISE(ABORT, 'Platte voll'); END",
    );
    const first = await send("POST", "/assets", body, "k");
    expect(first.status).toBe(500); // das Asset gibt es trotzdem
    db.$client.exec("DROP TRIGGER idem_fail");
    expect(assetNames()).toEqual(["anker"]);

    vi.useFakeTimers({ toFake: ["Date"] });
    const again = await send("POST", "/assets", body, "k");
    expect([again.status, again.body.error.code]).toEqual([409, "idempotency_in_progress"]);
    expect(assetNames()).toEqual(["anker"]);
    // Die Grenze aus ADR 0011: Erst wenn die Belegung verfällt, ginge eine Wiederholung durch und legte noch einmal an.
    vi.setSystemTime(Date.now() + IDEMPOTENCY_PENDING_MS);
    expect((await send("POST", "/assets", body, "k")).status).toBe(201);
    expect(assetNames()).toEqual(["anker", "anker-2"]);
  });

  test("Upload-Absicht abgelaufen oder weg: Wiederholung → 410, benutzt: dieselbe URL (ihr PUT meldet url_used)", async () => {
    const { send, api, project, db, app } = await setup();
    const asset = (await api("POST", "/assets", { project: project.id, name: "Anker" })).body;
    const body = (path: string) => ({ target: { kind: "version", assetId: asset.id }, path });
    vi.useFakeTimers({ toFake: ["Date"] });

    expect((await send("POST", "/upload-intents", body("a.png"), "abgelaufen")).status).toBe(201);
    const vanishing = await send("POST", "/upload-intents", body("b.png"), "weg");
    const used = await send("POST", "/upload-intents", body("c.png"), "benutzt");
    const { pathname, search } = new URL(used.body.url);
    expect((await app.request(pathname + search, { method: "PUT", body: png })).status).toBe(201);
    db.$client.prepare("DELETE FROM upload_intents WHERE id = ?").run(vanishing.body.id);

    vi.setSystemTime(Date.now() + 60 * 60 * 1000); // die Absichten gelten eine Stunde
    for (const [key, path] of [
      ["abgelaufen", "a.png"],
      ["weg", "b.png"],
    ]) {
      const replay = await send("POST", "/upload-intents", body(path ?? ""), key);
      expect([replay.status, replay.body.error.code]).toEqual([410, "intent_expired"]);
      expect(replay.res.headers.get("idempotent-replayed")).toBeNull();
    }
    const usedAgain = await send("POST", "/upload-intents", body("c.png"), "benutzt");
    expect([usedAgain.status, usedAgain.body.url]).toEqual([201, used.body.url]);
  });

  test("nach 24 Stunden gilt der Schlüssel nicht mehr: es entsteht ein neues Asset", async () => {
    const { send, project, main, assetNames } = await setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    const body = { project: project.id, name: "Anker", version: main() };
    expect((await send("POST", "/assets", body, "k")).status).toBe(201);
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000 - 1000);
    expect((await send("POST", "/assets", body, "k")).res.headers.get("idempotent-replayed")).toBe(
      "true",
    );
    vi.setSystemTime(Date.now() + 2000);
    const later = await send("POST", "/assets", body, "k");
    expect([later.status, later.res.headers.get("idempotent-replayed")]).toEqual([201, null]);
    expect(assetNames()).toEqual(["anker", "anker-2"]);
  });

  test("ungültiger Schlüssel → 400; Anmeldung und Scope gelten auch für Wiederholungen", async () => {
    const { send, agent, token, project, main, db } = await setup();
    for (const key of ["", "mit leerzeichen", "ä", "x".repeat(256)]) {
      const res = await send("POST", "/assets", { project: project.id, name: "A" }, key);
      expect([key, res.status, res.body.error.code]).toEqual([key, 400, "invalid_idempotency_key"]);
    }
    const bot = agent("comfy-bot");
    const writer = token(bot.id);
    const body = { project: project.id, name: "Anker", version: main() };
    expect((await send("POST", "/assets", body, "k", writer.token)).status).toBe(201);
    // Ein Token derselben Zeile ohne `write` bekommt 403, bevor die gespeicherte Antwort in Frage kommt.
    db.update(schema.apiTokens)
      .set({ scopes: ["read"] })
      .run();
    expect((await send("POST", "/assets", body, "k", writer.token)).status).toBe(403);
    db.update(schema.apiTokens).set({ revokedAt: new Date() }).run();
    expect((await send("POST", "/assets", body, "k", writer.token)).status).toBe(401);
  });
});
