// Empty reach (ADR 0016): a human without membership has `projectIds: []`. The core filters must read that as "no
// project", never as "all" (that is `undefined`). Each function sits next to the counter-check with a non-empty list,
// so an empty result does not just come from missing data. `inbox`, `inboxCounts`, `openFeedback` and
// `openRejections` are already checked with `[]` in their own tests.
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
  const project = createProject(db, { name: "Moonbase" });
  const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const anchor = createAsset(db, { project: project.id, name: "Anchor" });
  createVersion(db, { assetId: anchor.id, files });
  setAssetTags(db, anchor.id, ["ship"]);
  const set = createCandidateSet(db, { project: project.id, name: "Lauf" });
  return { project, anchor, set, reach: [project.id] };
}

beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-empty-reach-")), "data"));
  seed = seedDb();
});

const notFound = (message: string) => expect.objectContaining({ code: "not_found", message });

describe("an empty reach means nothing", () => {
  test("listProjects", () => {
    expect(listProjects(db, { ids: seed.reach }).map((p) => p.id)).toEqual([seed.project.id]);
    expect(listProjects(db, { ids: [] })).toEqual([]);
    expect(listProjects(db, { ids: [], archive: "all" })).toEqual([]);
  });

  test("getProject", () => {
    expect(getProject(db, seed.project.slug, seed.reach).id).toBe(seed.project.id);
    expect(() => getProject(db, seed.project.slug, [])).toThrow(notFound("Project not found"));
    expect(() => getProject(db, seed.project.id, [])).toThrow(notFound("Project not found"));
  });

  test("listAssets", () => {
    expect(listAssets(db, { projectIds: seed.reach }).items.map((a) => a.id)).toEqual([
      seed.anchor.id,
    ]);
    expect(listAssets(db, { projectIds: [] }).items).toEqual([]);
    expect(listAssets(db, { projectIds: [], kind: "candidate_set" }).items).toEqual([]);
    expect(() => listAssets(db, { project: seed.project.slug, projectIds: [] })).toThrow(
      notFound("Project not found"),
    );
  });

  test("getAssetByRef", () => {
    const ref = `${seed.project.slug}/anchor`;
    expect(getAssetByRef(db, ref, seed.reach).id).toBe(seed.anchor.id);
    expect(() => getAssetByRef(db, ref, [])).toThrow(notFound(`Asset "${ref}" not found`));
  });

  test("searchAssets", () => {
    expect(searchAssets(db, { projectIds: seed.reach }).items.map((a) => a.id)).toEqual([
      seed.anchor.id,
    ]);
    expect(searchAssets(db, { q: "anchor", projectIds: seed.reach }).items).toHaveLength(1);
    expect(searchAssets(db, { projectIds: [] }).items).toEqual([]);
    expect(searchAssets(db, { q: "anchor", projectIds: [] }).items).toEqual([]);
    expect(searchAssets(db, { kind: "candidate_set", projectIds: [] }).items).toEqual([]);
    expect(() => searchAssets(db, { project: seed.project.id, projectIds: [] })).toThrow(
      notFound("Project not found"),
    );
  });

  test("suggestTags", () => {
    expect(suggestTags(db, "", 20, seed.reach)).toEqual([{ name: "ship", count: 1 }]);
    expect(suggestTags(db, "", 20, [])).toEqual([]);
    expect(suggestTags(db, "sch", 20, [])).toEqual([]);
  });

  test("createUploadIntent: asset, version and candidate", () => {
    const issuer = { issuerKind: "admin" as const, issuedBy: null, tokenId: null };
    const targets = [
      [{ kind: "asset", project: seed.project.slug, name: "Fresh" }, "Project not found"],
      [{ kind: "version", assetId: seed.anchor.id }, "Asset not found"],
      [{ kind: "candidate", setId: seed.set.id }, "Candidate set not found"],
    ] as const;
    for (const [target, message] of targets) {
      const create = (allowed: string[]) =>
        createUploadIntent(db, { target, path: "a.png", ...issuer }, allowed);
      expect(create(seed.reach).target.kind, target.kind).toBe(target.kind);
      expect(() => create([]), target.kind).toThrow(notFound(message));
    }
  });
});
