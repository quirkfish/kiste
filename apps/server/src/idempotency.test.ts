// Idempotency-Key for creating routes (ADR 0011).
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
  const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
  const sha = await t.upload(png, "image/png");
  /** JSON request with `Idempotency-Key` (and token, default: admin token). */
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
    // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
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
  const main = (path = "anchor.png") => ({ files: [{ path, sha256: sha, role: "main" }] });
  return { ...t, project, sha, send, assetNames, versionCount, main };
}

/**
 * A request with `Idempotency-Key` whose body only arrives after `release()`: it has reserved the key but is not
 * finished.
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
      // Like every browser and `fetch`: with a length the JSON limit does not read the body in advance.
      "Content-Length": String(new TextEncoder().encode(body).length),
    },
    body: slow,
    duplex: "half",
  } as RequestInit);
  return { response, release };
}

/**
 * Waits until the request has reserved the key (still without a response). Generous: on a slow CI runner the way to
 * the middleware can take longer than the default second.
 */
const claimed = (db: Awaited<ReturnType<typeof setup>>["db"], key: string) =>
  vi.waitFor(
    () =>
      expect(db.select().from(schema.idempotencyKeys).all()).toMatchObject([
        { key, responseStatus: null },
      ]),
    { timeout: 10_000 },
  );

