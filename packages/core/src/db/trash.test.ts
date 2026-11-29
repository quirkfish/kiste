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

/** Anker (Blob a und b) und Boje (Blob a): a teilen sich beide, b gehört nur Anker. */
function seed() {
  const p = createProject(db, { name: "Space Boys" });
  registerBlob(db, { sha256: A, size: 1, mime: "image/png" });
  registerBlob(db, { sha256: B, size: 1, mime: "image/png" });
  const anker = createAsset(db, { project: p.id, name: "Anker" });
  const boje = createAsset(db, { project: p.id, name: "Boje" });
  createVersion(db, { assetId: anker.id, files: main(A) });
  createVersion(db, { assetId: anker.id, files: main(B) });
  createVersion(db, { assetId: boje.id, files: main(A) });
  return { project: p, anker, boje };
}

const slugs = (archive: "active" | "archived" | "all" | "trash") =>
  listAssets(db, { archive }).items.map((a) => a.slug);

test("Papierkorb: verschwindet aus aktiv, archiviert und allen, steht nur unter `trash`; zurück ist es aktiv", () => {
  const { anker } = seed();
  const trashed = trashAsset(db, anker.id, null);
  expect(trashed.deletedAt).toBeInstanceOf(Date);
  expect(trashed.archivedAt).toBeInstanceOf(Date);
  expect(slugs("active")).toEqual(["boje"]);
  expect(slugs("archived")).toEqual([]);
  expect(slugs("all")).toEqual(["boje"]);
  expect(slugs("trash")).toEqual(["anker"]);
  expect(searchAssets(db, { archive: "trash" }).items.map((a) => a.slug)).toEqual(["anker"]);
  expect(searchAssets(db, { archive: "all" }).items.map((a) => a.slug)).toEqual(["boje"]);
  // Aus dem Archiv holen geht nicht, nur zurückholen.
  expect(() => setAssetArchived(db, anker.id, false)).toThrowError(
    expect.objectContaining({ code: "conflict", reason: "trashed" }),
  );
  const restored = restoreAsset(db, anker.id);
  expect([restored.deletedAt, restored.archivedAt]).toEqual([null, null]);
  expect(slugs("active").sort()).toEqual(["anker", "boje"]);
});

test("ein Asset im Spiel lässt sich weder ablegen noch vorschlagen", () => {
  const { project, anker } = seed();
  syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "anker.png" }]);
  const inGame = expect.objectContaining({ code: "conflict", reason: "in_game" });
  expect(() => trashAsset(db, anker.id, null)).toThrowError(inGame);
  expect(() => suggestDeletion(db, anker.id, { reason: "alt", by: null })).toThrowError(inGame);
  // Aus dem Spiel genommen: geht.
  syncUsage(db, project.slug, []);
  expect(trashAsset(db, anker.id, null).deletedAt).not.toBeNull();
  // Im Papierkorb kommt es nicht wieder ins Spiel.
  expect(() =>
    syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "anker.png" }]),
  ).toThrowError(expect.objectContaining({ reason: "invalid_usage" }));
});

