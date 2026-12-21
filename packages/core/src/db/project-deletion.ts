// Deleting an archived project for good, with everything in it (ADR 0035).
import { and, eq, inArray, isNotNull, like, or, sql } from "drizzle-orm";
import { type AuditContext, DomainError } from "../index.ts";
import { projectTarget, recordAudit } from "./audit.ts";
import { getProject } from "./catalog.ts";
import type { Conn } from "./index.ts";
import {
  accountLinks,
  apiTokens,
  assets,
  assetTags,
  blobs,
  blobTokenUploaders,
  blobUploaders,
  candidates,
  commentMentions,
  comments,
  jobs,
  projectMembers,
  projectSeen,
  projects,
  renditions,
  searchDocs,
  shareLinks,
  statusChanges,
  uploadIntents,
  usage,
  versionFiles,
  versions,
} from "./schema.ts";

/** At most this many names of assets in game or needed in the preview; the counts name all. */
export const PROJECT_DELETION_NAMES_MAX = 20;

/** What deleting a project takes with it: the numbers the confirmation dialog shows (ADR 0035). */
export type ProjectDeletionPreview = {
  /** Normal assets, the trash included. */
  assets: number;
  candidateSets: number;
  versions: number;
  /** Comments and replies. */
  comments: number;
  guestLinks: number;
  members: number;
  /** Assets with an open "in game" row (ADR 0023): count and the first `PROJECT_DELETION_NAMES_MAX`. */
  inGame: { count: number; assets: { slug: string; name: string }[] };
  /** Assets marked "needed for" (ADR 0028). */
  needed: { count: number; assets: { slug: string; name: string; purpose: string }[] };
  /** Files only this project references (no version of another project does): they go with it. */
  files: number;
  /** Their size in bytes; approximate, an upload of the same content in the meantime keeps a file. */
  bytes: number;
};

const assetIdsOf = (db: Conn, projectId: string) =>
  db.select({ id: assets.id }).from(assets).where(eq(assets.projectId, projectId));

const versionIdsOf = (db: Conn, projectId: string) =>
  db
    .select({ id: versions.id })
    .from(versions)
    .innerJoin(assets, eq(assets.id, versions.assetId))
    .where(eq(assets.projectId, projectId));

const count = (db: Conn, query: ReturnType<typeof sql>) => db.get<{ n: number }>(query)?.n ?? 0;

/** Distinct blobs the project's versions reference (files and renditions). */
function projectShas(db: Conn, projectId: string): string[] {
  return db
    .all<{ sha: string }>(sql`
      SELECT vf.blob_sha256 AS sha FROM version_files vf
        JOIN versions v ON v.id = vf.version_id JOIN assets a ON a.id = v.asset_id
        WHERE a.project_id = ${projectId}
      UNION
      SELECT r.blob_sha256 FROM renditions r
        JOIN versions v ON v.id = r.version_id JOIN assets a ON a.id = v.asset_id
        WHERE a.project_id = ${projectId}`)
    .map((r) => r.sha);
}

/** The project's blobs that no version of another project references, with their total size. */
function exclusiveFiles(db: Conn, projectId: string) {
  const row = db.get<{ files: number; bytes: number | null }>(sql`
    WITH mine(sha) AS (
      SELECT vf.blob_sha256 FROM version_files vf
        JOIN versions v ON v.id = vf.version_id JOIN assets a ON a.id = v.asset_id
        WHERE a.project_id = ${projectId}
      UNION
      SELECT r.blob_sha256 FROM renditions r
        JOIN versions v ON v.id = r.version_id JOIN assets a ON a.id = v.asset_id
        WHERE a.project_id = ${projectId}
    )
    SELECT count(*) AS files, sum(b.size) AS bytes FROM mine
      JOIN blobs b ON b.sha256 = mine.sha
      WHERE NOT EXISTS (
        SELECT 1 FROM version_files vf JOIN versions v ON v.id = vf.version_id JOIN assets a ON a.id = v.asset_id
          WHERE vf.blob_sha256 = mine.sha AND a.project_id <> ${projectId}
      ) AND NOT EXISTS (
        SELECT 1 FROM renditions r JOIN versions v ON v.id = r.version_id JOIN assets a ON a.id = v.asset_id
          WHERE r.blob_sha256 = mine.sha AND a.project_id <> ${projectId}
      )`);
  return { files: row?.files ?? 0, bytes: row?.bytes ?? 0 };
}

