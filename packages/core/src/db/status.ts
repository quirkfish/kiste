// Status von Versionen (F-52): Wechsel mit Akteur, Zeitpunkt und Begründung im Verlauf, dazu die offenen
// Verwerfungen, die Agenten als Feedback lesen (#51).
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  AGENT_STATUSES,
  type AuditContext,
  DomainError,
  newId,
  STATUS_REASON_MAX_LENGTH,
  type VersionStatus,
} from "../index.ts";
import { recordAudit, versionTarget } from "./audit.ts";
import { getAsset, getVersion, touchAsset } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { assets, projects, statusChanges, users, versions } from "./schema.ts";
import { indexAsset } from "./search.ts";
import { type UserRef, userRefLookup } from "./users.ts";

/**
 * Wer den Status setzt: ein Benutzer oder das Admin-Token (`userId: null`). Agenten setzen nur `AGENT_STATUSES`;
 * weitere Rechte folgen mit den Rollen (M5). `audit`: Kontext für das Audit-Log (`version.status_changed`).
 */
export type StatusActor = { userId: string | null; audit?: AuditContext };

export type StatusChange = {
  id: string;
  assetId: string;
  versionId: string;
  /** Nummer der Version, deren Status sich geändert hat. */
  version: number;
  from: VersionStatus;
  to: VersionStatus;
  /** `null`, wenn keine Begründung angegeben wurde. */
  reason: string | null;
  /** `null`, wenn das Admin-Token den Status gesetzt hat. */
  actor: UserRef | null;
  createdAt: Date;
};

const changeVersion = alias(versions, "change_version");

const changeSelect = (db: Conn) =>
  db
    .select({
      id: statusChanges.id,
      assetId: statusChanges.assetId,
      versionId: statusChanges.versionId,
      version: changeVersion.number,
      from: statusChanges.from,
      to: statusChanges.to,
      reason: statusChanges.reason,
      actorId: statusChanges.actorId,
      createdAt: statusChanges.createdAt,
    })
    .from(statusChanges)
    .innerJoin(changeVersion, eq(changeVersion.id, statusChanges.versionId));

/** Begründung ohne Rand; leer wird zu `null`. */
function checkReason(reason: string | undefined): string | null {
  if (reason !== undefined && reason.length > STATUS_REASON_MAX_LENGTH) {
    throw new DomainError(
      "invalid",
      `Die Begründung ist länger als ${STATUS_REASON_MAX_LENGTH} Zeichen`,
    );
  }
  return reason?.trim() || null;
}

/** Status, die nur Menschen setzen: ein Urteil (ADR 0008, ADR 0025). */
const HUMAN_STATUSES: readonly VersionStatus[] = ["approved", "rejected"];

/**
 * Setzt den Status der Version `number` und schreibt den Wechsel in den Verlauf. Jeder Wechsel zu einem anderen
 * Status ist erlaubt (kein Zustandsautomat); beim gleichen Status ändert sich nichts, es gibt weder einen Eintrag
 * noch Aktivität (sicheres Wiederholen). Ausnahme (#185): Eine schon verworfene Version erneut mit einer nicht leeren
 * Begründung verwerfen, die sich von der der letzten Verwerfung unterscheidet (ohne Verlaufszeile oder ohne Begründung
 * dort gilt diese als leer), ergibt `conflict` mit dem Grund `already_rejected` und der bestehenden Verwerfung in
 * `details` (`reason`, `by`, `at`); sonst ginge die zweite Begründung still verloren. Ein Wechsel zählt als Aktivität des Assets (F-43), auch bei einer Version, die nicht die
 * aktuelle ist. Agenten dürfen nur `draft` und `review` setzen, Freigeben und Verwerfen bleibt Menschen vorbehalten
 * (ADR 0008); sonst `forbidden` mit dem Grund `agent_status_forbidden`, auch wenn sich nichts ändern würde. Dasselbe
 * gilt für jeden Wechsel eines Agenten an einer Version mit `approved` oder `rejected` (ADR 0025, Nachtrag): Diese
 * Status setzen nur Menschen, und ein Agent nimmt ihr Urteil nicht zurück; sein Weg ist eine neue Version.
 */
