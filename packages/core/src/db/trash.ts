// Trash, permanent deletion and deletion suggestions (F-94, ADR 0024).
import { and, eq, inArray, isNotNull, isNull, lt, notExists, sql } from "drizzle-orm";
import { type AuditContext, DomainError, NEEDED_PURPOSE_MAX_LENGTH } from "../index.ts";
import { assetTarget, recordAudit } from "./audit.ts";
import { type Asset, getAsset } from "./catalog.ts";
import type { Conn } from "./index.ts";
import {
  assets,
  assetTags,
  blobs,
  blobTokenUploaders,
  blobUploaders,
  candidates,
  commentMentions,
  comments,
  jobs,
  renditions,
  searchDocs,
  shareLinks,
  statusChanges,
  uploadIntents,
  usage,
  versionFiles,
  versions,
} from "./schema.ts";

export const DELETION_REASON_MAX_LENGTH = 500;

/** An asset that is "needed for" something (ADR 0028) may neither go to the trash nor be suggested for deletion. */
function assertNotNeeded(asset: Asset) {
  if (asset.needed) {
    throw new DomainError(
      "conflict",
      `The asset is needed (${asset.needed.purpose}); choose "No longer needed" first`,
      "needed",
    );
  }
}

/** An asset in game (open row in `usage`, ADR 0023) may neither go to the trash nor be suggested for deletion. */
function assertNotInGame(db: Conn, id: string) {
  const open = db
    .select({ id: usage.id })
    .from(usage)
    .where(and(eq(usage.assetId, id), isNull(usage.until)))
    .get();
  if (open) {
    throw new DomainError(
      "conflict",
      "The asset is in the game (kiste.json); take it out of the game first and run `kiste sync`",
      "in_game",
    );
  }
}

/**
 * Moves an asset to the trash: archives it too, and a deletion suggestion is resolved with it. Its candidate sets that
 * are not there yet come along with the same time (ADR 0027). `audit`: `asset.trashed` per asset and set.
 */
export function trashAsset(db: Conn, id: string, by: string | null, audit?: AuditContext): Asset {
  return db.transaction((tx) => {
    const before = getAsset(tx, id);
    if (before.deletedAt) return before;
    assertNotInGame(tx, id);
    assertNotNeeded(before);
    const now = new Date();
    tx.update(assets)
      .set({
        deletedAt: now,
        deletedBy: by,
        archivedAt: before.archivedAt ?? now,
        deletionSuggestedAt: null,
        deletionSuggestedBy: null,
        deletionSuggestionReason: null,
      })
      .where(eq(assets.id, id))
      .run();
    recordAudit(tx, audit, () => ({
      action: "asset.trashed",
      ...assetTarget(tx, id),
      details: {},
    }));
    const runs = tx
      .select({ id: assets.id })
      .from(assets)
      .where(
        // Only runs in the target's project: a set in another project (target moved since) stays as it is.
        and(
          eq(assets.setTargetId, id),
          eq(assets.projectId, before.projectId),
          isNull(assets.deletedAt),
        ),
      )
      .all()
      .map((r) => r.id);
    if (runs.length > 0) {
      // `archived_at = deleted_at` remembers that only the trash archived the set (see `restoreAsset`).
      tx.update(assets)
        .set({
          deletedAt: now,
          deletedBy: by,
          archivedAt: sql`coalesce(${assets.archivedAt}, ${now.getTime()})`,
          deletionSuggestedAt: null,
          deletionSuggestedBy: null,
          deletionSuggestionReason: null,
        })
        .where(inArray(assets.id, runs))
        .run();
      for (const run of runs) {
        recordAudit(tx, audit, () => ({
          action: "asset.trashed",
          ...assetTarget(tx, run),
          details: {},
        }));
      }
    }
    return getAsset(tx, id);
  });
}

/**
 * Restores an asset from the trash, as an active (not archived) one, with the candidate sets that went in with it (same
 * time, ADR 0027); a set that was archived before stays archived. `audit`: `asset.restored` per asset and set.
 */
export function restoreAsset(db: Conn, id: string, audit?: AuditContext): Asset {
  return db.transaction((tx) => {
    const before = getAsset(tx, id);
    if (!before.deletedAt) return before;
    tx.update(assets)
      .set({ deletedAt: null, deletedBy: null, archivedAt: null })
      .where(eq(assets.id, id))
      .run();
    recordAudit(tx, audit, () => ({
      action: "asset.restored",
      ...assetTarget(tx, id),
      details: {},
    }));
    const runs = tx
      .select({ id: assets.id })
      .from(assets)
      .where(
        and(
          eq(assets.setTargetId, id),
          eq(assets.projectId, before.projectId),
          eq(assets.deletedAt, before.deletedAt),
        ),
      )
      .all()
      .map((r) => r.id);
    if (runs.length > 0) {
      tx.update(assets)
        .set({
          deletedAt: null,
          deletedBy: null,
          archivedAt: sql`CASE WHEN ${assets.archivedAt} = ${assets.deletedAt} THEN NULL ELSE ${assets.archivedAt} END`,
        })
        .where(inArray(assets.id, runs))
        .run();
      for (const run of runs) {
        recordAudit(tx, audit, () => ({
          action: "asset.restored",
          ...assetTarget(tx, run),
          details: {},
        }));
      }
    }
    return getAsset(tx, id);
  });
}

