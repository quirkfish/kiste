// Audit log (F-75, ADR 0018): writing, condensing, reading and pruning `audit_events`. Only this file (and `schema.ts`)
// touches the table; no domain logic reads it (test in audit.test.ts). The catalog is in `../audit.ts`.
import { createHash } from "node:crypto";
import { and, desc, eq, gte, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import {
  AUDIT_CATALOG,
  type AuditAccessAction,
  type AuditAction,
  type AuditChangeAction,
  type AuditContext,
  type AuditEvent,
  type AuditTarget,
  auditClassOf,
  DomainError,
  idBoundary,
  idTimestamp,
  newId,
  type UserKind,
} from "../index.ts";
import type { Conn } from "./index.ts";
import { apiTokens, assets, auditEvents, projects, users, versions } from "./schema.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** `details` larger than this are never stored; they are replaced by `{ truncated: true }`. */
export const AUDIT_DETAILS_MAX_BYTES = 4_096;
/** Window for condensing accesses (downloads, download URLs). */
export const AUDIT_ACCESS_WINDOW_MS = 10 * 60 * 1000;
/** Window for condensing `login.locked`: one row per handle and day. */
export const AUDIT_LOCK_WINDOW_MS = DAY_MS;
/** Chunk size when pruning: 1,000 rows cost about 31 ms, 5,000 already 157 ms of event loop (measured). */
export const AUDIT_PRUNE_CHUNK = 1_000;
export const AUDIT_PAGE_SIZE = 50;
export const AUDIT_MAX_PAGE_SIZE = 200;

export type AuditRow = typeof auditEvents.$inferSelect;

let retention = { eventsDays: 0, accessDays: 90 };

/**
 * Retention in days, 0 means unlimited: `eventsDays` for security and content (`KISTE_AUDIT_RETENTION_DAYS`),
 * `accessDays` for accesses (`KISTE_AUDIT_ACCESS_RETENTION_DAYS`). A process setting; it only affects rows created
 * afterwards (`expires_at` is fixed).
 */
export function configureAuditRetention(days: { eventsDays: number; accessDays: number }) {
  for (const value of [days.eventsDays, days.accessDays]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Expected retention in whole days from 0, not ${value}`);
    }
  }
  retention = { ...days };
}

function expiresAt(action: AuditAction, createdAt: number): Date | null {
  const days = auditClassOf(action) === "access" ? retention.accessDays : retention.eventsDays;
  return days > 0 ? new Date(createdAt + days * DAY_MS) : null;
}

/** `details` as the stored value: too large ones are replaced instead of letting the change fail. */
function storedDetails(details: object): Record<string, unknown> {
  return Buffer.byteLength(JSON.stringify(details), "utf8") > AUDIT_DETAILS_MAX_BYTES
    ? { truncated: true }
    : (details as Record<string, unknown>);
}

/** The columns of a new row; handle and token prefix come as a snapshot from `users` and `api_tokens`. */
function rowOf(db: Conn, audit: AuditContext, event: AuditEvent) {
  if (!(event.action in AUDIT_CATALOG)) throw new Error(`Unknown audit action ${event.action}`);
  const id = newId();
  const createdAt = idTimestamp(id);
  const actorHandle = audit.actorId
    ? db.select({ handle: users.handle }).from(users).where(eq(users.id, audit.actorId)).get()
        ?.handle
    : undefined;
  const tokenPrefix = audit.tokenId
    ? db
        .select({ prefix: apiTokens.prefix })
        .from(apiTokens)
        .where(eq(apiTokens.id, audit.tokenId))
        .get()?.prefix
    : undefined;
  return {
    id,
    createdAt: new Date(createdAt),
    action: event.action,
    auth: audit.auth,
    actorId: audit.actorId,
    actorHandle: actorHandle ?? null,
    tokenId: audit.tokenId,
    tokenPrefix: tokenPrefix ?? null,
    via: audit.via,
    projectId: event.projectId,
    targetType: event.target?.type ?? null,
    targetId: event.target?.id ?? null,
    targetRef: event.target?.ref ?? null,
    details: storedDetails(event.details),
    requestId: audit.requestId,
    expiresAt: expiresAt(event.action, createdAt),
  };
}

/**
 * Writes the row of a change (security and content classes) in the change's connection or transaction: if it fails,
 * the change fails. Without a context (tests, scripts) nothing happens, and `event` is not called; so an event that
 * needs queries (target, previous state) costs nothing without a context. Whoever records themselves does not pass the
 * context on to nested functions: one operation, one row.
 */
export function recordAudit(
  db: Conn,
  audit: AuditContext | undefined,
  event: () => AuditEvent<AuditChangeAction>,
) {
  if (!audit) return;
  const built = event();
  if (auditClassOf(built.action) === "access") {
    throw new Error(`${built.action} is an access and belongs to recordAccess`);
  }
  db.insert(auditEvents)
    .values(rowOf(db, audit, built))
    .run();
}

/** Key of an access in the window: who, by which path, which file, which window. */
function dedupeKey(audit: AuditContext, event: AuditEvent, createdAt: number, windowMs: number) {
  const details = event.details as { path?: string; rendition?: string };
  const parts = [
    event.action,
    audit.auth,
    audit.tokenId ?? audit.actorId ?? "",
    audit.via,
    event.target?.id ?? "",
    details.path ?? details.rendition ?? "",
    Math.floor(createdAt / windowMs),
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

/**
 * Writes an access (access class), condensed: one row per action, actor (token, otherwise user), `via`, target, file
 * and window; a further access in the window only increases `count` and sets `last_at`. One statement without reading
 * first (upsert against the partial index `audit_dedupe`). `login.locked` takes `AUDIT_LOCK_WINDOW_MS`. The server calls
 * it fail-open (log errors, the response stays).
 */
export function recordAccess(
  db: Conn,
  audit: AuditContext | undefined,
  event: AuditEvent<AuditAccessAction>,
  windowMs = AUDIT_ACCESS_WINDOW_MS,
) {
  if (!audit) return;
  if (auditClassOf(event.action) !== "access") {
    throw new Error(`${event.action} is not an access and belongs to recordAudit`);
  }
  const row = rowOf(db, audit, event);
  db.insert(auditEvents)
    .values({
      ...row,
      dedupeKey: dedupeKey(audit, event, row.createdAt.getTime(), windowMs),
    })
    .onConflictDoUpdate({
      target: auditEvents.dedupeKey,
      targetWhere: isNotNull(auditEvents.dedupeKey),
      set: { count: sql`${auditEvents.count} + 1`, lastAt: sql`excluded.created_at` },
    })
    .run();
}

export type AuditFilter = {
  projectId?: string;
  actorId?: string;
  /** One or more actions; the caller resolves a prefix with `actionsWithPrefix`. Empty: no hits. */
  actions?: AuditAction | readonly AuditAction[];
  target?: { type: string; id: string };
  /** From this time on (inclusive), to the millisecond of the ID. */
  from?: Date;
  /** Until before this time (exclusive). */
  to?: Date;
  /** The page ends before this ID (`nextCursor` of the previous page). */
  cursor?: string;
  /** Default `AUDIT_PAGE_SIZE`, at most `AUDIT_MAX_PAGE_SIZE`. */
  limit?: number;
};

/**
 * Rows of the log, newest first, as raw rows. Paging via `id < cursor` (no `OFFSET`, no `COUNT`), times as ID bounds so
 * the primary key carries the query; several actions as `action IN (…)` (ADR 0018: SQLite stops per value as soon as
 * `LIMIT` rows are there). Since IDs strictly ascend, new rows do not shift later pages.
 */
export function listAudit(
  db: Conn,
  filter: AuditFilter = {},
): { items: AuditRow[]; nextCursor: string | undefined } {
  const page = listAuditQuery(db, filter);
  if (!page) return { items: [], nextCursor: undefined };
  const rows = page.query.all();
  const items = rows.slice(0, page.limit);
  return { items, nextCursor: rows.length > page.limit ? items.at(-1)?.id : undefined };
}

/**
 * The query of a page of `listAudit` (one row more than `limit`, to detect the end), or `undefined` if there can be no
 * hits. Separate so tests and the load test can check its plan.
 */
export function listAuditQuery(db: Conn, filter: AuditFilter = {}) {
  const limit = Math.min(
    Math.max(Math.trunc(filter.limit ?? AUDIT_PAGE_SIZE), 1),
    AUDIT_MAX_PAGE_SIZE,
  );
  const actions =
    filter.actions === undefined
      ? undefined
      : typeof filter.actions === "string"
        ? [filter.actions]
        : [...new Set(filter.actions)];
  if (actions?.length === 0) return undefined;
  const query = db
    .select()
    .from(auditEvents)
    .where(
      and(
        filter.projectId !== undefined ? eq(auditEvents.projectId, filter.projectId) : undefined,
        filter.actorId !== undefined ? eq(auditEvents.actorId, filter.actorId) : undefined,
        actions?.length === 1 ? eq(auditEvents.action, actions[0] as AuditAction) : undefined,
        actions && actions.length > 1 ? inArray(auditEvents.action, actions) : undefined,
        filter.target
          ? and(
              eq(auditEvents.targetType, filter.target.type),
              eq(auditEvents.targetId, filter.target.id),
            )
          : undefined,
        filter.from ? gte(auditEvents.id, idBoundary(filter.from.getTime())) : undefined,
        filter.to ? lt(auditEvents.id, idBoundary(filter.to.getTime())) : undefined,
        filter.cursor !== undefined ? lt(auditEvents.id, filter.cursor) : undefined,
      ),
    )
    .orderBy(desc(auditEvents.id))
    .limit(limit + 1);
  return { query, limit };
}

/**
 * User ID for an ID or a handle, also for disabled users (filter `actor` of `GET /audit`); first the ID, then the
 * handle. Unknown: `undefined`.
 */
export function auditActorId(db: Conn, idOrHandle: string): string | undefined {
  const rows = db
    .select({ id: users.id })
    .from(users)
    .where(or(eq(users.id, idOrHandle), eq(users.handle, idOrHandle)))
    .all();
  return (rows.find((r) => r.id === idOrHandle) ?? rows[0])?.id;
}

/** Current state of a user for displaying a row. */
export type AuditUserState = { kind: UserKind; disabled: boolean };

/**
 * Lookups for a page of the log: current slugs of the projects and state of the users, one query each (no join in the
 * main query, ADR 0018). If a project or user is missing, the entry is missing; the row keeps its snapshot.
 */
export function auditPageRefs(db: Conn, rows: readonly AuditRow[]) {
  const projectIds = [...new Set(rows.flatMap((r) => (r.projectId ? [r.projectId] : [])))];
  const userIds = [...new Set(rows.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
  const projectRows =
    projectIds.length === 0
      ? []
      : db
          .select({ id: projects.id, slug: projects.slug })
          .from(projects)
          .where(inArray(projects.id, projectIds))
          .all();
  const userRows =
    userIds.length === 0
      ? []
      : db
          .select({ id: users.id, kind: users.kind, disabledAt: users.disabledAt })
          .from(users)
          .where(inArray(users.id, userIds))
          .all();
  return {
    projectSlugs: new Map(projectRows.map((p) => [p.id, p.slug])),
    users: new Map<string, AuditUserState>(
      userRows.map((u) => [u.id, { kind: u.kind, disabled: u.disabledAt !== null }]),
    ),
  };
}

/**
 * Deletes at most `chunk` expired rows (`expires_at <= now`); rows without an expiry stay. Via a subquery instead of
 * `DELETE … LIMIT`, which not every SQLite build supports. The caller decides how often and when it runs, and the
 * `audit.pruned` row.
 */
export function pruneAudit(db: Conn, now = new Date(), chunk = AUDIT_PRUNE_CHUNK) {
  const expired = db
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(lte(auditEvents.expiresAt, now))
    .limit(chunk);
  const { changes } = db.delete(auditEvents).where(inArray(auditEvents.id, expired)).run();
  return { deleted: changes };
}

// Target builders: reference at the time, so the hooks do not copy slug queries. Unknown objects are `not_found`.

/** A project: `project_id` and target with the slug. */
export function projectTarget(db: Conn, projectId: string) {
  const row = db
    .select({ slug: projects.slug })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get();
  if (!row) throw new DomainError("not_found", "Project not found");
  const target: AuditTarget = { type: "project", id: projectId, ref: row.slug };
  return { projectId, target };
}

function assetRef(db: Conn, assetId: string) {
  const row = db
    .select({ projectId: assets.projectId, slug: assets.slug, projectSlug: projects.slug })
    .from(assets)
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .where(eq(assets.id, assetId))
    .get();
  if (!row) throw new DomainError("not_found", "Asset not found");
  return { projectId: row.projectId, ref: `${row.projectSlug}/${row.slug}` };
}

/** An asset or set: `project_id` and target `project/asset`. */
export function assetTarget(db: Conn, assetId: string) {
  const { projectId, ref } = assetRef(db, assetId);
  const target: AuditTarget = { type: "asset", id: assetId, ref };
  return { projectId, target };
}

/** A version: `project_id` and target `project/asset@n` with the version's ID. */
export function versionTarget(db: Conn, assetId: string, number: number) {
  const { projectId, ref } = assetRef(db, assetId);
  const row = db
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.assetId, assetId), eq(versions.number, number)))
    .get();
  if (!row) throw new DomainError("not_found", "Version not found");
  const target: AuditTarget = { type: "version", id: row.id, ref: `${ref}@${number}` };
  return { projectId, target };
}

/** A user as target `@handle`; the caller sets `project_id` (for memberships the project). */
export function userTarget(db: Conn, userId: string): AuditTarget {
  const row = db.select({ handle: users.handle }).from(users).where(eq(users.id, userId)).get();
  if (!row) throw new DomainError("not_found", "User not found");
  return { type: "user", id: userId, ref: `@${row.handle}` };
}

/** An API token as target with its prefix. */
export function tokenTarget(db: Conn, tokenId: string): AuditTarget {
  const row = db
    .select({ prefix: apiTokens.prefix })
    .from(apiTokens)
    .where(eq(apiTokens.id, tokenId))
    .get();
  if (!row) throw new DomainError("not_found", "Token not found");
  return { type: "token", id: tokenId, ref: row.prefix };
}
