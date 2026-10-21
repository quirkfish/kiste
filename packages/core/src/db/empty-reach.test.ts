// Leere Reichweite (ADR 0016, #175): Ein Mensch ohne Mitgliedschaft hat `projectIds: []`. Die Core-Filter müssen das als
// „kein Projekt“ lesen, nie als „alle“ (das ist `undefined`). Jede Funktion steht neben der Gegenprobe mit einer nicht
// leeren Liste, damit ein leeres Ergebnis nicht bloß von fehlenden Daten kommt. `inbox`, `inboxCounts`, `openFeedback`
// und `openRejections` sind mit `[]` schon in ihren eigenen Tests geprüft (Nachtrag der Planung zu #175).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import {
  createAsset,
  createCandidateSet,
  createProject,
  createUploadIntent,
  createVersion,
  type Db,
  getAssetByRef,
  getProject,
  listAssets,
  listProjects,
  openDb,
  registerBlob,
  searchAssets,
  setAssetTags,
  suggestTags,
} from "./index.ts";

let db: Db;
let seed: ReturnType<typeof seedDb>;

function seedDb() {
  const project = createProject(db, { name: "Space Boys" });
  const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const anker = createAsset(db, { project: project.id, name: "Anker" });
  createVersion(db, { assetId: anker.id, files });
  setAssetTags(db, anker.id, ["schiff"]);
  const set = createCandidateSet(db, { project: project.id, name: "Lauf" });
  return { project, anker, set, reach: [project.id] };
}

beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-empty-reach-")), "data"));
  seed = seedDb();
});

const notFound = (message: string) => expect.objectContaining({ code: "not_found", message });

describe("leere Reichweite heißt nichts", () => {
  test("listProjects", () => {
    expect(listProjects(db, { ids: seed.reach }).map((p) => p.id)).toEqual([seed.project.id]);
    expect(listProjects(db, { ids: [] })).toEqual([]);
    expect(listProjects(db, { ids: [], archive: "all" })).toEqual([]);
  });

  test("getProject", () => {
    expect(getProject(db, seed.project.slug, seed.reach).id).toBe(seed.project.id);
    expect(() => getProject(db, seed.project.slug, [])).toThrow(notFound("Projekt nicht gefunden"));
    expect(() => getProject(db, seed.project.id, [])).toThrow(notFound("Projekt nicht gefunden"));
  });

  test("listAssets", () => {
    expect(listAssets(db, { projectIds: seed.reach }).items.map((a) => a.id)).toEqual([
      seed.anker.id,
    ]);
    expect(listAssets(db, { projectIds: [] }).items).toEqual([]);
    expect(listAssets(db, { projectIds: [], kind: "candidate_set" }).items).toEqual([]);
    expect(() => listAssets(db, { project: seed.project.slug, projectIds: [] })).toThrow(
      notFound("Projekt nicht gefunden"),
    );
  });

  test("getAssetByRef", () => {
    const ref = `${seed.project.slug}/anker`;
    expect(getAssetByRef(db, ref, seed.reach).id).toBe(seed.anker.id);
    expect(() => getAssetByRef(db, ref, [])).toThrow(notFound(`Asset „${ref}“ nicht gefunden`));
  });

  test("searchAssets", () => {
    expect(searchAssets(db, { projectIds: seed.reach }).items.map((a) => a.id)).toEqual([
      seed.anker.id,
    ]);
    expect(searchAssets(db, { q: "anker", projectIds: seed.reach }).items).toHaveLength(1);
    expect(searchAssets(db, { projectIds: [] }).items).toEqual([]);
    expect(searchAssets(db, { q: "anker", projectIds: [] }).items).toEqual([]);
    expect(searchAssets(db, { kind: "candidate_set", projectIds: [] }).items).toEqual([]);
    expect(() => searchAssets(db, { project: seed.project.id, projectIds: [] })).toThrow(
      notFound("Projekt nicht gefunden"),
    );
  });

  test("suggestTags", () => {
    expect(suggestTags(db, "", 20, seed.reach)).toEqual([{ name: "schiff", count: 1 }]);
    expect(suggestTags(db, "", 20, [])).toEqual([]);
    expect(suggestTags(db, "sch", 20, [])).toEqual([]);
  });

  test("createUploadIntent: Asset, Version und Kandidat", () => {
    const issuer = { issuerKind: "admin" as const, issuedBy: null, tokenId: null };
    const targets = [
      [{ kind: "asset", project: seed.project.slug, name: "Neu" }, "Projekt nicht gefunden"],
      [{ kind: "version", assetId: seed.anker.id }, "Asset nicht gefunden"],
      [{ kind: "candidate", setId: seed.set.id }, "Kandidaten-Set nicht gefunden"],
    ] as const;
    for (const [target, message] of targets) {
      const create = (allowed: string[]) =>
        createUploadIntent(db, { target, path: "a.png", ...issuer }, allowed);
      expect(create(seed.reach).target.kind, target.kind).toBe(target.kind);
      expect(() => create([]), target.kind).toThrow(notFound(message));
    }
  });
});