/**
 * Deletes an asset from the trash permanently: versions, files, renditions, comments, tags, status history, "in game"
 * history, guest links and search index. References from other assets (a set's target, candidates) are cleared. Returns
 * the blobs nothing points to anymore; their rows are already gone, the caller deletes the files. `audit`:
 * `asset.purged` (`reason`: `admin` early, `deadline` after `KISTE_TRASH_DAYS`).
 */
export function purgeAsset(
  db: Conn,
  id: string,
  reason: "admin" | "deadline",
  audit?: AuditContext,
): { blobs: string[] } {
  return db.transaction((tx) => {
    const asset = getAsset(tx, id);
    if (!asset.deletedAt) {
      throw new DomainError(
        "conflict",
        "Only assets in the trash can be deleted permanently",
        "not_trashed",
      );
    }
    assertNotInGame(tx, id);
    const versionIds = tx
      .select({ id: versions.id })
      .from(versions)
      .where(eq(versions.assetId, id))
      .all()
      .map((v) => v.id);
    const commentIds = tx
      .select({ id: comments.id })
      .from(comments)
      .where(eq(comments.assetId, id))
      .all()
      .map((c) => c.id);
    const shas = new Set(
      [
        ...(versionIds.length
          ? tx
              .select({ sha: versionFiles.blobSha256 })
              .from(versionFiles)
              .where(inArray(versionFiles.versionId, versionIds))
              .all()
          : []),
        ...(versionIds.length
          ? tx
              .select({ sha: renditions.blobSha256 })
              .from(renditions)
              .where(inArray(renditions.versionId, versionIds))
              .all()
          : []),
      ].map((r) => r.sha),
    );
    // Before, while project and reference can still be resolved.
    recordAudit(tx, audit, () => ({
      action: "asset.purged",
      ...assetTarget(tx, id),
      details: { name: asset.name, versions: versionIds.length, reason },
    }));

    // References to this asset, its versions and comments, also from other assets.
    tx.update(assets)
      .set({
        currentVersionId: null,
        setFavoriteId: null,
        setPickId: null,
        setPickThreadId: null,
        setTargetId: null,
      })
      .where(eq(assets.id, id))
      .run();
    tx.update(assets).set({ setTargetId: null }).where(eq(assets.setTargetId, id)).run();
    if (versionIds.length) {
      tx.update(candidates)
        .set({ promotedVersionId: null })
        .where(inArray(candidates.promotedVersionId, versionIds))
        .run();
      tx.update(candidates)
        .set({ targetVersionId: null })
        .where(inArray(candidates.targetVersionId, versionIds))
        .run();
      tx.delete(candidates).where(inArray(candidates.versionId, versionIds)).run();
      tx.update(uploadIntents)
        .set({ versionId: null })
        .where(inArray(uploadIntents.versionId, versionIds))
        .run();
      tx.delete(jobs)
        .where(inArray(jobs.ref, [...versionIds, id]))
        .run();
    }
    if (commentIds.length) {
      tx.delete(commentMentions).where(inArray(commentMentions.commentId, commentIds)).run();
    }
    tx.delete(comments).where(eq(comments.assetId, id)).run();
    tx.delete(statusChanges).where(eq(statusChanges.assetId, id)).run();
    tx.delete(usage).where(eq(usage.assetId, id)).run();
    tx.delete(shareLinks).where(eq(shareLinks.assetId, id)).run();
    tx.delete(assetTags).where(eq(assetTags.assetId, id)).run();
    if (versionIds.length) {
      tx.delete(versionFiles).where(inArray(versionFiles.versionId, versionIds)).run();
      tx.delete(renditions).where(inArray(renditions.versionId, versionIds)).run();
    }
    tx.delete(versions).where(eq(versions.assetId, id)).run();
    tx.run(
      sql`DELETE FROM asset_fts WHERE rowid = (SELECT id FROM search_docs WHERE asset_id = ${id})`,
    );
    tx.delete(searchDocs).where(eq(searchDocs.assetId, id)).run();
    tx.delete(assets).where(eq(assets.id, id)).run();

    // The caller deletes the files after the commit, each only after `blobRegistered` (an upload of the same content
    // may have registered it again in the meantime).
    const unreferenced = (sha: string) =>
      and(
        notExists(
          tx.select({ x: sql`1` }).from(versionFiles).where(eq(versionFiles.blobSha256, sha)),
        ),
        notExists(tx.select({ x: sql`1` }).from(renditions).where(eq(renditions.blobSha256, sha))),
      );
    const freed = [...shas].filter((sha) => {
      // Who uploaded a blob that goes away no longer needs a record of it (#34).
      tx.delete(blobUploaders)
        .where(and(eq(blobUploaders.sha256, sha), unreferenced(sha)))
        .run();
      tx.delete(blobTokenUploaders)
        .where(and(eq(blobTokenUploaders.sha256, sha), unreferenced(sha)))
        .run();
      return (
        tx
          .delete(blobs)
          .where(and(eq(blobs.sha256, sha), unreferenced(sha)))
          .run().changes > 0
      );
    });
    return { blobs: freed };
  });
}

