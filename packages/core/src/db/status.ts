// Status of versions (F-52): changes with actor, time and reason in the history, plus the open rejections that agents
// read as feedback.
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
import {
  getAsset,
  getVersion,
  touchAsset,
  type VersionActor,
  verdictBarrier,
  verdictScopeMissing,
} from "./catalog.ts";
import type { Conn } from "./index.ts";
import { assets, projects, statusChanges, versions } from "./schema.ts";
import { indexAsset } from "./search.ts";
import { type UserRef, userRefLookup } from "./users.ts";

/**
 * Who sets the status: a user or the admin token (`userId: null`). Agents set only `AGENT_STATUSES`; project roles
 * restrict the rest. `mayJudge` as in `VersionActor`: `false` for a human's token without the scope `verdict`. `audit`:
 * context for the audit log (`version.status_changed`).
 */
export type StatusActor = VersionActor & { audit?: AuditContext };

export type StatusChange = {
  id: string;
  assetId: string;
  versionId: string;
  /** Number of the version whose status changed. */
  version: number;
  from: VersionStatus;
  to: VersionStatus;
  /** `null` if no reason was given. */
  reason: string | null;
  /** `null` if the admin token set the status. */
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

/** Reason without surrounding whitespace; empty becomes `null`. */
function checkReason(reason: string | undefined): string | null {
  if (reason !== undefined && reason.length > STATUS_REASON_MAX_LENGTH) {
    throw new DomainError(
      "invalid",
      `The reason is longer than ${STATUS_REASON_MAX_LENGTH} characters`,
    );
  }
  return reason?.trim() || null;
}

/** Statuses only humans set: a verdict (ADR 0008, ADR 0025). */
const HUMAN_STATUSES: readonly VersionStatus[] = ["approved", "rejected"];

/**
 * Sets the status of version `number` and writes the change to the history. Every change to another status is allowed
 * (no state machine); with the same status nothing changes, there is neither an entry nor activity (safe to repeat).
 * Exception: rejecting an already rejected version again with a non-empty reason that differs from that of the last
 * rejection (without a history row or without a reason there, it counts as empty) gives `conflict` with the reason
 * `already_rejected` and the existing rejection in `details` (`reason`, `by`, `at`); otherwise the second reason would
 * be lost silently. A change counts as activity of the asset (F-43), also for a version that is not the current one.
 * Agents may only set `draft` and `review`; approving and rejecting is reserved for humans (ADR 0008); otherwise
 * `forbidden` with the reason `agent_status_forbidden`, even if nothing would change. The same applies to every change
 * by an agent on a version with `approved` or `rejected` (ADR 0025, addendum): only humans set these statuses, and an
 * agent does not undo their verdict; its way forward is a new version. A human's token without the scope `verdict`
 * (`mayJudge: false`, issue #35) may neither give nor undo a verdict: `forbidden` with the reason `insufficient_scope`
 * and `details.scope` `verdict`.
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
    if (judged || !AGENT_STATUSES.includes(input.status)) {
      const barrier = verdictBarrier(tx, actor);
      if (barrier === "agent") {
        throw new DomainError(
          "forbidden",
          AGENT_STATUSES.includes(input.status)
            ? "A human has judged this version; an agent does not change its status. The way forward is a new version"
            : `Agents set only ${AGENT_STATUSES.join(" or ")}; approving and rejecting is reserved for humans`,
          "agent_status_forbidden",
        );
      }
      if (barrier === "scope") {
        throw verdictScopeMissing(
          judged
            ? `This version is ${version.status}; changing its status needs a token with the scope "verdict"`
            : 'Approving and rejecting needs a token with the scope "verdict"',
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
            "The version is already rejected, with a different reason",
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
    // The reason stays in `status_changes`; the audit log only refers to the entry.
    recordAudit(tx, actor.audit, () => ({
      action: "version.status_changed",
      ...versionTarget(tx, assetId, number),
      details: { number, from: version.status, to: input.status, statusChangeId },
    }));
    touchAsset(tx, assetId);
    // The search filters via the current version; the index still stays in step with the change.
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
 * History of an asset's status changes, oldest first; with `version` only that of one version (which must exist).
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
  /** The asset; `ref` is `project/asset`. */
  asset: { id: string; ref: string; name: string };
  /** The rejected version, which is also the asset's current one. */
  version: number;
  versionId: string;
  /** Who created the rejected version; `null` without a user (admin token). */
  creator: UserRef | null;
  /** Reason, author and time of the last rejection; empty if the version was rejected before there was a history. */
  reason: string | null;
  rejectedBy: UserRef | null;
  rejectedAt: Date | null;
};

export type RejectionFilter = {
  /** Only versions this user created. */
  createdBy?: string;
  /** Only assets of these projects (project filter, allowed projects of a token). */
  projectIds?: readonly string[];
};

const lastRejection = alias(statusChanges, "last_rejection");

/**
 * Open rejections (F-52, feedback for agents): a rejection is open as long as the rejected version is the current
 * version of its asset. With a new version (it becomes current automatically) or when another version becomes current,
 * it is resolved; none of this needs to be stored, the rule follows from the state. Only active normal assets in active
 * projects, no candidate sets. Oldest rejection first; those rejected without history (legacy data) first of all.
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
    // The last change to "rejected" per version; at the same time the later one (IDs are sorted by time).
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
        // Candidate sets have no current version in the domain sense (ADR 0006); their candidates are not rejections.
        eq(assets.kind, "asset"),
        isNull(assets.archivedAt),
        isNull(projects.archivedAt),
        filter.createdBy === undefined ? undefined : eq(versions.createdBy, filter.createdBy),
        // `+`: otherwise SQLite does not take the path via the own versions (`versions_created_by`) as soon as there is
        // a project filter, and runs over all assets of the project instead.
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
