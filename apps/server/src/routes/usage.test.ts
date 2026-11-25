// „Im Spiel“ (ADR 0023, #334) über die API: `PUT /projects/{project}/usage`, `GET /assets/{id}/usage` und `usage` am Asset.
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

/** Space Boys mit „Anker“ (eine Version), Anna als Bearbeiterin, Ben als Betrachter. */
async function setup() {
  const t = testApp();
  apps.push(t);
  await t.api("POST", "/projects", { name: "Space Boys" });
  const sha = await t.upload("anker", "image/png");
  const anker = (
    await t.api("POST", "/assets", {
      project: "space-boys",
      name: "Anker",
      version: { files: [{ path: "anker.png", sha256: sha, role: "main" }] },
    })
  ).body;
  const anna = t.token(t.user("anna", { projects: { "space-boys": "editor" } }).id);
  const ben = t.token(t.user("ben", { projects: { "space-boys": "viewer" } }).id);
  return { t, anker, anna, ben };
}

const list = { entries: [{ asset: "anker", version: 1, path: "assets/anker.png" }] };

test("Sync als Bearbeiterin: Asset ist im Spiel, Verlauf und Audit folgen; leere Liste nimmt es heraus", async () => {
  const { t, anker, anna } = await setup();
  const synced = await anna.request("PUT", "/projects/space-boys/usage", list);
  expect(synced.status, JSON.stringify(synced.body)).toBe(200);
  expect(synced.body).toMatchObject({ added: 1, removed: 0, changed: 0, unchanged: 0 });

  const asset = await t.api("GET", `/assets/${anker.id}`);
  expect(asset.body.usage).toEqual({ state: "in_game", versions: [1], modified: false });
  const history = await t.api("GET", `/assets/${anker.id}/usage`);
  expect(history.body.items).toEqual([
    expect.objectContaining({ version: 1, path: "assets/anker.png", until: null }),
  ]);
  expect(history.body.syncedAt).toBe(synced.body.syncedAt);

  const audit = await t.api("GET", "/audit?action=usage.synced");
  expect(audit.body.items).toHaveLength(1);

  await anna.request("PUT", "/projects/space-boys/usage", { entries: [] });
  expect((await t.api("GET", `/assets/${anker.id}`)).body.usage.state).toBe("left_game");
});

test("Betrachter darf nicht melden; unbekannte Version ergibt 422 `invalid_usage`", async () => {
  const { ben, anna } = await setup();
  expect((await ben.request("PUT", "/projects/space-boys/usage", list)).status).toBe(403);
  const bad = await anna.request("PUT", "/projects/space-boys/usage", {
    entries: [{ asset: "anker", version: 7, path: "a.png" }],
  });
  expect(bad.status).toBe(422);
  expect(bad.body.error.details.entries[0]).toMatchObject({ reason: "unknown_version" });
});
