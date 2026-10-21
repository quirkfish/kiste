// Hooks des Audit-Logs für Versionen, Status, Kandidaten-Sets und Kommentare (#205, ADR 0018): No-ops schreiben nichts,
// eine echte Änderung genau die Zeile ihres Vorgangs. Die Szenarien je Route stehen in
// apps/server/src/audit-content.test.ts.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asc } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman, addMember } from "../../test/humans.ts";
import type { AuditContext } from "../index.ts";
import { createVersions, promote } from "../versions.ts";
import {
  clearCandidateSetOutcome,
  createCandidateSet,
  createComment,
  createProject,
  type Db,
  deleteComment,
  getCandidateSet,
  getVersion,
  makeVersionCurrent,
  markCandidates,
  openDb,
  registerBlob,
  reopenComment,
  resolveComment,
  schema,
  setCandidateSetOutcome,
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

/** Projekt `space-boys` mit Asset `anker` (eine Version mit Notiz und Metadaten) und Set `lauf` mit drei Kandidaten. */
function fixture() {
  const project = createProject(db, { name: "Space Boys" });
  const { asset } = createVersions(db, {
    kind: "asset",
    asset: { project: project.id, name: "Anker" },
    version: version({ note: "n", metadata: { farbe: "rot" } }),
  });
  const set = createCandidateSet(db, { project: project.id, name: "Lauf" });
  const { candidates } = createVersions(db, {
    kind: "candidates",
    setId: set.id,
    candidates: [version(), version(), version()],
  });
  return { project, asset, set, candidates };
}

describe("ohne Kontext", () => {
  test("schreibt keine der Funktionen etwas", () => {
    const { asset, set, candidates } = fixture();
    const user = addHuman(db, "rainer");
    updateVersion(db, asset.id, 1, { note: "neu" });
    createVersions(db, { kind: "version", assetId: asset.id, version: version() });
    makeVersionCurrent(db, asset.id, 1);
    setVersionStatus(db, { userId: null }, asset.id, 1, { status: "review" });
    const c = createComment(db, user.actor, { assetId: asset.id, body: "x" });
    updateComment(db, { userId: null, mayModerate: true }, c.id, "y");
    resolveComment(db, user.actor, c.id);
    reopenComment(db, user.actor, c.id);
    deleteComment(db, user.actor, c.id);
    setCandidateSetOutcome(db, { userId: null }, set.id, { kind: "none", rejectAll: true });
    clearCandidateSetOutcome(db, set.id);
    promote(db, { userId: null }, set.id, {
      ids: [candidates[0]?.id ?? ""],
      target: { kind: "new-asset", name: "Boje" },
    });
    createCandidateSet(db, { project: set.projectId, name: "Zwei" });
    expect(rows()).toEqual([]);
  });
});

describe("No-ops schreiben nichts", () => {
  test("Version: gleiche Notiz und Metadaten, nur `auto` geändert, leerer Patch, aktuelle Version", () => {
    const { asset } = fixture();
    updateVersion(db, asset.id, 1, { note: "n", metadata: { farbe: "rot" } }, audit);
    updateVersion(db, asset.id, 1, { metadata: { farbe: "rot", auto: { width: 3 } } }, audit);
    updateVersion(db, asset.id, 1, {}, audit);
    makeVersionCurrent(db, asset.id, 1, audit);
    expect(rows()).toEqual([]);
  });

  test("Status: gleicher Status, auch erneut verworfen mit derselben Begründung", () => {
    const { asset } = fixture();
    setVersionStatus(db, admin, asset.id, 1, { status: "draft" });
    setVersionStatus(db, admin, asset.id, 1, { status: "rejected", reason: "zu dunkel" });
    const before = rows().length;
    setVersionStatus(db, admin, asset.id, 1, { status: "rejected", reason: "zu dunkel" });
    setVersionStatus(db, admin, asset.id, 1, { status: "rejected" });
    expect(rows().length).toBe(before);
  });

  test("Kommentar: gleicher Text, eigener Text, offenen Kommentar wieder öffnen", () => {
    const { asset } = fixture();
    const author = addHuman(db, "bot", { kind: "agent" });
    const c = createComment(db, author.actor, { assetId: asset.id, body: "x" });
    updateComment(db, admin, c.id, "x");
    updateComment(db, { ...author.actor, audit }, c.id, "selbst geändert");
    reopenComment(db, admin, c.id);
    expect(rows()).toEqual([]);
  });

  test("Set: Ausgang zurücknehmen ohne Ausgang, Kandidaten markieren", () => {
    const { set, candidates } = fixture();
    clearCandidateSetOutcome(db, set.id, audit);
    markCandidates(db, { userId: null, audit }, set.id, {
      ids: [candidates[0]?.id ?? ""],
      mark: "favorite",
    });
    expect(rows()).toEqual([]);
  });
});

describe("Änderungen", () => {
  test("`version.updated` nennt nur die geänderten Felder, nie den Inhalt", () => {
    const { asset } = fixture();
    updateVersion(db, asset.id, 1, { note: "GEHEIM", metadata: { farbe: "rot" } }, audit);
    updateVersion(db, asset.id, 1, { note: "GEHEIM", metadata: { farbe: "GEHEIM" } }, audit);
    expect(rows().map((r) => [r.action, r.targetRef, r.details])).toEqual([
      ["version.updated", "space-boys/anker@1", { number: 1, fields: ["note"] }],
      ["version.updated", "space-boys/anker@1", { number: 1, fields: ["metadata"] }],
    ]);
    expect(JSON.stringify(rows())).not.toContain("GEHEIM");
  });

  test("`version.made_current` mit der bisherigen Nummer", () => {
    const { asset } = fixture();
    createVersions(db, { kind: "version", assetId: asset.id, version: version() });
    makeVersionCurrent(db, asset.id, 1, audit);
    expect(rows().map((r) => r.details)).toEqual([{ number: 1, previousNumber: 2 }]);
  });

  test("`version.status_changed` verweist auf die Verlaufszeile, ohne Begründung", () => {
    const { asset } = fixture();
    setVersionStatus(db, admin, asset.id, 1, { status: "rejected", reason: "GEHEIM" });
    const change = db.select().from(schema.statusChanges).get();
    expect(rows().map((r) => [r.action, r.details])).toEqual([
      [
        "version.status_changed",
        { number: 1, from: "draft", to: "rejected", statusChangeId: change?.id },
      ],
    ]);
    expect(JSON.stringify(rows())).not.toContain("GEHEIM");
  });

  test("Kommentare: fremd ändern, wieder öffnen, löschen samt Antworten", () => {
    const { asset } = fixture();
    const bot = addHuman(db, "bot", { kind: "agent" });
    const pia = addHuman(db, "pia");
    addMember(db, "space-boys", pia.id, "editor");
    const c = createComment(db, bot.actor, { assetId: asset.id, body: "x" });
    createComment(db, pia.actor, { assetId: asset.id, body: "a", parentId: c.id });
    createComment(db, bot.actor, { assetId: asset.id, body: "b", parentId: c.id });
    updateComment(db, admin, c.id, "anders");
    resolveComment(db, pia.actor, c.id);
    reopenComment(db, admin, c.id);
    deleteComment(db, admin, c.id);
    expect(rows().map((r) => [r.action, r.targetType, r.targetId, r.targetRef, r.details])).toEqual(
      [
        [
          "comment.edited_by_other",
          "comment",
          c.id,
          "space-boys/anker",
          { assetId: asset.id, authorId: bot.id, authorHandle: "bot" },
        ],
        [
          "comment.reopened",
          "comment",
          c.id,
          "space-boys/anker",
          { assetId: asset.id, previousResolvedById: pia.id },
        ],
        [
          "comment.deleted",
          "comment",
          c.id,
          "space-boys/anker",
          { assetId: asset.id, version: 1, authorId: bot.id, authorHandle: "bot", replies: 2 },
        ],
      ],
    );
  });

  test("Sets: anlegen, Ausgang setzen, ersetzen und zurücknehmen", () => {
    const { project, set, candidates } = fixture();
    const user = addHuman(db, "rainer");
    markCandidates(db, user.actor, set.id, { ids: [candidates[2]?.id ?? ""], mark: "favorite" });
    setCandidateSetOutcome(db, { ...user.actor, audit }, set.id, {
      kind: "refine",
      reasons: ["style", "detail"],
      note: "GEHEIM",
      rejectAll: true,
    });
    setCandidateSetOutcome(db, { userId: null, audit }, set.id, { kind: "none" });
    clearCandidateSetOutcome(db, set.id, audit);
    createCandidateSet(
      db,
      {
        project: project.id,
        name: "Lauf 2",
        provenance: { derivedFrom: [{ ref: "space-boys/lauf", number: 3 }] },
      },
      audit,
    );
    expect(rows().map((r) => [r.action, r.details])).toEqual([
      [
        "set.outcome_set",
        {
          outcome: "refine",
          // In der Reihenfolge von `OUTCOME_REASONS`.
          reasons: ["style", "detail"],
          basis: [3],
          basisCount: 1,
          rejectAll: true,
          rejected: 2,
        },
      ],
      [
        "set.outcome_set",
        {
          outcome: "none",
          reasons: [],
          basis: [3],
          basisCount: 1,
          rejectAll: false,
          rejected: 0,
          replaced: { outcome: "refine", byId: user.id },
        },
      ],
      ["set.outcome_cleared", { previous: { outcome: "none", byId: null } }],
      ["candidate_set.created", { name: "Lauf 2", derivedFrom: 1 }],
    ]);
    expect(JSON.stringify(rows())).not.toContain("GEHEIM");
  });

  test("Übernehmen: auf ein bestehendes Asset eine Zeile, auf ein neues Asset dazu `asset.created`", () => {
    const { asset, set, candidates } = fixture();
    const [first, second, third] = candidates.map((c) => c.id);
    promote(db, { userId: null, audit }, set.id, {
      ids: [second ?? "", first ?? ""],
      target: { kind: "new-version", assetId: asset.id },
    });
    promote(db, { userId: null, audit }, set.id, {
      ids: [third ?? ""],
      target: { kind: "new-asset", name: "Boje" },
    });
    const boje = rows()[1]?.targetId;
    expect(rows().map((r) => [r.action, r.targetRef, r.details])).toEqual([
      [
        "candidates.promoted",
        "space-boys/lauf",
        {
          numbers: [2, 1],
          target: { assetId: asset.id, ref: "space-boys/anker", isNew: false },
          versionNumbers: [2, 3],
        },
      ],
      ["asset.created", "space-boys/boje", { name: "Boje", type: "other" }],
      [
        "candidates.promoted",
        "space-boys/lauf",
        {
          numbers: [3],
          target: { assetId: boje, ref: "space-boys/boje", isNew: true },
          versionNumbers: [1],
        },
      ],
    ]);
  });

  test("scheitert das Schreiben der Zeile, scheitert die Änderung", () => {
    const { asset, set } = fixture();
    db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_weg");
    expect(() => setVersionStatus(db, admin, asset.id, 1, { status: "review" })).toThrow();
    expect(() => updateVersion(db, asset.id, 1, { note: "neu" }, audit)).toThrow();
    expect(() =>
      setCandidateSetOutcome(db, { userId: null, audit }, set.id, { kind: "none" }),
    ).toThrow();
    expect([getVersion(db, asset.id, 1).status, getVersion(db, asset.id, 1).note]).toEqual([
      "draft",
      "n",
    ]);
    expect(getCandidateSet(db, set.id).outcome).toBeNull();
    expect(db.select().from(schema.statusChanges).all()).toEqual([]);
  });
});
