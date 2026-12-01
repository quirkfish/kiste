// Audit log hooks for projects, assets, tags and `createVersions` (ADR 0018): no-ops write nothing, a real change exactly
// the rows of its operation. The scenarios per route are in apps/server/src/audit-content.test.ts.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asc } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import type { AuditContext } from "../index.ts";
import { createVersions } from "../versions.ts";
import {
  createAsset,
  createCandidateSet,
  createProject,
  type Db,
  moveAsset,
  openDb,
  registerBlob,
  schema,
  setAssetArchived,
  setAssetTags,
  setProjectArchived,
  updateAsset,
  updateProject,
} from "./index.ts";

const audit: AuditContext = {
  auth: "admin",
  actorId: null,
  tokenId: null,
  via: "direct",
  requestId: "req-1",
};

let db: Db;
const rows = () => db.select().from(schema.auditEvents).orderBy(asc(schema.auditEvents.id)).all();
const actions = () => rows().map((r) => r.action);

beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-audit-hooks-")), "data"));
});

function blob(content: string) {
  const sha256 = content.padEnd(64, "0").slice(0, 64);
  registerBlob(db, { sha256, size: content.length, mime: "image/png" });
  return sha256;
}

const version = (path = "a.png") => ({
  files: [{ path, sha256: blob("ab"), role: "main" as const }],
});

describe("without a context", () => {
  test("no function writes anything (scripts, tests)", () => {
    const project = createProject(db, { name: "Moonbase" });
    const asset = createAsset(db, { project: project.id, name: "Anchor", tags: ["a"] });
    updateProject(db, project.id, { name: "New" });
    setProjectArchived(db, project.id, true);
    updateAsset(db, asset.id, { name: "New" });
    setAssetArchived(db, asset.id, true);
    setAssetTags(db, asset.id, ["b"]);
    createVersions(db, { kind: "version", assetId: asset.id, version: version() });
    expect(rows()).toEqual([]);
  });
});

describe("No-ops write nothing", () => {
  test("project: archiving an archived one, PATCH with unchanged values, empty PATCH", () => {
    const project = createProject(db, { name: "Moonbase", description: "x" });
    setProjectArchived(db, project.id, true, audit);
    const before = rows().length;
    setProjectArchived(db, project.id, true, audit);
    updateProject(
      db,
      project.id,
      { name: "Moonbase", slug: project.slug, description: "x" },
      audit,
    );
    updateProject(db, project.id, {}, audit);
    setProjectArchived(db, project.id, false, audit);
    setProjectArchived(db, project.id, false, audit);
    expect(actions().slice(before)).toEqual(["project.unarchived"]);
  });

  test("asset: archiving an archived one, PATCH with unchanged values, same tags, own project", () => {
    const project = createProject(db, { name: "Moonbase" });
    const asset = createAsset(db, {
      project: project.id,
      name: "Anchor",
      type: "image",
      description: "d",
      tags: ["b", "a"],
    });
    setAssetArchived(db, asset.id, true);
    setAssetArchived(db, asset.id, true, audit);
    setAssetArchived(db, asset.id, false);
    setAssetArchived(db, asset.id, false, audit);
    updateAsset(
      db,
      asset.id,
      { name: "Anchor", slug: asset.slug, type: "image", description: "d" },
      audit,
    );
    setAssetTags(db, asset.id, ["A", "b", "a"], audit);
    moveAsset(db, asset.id, project.slug, audit);
    expect(rows()).toEqual([]);
  });
});

describe("Changes", () => {
  test("PATCH names only changed fields, the description only as `true`", () => {
    const project = createProject(db, { name: "Moonbase", description: "alt" });
    updateProject(db, project.id, { name: "Moonbase", description: "SECRET" }, audit);
    const asset = createAsset(db, { project: project.id, name: "Anchor" });
    updateAsset(db, asset.id, { name: "Buoy", type: "image" }, audit);
    const [p, a] = rows();
    expect(p?.details).toEqual({ description: true });
    expect(a?.details).toEqual({
      name: { from: "Anchor", to: "Buoy" },
      type: { from: "other", to: "image" },
    });
    expect(JSON.stringify(rows())).not.toContain("SECRET");
  });

  test("tags on creation write only `asset.created`; changed tags cut with counters", () => {
    const project = createProject(db, { name: "Moonbase" });
    const asset = createAsset(db, { project: project.id, name: "Anchor", tags: ["alt"] }, audit);
    expect(actions()).toEqual(["asset.created"]);
    const many = Array.from({ length: 12 }, (_, i) => `t${String(i).padStart(2, "0")}`);
    setAssetTags(db, asset.id, many, audit);
    expect(rows()[1]?.details).toEqual({
      added: many.slice(0, 10),
      removed: ["alt"],
      addedCount: 12,
      removedCount: 1,
    });
  });

  test("moving: two rows, `out` in the source, `in` in the target project", () => {
    const from = createProject(db, { name: "Source" });
    const to = createProject(db, { name: "Target" });
    createAsset(db, { project: to.id, name: "Anchor" });
    const asset = createAsset(db, { project: from.id, name: "Anchor" });
    moveAsset(db, asset.id, to.id, audit);
    const [out, into] = rows();
    expect([out?.projectId, out?.targetRef, out?.details]).toEqual([
      from.id,
      "source/anchor",
      expect.objectContaining({ direction: "out", slugBefore: "anchor", slugAfter: "anchor-2" }),
    ]);
    expect([into?.projectId, into?.targetRef]).toEqual([to.id, "target/anchor-2"]);
    expect(into?.details).toMatchObject({ direction: "in" });
  });

  test("createVersions: per target exactly the rows of the operation", () => {
    const project = createProject(db, { name: "Moonbase" });
    createVersions(
      db,
      { kind: "asset", asset: { project: project.id, name: "Anchor" }, version: version() },
      undefined,
      audit,
    );
    expect(actions()).toEqual(["asset.created", "version.created"]);
    expect(rows()[1]?.details).toEqual({
      number: 1,
      mainPath: "a.png",
      sha256: blob("ab"),
      size: 2,
    });

    const set = createCandidateSet(db, { project: project.id, name: "Run" });
    const start = rows().length;
    createVersions(db, { kind: "version", assetId: set.id, version: version() }, undefined, audit);
    createVersions(
      db,
      {
        kind: "candidates",
        setId: set.id,
        candidates: Array.from({ length: 100 }, () => version()),
      },
      undefined,
      audit,
    );
    const added = rows().slice(start);
    expect(added.map((r) => [r.action, r.targetId, r.details])).toEqual([
      ["candidates.added", set.id, { count: 1, firstNumber: 1, lastNumber: 1 }],
      ["candidates.added", set.id, { count: 100, firstNumber: 2, lastNumber: 101 }],
    ]);
  });

  test("if writing the row fails, the change fails", () => {
    const project = createProject(db, { name: "Moonbase" });
    db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_weg");
    expect(() => updateProject(db, project.id, { name: "New" }, audit)).toThrow();
    expect(() => createProject(db, { name: "Two" }, audit)).toThrow();
    const names = db.select({ name: schema.projects.name }).from(schema.projects).all();
    expect(names).toEqual([{ name: "Moonbase" }]);
  });
});
