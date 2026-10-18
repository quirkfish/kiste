// Projekte, Assets, Blobs und Versionen.
// ponytail: synchron, weil better-sqlite3 nur synchrone Transaktionen kennt; für Postgres (P2) async machen.
import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  or,
} from "drizzle-orm";
import {
  type AssetType,
  DomainError,
  deriveAssetType,
  newId,
  slugify,
  type VersionStatus,
} from "../index.ts";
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

/** Archiv-Filter für Listen: nur aktive, nur archivierte oder alle. */
export type ArchiveFilter = "active" | "archived" | "all";

function archiveCondition(
  column: typeof projects.archivedAt | typeof assets.archivedAt,
  filter: ArchiveFilter,
) {
  if (filter === "active") return isNull(column);
  if (filter === "archived") return isNotNull(column);
  return undefined;
}

// ---------------------------------------------------------------- Projekte

export type Project = typeof projects.$inferSelect;

const projectSlugTaken = (db: Db, slug: string) =>
  db.select({ id: projects.id }).from(projects).where(eq(projects.slug, slug)).get() !== undefined;

export function createProject(
  db: Db,
  input: { name: string; slug?: string; description?: string },
) {
  const slug = input.slug ?? freeSlug(slugify(input.name), (s) => projectSlugTaken(db, s));
  if (input.slug) checkSlug(slug, projectSlugTaken(db, slug));
  return db
    .insert(projects)
    .values({ id: newId(), slug, name: input.name, description: input.description ?? "" })
    .returning()
    .get();
}

/** Projekt per ID oder Slug. */
export function getProject(db: Db, idOrSlug: string): Project {
  const project = db
    .select()
    .from(projects)
    .where(or(eq(projects.id, idOrSlug), eq(projects.slug, idOrSlug)))
    .get();
  if (!project) throw new DomainError("not_found", "Projekt nicht gefunden");
  return project;
}

export function listProjects(db: Db, filter: { archive?: ArchiveFilter } = {}): Project[] {
  return db
    .select()
    .from(projects)
    .where(archiveCondition(projects.archivedAt, filter.archive ?? "active"))
    .orderBy(projects.name)
    .all();
}

export function updateProject(
  db: Db,
  idOrSlug: string,
  patch: { name?: string; slug?: string; description?: string },
): Project {
  const project = getProject(db, idOrSlug);
  if (patch.slug !== undefined && patch.slug !== project.slug) {
    checkSlug(patch.slug, projectSlugTaken(db, patch.slug));
  }
  if (Object.keys(patch).length === 0) return project;
  return db.update(projects).set(patch).where(eq(projects.id, project.id)).returning().get();
}

export function setProjectArchived(db: Db, idOrSlug: string, archived: boolean): Project {
  const project = getProject(db, idOrSlug);
  return db
    .update(projects)
    .set({ archivedAt: archived ? new Date() : null })
    .where(eq(projects.id, project.id))
    .returning()
    .get();
}

// ---------------------------------------------------------------- Assets

const assetSlugTaken = (db: Db, projectId: string, slug: string) =>
  db
    .select({ id: assets.id })
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.slug, slug)))
    .get() !== undefined;

/** Asset mit Projekt-Slug und Status/Nummer der aktuellen Version. */
const assetSelect = (db: Db) =>
  db
    .select({
      ...getTableColumns(assets),
      projectSlug: projects.slug,
      status: versions.status,
      currentVersion: versions.number,
    })
    .from(assets)
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .leftJoin(versions, eq(versions.id, assets.currentVersionId));

export type Asset = NonNullable<ReturnType<ReturnType<typeof assetSelect>["get"]>>;

export function getAsset(db: Db, id: string): Asset {
  const asset = assetSelect(db).where(eq(assets.id, id)).get();
  if (!asset) throw new DomainError("not_found", "Asset nicht gefunden");
  return asset;
}

/** Asset per Referenz `projekt-slug/asset-slug`. */
export function getAssetByRef(db: Db, ref: string): Asset {
  const [projectSlug, assetSlug, ...rest] = ref.split("/");
  const asset =
    projectSlug && assetSlug && rest.length === 0
      ? assetSelect(db)
          .where(and(eq(projects.slug, projectSlug), eq(assets.slug, assetSlug)))
          .get()
      : undefined;
  if (!asset) throw new DomainError("not_found", `Asset „${ref}“ nicht gefunden`);
  return asset;
}