export function setVersionStatus(
  db: Conn,
  actor: StatusActor,
  assetId: string,
  number: number,
  input: { status: VersionStatus; reason?: string },
) {
  const reason = checkReason(input.reason);
  return db.transaction((tx) => {
    const version = getVersion(tx, assetId, number);
    const judged = HUMAN_STATUSES.includes(version.status);
    if (actor.userId !== null && (judged || !AGENT_STATUSES.includes(input.status))) {
      const user = tx
        .select({ kind: users.kind })
        .from(users)
        .where(eq(users.id, actor.userId))
        .get();
      if (user?.kind === "agent") {
        throw new DomainError(
          "forbidden",
          AGENT_STATUSES.includes(input.status)
            ? "Ein Mensch hat diese Version beurteilt; ein Agent ändert ihren Status nicht. Der Weg ist eine neue Version"
            : `Agenten setzen nur ${AGENT_STATUSES.join(" oder ")}; Freigeben und Verwerfen bleibt Menschen vorbehalten`,
          "agent_status_forbidden",
        );
      }
    }
    if (version.status === input.status) {
      if (input.status === "rejected" && reason !== null) {
        const last = tx
          .select({
            reason: statusChanges.reason,
            actorId: statusChanges.actorId,
            createdAt: statusChanges.createdAt,
          })
          .from(statusChanges)
          .where(and(eq(statusChanges.versionId, version.id), eq(statusChanges.to, "rejected")))
          .orderBy(desc(statusChanges.createdAt), desc(statusChanges.id))
          .limit(1)
          .get();
        if ((last?.reason ?? null) !== reason) {
          const by = last ? userRefLookup(tx, [last.actorId])(last.actorId) : null;
          throw new DomainError(
            "conflict",
            "Die Version ist schon verworfen, mit einer anderen Begründung",
            "already_rejected",
            { reason: last?.reason ?? null, by, at: last?.createdAt.toISOString() ?? null },
          );
        }
      }
      return version;
    }
    tx.update(versions).set({ status: input.status }).where(eq(versions.id, version.id)).run();
    const statusChangeId = newId();
    tx.insert(statusChanges)
      .values({
        id: statusChangeId,
        versionId: version.id,
        assetId,
        from: version.status,
        to: input.status,
        reason,
        actorId: actor.userId,
      })
      .run();
    // Die Begründung bleibt in `status_changes`; das Protokoll verweist nur auf den Eintrag.
    recordAudit(tx, actor.audit, () => ({
      action: "version.status_changed",
      ...versionTarget(tx, assetId, number),
      details: { number, from: version.status, to: input.status, statusChangeId },
    }));
    touchAsset(tx, assetId);
    // Die Suche filtert über die aktuelle Version; der Index bleibt trotzdem in einem Zug mit der Änderung.
    indexAsset(tx, assetId);
    return getVersion(tx, assetId, number);
  });
}

type ChangeRow = NonNullable<ReturnType<ReturnType<typeof changeSelect>["get"]>>;

function toChanges(db: Conn, rows: ChangeRow[]) {
  const userOf = userRefLookup(
    db,
    rows.map((r) => r.actorId),
  );
  return rows.map(
    ({ actorId, ...change }): StatusChange => ({ ...change, actor: userOf(actorId) }),
  );
}

/**
 * Verlauf der Statuswechsel eines Assets, älteste zuerst; mit `version` nur der einer Version (die es geben
 * muss).
 */
export function listStatusChanges(
  db: Conn,
  assetId: string,
  filter: { version?: number } = {},
): StatusChange[] {
  getAsset(db, assetId);
  if (filter.version !== undefined) getVersion(db, assetId, filter.version);
  const rows = changeSelect(db)
    .where(
      and(
        eq(statusChanges.assetId, assetId),
        filter.version === undefined ? undefined : eq(changeVersion.number, filter.version),
      ),
    )
    .orderBy(asc(statusChanges.createdAt), asc(statusChanges.id))
    .all();
  return toChanges(db, rows);
}

