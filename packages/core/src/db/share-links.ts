// Gast-Links (F-76, ADR 0019): anlegen, auflisten, widerrufen (einzeln und alle eines Kontos beim Deaktivieren) und die
// Gültigkeitsprüfung, die an den aktiven Ersteller mit Rolle gebunden ist. Das Token gibt es im Klartext genau einmal, in
// der Rückgabe des Anlegens; gespeichert ist sein SHA-256. Ob ein Link gilt, steht nie in der Zeile: Widerruf und Ablauf
// ja, alles andere (Rolle des Erstellers, Archivstand, Projekt des Assets) wird bei jeder Prüfung neu gelesen.
import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, lte, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  type AuditContext,
  DomainError,
  newId,
  roleAtLeast,
  SHARE_LINK_DEFAULT_DAYS,
  SHARE_LINK_LABEL_MAX_LENGTH,
  SHARE_LINK_MAX_DAYS,
  type ShareLinkState,
} from "../index.ts";
import { hashSecret, newSecret } from "../secrets.ts";
import { recordAudit } from "./audit.ts";
import type { Conn } from "./index.ts";
import { assets, projectMembers, projects, shareLinks, users, versions } from "./schema.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** `last_accessed_at` wird höchstens so oft geschrieben (N-2), wie `last_used_at` bei API-Tokens (`TOKEN_TOUCH_MS`). */
export const SHARE_LINK_TOUCH_MS = 60 * 1000;

type Person = { id: string; handle: string; name: string; kind: "human" | "agent" };

/** Ein Gast-Link für die Liste am Asset: nie Token oder Hash. */
export type ShareLink = {
  id: string;
  assetId: string;
  /** Das **jetzige** Projekt des Assets (es kann seit dem Anlegen verschoben worden sein). */
  projectId: string;
  label: string;
  /** Nummer der eingefrorenen Version. */
  version: number;
  createdBy: Person;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  /** `null` auch, wenn das Admin-Token beim Deaktivieren des Erstellers widerrief. */
  revokedBy: Person | null;
  lastAccessedAt: Date | null;
  state: ShareLinkState;
};

/** Ein gültiger Link, wie ihn die Gast-Routen brauchen (#213): Asset und Version kommen aus der Zeile, nie vom Client. */
export type ResolvedShareLink = {
  id: string;
  assetId: string;
  versionId: string;
  versionNumber: number;
  projectId: string;
  expiresAt: Date;
  lastAccessedAt: Date | null;
};

export type ShareLinkInput = {
  assetId: string;
  /** Nummer der Version; ohne Angabe die aktuelle. */
  version?: number;
  /** Ein aktiver Mensch. */
  createdBy: string;
  /** Ganze Zahl von 1 bis `SHARE_LINK_MAX_DAYS`, Standard `SHARE_LINK_DEFAULT_DAYS`. */
  expiresInDays?: number;
  /** Wird getrimmt, höchstens `SHARE_LINK_LABEL_MAX_LENGTH` Zeichen. */
  label?: string;
};

const creator = alias(users, "creator");
const revoker = alias(users, "revoker");

/**
 * Die eine Abfrage hinter Liste, Prüfung und Widerruf: Link, eingefrorene Version, das jetzige Asset samt Projekt, der
 * Ersteller und seine Mitgliedschaft im **jetzigen** Projekt des Assets. Verknüpft wird nur über Primärschlüssel; eine
 * fehlende Version oder Mitgliedschaft (Left Join) lässt den Link ruhen.
 */
