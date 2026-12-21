// Deleting an archived project for good (ADR 0035): the cascade, other projects untouched, shared and own blobs.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import { addHuman, addMember } from "../../test/humans.ts";
import type { AuditContext } from "../index.ts";
import {
  addCandidates,
  addGeneratedRendition,
  createApiToken,
  createAsset,
  createCandidateSet,
  createComment,
  createInvitation,
  createProject,
  createShareLink,
  createVersion,
  type Db,
  deleteProject,
  getProject,
  openDb,
  projectDeletionPreview,
  registerBlob,
  schema,
  setNeeded,
  setProjectArchived,
  setProjectSeen,
  syncUsage,
} from "./index.ts";

const audit: AuditContext = {
  auth: "session",
  actorId: null,
  tokenId: null,
  via: "direct",
  requestId: "req-1",
};

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-project-deletion-")), "data"));
});

const SHARED = "a".repeat(64);
const OWN = "b".repeat(64);
const THUMB = "c".repeat(64);
const ELSEWHERE = "d".repeat(64);
const main = (sha256: string) => [{ path: "x.png", sha256, role: "main" as const }];

/** Moonbase (to delete) and Harbor (stays), sharing blob a; b and c belong only to Moonbase, d only to Harbor. */
function seed() {
  const ed = addHuman(db, "ed");
  const moon = createProject(db, { name: "Moonbase" });
  const harbor = createProject(db, { name: "Harbor" });
  addMember(db, moon.id, ed, "project_admin");
  addMember(db, harbor.id, ed, "editor");
  registerBlob(db, { sha256: SHARED, size: 10, mime: "image/png" }, { userId: ed.id });
  registerBlob(db, { sha256: OWN, size: 100, mime: "image/png" }, { userId: ed.id });
  registerBlob(db, { sha256: THUMB, size: 1000, mime: "image/webp" });
  registerBlob(db, { sha256: ELSEWHERE, size: 5, mime: "image/png" });

  const anchor = createAsset(db, { project: moon.id, name: "Anchor" });
  const v1 = createVersion(db, { assetId: anchor.id, files: main(SHARED) });
  createVersion(db, { assetId: anchor.id, files: main(OWN) });
  addGeneratedRendition(db, v1.id, "thumb", THUMB, "image/webp");
  const set = createCandidateSet(db, {
    project: moon.id,
    name: "Anchor, Run 1",
    target: anchor.id,
  });
  addCandidates(db, set.id, [{ files: main(OWN) }]);
  const comment = createComment(db, ed.actor, { assetId: anchor.id, body: "Hi @ed" });
  createComment(db, ed.actor, { assetId: anchor.id, body: "Reply", parentId: comment.id });
  createShareLink(db, { assetId: anchor.id, createdBy: ed.id });
  syncUsage(db, moon.slug, [{ asset: "anchor", version: 2, path: "anchor.png" }]);
  const buoy = createAsset(db, { project: moon.id, name: "Buoy" });
  createVersion(db, { assetId: buoy.id, files: main(OWN) });
  setNeeded(db, buoy.id, { purpose: "itch page", by: ed.id });
  setProjectSeen(db, ed.id, moon.id, new Date());

  const rope = createAsset(db, { project: harbor.id, name: "Rope" });
  createVersion(db, { assetId: rope.id, files: main(SHARED) });
  createVersion(db, { assetId: rope.id, files: main(ELSEWHERE) });
  createComment(db, ed.actor, { assetId: rope.id, body: "Stays" });

  const onlyMoon = createApiToken(db, {
    userId: ed.id,
    name: "moon",
    scopes: ["read"],
    projects: [moon.id],
  }).apiToken;
  const both = createApiToken(db, {
    userId: ed.id,
    name: "both",
    scopes: ["read"],
    projects: [moon.id, harbor.id],
  }).apiToken;
  const all = createApiToken(db, { userId: ed.id, name: "all", scopes: ["read"] }).apiToken;
  const invitation = createInvitation(db, {
    createdBy: ed.id,
    memberships: [
      { project: moon.id, role: "viewer" },
      { project: harbor.id, role: "viewer" },
    ],
  }).invitation;
  return { ed, moon, harbor, anchor, rope, onlyMoon, both, all, invitation };
}

const countWhere = (table: string, where = "1") =>
  db.get<{ n: number }>(sql.raw(`SELECT count(*) AS n FROM ${table} WHERE ${where}`))?.n ?? 0;

test("the preview counts what goes, names assets in game and needed, and only the project's own files", () => {
  const { moon } = seed();
  expect(projectDeletionPreview(db, moon.slug)).toEqual({
    assets: 2,
    candidateSets: 1,
    versions: 4,
    comments: 2,
    guestLinks: 1,
    members: 1,
    inGame: { count: 1, assets: [{ slug: "anchor", name: "Anchor" }] },
    needed: { count: 1, assets: [{ slug: "buoy", name: "Buoy", purpose: "itch page" }] },
    files: 2,
    bytes: 1100,
  });
});

test("only archived projects, only with the slug as confirmation", () => {
  const { moon } = seed();
  expect(() => deleteProject(db, moon.id, moon.slug)).toThrowError(
    expect.objectContaining({ code: "conflict", reason: "project_not_archived" }),
  );
  setProjectArchived(db, moon.id, true);
  expect(() => deleteProject(db, moon.id, "moon")).toThrowError(
    expect.objectContaining({ code: "invalid", reason: "confirm_mismatch" }),
  );
  expect(getProject(db, moon.id).name).toBe("Moonbase");
});

