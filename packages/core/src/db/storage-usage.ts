// Storage usage per project and in total (ADR 0036): SQL aggregates on request, no cache.
import { sql } from "drizzle-orm";
import type { Conn } from "./index.ts";

/** What a project's files take, counted once per distinct blob within the project. */
export type ProjectStorage = {
  id: string;
  slug: string;
  name: string;
  archivedAt: Date | null;
  /** Normal assets outside the trash (archived ones included); candidate sets are not counted. */
  assets: number;
  /** Distinct blobs the project references: main and extra files, renditions, candidates, of every version. */
  files: number;
  /** Bytes of the blobs an asset outside the trash references (archived assets and candidate sets included). */
  inUseBytes: number;
  /**
   * Bytes of the blobs only assets in the trash reference (in this project): they go after `KISTE_TRASH_DAYS`, unless
   * another project uses them too.
   */
  inTrashBytes: number;
};

/** Every stored blob once, split by whether a version references it. */
export type BlobTotals = {
  files: number;
  bytes: number;
  /** Referenced by at least one version file or rendition. */
  referencedFiles: number;
  referencedBytes: number;
  /** Rows without a reference: uploaded but never attached, or left by a version that failed. */
  unreferencedFiles: number;
  unreferencedBytes: number;
};

type ProjectRow = {
  id: string;
  slug: string;
  name: string;
  archived_at: number | null;
  assets: number;
  files: number;
  in_use: number | null;
  in_trash: number | null;
};

/**
 * Storage per project, sorted by name; with `projectId` only that project (empty if it does not exist). A blob shared
 * by two projects counts in both; within one project it counts once, as "in use" as soon as one asset outside the
 * trash references it.
 */
export function projectStorage(db: Conn, projectId?: string): ProjectStorage[] {
  const only = projectId === undefined ? sql`1` : sql`p.id = ${projectId}`;
  const onlyRefs = projectId === undefined ? sql`1` : sql`a.project_id = ${projectId}`;
  const rows = db.all<ProjectRow>(sql`
    WITH refs(project_id, sha, trashed) AS (
      SELECT a.project_id, vf.blob_sha256, a.deleted_at IS NOT NULL FROM version_files vf
        JOIN versions v ON v.id = vf.version_id JOIN assets a ON a.id = v.asset_id WHERE ${onlyRefs}
      UNION ALL
      SELECT a.project_id, r.blob_sha256, a.deleted_at IS NOT NULL FROM renditions r
        JOIN versions v ON v.id = r.version_id JOIN assets a ON a.id = v.asset_id WHERE ${onlyRefs}
    ),
    per(project_id, sha, trashed) AS (
      SELECT project_id, sha, min(trashed) FROM refs GROUP BY project_id, sha
    ),
    sums(project_id, files, in_use, in_trash) AS (
      SELECT per.project_id, count(*),
        sum(CASE WHEN per.trashed = 0 THEN b.size END),
        sum(CASE WHEN per.trashed = 1 THEN b.size END)
      FROM per JOIN blobs b ON b.sha256 = per.sha GROUP BY per.project_id
    )
    SELECT p.id, p.slug, p.name, p.archived_at,
      (SELECT count(*) FROM assets a
        WHERE a.project_id = p.id AND a.kind = 'asset' AND a.deleted_at IS NULL) AS assets,
      coalesce(s.files, 0) AS files, s.in_use, s.in_trash
    FROM projects p LEFT JOIN sums s ON s.project_id = p.id
    WHERE ${only}
    ORDER BY p.name`);
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    archivedAt: r.archived_at === null ? null : new Date(r.archived_at),
    assets: r.assets,
    files: r.files,
    inUseBytes: r.in_use ?? 0,
    inTrashBytes: r.in_trash ?? 0,
  }));
}

/** Every row of `blobs` once: what the store holds according to the database. */
export function blobTotals(db: Conn): BlobTotals {
  const row = db.get<{
    files: number;
    bytes: number | null;
    ref_files: number | null;
    ref_bytes: number | null;
  }>(sql`
    WITH marked AS (
      SELECT b.size,
        EXISTS (SELECT 1 FROM version_files vf WHERE vf.blob_sha256 = b.sha256)
          OR EXISTS (SELECT 1 FROM renditions r WHERE r.blob_sha256 = b.sha256) AS referenced
      FROM blobs b
    )
    SELECT count(*) AS files, sum(size) AS bytes,
      sum(referenced) AS ref_files, sum(CASE WHEN referenced THEN size END) AS ref_bytes
    FROM marked`);
  const files = row?.files ?? 0;
  const bytes = row?.bytes ?? 0;
  const referencedFiles = row?.ref_files ?? 0;
  const referencedBytes = row?.ref_bytes ?? 0;
  return {
    files,
    bytes,
    referencedFiles,
    referencedBytes,
    unreferencedFiles: files - referencedFiles,
    unreferencedBytes: bytes - referencedBytes,
  };
}
