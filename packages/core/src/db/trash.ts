// Papierkorb, endgültiges Löschen und Löschvorschläge (F-94, ADR 0024).
import { and, eq, inArray, isNotNull, isNull, lt, notExists, sql } from "drizzle-orm";
import { type AuditContext, DomainError, NEEDED_PURPOSE_MAX_LENGTH } from "../index.ts";
import { assetTarget, recordAudit } from "./audit.ts";
import { type Asset, getAsset } from "./catalog.ts";
import type { Conn } from "./index.ts";
import {
  assets,
  assetTags,
  blobs,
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

/** Ein Asset, das „gebraucht für“ etwas ist (ADR 0028), darf weder in den Papierkorb noch vorgeschlagen werden. */
function assertNotNeeded(asset: Asset) {
  if (asset.needed) {
    throw new DomainError(
      "conflict",
      `Das Asset wird gebraucht (${asset.needed.purpose}); erst „Nicht mehr gebraucht“ wählen`,
      "needed",
    );
  }
}

/** Ein Asset im Spiel (offene Zeile in `usage`, ADR 0023) darf weder in den Papierkorb noch vorgeschlagen werden. */
function assertNotInGame(db: Conn, id: string) {
  const open = db
    .select({ id: usage.id })
    .from(usage)
    .where(and(eq(usage.assetId, id), isNull(usage.until)))
    .get();
  if (open) {
    throw new DomainError(
      "conflict",
      "Das Asset ist im Spiel (kiste.json); erst aus dem Spiel nehmen und `kiste sync` laufen lassen",
      "in_game",
    );
  }
}

/**
 * Legt ein Asset in den Papierkorb: archiviert es mit, ein Löschvorschlag ist damit erledigt. Seine Kandidaten-Sets, die
 * noch nicht dort sind, kommen mit demselben Zeitpunkt mit (ADR 0027). `audit`: `asset.trashed` je Asset und Set.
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
        // Nur Läufe im Projekt des Ziels: Ein Set in einem anderen Projekt (Ziel inzwischen verschoben) bleibt, wie es ist.
        and(
          eq(assets.setTargetId, id),
          eq(assets.projectId, before.projectId),
          isNull(assets.deletedAt),
        ),
      )
      .all()
      .map((r) => r.id);
    if (runs.length > 0) {
      // `archived_at = deleted_at` merkt sich, dass erst der Papierkorb das Set archiviert hat (siehe `restoreAsset`).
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
 * Holt ein Asset aus dem Papierkorb zurück, und zwar als aktives (nicht archiviertes), mit den Kandidaten-Sets, die mit
 * ihm hineinkamen (gleicher Zeitpunkt, ADR 0027); ein Set, das schon vorher archiviert war, bleibt archiviert.
 * `audit`: `asset.restored` je Asset und Set.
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
 * Löscht ein Asset aus dem Papierkorb endgültig: Versionen, Dateien, Renditions, Kommentare, Tags, Statusverlauf,
 * „im Spiel“-Verlauf, Freigabelinks und Suchindex. Verweise anderer Assets (Ziel eines Sets, Kandidaten) werden geleert.
 * Gibt die Blobs zurück, auf die danach nichts mehr zeigt; ihre Zeilen sind schon weg, die Dateien löscht der Aufrufer.
 * `audit`: `asset.purged` (`reason`: `admin` vorzeitig, `deadline` nach `KISTE_TRASH_DAYS`).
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
        "Nur Assets im Papierkorb lassen sich endgültig löschen",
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
    // Vorher, solange sich Projekt und Referenz noch auflösen lassen.
    recordAudit(tx, audit, () => ({
      action: "asset.purged",
      ...assetTarget(tx, id),
      details: { name: asset.name, versions: versionIds.length, reason },
    }));

    // Verweise auf dieses Asset, seine Versionen und Kommentare, auch aus anderen Assets.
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

    // Die Dateien löscht der Aufrufer nach dem Commit, jede erst nach `blobRegistered` (ein Upload desselben Inhalts
    // kann sie inzwischen neu eingetragen haben).
    const freed = [...shas].filter(
      (sha) =>
        tx
          .delete(blobs)
          .where(
            and(
              eq(blobs.sha256, sha),
              notExists(
                tx.select({ x: sql`1` }).from(versionFiles).where(eq(versionFiles.blobSha256, sha)),
              ),
              notExists(
                tx.select({ x: sql`1` }).from(renditions).where(eq(renditions.blobSha256, sha)),
              ),
            ),
          )
          .run().changes > 0,
    );
    return { blobs: freed };
  });
}

/** Assets, die vor `before` in den Papierkorb kamen, älteste zuerst (für das Aufräumen nach Frist). */
export function trashedBefore(db: Conn, before: Date, limit: number): string[] {
  return db
    .select({ id: assets.id })
    .from(assets)
    .where(
      and(
        isNotNull(assets.deletedAt),
        lt(assets.deletedAt, before),
        // Im Spiel (vor ADR 0024 abgelegt oder per Hand) bleibt es liegen, statt jeden Lauf zu blockieren.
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
 * Schlägt vor, ein Asset zu löschen (Agenten und Menschen ab Bearbeiter); ein neuer Vorschlag ersetzt den alten.
 * `audit`: `asset.deletion_suggested`.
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
      throw new DomainError("conflict", "Das Asset liegt schon im Papierkorb", "trashed");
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

/** Verwirft einen Löschvorschlag. `audit`: `asset.deletion_suggestion_cleared`, nur wenn es einen gab. */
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

/** Ob es die Zeile eines Blobs (wieder) gibt; vor dem Löschen seiner Datei nach `purgeAsset`. */
export function blobRegistered(db: Conn, sha256: string): boolean {
  return db.select({ x: sql`1` }).from(blobs).where(eq(blobs.sha256, sha256)).get() !== undefined;
}

/**
 * Markiert ein Asset als „gebraucht für“ `purpose` (ADR 0028) oder ersetzt den Zweck; Agenten und Menschen ab Bearbeiter.
 * Nur Assets, keine Kandidaten-Sets; im Papierkorb `trashed`. `audit`: `asset.needed_set`.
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
      throw new DomainError("invalid", "Nur Assets können gebraucht werden, keine Kandidaten-Sets");
    }
    if (before.deletedAt) {
      throw new DomainError("conflict", "Das Asset liegt im Papierkorb", "trashed");
    }
    const purpose = input.purpose.trim().slice(0, NEEDED_PURPOSE_MAX_LENGTH);
    if (!purpose) throw new DomainError("invalid", "Der Zweck fehlt");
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

/** Nimmt „gebraucht für“ weg (ADR 0028). `audit`: `asset.needed_cleared`. */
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
