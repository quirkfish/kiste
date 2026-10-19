// Status von Versionen (F-52): Wechsel mit Akteur, Zeitpunkt und Begründung im Verlauf, dazu die offenen
// Verwerfungen, die Agenten als Feedback lesen (#51).
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  AGENT_STATUSES,
  DomainError,
  newId,
  STATUS_REASON_MAX_LENGTH,
  type VersionStatus,
} from "../index.ts";
import { getAsset, getVersion, touchAsset } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { assets, projects, statusChanges, users, versions } from "./schema.ts";
import { indexAsset } from "./search.ts";
import { type UserRef, userRefLookup } from "./users.ts";

/**
 * Wer den Status setzt: ein Benutzer oder das Admin-Token (`userId: null`). Agenten setzen nur `AGENT_STATUSES`;
 * weitere Rechte folgen mit den Rollen (M5).
 */
export type StatusActor = { userId: string | null };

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

/**
 * Setzt den Status der Version `number` und schreibt den Wechsel in den Verlauf. Jeder Wechsel zu einem anderen
 * Status ist erlaubt (kein Zustandsautomat); beim gleichen Status ändert sich nichts, es gibt weder einen Eintrag
 * noch Aktivität. Ein Wechsel zählt als Aktivität des Assets (F-43), auch bei einer Version, die nicht die
 * aktuelle ist. Agenten dürfen nur `draft` und `review` setzen, Freigeben und Verwerfen bleibt Menschen vorbehalten
 * (ADR 0008); sonst `forbidden` mit dem Grund `agent_status_forbidden`, auch wenn sich nichts ändern würde.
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
    if (actor.userId !== null && !AGENT_STATUSES.includes(input.status)) {
      const user = tx
        .select({ kind: users.kind })
        .from(users)
        .where(eq(users.id, actor.userId))
        .get();
      if (user?.kind === "agent") {
        throw new DomainError(
          "forbidden",
          `Agenten setzen nur ${AGENT_STATUSES.join(" oder ")}; Freigeben und Verwerfen bleibt Menschen vorbehalten`,
          "agent_status_forbidden",
        );
      }
    }
    if (version.status === input.status) return version;
    tx.update(versions).set({ status: input.status }).where(eq(versions.id, version.id)).run();
    tx.insert(statusChanges)
      .values({
        id: newId(),
        versionId: version.id,
        assetId,
        from: version.status,
        to: input.status,
        reason,
        actorId: actor.userId,
      })
      .run();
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

/**
 * Offene Verwerfungen (F-52, Feedback für Agenten): Eine Verwerfung ist offen, solange die verworfene Version die
 * aktuelle Version ihres Assets ist. Mit einer neuen Version (sie wird automatisch aktuell) oder wenn eine andere
 * Version zur aktuellen wird, ist sie erledigt; nichts davon muss gespeichert werden, die Regel folgt aus dem
 * Stand. Nur normale Assets, keine Kandidaten-Sets. `createdBy` (Benutzer-ID) beschränkt auf Versionen, die dieser
 * Benutzer angelegt hat. Neueste Verwerfung zuerst.
 */
export function openRejections(db: Conn, filter: { createdBy?: string } = {}): OpenRejection[] {
  const rows = db
    .select({
      assetId: assets.id,
      projectSlug: projects.slug,
      assetSlug: assets.slug,
      assetName: assets.name,
      versionId: versions.id,
      version: versions.number,
      createdBy: versions.createdBy,
    })
    .from(assets)
    .innerJoin(versions, eq(versions.id, assets.currentVersionId))
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .where(
      and(
        eq(versions.status, "rejected"),
        // Kandidaten-Sets haben keine fachlich aktuelle Version (ADR 0006); verworfene Kandidaten sind Markierungen.
        eq(assets.kind, "asset"),
        filter.createdBy === undefined ? undefined : eq(versions.createdBy, filter.createdBy),
      ),
    )
    .orderBy(desc(assets.id))
    .all();
  if (rows.length === 0) return [];

  // Der letzte Wechsel zu „verworfen“ je Version: spätere Zeilen überschreiben frühere.
  const last = new Map<string, { reason: string | null; actorId: string | null; at: Date }>();
  const rejections = db
    .select()
    .from(statusChanges)
    .where(
      and(
        inArray(
          statusChanges.versionId,
          rows.map((r) => r.versionId),
        ),
        eq(statusChanges.to, "rejected"),
      ),
    )
    .orderBy(asc(statusChanges.createdAt), asc(statusChanges.id))
    .all();
  for (const r of rejections) {
    last.set(r.versionId, { reason: r.reason, actorId: r.actorId, at: r.createdAt });
  }

  const userOf = userRefLookup(db, [
    ...rows.map((r) => r.createdBy),
    ...[...last.values()].map((r) => r.actorId),
  ]);
  return rows
    .map((r): OpenRejection => {
      const rejection = last.get(r.versionId);
      return {
        asset: { id: r.assetId, ref: `${r.projectSlug}/${r.assetSlug}`, name: r.assetName },
        version: r.version,
        versionId: r.versionId,
        creator: userOf(r.createdBy),
        reason: rejection?.reason ?? null,
        rejectedBy: userOf(rejection?.actorId ?? null),
        rejectedAt: rejection?.at ?? null,
      };
    })
    .sort((a, b) => (b.rejectedAt?.getTime() ?? 0) - (a.rejectedAt?.getTime() ?? 0));
}