function previewOf(db: Conn, projectId: string): ProjectDeletionPreview {
  const kinds = db
    .select({ kind: assets.kind, n: sql<number>`count(*)` })
    .from(assets)
    .where(eq(assets.projectId, projectId))
    .groupBy(assets.kind)
    .all();
  const kindCount = (kind: string) => kinds.find((k) => k.kind === kind)?.n ?? 0;
  const openUsage = sql`EXISTS (SELECT 1 FROM usage u WHERE u.asset_id = ${assets.id} AND u.until IS NULL)`;
  const inGame = db
    .select({ slug: assets.slug, name: assets.name })
    .from(assets)
    .where(and(eq(assets.projectId, projectId), openUsage))
    .orderBy(assets.name)
    .all();
  const needed = db
    .select({ slug: assets.slug, name: assets.name, purpose: assets.neededFor })
    .from(assets)
    .where(and(eq(assets.projectId, projectId), isNotNull(assets.neededFor)))
    .orderBy(assets.name)
    .all();
  return {
    assets: kindCount("asset"),
    candidateSets: kindCount("candidate_set"),
    versions: count(
      db,
      sql`SELECT count(*) AS n FROM versions v JOIN assets a ON a.id = v.asset_id WHERE a.project_id = ${projectId}`,
    ),
    comments: count(
      db,
      sql`SELECT count(*) AS n FROM comments c JOIN assets a ON a.id = c.asset_id WHERE a.project_id = ${projectId}`,
    ),
    guestLinks: count(
      db,
      sql`SELECT count(*) AS n FROM share_links s JOIN assets a ON a.id = s.asset_id WHERE a.project_id = ${projectId}`,
    ),
    members: count(
      db,
      sql`SELECT count(*) AS n FROM project_members WHERE project_id = ${projectId}`,
    ),
    inGame: { count: inGame.length, assets: inGame.slice(0, PROJECT_DELETION_NAMES_MAX) },
    needed: {
      count: needed.length,
      assets: needed
        .slice(0, PROJECT_DELETION_NAMES_MAX)
        .map((a) => ({ slug: a.slug, name: a.name, purpose: a.purpose ?? "" })),
    },
    ...exclusiveFiles(db, projectId),
  };
}

/** The numbers for the confirmation dialog of deleting a project; any project, archived or not. */
export function projectDeletionPreview(db: Conn, idOrSlug: string): ProjectDeletionPreview {
  return previewOf(db, getProject(db, idOrSlug).id);
}

/**
 * Deletes an archived project for good (ADR 0035), in one transaction: its assets and candidate sets with versions,
 * file references, renditions, comments, mentions, status and "in game" history, guest links, tags, jobs and search
 * index; members, passes, consumers, the project in pending invitations and in token project lists (a token that
 * reached only this project is revoked, so it never turns into a token for all projects); references from other
 * projects (a set's target, kept candidates) are cleared. Not archived: 409 `project_not_archived`; `confirm` other
 * than the slug: 422 `confirm_mismatch`. Returns the blobs nothing references anymore: their rows (and uploader rows)
 * are gone, the caller deletes the files after `blobRegistered`, as after `purgeAsset`. `audit`: one `project.deleted`
 * with name, slug and the counts; earlier rows of the project stay.
 */
