// Deleting an archived project for good via the API (ADR 0035): who may, the guards, files and the free slug.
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

/** Moonbase with "Anchor" (own file and a file shared with Harbor's "Rope"); Pia project admin, Eddi editor. */
async function setup() {
  const t = testApp();
  apps.push(t);
  await t.api("POST", "/projects", { name: "Moonbase" });
  await t.api("POST", "/projects", { name: "Harbor" });
  const own = await t.upload("anchor", "image/png");
  const shared = await t.upload("shared", "image/png");
  const files = (sha256: string) => ({ files: [{ path: "a.png", sha256, role: "main" }] });
  const anchor = (
    await t.api("POST", "/assets", { project: "moonbase", name: "Anchor", version: files(own) })
  ).body;
  await t.api("POST", `/assets/${anchor.id}/versions`, files(shared));
  await t.api("POST", "/assets", { project: "harbor", name: "Rope", version: files(shared) });
  const pia = t.user("pia", { projects: { moonbase: "project_admin" } });
  const eddi = t.user("eddi", { projects: { moonbase: "editor" } });
  return { t, anchor, own, shared, pia, eddi };
}

const confirm = { confirm: "moonbase" };

test("tokens never, editors not, not archived 409, wrong confirmation 422", async () => {
  const { t, pia, eddi } = await setup();
  for (const client of [t.token(pia.id), t.token(t.agent("bot").id)]) {
    for (const [method, path] of [
      ["DELETE", "/projects/moonbase"],
      ["GET", "/projects/moonbase/deletion-preview"],
    ] as const) {
      const res = await client.request(method, path, method === "DELETE" ? confirm : undefined);
      expect([res.status, res.body.error.code]).toEqual([403, "token_not_allowed"]);
    }
  }
  const editor = await eddi.request("DELETE", "/projects/moonbase", confirm);
  expect([editor.status, editor.body.error.code]).toEqual([403, "insufficient_role"]);
  expect((await eddi.request("GET", "/projects/moonbase/deletion-preview")).status).toBe(403);

  const active = await pia.request("DELETE", "/projects/moonbase", confirm);
  expect([active.status, active.body.error.code]).toEqual([409, "project_not_archived"]);
  await pia.request("POST", "/projects/moonbase/archive");
  const wrong = await pia.request("DELETE", "/projects/moonbase", { confirm: "Moonbase" });
  expect([wrong.status, wrong.body.error.code]).toEqual([422, "confirm_mismatch"]);
  expect((await pia.request("DELETE", "/projects/moonbase")).status).toBe(400);
  expect((await t.api("GET", "/projects/moonbase")).status).toBe(200);
});

test("a project admin previews and deletes: own files go, shared ones stay, the slug is free again", async () => {
  const { t, anchor, own, shared, pia } = await setup();
  await pia.request("POST", "/projects/moonbase/archive");
  const preview = await pia.request("GET", "/projects/moonbase/deletion-preview");
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  expect(preview.body).toMatchObject({ assets: 1, versions: 2, files: 1, bytes: 6, members: 2 });

  const deleted = await pia.request("DELETE", "/projects/moonbase", confirm);
  expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
  expect(deleted.body).toMatchObject({ assets: 1, versions: 2, blobs: 1, tokensRevoked: 0 });
  expect(await t.blobs.has(own)).toBe(false);
  expect(await t.blobs.has(shared)).toBe(true);
  expect((await t.api("GET", "/projects/moonbase")).status).toBe(404);
  expect((await t.api("GET", `/assets/${anchor.id}`)).status).toBe(404);
  expect((await t.api("GET", "/assets?project=harbor")).body.items).toHaveLength(1);

  // The audit log keeps the entry with name and slug; the project's link is gone (`slug: null`).
  const audit = await t.api("GET", "/audit?action=project.deleted");
  expect(audit.body.items[0]).toMatchObject({
    action: "project.deleted",
    project: { slug: null },
    details: { name: "Moonbase", slug: "moonbase" },
  });
  expect((await t.api("POST", "/projects", { name: "Moonbase" })).body.slug).toBe("moonbase");
});

test("the admin token and a global admin may; a token restricted to the project is revoked", async () => {
  const { t, pia } = await setup();
  const piaToken = t.token(pia.id, { projects: ["moonbase"] });
  await t.api("POST", "/projects/moonbase/archive");
  const deleted = await t.api("DELETE", "/projects/moonbase", confirm);
  expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
  expect(deleted.body.tokensRevoked).toBe(1);
  expect((await piaToken.request("GET", "/projects")).status).toBe(401);

  const boss = t.user("boss", { isAdmin: true });
  await boss.request("POST", "/projects/harbor/archive");
  const second = await boss.request("DELETE", "/projects/harbor", { confirm: "harbor" });
  expect(second.status, JSON.stringify(second.body)).toBe(200);
});
