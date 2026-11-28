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

// ---------------------------------------------------------------- Verbraucher (ADR 0026)

test("zwei Verbraucher melden für dasselbe Projekt; die Antwort und der Verlauf nennen den Verbraucher", async () => {
  const { t, anker, anna } = await setup();
  const first = await anna.request("PUT", "/projects/space-boys/usage", {
    ...list,
    consumer: "kritzel",
  });
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  expect(first.body).toMatchObject({ added: 1, consumer: "kritzel" });
  const second = await anna.request("PUT", "/projects/space-boys/usage", { entries: [] });
  expect(second.body).toMatchObject({ added: 0, removed: 0, consumer: "default" });
  expect((await t.api("GET", `/assets/${anker.id}`)).body.usage.state).toBe("in_game");
  const history = await t.api("GET", `/assets/${anker.id}/usage`);
  expect(history.body.items).toEqual([
    expect.objectContaining({ consumer: "kritzel", path: "assets/anker.png", until: null }),
  ]);
  const vera = t.user("vera", { projects: { "space-boys": "viewer" } });
  const cast = await vera.request("GET", "/projects/space-boys/cast");
  expect(cast.status, JSON.stringify(cast.body)).toBe(200);
  expect(cast.body.items[0].usage).toMatchObject({
    state: "in_game",
    path: "assets/anker.png",
    consumer: "kritzel",
  });
  const bad = await anna.request("PUT", "/projects/space-boys/usage", {
    ...list,
    consumer: "Kritzel",
  });
  expect([bad.status, bad.body.error.code]).toEqual([422, "invalid"]);
});

test("die Verbraucher eines Projekts lesen ab Betrachter; Abmelden nur mit Session als Projekt-Admin oder Admin", async () => {
  const { t, anker, anna, ben } = await setup();
  await anna.request("PUT", "/projects/space-boys/usage", { ...list, consumer: "kritzel" });
  await anna.request("PUT", "/projects/space-boys/usage", { ...list, consumer: "space-boys" });

  const listed = await ben.request("GET", "/projects/space-boys/consumers");
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  expect(listed.body).toEqual({
    items: [
      { consumer: "kritzel", files: 1, since: expect.any(String) },
      { consumer: "space-boys", files: 1, since: expect.any(String) },
    ],
  });

  const viewer = t.user("vera", { projects: { "space-boys": "viewer" } });
  const editor = t.user("eddi", { projects: { "space-boys": "editor" } });
  const pia = t.user("pia", { projects: { "space-boys": "project_admin" } });
  const admin = t.user("root", { isAdmin: true });
  const piaToken = t.token(pia.id);
  const path = "/projects/space-boys/consumers/kritzel";
  expect((await viewer.request("DELETE", path)).status).toBe(403);
  expect((await editor.request("DELETE", path)).status).toBe(403);
  const byToken = await piaToken.request("DELETE", path);
  expect([byToken.status, byToken.body.error.code]).toEqual([403, "token_not_allowed"]);
  expect((await anna.request("DELETE", path)).status).toBe(403);

  const removed = await pia.request("DELETE", path);
  expect(removed.status, JSON.stringify(removed.body)).toBe(204);
  // `space-boys` meldet Anker weiter: im Spiel.
  expect((await t.api("GET", `/assets/${anker.id}`)).body.usage.state).toBe("in_game");
  expect(
    (await ben.request("GET", "/projects/space-boys/consumers")).body.items.map(
      (c: { consumer: string }) => c.consumer,
    ),
  ).toEqual(["space-boys"]);
  const audit = await t.api("GET", "/audit?action=usage.consumer_removed");
  expect(audit.body.items).toEqual([
    expect.objectContaining({ details: { consumer: "kritzel", closed: 1 } }),
  ]);

  expect((await pia.request("DELETE", path)).status).toBe(404);
  const byAdmin = await admin.request("DELETE", "/projects/space-boys/consumers/space-boys");
  expect(byAdmin.status).toBe(204);
  expect((await t.api("GET", `/assets/${anker.id}`)).body.usage.state).toBe("left_game");
});
