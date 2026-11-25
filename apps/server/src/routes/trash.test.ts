// Papierkorb und Löschvorschläge über die API (ADR 0024).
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

/** Space Boys mit „Anker“; Anna Bearbeiterin (Session und Token), Pia Projekt-Admin. */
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
  const anna = t.user("anna", { projects: { "space-boys": "editor" } });
  const pia = t.user("pia", { projects: { "space-boys": "project_admin" } });
  const agent = t.token(t.agent("bot").id);
  return { t, anker, sha, anna, annaToken: t.token(anna.id), pia, agent };
}

test("Agent schlägt vor, Bearbeiterin legt ab, Projekt-Admin löscht endgültig samt Datei", async () => {
  const { t, anker, sha, anna, annaToken, pia, agent } = await setup();
  const suggested = await agent.request("PUT", `/assets/${anker.id}/deletion-suggestion`, {
    reason: "Doppelt mit Boje",
  });
  expect(suggested.status, JSON.stringify(suggested.body)).toBe(200);
  expect(suggested.body.deletionSuggestion).toMatchObject({
    reason: "Doppelt mit Boje",
    by: { handle: "bot" },
  });
  const flagged = await t.api("GET", "/search?deletionSuggested=true");
  expect(flagged.body.items.map((a: { slug: string }) => a.slug)).toEqual(["anker"]);

  // Kein Token legt ab, auch das der Bearbeiterin nicht.
  expect((await agent.request("POST", `/assets/${anker.id}/trash`)).status).toBe(403);
  expect((await annaToken.request("POST", `/assets/${anker.id}/trash`)).status).toBe(403);
  const trashed = await anna.request("POST", `/assets/${anker.id}/trash`);
  expect(trashed.status).toBe(200);
  expect(trashed.body.deletedAt).not.toBeNull();
  expect(trashed.body.deletionSuggestion).toBeNull();
  const bin = await t.api("GET", "/assets?project=space-boys&archive=trash");
  expect(bin.body.items).toHaveLength(1);

  expect((await anna.request("DELETE", `/assets/${anker.id}`)).status).toBe(403);
  const purged = await pia.request("DELETE", `/assets/${anker.id}`);
  expect(purged.status, JSON.stringify(purged.body)).toBe(200);
  expect(purged.body).toEqual({ blobs: 1 });
  expect(await t.blobs.has(sha)).toBe(false);
  expect((await t.api("GET", `/assets/${anker.id}`)).status).toBe(404);
});

test("ein Asset im Spiel: 409 `in_game` beim Ablegen und beim Vorschlag", async () => {
  const { anker, anna, agent } = await setup();
  await anna.request("PUT", "/projects/space-boys/usage", {
    entries: [{ asset: "anker", version: 1, path: "anker.png" }],
  });
  const trash = await anna.request("POST", `/assets/${anker.id}/trash`);
  expect([trash.status, trash.body.error.code]).toEqual([409, "in_game"]);
  const suggest = await agent.request("PUT", `/assets/${anker.id}/deletion-suggestion`, {
    reason: "weg",
  });
  expect([suggest.status, suggest.body.error.code]).toEqual([409, "in_game"]);
});

test("nach Ablauf der Frist räumt der Lauf des Aufräumers den Papierkorb", async () => {
  const { t, anker, sha, anna } = await setup();
  await anna.request("POST", `/assets/${anker.id}/trash`);
  const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
  const pruner = createAuditPruner({
    db: t.db,
    logger: pino({ level: "silent" }),
    now: () => later,
    trash: { blobs: t.blobs, days: 30 },
  });
  await pruner.run();
  expect((await t.api("GET", `/assets/${anker.id}`)).status).toBe(404);
  expect(await t.blobs.has(sha)).toBe(false);
  const audit = await t.api("GET", "/audit?action=asset.purged");
  expect(audit.body.items[0].details).toMatchObject({ reason: "deadline" });
});
