// Audit-Log (F-75, ADR 0018): Schreiben, Verdichten, Lesen und Aufräumen von `audit_events`. Nur diese Datei (und
// `schema.ts`) berührt die Tabelle; keine Fachlogik liest sie (Test in audit.test.ts). Der Katalog liegt in `../audit.ts`.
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
/** Größer werden `details` nie gespeichert; sie werden dann durch `{ truncated: true }` ersetzt. */
export const AUDIT_DETAILS_MAX_BYTES = 4_096;
/** Fenster der Verdichtung von Zugriffen (Downloads, Download-URLs). */
export const AUDIT_ACCESS_WINDOW_MS = 10 * 60 * 1000;
/** Fenster der Verdichtung von `login.locked`: eine Zeile je Handle und Tag. */
export const AUDIT_LOCK_WINDOW_MS = DAY_MS;
/** Blockgröße beim Aufräumen: 1.000 Zeilen kosten rund 31 ms, 5.000 schon 157 ms Event-Loop (gemessen). */
export const AUDIT_PRUNE_CHUNK = 1_000;
export const AUDIT_PAGE_SIZE = 50;
export const AUDIT_MAX_PAGE_SIZE = 200;

export type AuditRow = typeof auditEvents.$inferSelect;

let retention = { eventsDays: 0, accessDays: 90 };

/**
 * Aufbewahrung in Tagen, 0 heißt unbegrenzt: `eventsDays` für Sicherheit und Inhalt (`KISTE_AUDIT_RETENTION_DAYS`),
 * `accessDays` für Zugriffe (`KISTE_AUDIT_ACCESS_RETENTION_DAYS`). Eine Prozess-Einstellung; sie wirkt nur auf Zeilen,
 * die danach entstehen (`expires_at` steht fest).
 */
