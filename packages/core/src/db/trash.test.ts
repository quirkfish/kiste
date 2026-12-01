import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import {
  clearDeletionSuggestion,
  clearNeeded,
  createAsset,
  createCandidateSet,
  createComment,
  createProject,
  createVersion,
  type Db,
  getAsset,
  listAssets,
  moveAsset,
  openDb,
  purgeAsset,
  registerBlob,
  restoreAsset,
  searchAssets,
  setAssetArchived,
  setNeeded,
  suggestDeletion,
  syncUsage,
  trashAsset,
  trashedBefore,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-trash-")), "data"));
});

const A = "a".repeat(64);
const B = "b".repeat(64);
const main = (sha256: string) => [{ path: "x.png", sha256, role: "main" as const }];

/** Anchor (blobs a and b) and Buoy (blob a): both share a, b belongs only to Anchor. */
function seed() {
  const p = createProject(db, { name: "Moonbase" });
  registerBlob(db, { sha256: A, size: 1, mime: "image/png" });
  registerBlob(db, { sha256: B, size: 1, mime: "image/png" });
  const anchor = createAsset(db, { project: p.id, name: "Anchor" });
  const buoy = createAsset(db, { project: p.id, name: "Buoy" });
  createVersion(db, { assetId: anchor.id, files: main(A) });
  createVersion(db, { assetId: anchor.id, files: main(B) });
  createVersion(db, { assetId: buoy.id, files: main(A) });
  return { project: p, anchor, buoy };
}

const slugs = (archive: "active" | "archived" | "all" | "trash") =>
  listAssets(db, { archive }).items.map((a) => a.slug);

test("trash: disappears from active, archived and all, is listed only under `trash`; restored it is active", () => {
  const { anchor } = seed();
  const trashed = trashAsset(db, anchor.id, null);
  expect(trashed.deletedAt).toBeInstanceOf(Date);
  expect(trashed.archivedAt).toBeInstanceOf(Date);
  expect(slugs("active")).toEqual(["buoy"]);
  expect(slugs("archived")).toEqual([]);
  expect(slugs("all")).toEqual(["buoy"]);
  expect(slugs("trash")).toEqual(["anchor"]);
  expect(searchAssets(db, { archive: "trash" }).items.map((a) => a.slug)).toEqual(["anchor"]);
  expect(searchAssets(db, { archive: "all" }).items.map((a) => a.slug)).toEqual(["buoy"]);
  // Unarchiving does not work, only restoring.
  expect(() => setAssetArchived(db, anchor.id, false)).toThrowError(
    expect.objectContaining({ code: "conflict", reason: "trashed" }),
  );
  const restored = restoreAsset(db, anchor.id);
  expect([restored.deletedAt, restored.archivedAt]).toEqual([null, null]);
  expect(slugs("active").sort()).toEqual(["anchor", "buoy"]);
});

test("an asset in game can neither be trashed nor suggested for deletion", () => {
  const { project, anchor } = seed();
  syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "anchor.png" }]);
  const inGame = expect.objectContaining({ code: "conflict", reason: "in_game" });
  expect(() => trashAsset(db, anchor.id, null)).toThrowError(inGame);
  expect(() => suggestDeletion(db, anchor.id, { reason: "old", by: null })).toThrowError(inGame);
  // Taken out of the game: works.
  syncUsage(db, project.slug, []);
  expect(trashAsset(db, anchor.id, null).deletedAt).not.toBeNull();
  // In the trash it does not come back into the game.
  expect(() =>
    syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "anchor.png" }]),
  ).toThrowError(expect.objectContaining({ reason: "invalid_usage" }));
});

