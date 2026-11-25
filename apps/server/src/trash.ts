// Endgültiges Löschen aus dem Papierkorb samt Dateien (ADR 0024).
import type { AuditContext } from "@kiste/core";
import { blobRegistered, type Db, purgeAsset } from "@kiste/core/db";
import type { BlobStore } from "@kiste/core/storage";

/**
 * Löscht ein Asset aus dem Papierkorb und danach die Dateien, auf die nichts mehr zeigt. Eine Datei, die sich nicht
 * löschen lässt, bleibt als Waise liegen; die Zeile ist schon weg.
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
    // ponytail: zwischen Prüfung und Löschen bleibt ein Fenster von Mikrosekunden; eine Sperre gegen das Eintragen
    // neuer Blobs wäre der Ausweg, falls es je trifft.
    if (!blobRegistered(db, sha)) await blobs.delete(sha).catch(() => {});
  }
  return { blobs: freed.length };
}