describe("repetition after a lost response", () => {
  test("without a key a second asset is created, with the same key the first response", async () => {
    const { send, project, assetNames, main } = await setup();
    const body = { project: project.id, name: "Anchor", version: main() };

    // The problem: the repetition creates `anchor-2`.
    await send("POST", "/assets", body, undefined);
    await send("POST", "/assets", body, undefined);
    expect(assetNames()).toEqual(["anchor", "anchor-2"]);

    const first = await send("POST", "/assets", { ...body, name: "Hull" }, "k-1");
    expect(first.status).toBe(201);
    expect(first.res.headers.get("idempotent-replayed")).toBeNull();
    // The response gets lost, the client repeats with the same key.
    const again = await send("POST", "/assets", { ...body, name: "Hull" }, "k-1");
    expect(again.status).toBe(201);
    expect(again.res.headers.get("idempotent-replayed")).toBe("true");
    expect(again.body).toEqual(first.body);
    expect(assetNames()).toEqual(["anchor", "anchor-2", "hull"]);
  });

  test("new version, candidates, promoting: no second creation", async () => {
    const { send, api, project, main, versionCount, assetNames } = await setup();
    const asset = (await api("POST", "/assets", { project: project.id, name: "Anchor" })).body;
    const version = await send("POST", `/assets/${asset.id}/versions`, main(), "v-1");
    const versionAgain = await send("POST", `/assets/${asset.id}/versions`, main(), "v-1");
    expect([version.status, versionAgain.status]).toEqual([201, 201]);
    expect(versionAgain.body).toEqual(version.body);
    expect(versionCount()).toBe(1);

    const set = (await api("POST", `/projects/${project.id}/candidate-sets`, { name: "Run" })).body;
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
    // Without a key the repetition would be 409 ("Already kept"); with a key the first response.
    const promotedAgain = await send("POST", `/candidate-sets/${set.id}/promote`, promote, "p-1");
    expect([promoted.status, promotedAgain.status]).toEqual([201, 201]);
    expect(promotedAgain.body).toEqual(promoted.body);
    expect(assetNames()).toEqual(["anchor", "favorit", "run"]);
    expect(versionCount()).toBe(5);
  });

  test("creating a set: without a key a second set is created, with the same key the first response", async () => {
    const { send, project, assetNames } = await setup();
    const path = `/projects/${project.id}/candidate-sets`;

    // The problem: the repetition creates `run-2`.
    await send("POST", path, { name: "Run" }, undefined);
    await send("POST", path, { name: "Run" }, undefined);
    expect(assetNames()).toEqual(["run", "run-2"]);

    const body = { name: "Hull", provenance: { tool: "comfyui" } };
    const first = await send("POST", path, body, "s-1");
    expect(first.status).toBe(201);
    expect(first.res.headers.get("idempotent-replayed")).toBeNull();
    // The response gets lost, the client repeats with the same key.
    const again = await send("POST", path, body, "s-1");
    expect(again.status).toBe(201);
    expect(again.res.headers.get("idempotent-replayed")).toBe("true");
    expect(again.body).toEqual(first.body);
    expect(again.body).toMatchObject({ kind: "candidate_set", slug: "hull" });
    expect(assetNames()).toEqual(["hull", "run", "run-2"]);
  });

  test("upload intent: the same intent and URL, without a signature in the database", async () => {
    const { send, api, project, db } = await setup();
    const asset = (await api("POST", "/assets", { project: project.id, name: "Anchor" })).body;
    const body = { target: { kind: "version", assetId: asset.id }, path: "anchor.png" };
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

describe("rules", () => {
  test("the same key with a different body or path → 422, nothing created", async () => {
    const { send, api, project, main, versionCount } = await setup();
    const a = (await api("POST", "/assets", { project: project.id, name: "A" })).body;
    const b = (await api("POST", "/assets", { project: project.id, name: "B" })).body;
    expect((await send("POST", `/assets/${a.id}/versions`, main(), "k")).status).toBe(201);
    const otherBody = await send("POST", `/assets/${a.id}/versions`, main("x.png"), "k");
    expect([otherBody.status, otherBody.body.error.code]).toEqual([422, "idempotency_key_reused"]);
    const otherPath = await send("POST", `/assets/${b.id}/versions`, main(), "k");
    expect([otherPath.status, otherPath.body.error.code]).toEqual([422, "idempotency_key_reused"]);
    expect(versionCount()).toBe(1);
    // A set: a different body or another project with the same key is 422, nothing is created.
    const other = (await api("POST", "/projects", { name: "Other" })).body;
    expect(
      (await send("POST", `/projects/${project.id}/candidate-sets`, { name: "Run" }, "set-k"))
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
      { name: "Run" },
      "set-k",
    );
    expect([setPath.status, setPath.body.error.code]).toEqual([422, "idempotency_key_reused"]);
    expect(
      (await api("GET", `/projects/${project.id}/candidate-sets`)).body.items.map(
        (set: { slug: string }) => set.slug,
      ),
    ).toEqual(["run"]);
    expect((await api("GET", `/projects/${other.id}/candidate-sets`)).body.items).toEqual([]);
    // One namespace per route: the same key at another route is a different operation.
    const set = (await api("POST", `/projects/${project.id}/candidate-sets`, { name: "Run" })).body;
    const candidates = { candidates: [main()] };
    expect(
      (await send("POST", `/candidate-sets/${set.id}/candidates`, candidates, "k")).status,
    ).toBe(201);
  });

  // Own test timeout: otherwise the default timeout (5 s) cuts off the `waitFor` below (10 s).
  test("concurrently with the same key: the second → 409, only one asset is created", {
    timeout: 20_000,
  }, async () => {
    const { app, db, send, project, main, assetNames } = await setup();
    const body = { project: project.id, name: "Anchor", version: main() };
    const { response, release } = slowRequest(app, "/assets", body, "concurrent");
    await claimed(db, "concurrent");

    const second = await send("POST", "/assets", body, "concurrent");
    expect([second.status, second.body.error.code]).toEqual([409, "idempotency_in_progress"]);
    expect(assetNames()).toEqual([]);

    release();
    expect((await response).status).toBe(201);
    const third = await send("POST", "/assets", body, "concurrent");
    expect([third.status, third.res.headers.get("idempotent-replayed")]).toEqual([201, "true"]);
    expect(assetNames()).toEqual(["anchor"]);
  });

  test("creating a set concurrently with the same key: the second → 409, only one set is created", {
    timeout: 20_000,
  }, async () => {
    const { app, db, send, project, assetNames } = await setup();
    const path = `/projects/${project.id}/candidate-sets`;
    const { response, release } = slowRequest(app, path, { name: "Run" }, "set-concurrent");
    await claimed(db, "set-concurrent");

    const second = await send("POST", path, { name: "Run" }, "set-concurrent");
    expect([second.status, second.body.error.code]).toEqual([409, "idempotency_in_progress"]);
    expect(assetNames()).toEqual([]);

    release();
    expect((await response).status).toBe(201);
    const third = await send("POST", path, { name: "Run" }, "set-concurrent");
    expect([third.status, third.res.headers.get("idempotent-replayed")]).toEqual([201, "true"]);
    expect(assetNames()).toEqual(["run"]);
  });

  test("another actor has its own keys, even another token of the same agent", async () => {
    const { send, user, agent, token, project, main, assetNames } = await setup();
    const bot = agent("comfy-bot");
    const one = token(bot.id, { name: "one" });
    const two = token(bot.id, { name: "two" });
    const anna = user("anna", { projects: { moonbase: "editor" } });
    const body = { project: project.id, name: "Anchor", version: main() };

    const viaOne = await send("POST", "/assets", body, "same", one.token);
    const viaOneAgain = await send("POST", "/assets", body, "same", one.token);
    const viaTwo = await send("POST", "/assets", body, "same", two.token);
    const viaAdmin = await send("POST", "/assets", body, "same");
    expect([viaOne.status, viaOneAgain.status, viaTwo.status, viaAdmin.status]).toEqual([
      201, 201, 201, 201,
    ]);
    expect(viaOneAgain.body.id).toBe(viaOne.body.id);
    // Neither the second token nor the admin token get to see the first one's response.
    expect(new Set([viaOne.body.id, viaTwo.body.id, viaAdmin.body.id]).size).toBe(3);

    const viaSession = await anna.request("POST", "/assets", body);
    expect(viaSession.status).toBe(201);
    expect(assetNames()).toEqual(["anchor", "anchor-2", "anchor-3", "anchor-4"]);
  });

  test("session: the web UI sends the key, the user gets the first response", async () => {
    const { app, user, project, main, assetNames } = await setup();
    const anna = user("anna", { projects: { moonbase: "editor" } });
    const post = () =>
      app.request("/api/v1/assets", {
        method: "POST",
        headers: {
          Cookie: anna.cookie,
          Origin: "http://localhost:3000",
          "Content-Type": "application/json",
          "Idempotency-Key": "web-1",
        },
        body: JSON.stringify({ project: project.id, name: "Anchor", version: main() }),
      });
    expect((await post()).status).toBe(201);
    expect((await post()).headers.get("idempotent-replayed")).toBe("true");
    expect(assetNames()).toEqual(["anchor"]);
  });

  test("error responses are not stored: after fixing, the same key creates", async () => {
    const { send, upload, project, assetNames, db } = await setup();
    const missing = "c".repeat(64);
    const body = (sha256: string) => ({
      project: project.id,
      name: "Anchor",
      version: { files: [{ path: "a.txt", sha256, role: "main" }] },
    });
    const unknownBlob = await send("POST", "/assets", body(missing), "k");
    expect(unknownBlob.status).toBe(422);
    const invalid = await send("POST", "/assets", { project: project.id }, "k");
    expect(invalid.status).toBe(400);
    const unknownProject = await send("POST", "/assets", { ...body(missing), project: "x" }, "k");
    expect(unknownProject.status).toBe(404);
    expect(db.select().from(schema.idempotencyKeys).all()).toEqual([]);

    const sha = await upload("hello", "text/plain");
    expect((await send("POST", "/assets", body(sha), "k")).status).toBe(201);
    expect(assetNames()).toEqual(["anchor"]);
  });

  test("if storing the response fails after creating, the key stays reserved: 409 instead of a duplicate", async () => {
    const { send, db, project, main, assetNames } = await setup();
    const body = { project: project.id, name: "Anchor", version: main() };
    db.$client.exec(
      "CREATE TRIGGER idem_fail BEFORE UPDATE ON idempotency_keys BEGIN SELECT RAISE(ABORT, 'Platte voll'); END",
    );
    const first = await send("POST", "/assets", body, "k");
    expect(first.status).toBe(500); // the asset exists anyway
    db.$client.exec("DROP TRIGGER idem_fail");
    expect(assetNames()).toEqual(["anchor"]);

    vi.useFakeTimers({ toFake: ["Date"] });
    const again = await send("POST", "/assets", body, "k");
    expect([again.status, again.body.error.code]).toEqual([409, "idempotency_in_progress"]);
    expect(assetNames()).toEqual(["anchor"]);
    // The limit from ADR 0011: only when the reservation expires would a repetition go through and create again.
    vi.setSystemTime(Date.now() + IDEMPOTENCY_PENDING_MS);
    expect((await send("POST", "/assets", body, "k")).status).toBe(201);
    expect(assetNames()).toEqual(["anchor", "anchor-2"]);
  });

  test("upload intent expired or gone: repetition → 410, used: the same URL (its PUT reports url_used)", async () => {
    const { send, api, project, db, app } = await setup();
    const asset = (await api("POST", "/assets", { project: project.id, name: "Anchor" })).body;
    const body = (path: string) => ({ target: { kind: "version", assetId: asset.id }, path });
    vi.useFakeTimers({ toFake: ["Date"] });

    expect((await send("POST", "/upload-intents", body("a.png"), "expired")).status).toBe(201);
    const vanishing = await send("POST", "/upload-intents", body("b.png"), "gone");
    const used = await send("POST", "/upload-intents", body("c.png"), "used");
    const { pathname, search } = new URL(used.body.url);
    expect((await app.request(pathname + search, { method: "PUT", body: png })).status).toBe(201);
    db.$client.prepare("DELETE FROM upload_intents WHERE id = ?").run(vanishing.body.id);

    vi.setSystemTime(Date.now() + 60 * 60 * 1000); // the intents are valid for one hour
    for (const [key, path] of [
      ["expired", "a.png"],
      ["gone", "b.png"],
    ]) {
      const replay = await send("POST", "/upload-intents", body(path ?? ""), key);
      expect([replay.status, replay.body.error.code]).toEqual([410, "intent_expired"]);
      expect(replay.res.headers.get("idempotent-replayed")).toBeNull();
    }
    const usedAgain = await send("POST", "/upload-intents", body("c.png"), "used");
    expect([usedAgain.status, usedAgain.body.url]).toEqual([201, used.body.url]);
  });

  test("after 24 hours the key no longer applies: a new asset is created", async () => {
    const { send, project, main, assetNames } = await setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    const body = { project: project.id, name: "Anchor", version: main() };
    expect((await send("POST", "/assets", body, "k")).status).toBe(201);
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000 - 1000);
    expect((await send("POST", "/assets", body, "k")).res.headers.get("idempotent-replayed")).toBe(
      "true",
    );
    vi.setSystemTime(Date.now() + 2000);
    const later = await send("POST", "/assets", body, "k");
    expect([later.status, later.res.headers.get("idempotent-replayed")]).toEqual([201, null]);
    expect(assetNames()).toEqual(["anchor", "anchor-2"]);
  });

  test("invalid key → 400; authentication and scope also apply to repetitions", async () => {
    const { send, agent, token, project, main, db } = await setup();
    // "ä" is deliberately non-ASCII: keys allow visible ASCII only.
    for (const key of ["", "with spaces", "ä", "x".repeat(256)]) {
      const res = await send("POST", "/assets", { project: project.id, name: "A" }, key);
      expect([key, res.status, res.body.error.code]).toEqual([key, 400, "invalid_idempotency_key"]);
    }
    const bot = agent("comfy-bot");
    const writer = token(bot.id);
    const body = { project: project.id, name: "Anchor", version: main() };
    expect((await send("POST", "/assets", body, "k", writer.token)).status).toBe(201);
    // A token of the same row without `write` gets 403 before the stored response comes into question.
    db.update(schema.apiTokens)
      .set({ scopes: ["read"] })
      .run();
    expect((await send("POST", "/assets", body, "k", writer.token)).status).toBe(403);
    db.update(schema.apiTokens).set({ revokedAt: new Date() }).run();
    expect((await send("POST", "/assets", body, "k", writer.token)).status).toBe(401);
  });
});