test("purging clears everything and frees only blobs nothing points to anymore", () => {
  const { anchor, buoy } = seed();
  createComment(db, { userId: null, mayModerate: true }, { assetId: anchor.id, body: "Too dark" });
  expect(() => purgeAsset(db, anchor.id, "admin")).toThrowError(
    expect.objectContaining({ reason: "not_trashed" }),
  );
  trashAsset(db, anchor.id, null);
  expect(purgeAsset(db, anchor.id, "admin").blobs).toEqual([B]);
  expect(() => getAsset(db, anchor.id)).toThrowError(
    expect.objectContaining({ code: "not_found" }),
  );
  const count = (table: string) =>
    (db.$client.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  expect([count("versions"), count("comments"), count("blobs"), count("search_docs")]).toEqual([
    1, 0, 1, 1,
  ]);
  expect(getAsset(db, buoy.id).currentVersion).toBe(1);
});

test("deletion suggestion: set, replace, dismiss; trashing resolves it", () => {
  const { anchor } = seed();
  expect(
    suggestDeletion(db, anchor.id, { reason: " duplicate ", by: null }).deletionSuggestion,
  ).toEqual({ at: expect.any(Date), by: null, reason: "duplicate" });
  expect(clearDeletionSuggestion(db, anchor.id).deletionSuggestion).toBeNull();
  suggestDeletion(db, anchor.id, { reason: "old", by: null });
  expect(trashAsset(db, anchor.id, null).deletionSuggestion).toBeNull();
  expect(() => suggestDeletion(db, anchor.id, { reason: "x", by: null })).toThrowError(
    expect.objectContaining({ reason: "trashed" }),
  );
});

test("`trashedBefore` names only what was trashed before the deadline", () => {
  const { anchor } = seed();
  trashAsset(db, anchor.id, null);
  expect(trashedBefore(db, new Date(Date.now() - 60_000), 10)).toEqual([]);
  expect(trashedBefore(db, new Date(Date.now() + 60_000), 10)).toEqual([anchor.id]);
});

test("an asset's runs go into the trash with it and come back with it; an already archived one stays archived (ADR 0027)", async () => {
  const { project, anchor, buoy } = seed();
  const open = createCandidateSet(db, { project: project.id, name: "Run 1", target: anchor.id });
  const old = createCandidateSet(db, { project: project.id, name: "Run 0", target: anchor.id });
  const other = createCandidateSet(db, {
    project: project.id,
    name: "Buoy, Run",
    target: buoy.id,
  });
  setAssetArchived(db, old.id, true);
  // `restoreAsset` tells "archived by the trash" by `archived_at = deleted_at`; within the same millisecond it could not.
  await new Promise((resolve) => setTimeout(resolve, 2));

  trashAsset(db, anchor.id, null);
  expect(getAsset(db, open.id).deletedAt).toEqual(getAsset(db, anchor.id).deletedAt);
  expect(getAsset(db, old.id).deletedAt).toEqual(getAsset(db, anchor.id).deletedAt);
  expect(getAsset(db, other.id).deletedAt).toBeNull();

  restoreAsset(db, anchor.id);
  expect([getAsset(db, open.id).deletedAt, getAsset(db, open.id).archivedAt]).toEqual([null, null]);
  expect(getAsset(db, old.id).deletedAt).toBeNull();
  expect(getAsset(db, old.id).archivedAt).toBeInstanceOf(Date);
  expect(buoy.id).toBeTruthy();
});

test("a run that was in the trash before stays there when its target comes back", async () => {
  const { project, anchor } = seed();
  const run = createCandidateSet(db, { project: project.id, name: "Run", target: anchor.id });
  trashAsset(db, run.id, null);
  await new Promise((resolve) => setTimeout(resolve, 2));
  trashAsset(db, anchor.id, null);
  restoreAsset(db, anchor.id);
  expect(getAsset(db, run.id).deletedAt).not.toBeNull();
});

test("a run in another project (target moved since) stays when the target goes to the trash", () => {
  const { project, anchor } = seed();
  const run = createCandidateSet(db, { project: project.id, name: "Run", target: anchor.id });
  const other = createProject(db, { name: "Harbor" });
  moveAsset(db, anchor.id, other.id);
  trashAsset(db, anchor.id, null);
  expect(getAsset(db, run.id).deletedAt).toBeNull();
});

test('"Needed for" (ADR 0028): set, replace, remove; protects from trash and suggestion; only assets', () => {
  const { project, anchor } = seed();
  const marked = setNeeded(db, anchor.id, { purpose: "  itch ", by: null });
  expect(marked.needed).toMatchObject({ purpose: "itch", by: null });
  expect(setNeeded(db, anchor.id, { purpose: "website", by: null }).needed?.purpose).toBe(
    "website",
  );
  const needed = expect.objectContaining({ code: "conflict", reason: "needed" });
  expect(() => trashAsset(db, anchor.id, null)).toThrowError(needed);
  expect(() => suggestDeletion(db, anchor.id, { reason: "old", by: null })).toThrowError(needed);
  expect(() => setNeeded(db, anchor.id, { purpose: "   ", by: null })).toThrowError(
    expect.objectContaining({ code: "invalid" }),
  );
  const run = createCandidateSet(db, { project: project.id, name: "Run" });
  expect(() => setNeeded(db, run.id, { purpose: "itch", by: null })).toThrowError(
    expect.objectContaining({ code: "invalid" }),
  );

  expect(clearNeeded(db, anchor.id).needed).toBeNull();
  trashAsset(db, anchor.id, null);
  expect(() => setNeeded(db, anchor.id, { purpose: "itch", by: null })).toThrowError(
    expect.objectContaining({ code: "conflict", reason: "trashed" }),
  );
});