export function configureAuditRetention(days: { eventsDays: number; accessDays: number }) {
  for (const value of [days.eventsDays, days.accessDays]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Aufbewahrung in ganzen Tagen ab 0 erwartet, nicht ${value}`);
    }
  }
  retention = { ...days };
}

function expiresAt(action: AuditAction, createdAt: number): Date | null {
  const days = auditClassOf(action) === "access" ? retention.accessDays : retention.eventsDays;
  return days > 0 ? new Date(createdAt + days * DAY_MS) : null;
}

/** `details` als gespeicherter Wert: zu große werden ersetzt, statt die Änderung scheitern zu lassen. */
function storedDetails(details: object): Record<string, unknown> {
  return Buffer.byteLength(JSON.stringify(details), "utf8") > AUDIT_DETAILS_MAX_BYTES
    ? { truncated: true }
    : (details as Record<string, unknown>);
}

/** Die Spalten einer neuen Zeile; Handle und Token-Präfix kommen als Schnappschuss aus `users` und `api_tokens`. */
function rowOf(db: Conn, audit: AuditContext, event: AuditEvent) {
  if (!(event.action in AUDIT_CATALOG)) throw new Error(`Unbekannte Audit-Aktion ${event.action}`);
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
 * Schreibt die Zeile einer Änderung (Klassen Sicherheit und Inhalt) in der Verbindung bzw. Transaktion der Änderung:
 * Scheitert sie, scheitert die Änderung. Ohne Kontext (Tests, Skripte) passiert nichts, und `event` wird nicht
 * aufgerufen; so kostet ein Ereignis, das Abfragen braucht (Ziel, Vorher-Zustand), ohne Kontext nichts. Wer selbst
 * protokolliert, reicht den Kontext nicht an verschachtelte Funktionen weiter: ein Vorgang, eine Zeile.
 */
export function recordAudit(
  db: Conn,
  audit: AuditContext | undefined,
  event: () => AuditEvent<AuditChangeAction>,
) {
  if (!audit) return;
  const built = event();
  if (auditClassOf(built.action) === "access") {
    throw new Error(`${built.action} ist ein Zugriff und gehört zu recordAccess`);
  }
  db.insert(auditEvents)
    .values(rowOf(db, audit, built))
    .run();
}

/** Schlüssel eines Zugriffs im Fenster: wer, auf welchem Weg, welche Datei, welches Fenster. */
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
 * Schreibt einen Zugriff (Klasse Zugriff), verdichtet: je Aktion, Akteur (Token, sonst Benutzer), `via`, Ziel, Datei und
 * Fenster eine Zeile; ein weiterer Zugriff im Fenster erhöht nur `count` und setzt `last_at`. Ein Statement ohne
 * vorheriges Lesen (Upsert gegen den Teilindex `audit_dedupe`). `login.locked` nimmt `AUDIT_LOCK_WINDOW_MS`. Der Server
 * ruft es fail-open auf (Fehler loggen, Antwort bleibt).
 */
export function recordAccess(
  db: Conn,
  audit: AuditContext | undefined,
  event: AuditEvent<AuditAccessAction>,
  windowMs = AUDIT_ACCESS_WINDOW_MS,
) {
  if (!audit) return;
  if (auditClassOf(event.action) !== "access") {
    throw new Error(`${event.action} ist kein Zugriff und gehört zu recordAudit`);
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
  /** Eine oder mehrere Aktionen; ein Präfix löst der Aufrufer mit `actionsWithPrefix` auf. Leer: keine Treffer. */
  actions?: AuditAction | readonly AuditAction[];
  target?: { type: string; id: string };
  /** Ab diesem Zeitpunkt (einschließlich), auf die Millisekunde der ID. */
  from?: Date;
  /** Bis vor diesen Zeitpunkt (ausschließlich). */
  to?: Date;
  /** Die Seite endet vor dieser ID (`nextCursor` der vorigen Seite). */
  cursor?: string;
  /** Standard `AUDIT_PAGE_SIZE`, höchstens `AUDIT_MAX_PAGE_SIZE`. */
  limit?: number;
};

/**
 * Zeilen des Protokolls, neueste zuerst, als Rohzeilen. Blättern über `id < cursor` (kein `OFFSET`, kein `COUNT`), Zeiten
 * als ID-Grenzen, damit der Primärschlüssel trägt; mehrere Aktionen als `action IN (…)` (ADR 0018: SQLite bricht je Wert
 * ab, sobald `LIMIT` Zeilen vorliegen). Da IDs streng aufsteigen, verschieben neue Zeilen keine späteren Seiten.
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
 * Die Abfrage einer Seite von `listAudit` (eine Zeile mehr als `limit`, um das Ende zu erkennen), oder `undefined`, wenn
 * es keine Treffer geben kann. Getrennt, damit Tests und der Lasttest (#208) ihren Plan prüfen.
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
 * Benutzer-ID zu einer ID oder einem Handle, auch für deaktivierte Benutzer (Filter `actor` von `GET /audit`); erst die
 * ID, dann der Handle. Unbekannt: `undefined`.
 */
export function auditActorId(db: Conn, idOrHandle: string): string | undefined {
  const rows = db
    .select({ id: users.id })
    .from(users)
    .where(or(eq(users.id, idOrHandle), eq(users.handle, idOrHandle)))
    .all();
  return (rows.find((r) => r.id === idOrHandle) ?? rows[0])?.id;
}

/** Aktueller Zustand eines Benutzers für die Anzeige einer Zeile. */
export type AuditUserState = { kind: UserKind; disabled: boolean };

/**
 * Nachschlagen für eine Seite des Protokolls: aktuelle Slugs der Projekte und Zustand der Benutzer, je eine Abfrage
 * (kein Join in der Hauptabfrage, ADR 0018). Fehlt ein Projekt oder Benutzer, fehlt der Eintrag; die Zeile behält ihren
 * Schnappschuss.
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
 * Löscht höchstens `chunk` abgelaufene Zeilen (`expires_at <= now`); Zeilen ohne Ablauf bleiben. Über eine Unterabfrage
 * statt `DELETE … LIMIT`, das nicht jeder SQLite-Build kann. Wie oft und wann es läuft und die Zeile `audit.pruned`
 * regelt der Aufrufer (#209).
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

// Zielbauer: Referenz zum Zeitpunkt, damit die Hooks keine Slug-Abfragen kopieren. Unbekannte Objekte sind `not_found`.

/** Ein Projekt: `project_id` und Ziel mit dem Slug. */
export function projectTarget(db: Conn, projectId: string) {
  const row = db
    .select({ slug: projects.slug })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get();
  if (!row) throw new DomainError("not_found", "Projekt nicht gefunden");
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
  if (!row) throw new DomainError("not_found", "Asset nicht gefunden");
  return { projectId: row.projectId, ref: `${row.projectSlug}/${row.slug}` };
}

/** Ein Asset oder Set: `project_id` und Ziel `projekt/asset`. */
export function assetTarget(db: Conn, assetId: string) {
  const { projectId, ref } = assetRef(db, assetId);
  const target: AuditTarget = { type: "asset", id: assetId, ref };
  return { projectId, target };
}

/** Eine Version: `project_id` und Ziel `projekt/asset@n` mit der ID der Version. */
export function versionTarget(db: Conn, assetId: string, number: number) {
  const { projectId, ref } = assetRef(db, assetId);
  const row = db
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.assetId, assetId), eq(versions.number, number)))
    .get();
  if (!row) throw new DomainError("not_found", "Version nicht gefunden");
  const target: AuditTarget = { type: "version", id: row.id, ref: `${ref}@${number}` };
  return { projectId, target };
}

/** Ein Benutzer als Ziel `@handle`; `project_id` setzt der Aufrufer (bei Mitgliedschaften das Projekt). */
export function userTarget(db: Conn, userId: string): AuditTarget {
  const row = db.select({ handle: users.handle }).from(users).where(eq(users.id, userId)).get();
  if (!row) throw new DomainError("not_found", "Benutzer nicht gefunden");
  return { type: "user", id: userId, ref: `@${row.handle}` };
}

/** Ein API-Token als Ziel mit seinem Präfix. */
export function tokenTarget(db: Conn, tokenId: string): AuditTarget {
  const row = db
    .select({ prefix: apiTokens.prefix })
    .from(apiTokens)
    .where(eq(apiTokens.id, tokenId))
    .get();
  if (!row) throw new DomainError("not_found", "Token nicht gefunden");
  return { type: "token", id: tokenId, ref: row.prefix };
}
