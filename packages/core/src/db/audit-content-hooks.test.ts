// Audit log hooks for versions, status, candidate sets and comments (ADR 0018): no-ops write nothing, a real change
// exactly the row of its operation. The scenarios per route are in apps/server/src/audit-content.test.ts.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asc } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman, addMember } from "../../test/humans.ts";
import type { AuditContext } from "../index.ts";
import { createVersions, promote } from "../versions.ts";
import {
  createCandidateSet,
  createComment,
  createProject,
  type Db,
  decideSet,
  deleteComment,
  getCandidateSet,
  getVersion,
  makeVersionCurrent,
  openDb,
  registerBlob,
  reopenComment,
  resolveComment,
  schema,
  setVersionStatus,
  updateComment,
  updateVersion,
} from "./index.ts";

const audit: AuditContext = {
  auth: "admin",
  actorId: null,
  tokenId: null,
  via: "direct",
  requestId: "req-205",
};
const admin = { userId: null, mayModerate: true, audit };

let db: Db;
const rows = () => db.select().from(schema.auditEvents).orderBy(asc(schema.auditEvents.id)).all();

beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-audit-content-")), "data"));
});

function blob(content: string) {
  const sha256 = content.padEnd(64, "0").slice(0, 64);
  registerBlob(db, { sha256, size: content.length, mime: "image/png" });
  return sha256;
}

const version = (extra: Record<string, unknown> = {}) => ({
  files: [{ path: "a.png", sha256: blob("ab"), role: "main" as const }],
  ...extra,
});

/** Project `moonbase` with asset `anchor` (one version with note and metadata) and set `run` with three candidates. */
function fixture() {
  const project = createProject(db, { name: "Moonbase" });
  const { asset } = createVersions(db, {
    kind: "asset",
    asset: { project: project.id, name: "Anchor" },
    version: version({ note: "n", metadata: { color: "red" } }),
  });
  const set = createCandidateSet(db, { project: project.id, name: "Run" });
  const { candidates } = createVersions(db, {
    kind: "candidates",
    setId: set.id,
    candidates: [version(), version(), version()],
  });
  return { project, asset, set, candidates };
}

describe("without a context", () => {
  test("none of the functions writes anything", () => {
    const { asset, set, candidates } = fixture();
    const user = addHuman(db, "alex");
    updateVersion(db, asset.id, 1, { note: "new" });
    createVersions(db, { kind: "version", assetId: asset.id, version: version() });
    makeVersionCurrent(db, asset.id, 1);
    setVersionStatus(db, { userId: null }, asset.id, 1, { status: "review" });
    const c = createComment(db, user.actor, { assetId: asset.id, body: "x" });
    updateComment(db, { userId: null, mayModerate: true }, c.id, "y");
    resolveComment(db, user.actor, c.id);
    reopenComment(db, user.actor, c.id);
    deleteComment(db, user.actor, c.id);
    decideSet(db, { userId: null }, set.id, { kind: "none" });
    promote(db, { userId: null }, set.id, {
      ids: [candidates[0]?.id ?? ""],
      target: { kind: "new-asset", name: "Buoy" },
    });
    createCandidateSet(db, { project: set.projectId, name: "Two" });
    expect(rows()).toEqual([]);
  });
});

describe("No-ops write nothing", () => {
  test("version: same note and metadata, empty patch, current version", () => {
    const { asset } = fixture();
    updateVersion(db, asset.id, 1, { note: "n", metadata: { color: "red" } }, audit);
    updateVersion(db, asset.id, 1, {}, audit);
    makeVersionCurrent(db, asset.id, 1, audit);
    expect(rows()).toEqual([]);
  });

  test("status: same status, also rejected again with the same reason", () => {
    const { asset } = fixture();
    setVersionStatus(db, admin, asset.id, 1, { status: "draft" });
    setVersionStatus(db, admin, asset.id, 1, { status: "rejected", reason: "too dark" });
    const before = rows().length;
    setVersionStatus(db, admin, asset.id, 1, { status: "rejected", reason: "too dark" });
    setVersionStatus(db, admin, asset.id, 1, { status: "rejected" });
    expect(rows().length).toBe(before);
  });

  test("comment: same text, own text, reopening an open comment", () => {
    const { asset } = fixture();
    const author = addHuman(db, "bot", { kind: "agent" });
    const c = createComment(db, author.actor, { assetId: asset.id, body: "x" });
    updateComment(db, admin, c.id, "x");
    updateComment(db, { ...author.actor, audit }, c.id, "changed by myself");
    reopenComment(db, admin, c.id);
    expect(rows()).toEqual([]);
  });
});

