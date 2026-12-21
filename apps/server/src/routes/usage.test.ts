// "In game" (ADR 0023) via the API: `PUT /projects/{project}/usage`, `GET /assets/{id}/usage` and `usage` on the asset.
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, expect, test } from "vitest";
import { testApp } from "../testing.ts";

const apps: ReturnType<typeof testApp>[] = [];
afterEach(() => {
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

/** Moonbase with "Anchor" (one version), Anna as editor, Ben as viewer. */
async function setup() {
  const t = testApp();
  apps.push(t);
  await t.api("POST", "/projects", { name: "Moonbase" });
  const sha = await t.upload("anchor", "image/png");
  const anchor = (
    await t.api("POST", "/assets", {
      project: "moonbase",
      name: "Anchor",
      version: { files: [{ path: "anchor.png", sha256: sha, role: "main" }] },
    })
  ).body;
  const anna = t.token(t.user("anna", { projects: { moonbase: "editor" } }).id);
  const ben = t.token(t.user("ben", { projects: { moonbase: "viewer" } }).id);
  return { t, anchor, anna, ben };
}

const list = { entries: [{ asset: "anchor", version: 1, path: "assets/anchor.png" }] };

test("sync as editor: the asset is in game, history and audit follow; an empty list takes it out", async () => {
  const { t, anchor, anna } = await setup();
  const synced = await anna.request("PUT", "/projects/moonbase/usage", list);
  expect(synced.status, JSON.stringify(synced.body)).toBe(200);
  expect(synced.body).toMatchObject({ added: 1, removed: 0, changed: 0, unchanged: 0 });

  const asset = await t.api("GET", `/assets/${anchor.id}`);
  expect(asset.body.usage).toEqual({ state: "in_game", versions: [1], modified: false });
  const history = await t.api("GET", `/assets/${anchor.id}/usage`);
  expect(history.body.items).toEqual([
    expect.objectContaining({ version: 1, path: "assets/anchor.png", until: null }),
  ]);
  expect(history.body.syncedAt).toBe(synced.body.syncedAt);

  const audit = await t.api("GET", "/audit?action=usage.synced");
  expect(audit.body.items).toHaveLength(1);

  await anna.request("PUT", "/projects/moonbase/usage", { entries: [] });
  expect((await t.api("GET", `/assets/${anchor.id}`)).body.usage.state).toBe("left_game");
});

test("a viewer may not report; an unknown version gives 422 `invalid_usage`", async () => {
  const { ben, anna } = await setup();
  expect((await ben.request("PUT", "/projects/moonbase/usage", list)).status).toBe(403);
  const bad = await anna.request("PUT", "/projects/moonbase/usage", {
    entries: [{ asset: "anchor", version: 7, path: "a.png" }],
  });
  expect(bad.status).toBe(422);
  expect(bad.body.error.details.entries[0]).toMatchObject({ reason: "unknown_version" });
});

// ---------------------------------------------------------------- Consumers (ADR 0026)

test("two consumers report for the same project; the response and the history name the consumer", async () => {
  const { t, anchor, anna } = await setup();
  const first = await anna.request("PUT", "/projects/moonbase/usage", {
    ...list,
    consumer: "doodle",
  });
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  expect(first.body).toMatchObject({ added: 1, consumer: "doodle" });
  const second = await anna.request("PUT", "/projects/moonbase/usage", { entries: [] });
  expect(second.body).toMatchObject({ added: 0, removed: 0, consumer: "default" });
  expect((await t.api("GET", `/assets/${anchor.id}`)).body.usage.state).toBe("in_game");
  const history = await t.api("GET", `/assets/${anchor.id}/usage`);
  expect(history.body.items).toEqual([
    expect.objectContaining({ consumer: "doodle", path: "assets/anchor.png", until: null }),
  ]);
  const vera = t.user("vera", { projects: { moonbase: "viewer" } });
  const cast = await vera.request("GET", "/projects/moonbase/cast");
  expect(cast.status, JSON.stringify(cast.body)).toBe(200);
  expect(cast.body.items[0].usage).toMatchObject({
    state: "in_game",
    path: "assets/anchor.png",
    consumer: "doodle",
  });
  const bad = await anna.request("PUT", "/projects/moonbase/usage", {
    ...list,
    consumer: "Doodle",
  });
  expect([bad.status, bad.body.error.code]).toEqual([422, "invalid"]);
});

test("the consumers of a project are read from viewer; unregistering only with a session as project admin or admin", async () => {
  const { t, anchor, anna, ben } = await setup();
  await anna.request("PUT", "/projects/moonbase/usage", { ...list, consumer: "doodle" });
  await anna.request("PUT", "/projects/moonbase/usage", { ...list, consumer: "moonbase" });

  const listed = await ben.request("GET", "/projects/moonbase/consumers");
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  expect(listed.body).toEqual({
    items: [
      { consumer: "doodle", files: 1, since: expect.any(String) },
      { consumer: "moonbase", files: 1, since: expect.any(String) },
    ],
  });

  const viewer = t.user("vera", { projects: { moonbase: "viewer" } });
  const editor = t.user("eddi", { projects: { moonbase: "editor" } });
  const pia = t.user("pia", { projects: { moonbase: "project_admin" } });
  const admin = t.user("root", { isAdmin: true });
  const piaToken = t.token(pia.id);
  const path = "/projects/moonbase/consumers/doodle";
  expect((await viewer.request("DELETE", path)).status).toBe(403);
  expect((await editor.request("DELETE", path)).status).toBe(403);
  const byToken = await piaToken.request("DELETE", path);
  expect([byToken.status, byToken.body.error.code]).toEqual([403, "token_not_allowed"]);
  expect((await anna.request("DELETE", path)).status).toBe(403);

  const removed = await pia.request("DELETE", path);
  expect(removed.status, JSON.stringify(removed.body)).toBe(204);
  // `moonbase` keeps reporting Anchor: in game.
  expect((await t.api("GET", `/assets/${anchor.id}`)).body.usage.state).toBe("in_game");
  expect(
    (await ben.request("GET", "/projects/moonbase/consumers")).body.items.map(
      (c: { consumer: string }) => c.consumer,
    ),
  ).toEqual(["moonbase"]);
  const audit = await t.api("GET", "/audit?action=usage.consumer_removed");
  expect(audit.body.items).toEqual([
    // Anchor stays in the game through `moonbase`, so nothing lost the protection.
    expect.objectContaining({
      details: { consumer: "doodle", closed: 1, leftGame: [], leftGameCount: 0 },
    }),
  ]);

  expect((await pia.request("DELETE", path)).status).toBe(404);
  const byAdmin = await admin.request("DELETE", "/projects/moonbase/consumers/moonbase");
  expect(byAdmin.status).toBe(204);
  expect((await t.api("GET", `/assets/${anchor.id}`)).body.usage.state).toBe("left_game");
});
