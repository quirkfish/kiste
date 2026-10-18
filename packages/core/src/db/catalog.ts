// Projekte, Assets, Blobs und Versionen.
// ponytail: synchron, weil better-sqlite3 nur synchrone Transaktionen kennt; für Postgres (P2) async machen.
import { and, eq, inArray, max } from "drizzle-orm";
import { type AssetType, DomainError, newId, slugify } from "../index.ts";
import type { Db } from "./index.ts";
import { assets, blobs, projects, versionFiles, versions } from "./schema.ts";

/** Erster freier Slug: `base`, `base-2`, `base-3`, … */
function freeSlug(base: string, taken: (slug: string) => boolean): string {
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!taken(slug)) return slug;
  }
}

function checkSlug(slug: string, taken: boolean) {
  if (slugify(slug) !== slug) throw new DomainError("invalid", `Ungültiger Slug „${slug}“`);
  if (taken) throw new DomainError("conflict", `Slug „${slug}“ ist bereits vergeben`);
}

export function createProject(
  db: Db,
  input: { name: string; slug?: string; description?: string },
) {
  const taken = (slug: string) =>
    db.select({ id: projects.id }).from(projects).where(eq(projects.slug, slug)).get() !==
    undefined;
  const slug = input.slug ?? freeSlug(slugify(input.name), taken);
  if (input.slug) checkSlug(slug, taken(slug));
  return db
    .insert(projects)
    .values({ id: newId(), slug, name: input.name, description: input.description ?? "" })
    .returning()
    .get();
}

export function createAsset(
  db: Db,
  input: { projectId: string; name: string; type: AssetType; slug?: string; description?: string },
) {
  const project = db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, input.projectId))
    .get();
  if (!project) throw new DomainError("not_found", "Projekt nicht gefunden");

  const taken = (slug: string) =>
    db
      .select({ id: assets.id })
      .from(assets)
      .where(and(eq(assets.projectId, input.projectId), eq(assets.slug, slug)))
      .get() !== undefined;
  const slug = input.slug ?? freeSlug(slugify(input.name), taken);
  if (input.slug) checkSlug(slug, taken(slug));

  return db
    .insert(assets)
    .values({
      id: newId(),
      projectId: input.projectId,
      slug,
      name: input.name,
      type: input.type,
      description: input.description ?? "",
    })
    .returning()
    .get();
}

/** Legt den Datensatz zu einem gespeicherten Blob an; vorhandene Blobs bleiben unverändert. */
export function registerBlob(db: Db, blob: { sha256: string; size: number; mime: string }) {
  db.insert(blobs).values(blob).onConflictDoNothing().run();
  return db.select().from(blobs).where(eq(blobs.sha256, blob.sha256)).get();
}

export type VersionFileInput = { path: string; sha256: string; role: "main" | "extra" };

/** Relativer Pfad mit `/`, ohne `..`, `.` oder leere Teile (Pfade landen später in Downloads und Exporten). */
function checkPath(path: string) {
  const parts = path.split("/");
  if (path.includes("\\") || parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new DomainError("invalid", `Ungültiger Dateipfad „${path}“`);
  }
}

/** Neue, unveränderliche Version; wird zur aktuellen Version des Assets. */
export function createVersion(
  db: Db,
  input: {
    assetId: string;
    files: VersionFileInput[];
    note?: string;
    metadata?: Record<string, unknown>;
    provenance?: Record<string, unknown>;
    createdBy?: string;
  },
) {
  const { files } = input;
  if (files.filter((f) => f.role === "main").length !== 1) {
    throw new DomainError("invalid", "Eine Version braucht genau eine Hauptdatei");
  }
  for (const f of files) checkPath(f.path);
  if (new Set(files.map((f) => f.path)).size !== files.length) {
    throw new DomainError("invalid", "Dateipfade müssen eindeutig sein");
  }

  return db.transaction((tx) => {
    const asset = tx
      .select({ id: assets.id })
      .from(assets)
      .where(eq(assets.id, input.assetId))
      .get();
    if (!asset) throw new DomainError("not_found", "Asset nicht gefunden");

    const shas = [...new Set(files.map((f) => f.sha256))];
    const known = tx
      .select({ sha256: blobs.sha256 })
      .from(blobs)
      .where(inArray(blobs.sha256, shas))
      .all();
    const missing = shas.filter((sha) => !known.some((k) => k.sha256 === sha));
    if (missing.length > 0)
      throw new DomainError("invalid", `Unbekannte Blobs: ${missing.join(", ")}`);

    const last = tx
      .select({ n: max(versions.number) })
      .from(versions)
      .where(eq(versions.assetId, input.assetId))
      .get();
    const version = tx
      .insert(versions)
      .values({
        id: newId(),
        assetId: input.assetId,
        number: (last?.n ?? 0) + 1,
        note: input.note ?? "",
        metadata: input.metadata ?? {},
        provenance: input.provenance ?? {},
        createdBy: input.createdBy,
      })
      .returning()
      .get();
    tx.insert(versionFiles)
      .values(
        files.map((f) => ({
          versionId: version.id,
          path: f.path,
          blobSha256: f.sha256,
          role: f.role,
        })),
      )
      .run();
    tx.update(assets)
      .set({ currentVersionId: version.id })
      .where(eq(assets.id, input.assetId))
      .run();
    return { ...version, files };
  });
}