describe("Changes", () => {
  test("`version.updated` names only the changed fields, never the content", () => {
    const { asset } = fixture();
    updateVersion(db, asset.id, 1, { note: "SECRET", metadata: { color: "red" } }, audit);
    updateVersion(db, asset.id, 1, { note: "SECRET", metadata: { color: "SECRET" } }, audit);
    expect(rows().map((r) => [r.action, r.targetRef, r.details])).toEqual([
      ["version.updated", "moonbase/anchor@1", { number: 1, fields: ["note"] }],
      ["version.updated", "moonbase/anchor@1", { number: 1, fields: ["metadata"] }],
    ]);
    expect(JSON.stringify(rows())).not.toContain("SECRET");
  });

  test("`version.updated` names `metadata.auto` when only what the server read was overwritten (#23)", () => {
    const { asset } = fixture();
    updateVersion(db, asset.id, 1, { metadata: { color: "red" } }, audit);
    const before = rows().length;
    updateVersion(db, asset.id, 1, { metadata: { color: "red", auto: { width: 3 } } }, audit);
    // The same value again is no change.
    updateVersion(db, asset.id, 1, { metadata: { color: "red", auto: { width: 3 } } }, audit);
    expect(
      rows()
        .slice(before)
        .map((r) => r.details),
    ).toEqual([{ number: 1, fields: ["metadata.auto"] }]);
  });

  test("`version.made_current` with the previous number", () => {
    const { asset } = fixture();
    createVersions(db, { kind: "version", assetId: asset.id, version: version() });
    makeVersionCurrent(db, asset.id, 1, audit);
    expect(rows().map((r) => r.details)).toEqual([{ number: 1, previousNumber: 2 }]);
  });

  test("`version.status_changed` refers to the history row, without the reason", () => {
    const { asset } = fixture();
    setVersionStatus(db, admin, asset.id, 1, { status: "rejected", reason: "SECRET" });
    const change = db.select().from(schema.statusChanges).get();
    expect(rows().map((r) => [r.action, r.details])).toEqual([
      [
        "version.status_changed",
        { number: 1, from: "draft", to: "rejected", statusChangeId: change?.id },
      ],
    ]);
    expect(JSON.stringify(rows())).not.toContain("SECRET");
  });

  test("comments: editing someone else's, reopening, deleting with replies", () => {
    const { asset } = fixture();
    const bot = addHuman(db, "bot", { kind: "agent" });
    const pia = addHuman(db, "pia");
    addMember(db, "moonbase", pia.id, "editor");
    const c = createComment(db, bot.actor, { assetId: asset.id, body: "x" });
    createComment(db, pia.actor, { assetId: asset.id, body: "a", parentId: c.id });
    createComment(db, bot.actor, { assetId: asset.id, body: "b", parentId: c.id });
    updateComment(db, admin, c.id, "different");
    resolveComment(db, pia.actor, c.id);
    reopenComment(db, admin, c.id);
    deleteComment(db, admin, c.id);
    expect(rows().map((r) => [r.action, r.targetType, r.targetId, r.targetRef, r.details])).toEqual(
      [
        [
          "comment.edited_by_other",
          "comment",
          c.id,
          "moonbase/anchor",
          { assetId: asset.id, authorId: bot.id, authorHandle: "bot" },
        ],
        [
          "comment.reopened",
          "comment",
          c.id,
          "moonbase/anchor",
          { assetId: asset.id, previousResolvedById: pia.id },
        ],
        [
          "comment.deleted",
          "comment",
          c.id,
          "moonbase/anchor",
          { assetId: asset.id, version: 1, authorId: bot.id, authorHandle: "bot", replies: 2 },
        ],
      ],
    );
  });

  test("sets: creating with a provenance chain; the decision names reasons, never the note", () => {
    const { project, set } = fixture();
    const user = addHuman(db, "alex");
    decideSet(db, { ...user.actor, audit }, set.id, {
      kind: "none",
      reasons: ["detail", "style"],
      note: "SECRET",
    });
    createCandidateSet(
      db,
      {
        project: project.id,
        name: "Run 2",
        provenance: { derivedFrom: [{ ref: "moonbase/run", number: 3 }] },
      },
      audit,
    );
    expect(rows().map((r) => [r.action, r.details])).toEqual([
      // In the order of `OUTCOME_REASONS`.
      ["set.decided", { kind: "none", number: null, reasons: ["style", "detail"] }],
      ["candidate_set.created", { name: "Run 2", derivedFrom: 1 }],
    ]);
    expect(JSON.stringify(rows())).not.toContain("SECRET");
  });

  test("keeping: the new asset (`asset.created`) and one row on the set", () => {
    const { set, candidates } = fixture();
    const [first, , third] = candidates.map((c) => c.id);
    promote(db, { userId: null, audit }, set.id, {
      ids: [third ?? "", first ?? ""],
      target: { kind: "new-asset", name: "Buoy" },
    });
    const buoy = rows()[0]?.targetId;
    expect(rows().map((r) => [r.action, r.targetRef, r.details])).toEqual([
      ["asset.created", "moonbase/buoy", { name: "Buoy", type: "other" }],
      [
        "candidates.promoted",
        "moonbase/run",
        {
          numbers: [3, 1],
          target: { assetId: buoy, ref: "moonbase/buoy", isNew: true },
          versionNumbers: [1, 2],
        },
      ],
    ]);
  });

  test("if writing the row fails, the change fails", () => {
    const { asset, set } = fixture();
    db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_weg");
    expect(() => setVersionStatus(db, admin, asset.id, 1, { status: "review" })).toThrow();
    expect(() => updateVersion(db, asset.id, 1, { note: "new" }, audit)).toThrow();
    expect(() => decideSet(db, { userId: null, audit }, set.id, { kind: "none" })).toThrow();
    expect([getVersion(db, asset.id, 1).status, getVersion(db, asset.id, 1).note]).toEqual([
      "draft",
      "n",
    ]);
    expect(getCandidateSet(db, set.id).decision).toBeNull();
    expect(db.select().from(schema.statusChanges).all()).toEqual([]);
  });
});