export function createAsset(
  db: Db,
  input: { project: string; name: string; type?: AssetType; slug?: string; description?: string },
): Asset {
  const project = getProject(db, input.project);
  const slug =
    input.slug ?? freeSlug(slugify(input.name), (s) => assetSlugTaken(db, project.id, s));
  if (input.slug) checkSlug(slug, assetSlugTaken(db, project.id, slug));
  const { id } = db
    .insert(assets)
    .values({
      id: newId(),
      projectId: project.id,
      slug,
      name: input.name,
      type: input.type ?? "other",
      typeAuto: input.type === undefined,
      description: input.description ?? "",
    })
    .returning({ id: assets.id })
    .get();
  return getAsset(db, id);
}

export type AssetFilter = {
  project?: string;
  type?: AssetType;
  status?: VersionStatus;
  archive?: ArchiveFilter;
  /** ID des letzten Assets der vorigen Seite. */
  cursor?: string;
  limit?: number;
};

/**
 * Neueste zuerst. Die Seite endet vor `cursor`; da IDs zeitlich sortiert sind,
 * verschieben neu angelegte Assets keine späteren Seiten.
 */
export function listAssets(db: Db, filter: AssetFilter = {}) {
  const limit = filter.limit ?? 50;
  const projectId = filter.project ? getProject(db, filter.project).id : undefined;
  const rows = assetSelect(db)
    .where(
      and(
        projectId ? eq(assets.projectId, projectId) : undefined,
        filter.type ? eq(assets.type, filter.type) : undefined,
        filter.status ? eq(versions.status, filter.status) : undefined,
        archiveCondition(assets.archivedAt, filter.archive ?? "active"),
        filter.cursor ? lt(assets.id, filter.cursor) : undefined,
      ),
    )
    .orderBy(desc(assets.id))
    .limit(limit + 1)
    .all();
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1)?.id : undefined };
}

export function updateAsset(
  db: Db,
  id: string,
  patch: { name?: string; slug?: string; description?: string; type?: AssetType },
): Asset {
  const asset = getAsset(db, id);
  if (patch.slug !== undefined && patch.slug !== asset.slug) {
    checkSlug(patch.slug, assetSlugTaken(db, asset.projectId, patch.slug));
  }
  if (Object.keys(patch).length > 0) {
    // Ein ausdrücklich gesetzter Typ bleibt, auch wenn spätere Versionen andere Dateien haben.
    const typeAuto = patch.type === undefined ? asset.typeAuto : false;
    db.update(assets)
      .set({ ...patch, typeAuto })
      .where(eq(assets.id, id))
      .run();
  }
  return getAsset(db, id);
}

export function setAssetArchived(db: Db, id: string, archived: boolean): Asset {
  getAsset(db, id);
  db.update(assets)
    .set({ archivedAt: archived ? new Date() : null })
    .where(eq(assets.id, id))
    .run();
  return getAsset(db, id);
}

/** Verschiebt ein Asset; ist der Slug im Zielprojekt vergeben, bekommt es einen freien. */
export function moveAsset(db: Db, id: string, project: string): Asset {
  const asset = getAsset(db, id);
  const target = getProject(db, project);
  if (target.id !== asset.projectId) {
    const slug = freeSlug(asset.slug, (s) => assetSlugTaken(db, target.id, s));
    db.update(assets).set({ projectId: target.id, slug }).where(eq(assets.id, id)).run();
  }
  return getAsset(db, id);
}

// ---------------------------------------------------------------- Blobs und Versionen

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
  const main = files.filter((f) => f.role === "main");
  if (main.length !== 1 || !main[0]) {
    throw new DomainError("invalid", "Eine Version braucht genau eine Hauptdatei");
  }
  for (const f of files) checkPath(f.path);
  if (new Set(files.map((f) => f.path)).size !== files.length) {
    throw new DomainError("invalid", "Dateipfade müssen eindeutig sein");
  }
  const mainFile = main[0];

  return db.transaction((tx) => {
    const asset = tx
      .select({ id: assets.id, typeAuto: assets.typeAuto })
      .from(assets)
      .where(eq(assets.id, input.assetId))
      .get();
    if (!asset) throw new DomainError("not_found", "Asset nicht gefunden");

    const shas = [...new Set(files.map((f) => f.sha256))];
    const known = tx.select().from(blobs).where(inArray(blobs.sha256, shas)).all();
    const missing = shas.filter((sha) => !known.some((k) => k.sha256 === sha));
    if (missing.length > 0) {
      throw new DomainError("invalid", `Unbekannte Blobs: ${missing.join(", ")}`);
    }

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

    const mainMime = known.find((k) => k.sha256 === mainFile.sha256)?.mime ?? "";
    tx.update(assets)
      .set({
        currentVersionId: version.id,
        ...(asset.typeAuto ? { type: deriveAssetType(mainMime, mainFile.path) } : {}),
      })
      .where(eq(assets.id, input.assetId))
      .run();
    return { ...version, files };
  });
}