test("endgültig löschen räumt alles ab und gibt nur Blobs frei, auf die nichts mehr zeigt", () => {
  const { anker, boje } = seed();
  createComment(db, { userId: null, mayModerate: true }, { assetId: anker.id, body: "Zu dunkel" });
  expect(() => purgeAsset(db, anker.id, "admin")).toThrowError(
    expect.objectContaining({ reason: "not_trashed" }),
  );
  trashAsset(db, anker.id, null);
  expect(purgeAsset(db, anker.id, "admin").blobs).toEqual([B]);
  expect(() => getAsset(db, anker.id)).toThrowError(expect.objectContaining({ code: "not_found" }));
  const count = (table: string) =>
    (db.$client.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  expect([count("versions"), count("comments"), count("blobs"), count("search_docs")]).toEqual([
    1, 0, 1, 1,
  ]);
  expect(getAsset(db, boje.id).currentVersion).toBe(1);
});

test("Löschvorschlag: setzen, ersetzen, verwerfen; Ablegen erledigt ihn", () => {
  const { anker } = seed();
  expect(
    suggestDeletion(db, anker.id, { reason: " doppelt ", by: null }).deletionSuggestion,
  ).toEqual({ at: expect.any(Date), by: null, reason: "doppelt" });
  expect(clearDeletionSuggestion(db, anker.id).deletionSuggestion).toBeNull();
  suggestDeletion(db, anker.id, { reason: "alt", by: null });
  expect(trashAsset(db, anker.id, null).deletionSuggestion).toBeNull();
  expect(() => suggestDeletion(db, anker.id, { reason: "x", by: null })).toThrowError(
    expect.objectContaining({ reason: "trashed" }),
  );
});

test("`trashedBefore` nennt nur, was vor der Frist abgelegt wurde", () => {
  const { anker } = seed();
  trashAsset(db, anker.id, null);
  expect(trashedBefore(db, new Date(Date.now() - 60_000), 10)).toEqual([]);
  expect(trashedBefore(db, new Date(Date.now() + 60_000), 10)).toEqual([anker.id]);
});

test("die Läufe eines Assets gehen mit in den Papierkorb und kommen mit zurück; ein schon archivierter bleibt archiviert (ADR 0027)", () => {
  const { project, anker, boje } = seed();
  const open = createCandidateSet(db, { project: project.id, name: "Lauf 1", target: anker.id });
  const old = createCandidateSet(db, { project: project.id, name: "Lauf 0", target: anker.id });
  const other = createCandidateSet(db, {
    project: project.id,
    name: "Boje, Lauf",
    target: boje.id,
  });
  setAssetArchived(db, old.id, true);

  trashAsset(db, anker.id, null);
  expect(getAsset(db, open.id).deletedAt).toEqual(getAsset(db, anker.id).deletedAt);
  expect(getAsset(db, old.id).deletedAt).toEqual(getAsset(db, anker.id).deletedAt);
  expect(getAsset(db, other.id).deletedAt).toBeNull();

  restoreAsset(db, anker.id);
  expect([getAsset(db, open.id).deletedAt, getAsset(db, open.id).archivedAt]).toEqual([null, null]);
  expect(getAsset(db, old.id).deletedAt).toBeNull();
  expect(getAsset(db, old.id).archivedAt).toBeInstanceOf(Date);
  expect(boje.id).toBeTruthy();
});

test("ein Lauf, der schon vorher im Papierkorb lag, bleibt dort, wenn sein Ziel zurückkommt", async () => {
  const { project, anker } = seed();
  const lauf = createCandidateSet(db, { project: project.id, name: "Lauf", target: anker.id });
  trashAsset(db, lauf.id, null);
  await new Promise((resolve) => setTimeout(resolve, 2));
  trashAsset(db, anker.id, null);
  restoreAsset(db, anker.id);
  expect(getAsset(db, lauf.id).deletedAt).not.toBeNull();
});

test("ein Lauf in einem anderen Projekt (Ziel inzwischen verschoben) bleibt, wenn das Ziel in den Papierkorb geht", () => {
  const { project, anker } = seed();
  const lauf = createCandidateSet(db, { project: project.id, name: "Lauf", target: anker.id });
  const other = createProject(db, { name: "Moon Base" });
  moveAsset(db, anker.id, other.id);
  trashAsset(db, anker.id, null);
  expect(getAsset(db, lauf.id).deletedAt).toBeNull();
});

test("„Gebraucht für“ (ADR 0028): setzen, ersetzen, wegnehmen; schützt vor Papierkorb und Vorschlag; nur Assets", () => {
  const { project, anker } = seed();
  const marked = setNeeded(db, anker.id, { purpose: "  itch ", by: null });
  expect(marked.needed).toMatchObject({ purpose: "itch", by: null });
  expect(setNeeded(db, anker.id, { purpose: "website", by: null }).needed?.purpose).toBe("website");
  const needed = expect.objectContaining({ code: "conflict", reason: "needed" });
  expect(() => trashAsset(db, anker.id, null)).toThrowError(needed);
  expect(() => suggestDeletion(db, anker.id, { reason: "alt", by: null })).toThrowError(needed);
  expect(() => setNeeded(db, anker.id, { purpose: "   ", by: null })).toThrowError(
    expect.objectContaining({ code: "invalid" }),
  );
  const lauf = createCandidateSet(db, { project: project.id, name: "Lauf" });
  expect(() => setNeeded(db, lauf.id, { purpose: "itch", by: null })).toThrowError(
    expect.objectContaining({ code: "invalid" }),
  );

  expect(clearNeeded(db, anker.id).needed).toBeNull();
  trashAsset(db, anker.id, null);
  expect(() => setNeeded(db, anker.id, { purpose: "itch", by: null })).toThrowError(
    expect.objectContaining({ code: "conflict", reason: "trashed" }),
  );
});
