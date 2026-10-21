// Hooks des Audit-Logs für Projekte, Assets, Tags und `createVersions` (#181, ADR 0018): No-ops schreiben nichts, eine
// echte Änderung genau die Zeilen ihres Vorgangs. Die Szenarien je Route stehen in apps/server/src/audit-content.test.ts.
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

describe("ohne Kontext", () => {
  test("schreibt keine Funktion etwas (Skripte, Tests)", () => {
    const project = createProject(db, { name: "Space Boys" });
    const asset = createAsset(db, { project: project.id, name: "Anker", tags: ["a"] });
    updateProject(db, project.id, { name: "Neu" });
    setProjectArchived(db, project.id, true);
    updateAsset(db, asset.id, { name: "Neu" });
    setAssetArchived(db, asset.id, true);
    setAssetTags(db, asset.id, ["b"]);
    createVersions(db, { kind: "version", assetId: asset.id, version: version() });
    expect(rows()).toEqual([]);
  });
});

describe("No-ops schreiben nichts", () => {
  test("Projekt: Archivieren eines archivierten, PATCH mit unveränderten Werten, leerer PATCH", () => {
    const project = createProject(db, { name: "Space Boys", description: "x" });
    setProjectArchived(db, project.id, true, audit);
    const before = rows().length;
    setProjectArchived(db, project.id, true, audit);
    updateProject(
      db,
      project.id,
      { name: "Space Boys", slug: project.slug, description: "x" },
      audit,
    );
    updateProject(db, project.id, {}, audit);
    setProjectArchived(db, project.id, false, audit);
    setProjectArchived(db, project.id, false, audit);
    expect(actions().slice(before)).toEqual(["project.unarchived"]);
  });

  test("Asset: Archivieren eines archivierten, PATCH mit unveränderten Werten, gleiche Tags, eigenes Projekt", () => {
    const project = createProject(db, { name: "Space Boys" });
    const asset = createAsset(db, {
      project: project.id,
      name: "Anker",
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
      { name: "Anker", slug: asset.slug, type: "image", description: "d" },
      audit,
    );
    setAssetTags(db, asset.id, ["A", "b", "a"], audit);
    moveAsset(db, asset.id, project.slug, audit);
    expect(rows()).toEqual([]);
  });
});

describe("Änderungen", () => {
  test("PATCH nennt nur geänderte Felder, die Beschreibung nur als `true`", () => {
    const project = createProject(db, { name: "Space Boys", description: "alt" });
    updateProject(db, project.id, { name: "Space Boys", description: "GEHEIM" }, audit);
    const asset = createAsset(db, { project: project.id, name: "Anker" });
    updateAsset(db, asset.id, { name: "Boje", type: "image" }, audit);
    const [p, a] = rows();
    expect(p?.details).toEqual({ description: true });
    expect(a?.details).toEqual({
      name: { from: "Anker", to: "Boje" },
      type: { from: "other", to: "image" },
    });
    expect(JSON.stringify(rows())).not.toContain("GEHEIM");
  });

  test("Tags beim Anlegen schreiben nur `asset.created`; geänderte Tags gekürzt mit Zählern", () => {
    const project = createProject(db, { name: "Space Boys" });
    const asset = createAsset(db, { project: project.id, name: "Anker", tags: ["alt"] }, audit);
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

  test("Verschieben: zwei Zeilen, `out` im Quell-, `in` im Zielprojekt", () => {
    const from = createProject(db, { name: "Quelle" });
    const to = createProject(db, { name: "Ziel" });
    createAsset(db, { project: to.id, name: "Anker" });
    const asset = createAsset(db, { project: from.id, name: "Anker" });
    moveAsset(db, asset.id, to.id, audit);
    const [out, into] = rows();
    expect([out?.projectId, out?.targetRef, out?.details]).toEqual([
      from.id,
      "quelle/anker",
      expect.objectContaining({ direction: "out", slugBefore: "anker", slugAfter: "anker-2" }),
    ]);
    expect([into?.projectId, into?.targetRef]).toEqual([to.id, "ziel/anker-2"]);
    expect(into?.details).toMatchObject({ direction: "in" });
  });

  test("createVersions: je Ziel genau die Zeilen des Vorgangs", () => {
    const project = createProject(db, { name: "Space Boys" });
    createVersions(
      db,
      { kind: "asset", asset: { project: project.id, name: "Anker" }, version: version() },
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

    const set = createCandidateSet(db, { project: project.id, name: "Lauf" });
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

  test("scheitert das Schreiben der Zeile, scheitert die Änderung", () => {
    const project = createProject(db, { name: "Space Boys" });
    db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_weg");
    expect(() => updateProject(db, project.id, { name: "Neu" }, audit)).toThrow();
    expect(() => createProject(db, { name: "Zwei" }, audit)).toThrow();
    const names = db.select({ name: schema.projects.name }).from(schema.projects).all();
    expect(names).toEqual([{ name: "Space Boys" }]);
  });
});