/** Assets that went to the trash before `before`, oldest first (for the cleanup after the deadline). */
export function trashedBefore(db: Conn, before: Date, limit: number): string[] {
  return db
    .select({ id: assets.id })
    .from(assets)
    .where(
      and(
        isNotNull(assets.deletedAt),
        lt(assets.deletedAt, before),
        // In game (trashed before ADR 0024 or by hand) it stays, instead of blocking every run.
        notExists(
          db
            .select({ x: sql`1` })
            .from(usage)
            .where(and(eq(usage.assetId, assets.id), isNull(usage.until))),
        ),
      ),
    )
    .orderBy(assets.deletedAt)
    .limit(limit)
    .all()
    .map((r) => r.id);
}

/**
 * Suggests deleting an asset (agents and humans from editor up); a new suggestion replaces the old one. `audit`:
 * `asset.deletion_suggested`.
 */
export function suggestDeletion(
  db: Conn,
  id: string,
  input: { reason: string; by: string | null },
  audit?: AuditContext,
): Asset {
  return db.transaction((tx) => {
    const before = getAsset(tx, id);
    if (before.deletedAt) {
      throw new DomainError("conflict", "The asset is already in the trash", "trashed");
    }
    assertNotInGame(tx, id);
    assertNotNeeded(before);
    const reason = input.reason.trim().slice(0, DELETION_REASON_MAX_LENGTH);
    tx.update(assets)
      .set({
        deletionSuggestedAt: new Date(),
        deletionSuggestedBy: input.by,
        deletionSuggestionReason: reason,
      })
      .where(eq(assets.id, id))
      .run();
    recordAudit(tx, audit, () => ({
      action: "asset.deletion_suggested",
      ...assetTarget(tx, id),
      details: { reason },
    }));
    return getAsset(tx, id);
  });
}

/** Dismisses a deletion suggestion. `audit`: `asset.deletion_suggestion_cleared`, only if there was one. */
export function clearDeletionSuggestion(db: Conn, id: string, audit?: AuditContext): Asset {
  return db.transaction((tx) => {
    const before = getAsset(tx, id);
    if (!before.deletionSuggestedAt) return before;
    tx.update(assets)
      .set({
        deletionSuggestedAt: null,
        deletionSuggestedBy: null,
        deletionSuggestionReason: null,
      })
      .where(eq(assets.id, id))
      .run();
    recordAudit(tx, audit, () => ({
      action: "asset.deletion_suggestion_cleared",
      ...assetTarget(tx, id),
      details: {},
    }));
    return getAsset(tx, id);
  });
}

/** Whether a blob's row exists (again); before deleting its file after `purgeAsset`. */
export function blobRegistered(db: Conn, sha256: string): boolean {
  return db.select({ x: sql`1` }).from(blobs).where(eq(blobs.sha256, sha256)).get() !== undefined;
}

/**
 * Marks an asset as "needed for" `purpose` (ADR 0028) or replaces the purpose; agents and humans from editor up. Only
 * assets, no candidate sets; in the trash `trashed`. `audit`: `asset.needed_set`.
 */
export function setNeeded(
  db: Conn,
  id: string,
  input: { purpose: string; by: string | null },
  audit?: AuditContext,
): Asset {
  return db.transaction((tx) => {
    const before = getAsset(tx, id);
    if (before.kind !== "asset") {
      throw new DomainError("invalid", "Only assets can be needed, not candidate sets");
    }
    if (before.deletedAt) {
      throw new DomainError("conflict", "The asset is in the trash", "trashed");
    }
    const purpose = input.purpose.trim().slice(0, NEEDED_PURPOSE_MAX_LENGTH);
    if (!purpose) throw new DomainError("invalid", "The purpose is missing");
    if (before.needed?.purpose === purpose) return before;
    tx.update(assets)
      .set({ neededFor: purpose, neededAt: new Date(), neededBy: input.by })
      .where(eq(assets.id, id))
      .run();
    recordAudit(tx, audit, () => ({
      action: "asset.needed_set",
      ...assetTarget(tx, id),
      details: { purpose },
    }));
    return getAsset(tx, id);
  });
}

/** Removes "needed for" (ADR 0028). `audit`: `asset.needed_cleared`. */
export function clearNeeded(db: Conn, id: string, audit?: AuditContext): Asset {
  return db.transaction((tx) => {
    const before = getAsset(tx, id);
    if (!before.needed) return before;
    tx.update(assets)
      .set({ neededFor: null, neededAt: null, neededBy: null })
      .where(eq(assets.id, id))
      .run();
    recordAudit(tx, audit, () => ({
      action: "asset.needed_cleared",
      ...assetTarget(tx, id),
      details: { purpose: before.needed?.purpose ?? "" },
    }));
    return getAsset(tx, id);
  });
}
