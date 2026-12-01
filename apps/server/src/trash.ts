// Final deletion from the trash, including files (ADR 0024).
import type { AuditContext } from "@kiste/core";
import { blobRegistered, type Db, purgeAsset } from "@kiste/core/db";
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
  for (const sha of freed) {
    // ponytail: between the check and the delete there is a window of microseconds; a lock against inserting new
    // blobs would be the way out if it ever hits.
    if (!blobRegistered(db, sha)) await blobs.delete(sha).catch(() => {});
  }
  return { blobs: freed.length };
}