function selectLinks(db: Conn) {
  return db
    .select({
      id: shareLinks.id,
      tokenSha256: shareLinks.tokenSha256,
      assetId: shareLinks.assetId,
      versionId: shareLinks.versionId,
      label: shareLinks.label,
      expiresAt: shareLinks.expiresAt,
      revokedAt: shareLinks.revokedAt,
      lastAccessedAt: shareLinks.lastAccessedAt,
      createdAt: shareLinks.createdAt,
      versionNumber: versions.number,
      versionAssetId: versions.assetId,
      assetKind: assets.kind,
      assetSlug: assets.slug,
      assetArchivedAt: assets.archivedAt,
      projectId: assets.projectId,
      projectSlug: projects.slug,
      projectArchivedAt: projects.archivedAt,
      creator: {
        id: creator.id,
        handle: creator.handle,
        name: creator.name,
        kind: creator.kind,
      },
      creatorIsAdmin: creator.isAdmin,
      creatorDisabledAt: creator.disabledAt,
      memberRole: projectMembers.role,
      revoker: { id: revoker.id, handle: revoker.handle, name: revoker.name, kind: revoker.kind },
    })
    .from(shareLinks)
    .innerJoin(assets, eq(assets.id, shareLinks.assetId))
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .innerJoin(creator, eq(creator.id, shareLinks.createdBy))
    .leftJoin(versions, eq(versions.id, shareLinks.versionId))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, assets.projectId),
        eq(projectMembers.userId, shareLinks.createdBy),
      ),
    )
    .leftJoin(revoker, eq(revoker.id, shareLinks.revokedBy));
}

type LinkRow = NonNullable<ReturnType<ReturnType<typeof selectLinks>["get"]>>;

/**
 * Ob die Bindung des Links hält (ADR 0019): Der Ersteller ist ein aktiver Mensch und globaler Admin oder im jetzigen
 * Projekt des Assets mindestens Bearbeiter; das Asset hat `kind = asset`, weder Asset noch Projekt sind archiviert, und
 * die Version gehört zum Asset. Fail closed: Was fehlt, gilt als verletzt.
 */
function bindingHolds(row: LinkRow): boolean {
  if (row.creator.kind !== "human" || row.creatorDisabledAt !== null) return false;
  const editor = row.memberRole !== null && roleAtLeast(row.memberRole, "editor");
  if (row.creatorIsAdmin !== true && !editor) return false;
  if (row.assetKind !== "asset" || row.assetArchivedAt !== null || row.projectArchivedAt !== null) {
    return false;
  }
  return row.versionAssetId !== null && row.versionAssetId === row.assetId;
}

/**
 * Der Zustand einer Zeile, in dieser Rangfolge: `revoked`, `expired` (`expires_at = jetzt` gilt als abgelaufen),
 * `suspended` (Bindung verletzt), sonst `active`. Dieselbe Prüfung entscheidet `resolveShareLink`: Nur `active` gilt.
 */
function stateOf(row: LinkRow, now: Date): ShareLinkState {
  if (row.revokedAt !== null) return "revoked";
  if (row.expiresAt <= now) return "expired";
  return bindingHolds(row) ? "active" : "suspended";
}

function toShareLink(row: LinkRow, now: Date): ShareLink {
  return {
    id: row.id,
    assetId: row.assetId,
    projectId: row.projectId,
    label: row.label,
    // Eine fehlende Version gibt es nur bei kaputten Daten; der Link ruht dann ohnehin.
    version: row.versionNumber ?? 0,
    createdBy: row.creator,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    revokedBy: row.revoker,
    lastAccessedAt: row.lastAccessedAt,
    state: stateOf(row, now),
  };
}

const linkNotFound = () => new DomainError("not_found", "Gast-Link nicht gefunden");

/** Ein Gast-Link als Ziel im Audit-Log: die Link-ID mit der Referenz `projekt/asset`, nie Token oder Etikett. */
const auditTarget = (row: Pick<LinkRow, "id" | "projectId" | "projectSlug" | "assetSlug">) => ({
  projectId: row.projectId,
  target: { type: "share_link" as const, id: row.id, ref: `${row.projectSlug}/${row.assetSlug}` },
});

/**
 * Legt einen Gast-Link an und liefert das Token im Klartext, das einzige Mal (32 Zufallsbytes als base64url, ohne
 * Präfix), samt dem Link. Fehler: Laufzeit außerhalb 1 bis 90 ganze Tage, Etikett zu lang oder Ersteller kein aktiver
 * Mensch `invalid`; unbekanntes Asset `not_found`; Kandidaten-Set `invalid` (ADR 0006); archiviertes Asset oder Projekt
 * `conflict`; Asset ohne Version `invalid`; unbekannte Version `not_found`. Rollen prüft die Route. Mit Kontext
 * `share_link.created` in derselben Transaktion.
 */
