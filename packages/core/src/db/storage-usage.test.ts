// Storage usage per project and in total (ADR 0036): distinct blobs, shared blobs, trash, renditions, totals.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import {
  addCandidates,
  addGeneratedRendition,
  blobTotals,
  createAsset,
  createCandidateSet,
  createProject,
  createVersion,
  type Db,
  openDb,
  projectStorage,
  registerBlob,
  trashAsset,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-storage-usage-")), "data"));
});

const sha = (c: string) => c.repeat(64);
const blob = (c: string, size: number) =>
  registerBlob(db, { sha256: sha(c), size, mime: "image/png" });
const main = (c: string) => [{ path: "x.png", sha256: sha(c), role: "main" as const }];

/**
 * Moonbase: Anchor (a, a again, b + rendition c), set with candidate d, Buoy in the trash (b, e). Harbor: Rope (a).
 * Blob f is registered but never attached.
 */
function seed() {
  for (const [c, size] of [
    ["a", 1],
    ["b", 10],
    ["c", 100],
    ["d", 1_000],
    ["e", 10_000],
    ["f", 100_000],
  ] as const) {
    blob(c, size);
  }
  const moon = createProject(db, { name: "Moonbase" });
  const harbor = createProject(db, { name: "Harbor" });
  createProject(db, { name: "Empty" });
  const anchor = createAsset(db, { project: moon.id, name: "Anchor" });
  createVersion(db, { assetId: anchor.id, files: main("a") });
  createVersion(db, { assetId: anchor.id, files: main("a") });
  const v3 = createVersion(db, { assetId: anchor.id, files: main("b") });
  addGeneratedRendition(db, v3.id, "thumb", sha("c"), "image/webp");
  const set = createCandidateSet(db, { project: moon.id, name: "Run", target: anchor.id });
  addCandidates(db, set.id, [{ files: main("d") }]);
  const buoy = createAsset(db, { project: moon.id, name: "Buoy" });
  createVersion(db, { assetId: buoy.id, files: main("b") });
  createVersion(db, { assetId: buoy.id, files: main("e") });
  trashAsset(db, buoy.id, null);
  const rope = createAsset(db, { project: harbor.id, name: "Rope" });
  createVersion(db, { assetId: rope.id, files: main("a") });
  return { moon, harbor };
}

test("per project: distinct blobs, trash only what nothing outside it uses, shared blobs in both", () => {
  const { moon, harbor } = seed();
  const rows = projectStorage(db);
  expect(rows.map((r) => r.name)).toEqual(["Empty", "Harbor", "Moonbase"]);
  const [empty, h, m] = rows;
  expect(empty).toMatchObject({ assets: 0, files: 0, inUseBytes: 0, inTrashBytes: 0 });
  expect(h).toMatchObject({ id: harbor.id, assets: 1, files: 1, inUseBytes: 1, inTrashBytes: 0 });
  // a + b + c + d in use (b too: Anchor uses it outside the trash), e only in the trash; the set is no asset.
  expect(m).toMatchObject({
    id: moon.id,
    slug: "moonbase",
    archivedAt: null,
    assets: 1,
    files: 5,
    inUseBytes: 1 + 10 + 100 + 1_000,
    inTrashBytes: 10_000,
  });
  expect(projectStorage(db, moon.id)).toEqual([m]);
  expect(projectStorage(db, "nope")).toEqual([]);
});

test("in total every blob once, referenced or not", () => {
  seed();
  expect(blobTotals(db)).toEqual({
    files: 6,
    bytes: 111_111,
    referencedFiles: 5,
    referencedBytes: 11_111,
    unreferencedFiles: 1,
    unreferencedBytes: 100_000,
  });
});

test("an empty store", () => {
  expect(projectStorage(db)).toEqual([]);
  expect(blobTotals(db)).toEqual({
    files: 0,
    bytes: 0,
    referencedFiles: 0,
    referencedBytes: 0,
    unreferencedFiles: 0,
    unreferencedBytes: 0,
  });
});
