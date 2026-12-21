// Storage usage via the API (ADR 0036): who may read it, per project and in total.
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

/** Moonbase and Harbor share a file; Moonbase has one of its own. Pia project admin of Moonbase, Eddi editor. */
async function setup() {
  const t = testApp();
  apps.push(t);
  await t.api("POST", "/projects", { name: "Moonbase" });
  await t.api("POST", "/projects", { name: "Harbor" });
  const own = await t.upload("anchor", "image/png");
  const shared = await t.upload("shared", "image/png");
  await t.upload("loose");
  const files = (sha256: string) => ({ files: [{ path: "a.png", sha256, role: "main" }] });
  const anchor = (
    await t.api("POST", "/assets", { project: "moonbase", name: "Anchor", version: files(own) })
  ).body;
  await t.api("POST", `/assets/${anchor.id}/versions`, files(shared));
  await t.api("POST", "/assets", { project: "harbor", name: "Rope", version: files(shared) });
  const pia = t.user("pia", { projects: { moonbase: "project_admin" } });
  const eddi = t.user("eddi", { projects: { moonbase: "editor" } });
  return { t, pia, eddi };
}

test("a project admin reads their project's numbers; editors and tokens do not", async () => {
  const { t, pia, eddi } = await setup();
  const mine = await pia.request("GET", "/projects/moonbase/storage");
  expect(mine.status, JSON.stringify(mine.body)).toBe(200);
  expect(mine.body).toMatchObject({
    slug: "moonbase",
    assets: 1,
    files: 2,
    inUseBytes: 12,
    inTrashBytes: 0,
    archivedAt: null,
  });
  expect((await pia.request("GET", "/projects/harbor/storage")).status).toBe(404);
  const editor = await eddi.request("GET", "/projects/moonbase/storage");
  expect([editor.status, editor.body.error.code]).toEqual([403, "insufficient_role"]);
  const token = await t.token(pia.id).request("GET", "/projects/moonbase/storage");
  expect([token.status, token.body.error.code]).toEqual([403, "token_not_allowed"]);
});

test("all projects and the total: global admins and the admin token only", async () => {
  const { t, pia } = await setup();
  const denied = await pia.request("GET", "/storage");
  expect([denied.status, denied.body.error.code]).toEqual([403, "admin_required"]);
  const boss = t.user("boss", { isAdmin: true });
  const token = await t.token(boss.id).request("GET", "/storage");
  expect([token.status, token.body.error.code]).toEqual([403, "token_not_allowed"]);

  const res = await boss.request("GET", "/storage");
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.projects.map((p: { slug: string }) => p.slug)).toEqual(["harbor", "moonbase"]);
  expect(res.body.projects[0]).toMatchObject({ inUseBytes: 6, files: 1 });
  // The shared file counts in both projects, but once in the total; the loose upload only there.
  expect(res.body.total.blobs).toEqual({
    files: 3,
    bytes: 17,
    referencedFiles: 2,
    referencedBytes: 12,
    unreferencedFiles: 1,
    unreferencedBytes: 5,
  });
  expect(res.body.total.databaseBytes).toBeGreaterThan(0);
  expect(res.body.total.bytes).toBe(
    17 + res.body.total.uploadsBytes + res.body.total.databaseBytes,
  );
  if (res.body.total.volume) {
    expect(res.body.total.volume.sizeBytes).toBeGreaterThanOrEqual(res.body.total.volume.freeBytes);
  }
  expect((await t.api("GET", "/storage")).status).toBe(200);
});
