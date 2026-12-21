// Final deletion from the trash and of archived projects, including files (ADR 0024, 0035).
import type { AuditContext } from "@kiste/core";
import { blobRegistered, type Db, deleteProject, purgeAsset } from "@kiste/core/db";
import type { BlobStore } from "@kiste/core/storage";

/**
 * Deletes an asset from the trash, then the files nothing points to anymore. A file that cannot be deleted stays
 * behind as an orphan; the row is already gone.
 */
export async function purgeWithBlobs(
  db: Db,
  blobs: BlobStore,
  id: string,
  reason: "admin" | "deadline",
  audit: AuditContext,
) {
  const { blobs: freed } = purgeAsset(db, id, reason, audit);
  await deleteFreed(db, blobs, freed);
  return { blobs: freed.length };
}

/** Deletes the files of blobs whose rows are gone, each only if no upload registered it again in the meantime. */
async function deleteFreed(db: Db, blobs: BlobStore, freed: readonly string[]) {
  for (const sha of freed) {
    // ponytail: between the check and the delete there is a window of microseconds; a lock against inserting new
    // blobs would be the way out if it ever hits.
    if (!blobRegistered(db, sha)) await blobs.delete(sha).catch(() => {});
  }
}

/**
 * Deletes an archived project for good (ADR 0035), then the files nothing points to anymore, like `purgeWithBlobs`. A
 * file that cannot be deleted stays behind as an orphan; the rows are already gone.
 */
export async function deleteProjectWithBlobs(
  db: Db,
  blobs: BlobStore,
  project: string,
  confirm: string,
  audit: AuditContext,
) {
  const { preview, blobs: freed, tokensRevoked } = deleteProject(db, project, confirm, audit);
  await deleteFreed(db, blobs, freed);
  return { ...preview, blobs: freed.length, tokensRevoked };
}