test("deletes everything of the project, keeps the other project, shared blobs and the audit trail", () => {
  const s = seed();
  setProjectArchived(db, s.moon.id, true, audit);
  const result = deleteProject(db, s.moon.slug, s.moon.slug, audit);

  // Own blobs are freed (rows gone, uploader rows too); the shared one and Harbor's stay.
  expect(result.blobs.sort()).toEqual([OWN, THUMB]);
  expect(result.tokensRevoked).toBe(1);
  const blobs = db.select({ sha: schema.blobs.sha256 }).from(schema.blobs).all();
  expect(blobs.map((b) => b.sha).sort()).toEqual([SHARED, ELSEWHERE]);
  expect(countWhere("blob_uploaders", `sha256 = '${OWN}'`)).toBe(0);
  expect(countWhere("blob_uploaders", `sha256 = '${SHARED}'`)).toBe(1);

  // Nothing of Moonbase is left.
  expect(() => getProject(db, s.moon.id)).toThrowError(
    expect.objectContaining({ code: "not_found" }),
  );
  expect(countWhere("assets", `project_id = '${s.moon.id}'`)).toBe(0);
  for (const table of ["project_members", "project_seen", "usage"]) {
    expect(countWhere(table, `project_id = '${s.moon.id}'`), table).toBe(0);
  }
  expect(countWhere("versions")).toBe(2);
  expect(countWhere("comments")).toBe(1);
  expect(countWhere("comment_mentions")).toBe(0);
  expect(countWhere("candidates")).toBe(0);
  expect(countWhere("share_links")).toBe(0);
  expect(countWhere("status_changes", `asset_id = '${s.anchor.id}'`)).toBe(0);
  expect(countWhere("search_docs")).toBe(1);
  expect(countWhere("renditions")).toBe(0);
  expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

  // Harbor is untouched.
  expect(getProject(db, s.harbor.id).name).toBe("Harbor");
  expect(countWhere("versions", `asset_id = '${s.rope.id}'`)).toBe(2);
  expect(countWhere("project_members", `project_id = '${s.harbor.id}'`)).toBe(1);

  // Tokens: the one only for Moonbase is revoked (never "all projects"), the other narrowed, the open one unchanged.
  const token = (id: string) =>
    db.select().from(schema.apiTokens).where(eq(schema.apiTokens.id, id)).get();
  expect(token(s.onlyMoon.id)?.revokedAt).toBeInstanceOf(Date);
  expect(token(s.onlyMoon.id)?.projectIds).toEqual([s.moon.id]);
  expect(token(s.both.id)?.projectIds).toEqual([s.harbor.id]);
  expect(token(s.both.id)?.revokedAt).toBeNull();
  expect(token(s.all.id)?.projectIds).toEqual([]);
  // The invitation keeps only Harbor.
  const link = db
    .select()
    .from(schema.accountLinks)
    .where(eq(schema.accountLinks.id, s.invitation.id))
    .get();
  expect(link?.memberships).toEqual([{ projectId: s.harbor.id, role: "viewer" }]);

  // One `project.deleted` with the snapshot; the earlier `project.archived` stays.
  const events = db
    .select()
    .from(schema.auditEvents)
    .where(eq(schema.auditEvents.projectId, s.moon.id))
    .all();
  expect(events.map((e) => e.action)).toEqual(["project.archived", "project.deleted"]);
  expect(events[1]?.targetRef).toBe("moonbase");
  expect(events[1]?.details).toMatchObject({
    name: "Moonbase",
    slug: "moonbase",
    assets: 2,
    candidateSets: 1,
    versions: 4,
    inGame: 1,
    needed: 1,
    files: 2,
    bytes: 1100,
    tokensRevoked: 1,
    tokensNarrowed: 1,
    invitations: 1,
  });

  // The slug is free again.
  expect(createProject(db, { name: "Moonbase" }).slug).toBe("moonbase");
});

test("a set in another project whose target was in the deleted project keeps its candidates", () => {
  const ed = addHuman(db, "ed");
  const moon = createProject(db, { name: "Moonbase" });
  const harbor = createProject(db, { name: "Harbor" });
  addMember(db, harbor.id, ed, "editor");
  registerBlob(db, { sha256: OWN, size: 1, mime: "image/png" });
  const anchor = createAsset(db, { project: moon.id, name: "Anchor" });
  createVersion(db, { assetId: anchor.id, files: main(OWN) });
  const set = createCandidateSet(db, { project: moon.id, name: "Run", target: anchor.id });
  addCandidates(db, set.id, [{ files: main(OWN) }]);
  // The set moves to Harbor; its target stays in Moonbase.
  db.update(schema.assets).set({ projectId: harbor.id }).where(eq(schema.assets.id, set.id)).run();
  setProjectArchived(db, moon.id, true);
  const result = deleteProject(db, moon.id, moon.slug);
  expect(result.blobs).toEqual([]);
  const left = db.select().from(schema.assets).where(eq(schema.assets.id, set.id)).get();
  expect(left?.setTargetId).toBeNull();
  expect(countWhere("candidates")).toBe(1);
});
