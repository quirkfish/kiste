// Trash and deletion suggestions via the API (ADR 0024).
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import pino from "pino";
import { afterEach, expect, test } from "vitest";
import { createAuditPruner } from "../audit-prune.ts";
import { testApp } from "../testing.ts";

const apps: ReturnType<typeof testApp>[] = [];
afterEach(() => {
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

/** Moonbase with "Anchor"; Anna editor (session and token), Pia project admin. */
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
  const anna = t.user("anna", { projects: { moonbase: "editor" } });
  const pia = t.user("pia", { projects: { moonbase: "project_admin" } });
  const agent = t.token(t.agent("bot").id);
  return { t, anchor, sha, anna, annaToken: t.token(anna.id), pia, agent };
}

test("an agent suggests, an editor moves to the trash, a project admin deletes permanently including the file", async () => {
  const { t, anchor, sha, anna, annaToken, pia, agent } = await setup();
  const suggested = await agent.request("PUT", `/assets/${anchor.id}/deletion-suggestion`, {
    reason: "Duplicate of Buoy",
  });
  expect(suggested.status, JSON.stringify(suggested.body)).toBe(200);
  expect(suggested.body.deletionSuggestion).toMatchObject({
    reason: "Duplicate of Buoy",
    by: { handle: "bot" },
  });
  const flagged = await t.api("GET", "/search?deletionSuggested=true");
  expect(flagged.body.items.map((a: { slug: string }) => a.slug)).toEqual(["anchor"]);

  // No token moves to the trash, not even the editor's.
  expect((await agent.request("POST", `/assets/${anchor.id}/trash`)).status).toBe(403);
  expect((await annaToken.request("POST", `/assets/${anchor.id}/trash`)).status).toBe(403);
  const trashed = await anna.request("POST", `/assets/${anchor.id}/trash`);
  expect(trashed.status).toBe(200);
  expect(trashed.body.deletedAt).not.toBeNull();
  expect(trashed.body.deletionSuggestion).toBeNull();
  const bin = await t.api("GET", "/assets?project=moonbase&archive=trash");
  expect(bin.body.items).toHaveLength(1);

  expect((await anna.request("DELETE", `/assets/${anchor.id}`)).status).toBe(403);
  const purged = await pia.request("DELETE", `/assets/${anchor.id}`);
  expect(purged.status, JSON.stringify(purged.body)).toBe(200);
  expect(purged.body).toEqual({ blobs: 1 });
  expect(await t.blobs.has(sha)).toBe(false);
  expect((await t.api("GET", `/assets/${anchor.id}`)).status).toBe(404);
});

test("an asset in game: 409 `in_game` when moving to the trash and when suggesting", async () => {
  const { anchor, anna, agent } = await setup();
  await anna.request("PUT", "/projects/moonbase/usage", {
    entries: [{ asset: "anchor", version: 1, path: "anchor.png" }],
  });
  const trash = await anna.request("POST", `/assets/${anchor.id}/trash`);
  expect([trash.status, trash.body.error.code]).toEqual([409, "in_game"]);
  const suggest = await agent.request("PUT", `/assets/${anchor.id}/deletion-suggestion`, {
    reason: "weg",
  });
  expect([suggest.status, suggest.body.error.code]).toEqual([409, "in_game"]);
});

test("after the period the cleanup run empties the trash", async () => {
  const { t, anchor, sha, anna } = await setup();
  await anna.request("POST", `/assets/${anchor.id}/trash`);
  const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
  const pruner = createAuditPruner({
    db: t.db,
    logger: pino({ level: "silent" }),
    now: () => later,
    trash: { blobs: t.blobs, days: 30 },
  });
  await pruner.run();
  expect((await t.api("GET", `/assets/${anchor.id}`)).status).toBe(404);
  expect(await t.blobs.has(sha)).toBe(false);
  const audit = await t.api("GET", "/audit?action=asset.purged");
  expect(audit.body.items[0].details).toMatchObject({ reason: "deadline" });
});

test("cleaning up per state (ADR 0027): only via session from editor, without a sync 409 `not_synced`, otherwise the count", async () => {
  const { t, anchor, anna, annaToken } = await setup();
  const viewer = t.user("vera", { projects: { moonbase: "viewer" } });
  const body = { state: "left_game" };
  const notSynced = await anna.request("POST", "/projects/moonbase/cast/trash", body);
  expect([notSynced.status, notSynced.body.error?.code]).toEqual([409, "not_synced"]);

  await anna.request("PUT", "/projects/moonbase/usage", {
    entries: [{ asset: "anchor", version: 1, path: "anchor.png" }],
  });
  await anna.request("PUT", "/projects/moonbase/usage", { entries: [] });
  // For Anna, Anchor is still new; cleaning up never hits new ones.
  expect((await anna.request("POST", "/projects/moonbase/cast/trash", body)).body).toEqual({
    trashed: 0,
  });
  await anna.request("PUT", "/projects/moonbase/seen", { until: new Date().toISOString() });
  expect((await annaToken.request("POST", "/projects/moonbase/cast/trash", body)).status).toBe(403);
  expect((await viewer.request("POST", "/projects/moonbase/cast/trash", body)).status).toBe(403);
  const done = await anna.request("POST", "/projects/moonbase/cast/trash", body);
  expect([done.status, done.body]).toEqual([200, { trashed: 1 }]);
  expect((await t.api("GET", `/assets/${anchor.id}`)).body.deletedAt).not.toBeNull();
  const audit = await t.api("GET", "/audit?action=asset.trashed");
  expect(audit.body.items).toHaveLength(1);
});

test('"needed for" (ADR 0028): an agent marks via token, which protects from the trash and suggestion; removing works again', async () => {
  const { t, anchor, anna, agent } = await setup();
  const viewer = t.token(t.user("vera", { projects: { moonbase: "viewer" } }).id);
  expect(
    (await viewer.request("PUT", `/assets/${anchor.id}/needed`, { purpose: "itch" })).status,
  ).toBe(403);
  const marked = await agent.request("PUT", `/assets/${anchor.id}/needed`, { purpose: "itch" });
  expect(marked.status, JSON.stringify(marked.body)).toBe(200);
  expect(marked.body.needed).toMatchObject({ purpose: "itch", by: { handle: "bot" } });
  expect((await agent.request("PUT", `/assets/${anchor.id}/needed`, { purpose: " " })).status).toBe(
    400,
  );

  const trash = await anna.request("POST", `/assets/${anchor.id}/trash`);
  expect([trash.status, trash.body.error.code]).toEqual([409, "needed"]);
  const suggest = await agent.request("PUT", `/assets/${anchor.id}/deletion-suggestion`, {
    reason: "weg",
  });
  expect([suggest.status, suggest.body.error.code]).toEqual([409, "needed"]);

  const cleared = await anna.request("DELETE", `/assets/${anchor.id}/needed`);
  expect(cleared.body.needed).toBeNull();
  expect((await anna.request("POST", `/assets/${anchor.id}/trash`)).status).toBe(200);
});