export type OpenRejection = {
  /** Das Asset; `ref` ist `projekt/asset`. */
  asset: { id: string; ref: string; name: string };
  /** Die verworfene Version, zugleich die aktuelle des Assets. */
  version: number;
  versionId: string;
  /** Wer die verworfene Version angelegt hat; `null` ohne Benutzer (Admin-Token). */
  creator: UserRef | null;
  /** Begründung, Urheber und Zeit der letzten Verwerfung; leer, wenn die Version verworfen wurde, bevor es einen Verlauf gab. */
  reason: string | null;
  rejectedBy: UserRef | null;
  rejectedAt: Date | null;
};

export type RejectionFilter = {
  /** Nur Versionen, die dieser Benutzer angelegt hat. */
  createdBy?: string;
  /** Nur Assets dieser Projekte (Projekt-Filter, erlaubte Projekte eines Tokens). */
  projectIds?: readonly string[];
};

const lastRejection = alias(statusChanges, "last_rejection");

/**
 * Offene Verwerfungen (F-52, Feedback für Agenten): Eine Verwerfung ist offen, solange die verworfene Version die
 * aktuelle Version ihres Assets ist. Mit einer neuen Version (sie wird automatisch aktuell) oder wenn eine andere
 * Version zur aktuellen wird, ist sie erledigt; nichts davon muss gespeichert werden, die Regel folgt aus dem
 * Stand. Nur aktive normale Assets in aktiven Projekten, keine Kandidaten-Sets. Älteste Verwerfung zuerst; ohne
 * Verlauf verworfene (Altbestand) vorneweg.
 */
export function openRejections(db: Conn, filter: RejectionFilter = {}): OpenRejection[] {
  const rows = db
    .select({
      assetId: assets.id,
      projectSlug: projects.slug,
      assetSlug: assets.slug,
      assetName: assets.name,
      versionId: versions.id,
      version: versions.number,
      createdBy: versions.createdBy,
      reason: lastRejection.reason,
      rejectedBy: lastRejection.actorId,
      rejectedAt: lastRejection.createdAt,
    })
    .from(versions)
    .innerJoin(assets, eq(assets.currentVersionId, versions.id))
    .innerJoin(projects, eq(projects.id, assets.projectId))
    // Der letzte Wechsel zu „verworfen“ je Version; bei gleicher Zeit der spätere (IDs sind zeitlich sortiert).
    .leftJoin(
      lastRejection,
      eq(
        lastRejection.id,
        sql`(SELECT s.id FROM ${statusChanges} s WHERE s.version_id = ${versions.id} AND s.to_status = 'rejected'
             ORDER BY s.created_at DESC, s.id DESC LIMIT 1)`,
      ),
    )
    .where(
      and(
        eq(versions.status, "rejected"),
        // Kandidaten-Sets haben keine fachlich aktuelle Version (ADR 0006); ihre Kandidaten sind keine Verwerfungen.
        eq(assets.kind, "asset"),
        isNull(assets.archivedAt),
        isNull(projects.archivedAt),
        filter.createdBy === undefined ? undefined : eq(versions.createdBy, filter.createdBy),
        // `+`: Den Weg über die eigenen Versionen (`versions_created_by`) nimmt SQLite sonst nicht, sobald ein
        // Projekt-Filter da ist, und läuft stattdessen über alle Assets des Projekts.
        filter.projectIds ? inArray(sql`+${assets.projectId}`, [...filter.projectIds]) : undefined,
      ),
    )
    .orderBy(sql`coalesce(${lastRejection.createdAt}, 0)`, asc(assets.id))
    .all();

  const userOf = userRefLookup(db, [
    ...rows.map((r) => r.createdBy),
    ...rows.map((r) => r.rejectedBy),
  ]);
  return rows.map(
    (r): OpenRejection => ({
      asset: { id: r.assetId, ref: `${r.projectSlug}/${r.assetSlug}`, name: r.assetName },
      version: r.version,
      versionId: r.versionId,
      creator: userOf(r.createdBy),
      reason: r.reason,
      rejectedBy: userOf(r.rejectedBy),
      rejectedAt: r.rejectedAt,
    }),
  );
}