export function createShareLink(
  db: Conn,
  input: ShareLinkInput,
  now = new Date(),
  audit?: AuditContext,
): { token: string; shareLink: ShareLink } {
  const days = input.expiresInDays ?? SHARE_LINK_DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > SHARE_LINK_MAX_DAYS) {
    throw new DomainError(
      "invalid",
      `Die Laufzeit ist eine ganze Zahl von 1 bis ${SHARE_LINK_MAX_DAYS} Tagen`,
    );
  }
  const label = (input.label ?? "").trim();
  if (label.length > SHARE_LINK_LABEL_MAX_LENGTH) {
    throw new DomainError(
      "invalid",
      `Das Etikett hat höchstens ${SHARE_LINK_LABEL_MAX_LENGTH} Zeichen`,
    );
  }
  return db.transaction((tx) => {
    const person = tx
      .select({ kind: users.kind, disabledAt: users.disabledAt })
      .from(users)
      .where(eq(users.id, input.createdBy))
      .get();
    if (person?.kind !== "human" || person.disabledAt !== null) {
      throw new DomainError("invalid", "Gast-Links legt nur ein aktiver Mensch an");
    }
    const asset = tx
      .select({
        kind: assets.kind,
        archivedAt: assets.archivedAt,
        currentVersionId: assets.currentVersionId,
        projectArchivedAt: projects.archivedAt,
      })
      .from(assets)
      .innerJoin(projects, eq(projects.id, assets.projectId))
      .where(eq(assets.id, input.assetId))
      .get();
    if (!asset) throw new DomainError("not_found", "Asset nicht gefunden");
    if (asset.kind !== "asset") {
      throw new DomainError(
        "invalid",
        "Ein Kandidaten-Set hat keine aktuelle Version und lässt sich nicht teilen",
      );
    }
    if (asset.archivedAt || asset.projectArchivedAt) {
      throw new DomainError(
        "conflict",
        "Archivierte Assets und Assets archivierter Projekte lassen sich nicht teilen",
      );
    }
    let versionId: string;
    if (input.version === undefined) {
      if (!asset.currentVersionId) {
        throw new DomainError("invalid", "Das Asset hat noch keine Version");
      }
      versionId = asset.currentVersionId;
    } else {
      const version = tx
        .select({ id: versions.id })
        .from(versions)
        .where(and(eq(versions.assetId, input.assetId), eq(versions.number, input.version)))
        .get();
      if (!version) throw new DomainError("not_found", "Version nicht gefunden");
      versionId = version.id;
    }

    const token = newSecret("");
    const id = newId();
    tx.insert(shareLinks)
      .values({
        id,
        tokenSha256: hashSecret(token),
        assetId: input.assetId,
        versionId,
        label,
        createdBy: input.createdBy,
        expiresAt: new Date(now.getTime() + days * DAY_MS),
        createdAt: now,
      })
      .run();
    const row = selectLinks(tx).where(eq(shareLinks.id, id)).get() as LinkRow;
    recordAudit(tx, audit, () => ({
      action: "share_link.created",
      ...auditTarget(row),
      details: { versionNumber: row.versionNumber ?? 0, expiresAt: row.expiresAt.toISOString() },
    }));
    return { token, shareLink: toShareLink(row, now) };
  });
}

/** Alle Links eines Assets, auch abgelaufene, widerrufene und ruhende, neueste zuerst, je mit `state`. */
export function listShareLinks(db: Conn, assetId: string, now = new Date()): ShareLink[] {
  return selectLinks(db)
    .where(eq(shareLinks.assetId, assetId))
    .orderBy(desc(shareLinks.createdAt), desc(shareLinks.id))
    .all()
    .map((row) => toShareLink(row, now));
}

/** Ein Link per ID (für den Widerruf: Projekt und Ersteller), sonst `not_found` „Gast-Link nicht gefunden“. */
export function getShareLink(db: Conn, id: string, now = new Date()): ShareLink {
  const row = selectLinks(db).where(eq(shareLinks.id, id)).get();
  if (!row) throw linkNotFound();
  return toShareLink(row, now);
}

/**
 * Widerruft einen Link (`revokedBy` `null` nur beim Admin-Token); er gilt ab dem nächsten Request nicht mehr. Ein schon
 * widerrufener bleibt unverändert und schreibt keine zweite Zeile. Wer widerrufen darf, prüft die Route. Mit Kontext
 * `share_link.revoked` in derselben Transaktion.
 */