export function deleteProject(
  db: Conn,
  idOrSlug: string,
  confirm: string,
  audit?: AuditContext,
): { preview: ProjectDeletionPreview; blobs: string[]; tokensRevoked: number } {
  return db.transaction((tx) => {
    const project = getProject(tx, idOrSlug);
    if (!project.archivedAt) {
      throw new DomainError(
        "conflict",
        "Only an archived project can be deleted; archive it first",
        "project_not_archived",
      );
    }
    if (confirm !== project.slug) {
      throw new DomainError(
        "invalid",
        "The confirmation does not match the project's slug",
        "confirm_mismatch",
      );
    }
    const id = project.id;
    const preview = previewOf(tx, id);
    const shas = projectShas(tx, id);
    const now = new Date();

    // Tokens: drop the project from every list; a list that becomes empty would mean "all projects" (ADR 0008), so
    // that token is revoked instead and keeps its (now dangling) list.
    let tokensRevoked = 0;
    let tokensNarrowed = 0;
    const tokens = tx
      .select({
        id: apiTokens.id,
        projectIds: apiTokens.projectIds,
        revokedAt: apiTokens.revokedAt,
      })
      .from(apiTokens)
      .where(like(apiTokens.projectIds, `%"${id}"%`))
      .all()
      .filter((t) => t.projectIds.includes(id));
    for (const token of tokens) {
      const rest = token.projectIds.filter((p) => p !== id);
      if (rest.length === 0) {
        if (!token.revokedAt) {
          tx.update(apiTokens).set({ revokedAt: now }).where(eq(apiTokens.id, token.id)).run();
          tokensRevoked++;
        }
      } else {
        tx.update(apiTokens).set({ projectIds: rest }).where(eq(apiTokens.id, token.id)).run();
        tokensNarrowed++;
      }
    }
    // Invitations: a redeemed membership would point to a missing project.
    const links = tx
      .select({ id: accountLinks.id, memberships: accountLinks.memberships })
      .from(accountLinks)
      .where(like(accountLinks.memberships, `%"${id}"%`))
      .all();
    let invitations = 0;
    for (const link of links) {
      const rest = link.memberships.filter((m) => m.projectId !== id);
      if (rest.length === link.memberships.length) continue;
      tx.update(accountLinks).set({ memberships: rest }).where(eq(accountLinks.id, link.id)).run();
      invitations++;
    }

    // Before the rows go, while the project's slug can still be resolved.
    recordAudit(tx, audit, () => ({
      action: "project.deleted",
      ...projectTarget(tx, id),
      details: {
        name: project.name,
        slug: project.slug,
        assets: preview.assets,
        candidateSets: preview.candidateSets,
        versions: preview.versions,
        comments: preview.comments,
        guestLinks: preview.guestLinks,
        members: preview.members,
        inGame: preview.inGame.count,
        needed: preview.needed.count,
        files: preview.files,
        bytes: preview.bytes,
        tokensRevoked,
        tokensNarrowed,
        invitations,
      },
    }));

    const assetIds = assetIdsOf(tx, id);
    const versionIds = versionIdsOf(tx, id);
    const commentIds = tx
      .select({ id: comments.id })
      .from(comments)
      .where(inArray(comments.assetId, assetIds));

    // References into the project from elsewhere and inside it, so the deletes below meet no foreign key.
    tx.update(assets)
      .set({
        currentVersionId: null,
        setFavoriteId: null,
        setPickId: null,
        setPickThreadId: null,
        setTargetId: null,
      })
      .where(eq(assets.projectId, id))
      .run();
    tx.update(assets).set({ setTargetId: null }).where(inArray(assets.setTargetId, assetIds)).run();
    tx.update(candidates)
      .set({ promotedVersionId: null })
      .where(inArray(candidates.promotedVersionId, versionIds))
      .run();
    tx.update(candidates)
      .set({ targetVersionId: null })
      .where(inArray(candidates.targetVersionId, versionIds))
      .run();
    tx.update(uploadIntents)
      .set({ versionId: null })
      .where(inArray(uploadIntents.versionId, versionIds))
      .run();
    tx.delete(candidates).where(inArray(candidates.versionId, versionIds)).run();
    tx.delete(jobs)
      .where(or(inArray(jobs.ref, versionIds), inArray(jobs.ref, assetIds)))
      .run();
    tx.delete(commentMentions).where(inArray(commentMentions.commentId, commentIds)).run();
    tx.delete(comments).where(inArray(comments.assetId, assetIds)).run();
    tx.delete(statusChanges).where(inArray(statusChanges.assetId, assetIds)).run();
    tx.delete(usage)
      .where(or(eq(usage.projectId, id), inArray(usage.assetId, assetIds)))
      .run();
    tx.delete(shareLinks).where(inArray(shareLinks.assetId, assetIds)).run();
    tx.delete(assetTags).where(inArray(assetTags.assetId, assetIds)).run();
    tx.delete(versionFiles).where(inArray(versionFiles.versionId, versionIds)).run();
    tx.delete(renditions).where(inArray(renditions.versionId, versionIds)).run();
    tx.delete(versions).where(inArray(versions.assetId, assetIds)).run();
    tx.run(
      sql`DELETE FROM asset_fts WHERE rowid IN (SELECT s.id FROM search_docs s JOIN assets a ON a.id = s.asset_id WHERE a.project_id = ${id})`,
    );
    tx.delete(searchDocs).where(inArray(searchDocs.assetId, assetIds)).run();
    tx.delete(assets).where(eq(assets.projectId, id)).run();
    tx.delete(projectMembers).where(eq(projectMembers.projectId, id)).run();
    tx.delete(projectSeen).where(eq(projectSeen.projectId, id)).run();
    tx.delete(projects).where(eq(projects.id, id)).run();

    // Blobs nothing references anymore, as in `purgeAsset`; their uploader rows go with them (ADR 0033), those of a
    // blob still referenced elsewhere stay.
    const list = JSON.stringify(shas);
    const unreferenced = (column: ReturnType<typeof sql>) => sql`
      ${column} IN (SELECT value FROM json_each(${list}))
      AND NOT EXISTS (SELECT 1 FROM version_files WHERE blob_sha256 = ${column})
      AND NOT EXISTS (SELECT 1 FROM renditions WHERE blob_sha256 = ${column})`;
    tx.delete(blobUploaders)
      .where(unreferenced(sql`${blobUploaders.sha256}`))
      .run();
    tx.delete(blobTokenUploaders)
      .where(unreferenced(sql`${blobTokenUploaders.sha256}`))
      .run();
    const freed = tx
      .delete(blobs)
      .where(unreferenced(sql`${blobs.sha256}`))
      .returning({ sha: blobs.sha256 })
      .all()
      .map((r) => r.sha);
    return { preview, blobs: freed, tokensRevoked };
  });
}