export function revokeShareLink(
  db: Conn,
  id: string,
  revokedBy: string | null,
  now = new Date(),
  audit?: AuditContext,
): ShareLink {
  return db.transaction((tx) => {
    const row = selectLinks(tx).where(eq(shareLinks.id, id)).get();
    if (!row) throw linkNotFound();
    if (row.revokedAt !== null) return toShareLink(row, now);
    tx.update(shareLinks).set({ revokedAt: now, revokedBy }).where(eq(shareLinks.id, id)).run();
    recordAudit(tx, audit, () => ({
      action: "share_link.revoked",
      ...auditTarget(row),
      details: {},
    }));
    return toShareLink(selectLinks(tx).where(eq(shareLinks.id, id)).get() as LinkRow, now);
  });
}

/**
 * Widerruft alle Links, die `userId` angelegt hat und die weder widerrufen noch abgelaufen sind, auch ruhende (für
 * `setUserDisabled`, in dessen Transaktion). Je Link eine Zeile `share_link.revoked` mit dem Kontext des Handelnden;
 * `revokedBy` ist der handelnde Admin (`null` beim Admin-Token). Liefert die Zahl.
 */
export function revokeShareLinksOf(
  db: Conn,
  userId: string,
  revokedBy: string | null,
  now = new Date(),
  audit?: AuditContext,
): number {
  return db.transaction((tx) => {
    const open = and(
      eq(shareLinks.createdBy, userId),
      isNull(shareLinks.revokedAt),
      gt(shareLinks.expiresAt, now),
    );
    const rows = selectLinks(tx).where(open).orderBy(shareLinks.id).all();
    if (rows.length === 0) return 0;
    tx.update(shareLinks)
      .set({ revokedAt: now, revokedBy })
      .where(
        and(
          open,
          inArray(
            shareLinks.id,
            rows.map((r) => r.id),
          ),
        ),
      )
      .run();
    for (const row of rows) {
      recordAudit(tx, audit, () => ({
        action: "share_link.revoked",
        ...auditTarget(row),
        details: {},
      }));
    }
    return rows.length;
  });
}

/**
 * Der Link zu einem Token, wenn er jetzt gilt, sonst `undefined`, ohne Unterscheidung der Gründe (kein Orakel): unbekannt,
 * widerrufen, abgelaufen, Ersteller kein aktiver Mensch mit Rolle ab Bearbeiter im jetzigen Projekt (oder globaler
 * Admin), Asset kein `asset`, Asset oder Projekt archiviert, Version gehört nicht zum Asset. Eine Abfrage über den
 * eindeutigen Index auf `token_sha256`, ohne Cache; der Treffer wird in konstanter Zeit verglichen. Schreibt nichts
 * (`touchShareLink` ruft der Abruf selbst).
 */
export function resolveShareLink(
  db: Conn,
  token: string,
  now = new Date(),
): ResolvedShareLink | undefined {
  const hashed = hashSecret(token);
  const row = selectLinks(db).where(eq(shareLinks.tokenSha256, hashed)).get();
  if (!row || !timingSafeEqual(Buffer.from(row.tokenSha256, "hex"), Buffer.from(hashed, "hex"))) {
    return undefined;
  }
  if (stateOf(row, now) !== "active" || row.versionNumber === null) return undefined;
  return {
    id: row.id,
    assetId: row.assetId,
    versionId: row.versionId,
    versionNumber: row.versionNumber,
    projectId: row.projectId,
    expiresAt: row.expiresAt,
    lastAccessedAt: row.lastAccessedAt,
  };
}

/**
 * Merkt den Abruf eines Gasts in `last_accessed_at`, höchstens einmal pro Minute (N-2). Nur für gültige Links, nur vom
 * Abruf der Gastsicht (#213). Liefert, ob geschrieben wurde.
 */
export function touchShareLink(db: Conn, id: string, now = new Date()): boolean {
  const due: SQL | undefined = or(
    isNull(shareLinks.lastAccessedAt),
    lte(shareLinks.lastAccessedAt, new Date(now.getTime() - SHARE_LINK_TOUCH_MS)),
  );
  return (
    db
      .update(shareLinks)
      .set({ lastAccessedAt: now })
      .where(and(eq(shareLinks.id, id), due))
      .run().changes > 0
  );
}
