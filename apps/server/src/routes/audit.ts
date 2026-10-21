// Audit-Log lesen (F-75, ADR 0018): nur der globale Admin (Session) und das Admin-Token, nie ein API-Token, auch nicht
// das eines Admins (`no-token` in der Scope-Tabelle); Projekt-Admins lesen das Protokoll in M5 nicht.
import { createRoute, z } from "@hono/zod-openapi";
import {
  AUDIT_ACTIONS,
  AUDIT_AUTH,
  AUDIT_TARGET_TYPES,
  AUDIT_VIA,
  type AuditAction,
  type AuditTargetType,
  actionsWithPrefix,
  USER_KINDS,
} from "@kiste/core";
import {
  AUDIT_MAX_PAGE_SIZE,
  AUDIT_PAGE_SIZE,
  type AuditRow,
  auditActorId,
  auditPageRefs,
  type Db,
  getProject,
  listAudit,
} from "@kiste/core/db";
import { adminOnly } from "../access.ts";
import { createRouter, errorResponses, json } from "../openapi.ts";

const tags = ["Protokoll"];

const isAction = (value: string): value is AuditAction =>
  (AUDIT_ACTIONS as readonly string[]).includes(value);
const isTargetType = (value: string): value is AuditTargetType =>
  (AUDIT_TARGET_TYPES as readonly string[]).includes(value);

/** Eine Aktion des Katalogs oder ein Präfix `objekt.`, das mindestens eine trifft. */
function actionsOf(value: string): AuditAction[] {
  if (isAction(value)) return [value];
  return /^[a-z_]+\.$/.test(value) ? actionsWithPrefix(value) : [];
}

/** `typ:id` mit einem Typ aus `AUDIT_TARGET_TYPES`; sonst `undefined`. */
function targetOf(value: string) {
  const at = value.indexOf(":");
  const type = value.slice(0, at);
  const id = value.slice(at + 1);
  return at > 0 && id.length > 0 && isTargetType(type) ? { type, id } : undefined;
}

/** Ein ISO-Zeitpunkt, den eine UUIDv7 abbilden kann (ab 1970). */
const Instant = z.iso
  .datetime({ offset: true })
  .refine((v) => Date.parse(v) >= 0 && Date.parse(v) < 2 ** 48, {
    message: "Zeitpunkt außerhalb des Protokolls",
  });

const AuditQuery = z
  .object({
    project: z.string().max(100).optional().openapi({
      description: "ID oder Slug; ein unbekanntes Projekt ergibt 404",
    }),
    actor: z.string().max(100).optional().openapi({
      description:
        "Benutzer-ID oder Handle, auch eines deaktivierten Benutzers; ein unbekannter ergibt eine leere Liste",
    }),
    action: z
      .string()
      .max(100)
      .refine((v) => actionsOf(v).length > 0, {
        message: "Unbekannte Aktion oder Präfix ohne Treffer",
      })
      .optional()
      .openapi({
        description:
          "Genau eine Aktion des Katalogs (`asset.archived`) oder ein Präfix `objekt.` (`asset.`)",
        example: "asset.",
      }),
    target: z
      .string()
      .max(200)
      .refine((v) => targetOf(v) !== undefined, {
        message: `Ziel als typ:id mit Typ aus ${AUDIT_TARGET_TYPES.join(", ")}`,
      })
      .optional()
      .openapi({
        description: "Ziel als `typ:id`",
        example: "asset:01920000-0000-7000-8000-000000000000",
      }),
    from: Instant.optional().openapi({ description: "Ab diesem Zeitpunkt (einschließlich)" }),
    to: Instant.optional().openapi({ description: "Bis vor diesen Zeitpunkt (ausschließlich)" }),
    cursor: z
      .string()
      .max(64)
      .optional()
      .openapi({ description: "`nextCursor` der vorigen Seite" }),
    limit: z.coerce.number().int().min(1).max(AUDIT_MAX_PAGE_SIZE).default(AUDIT_PAGE_SIZE),
  })
  .refine(
    (q) => q.from === undefined || q.to === undefined || Date.parse(q.from) < Date.parse(q.to),
    {
      message: "`from` muss vor `to` liegen",
      path: ["from"],
    },
  );

const AuditEventSchema = z
  .object({
    id: z.string(),
    at: z.string().openapi({ description: "Zeitpunkt (aus der ID)" }),
    action: z.enum(AUDIT_ACTIONS as [AuditAction, ...AuditAction[]]),
    actor: z.object({
      auth: z.enum(AUDIT_AUTH).openapi({
        description: "Admin-Token, Session, API-Token oder Kiste selbst",
      }),
      id: z
        .string()
        .nullable()
        .openapi({ description: "Benutzer; `null` bei `admin` und `system`" }),
      handle: z
        .string()
        .nullable()
        .openapi({ description: "Handle zum Zeitpunkt (Schnappschuss)" }),
      kind: z.enum(USER_KINDS).nullable().openapi({
        description: "Heute; `null` ohne Benutzer oder wenn es ihn nicht mehr gibt",
      }),
      disabled: z.boolean().openapi({ description: "Heute deaktiviert" }),
    }),
    via: z.enum(AUDIT_VIA),
    project: z
      .object({
        id: z.string(),
        slug: z.string().nullable().openapi({
          description: "Heutiger Slug; `null`, wenn es das Projekt nicht mehr gibt",
        }),
      })
      .nullable()
      .openapi({ description: "`null` bei Ereignissen ohne Projekt" }),
    target: z
      .object({
        type: z.enum(AUDIT_TARGET_TYPES),
        id: z.string(),
        ref: z.string().nullable().openapi({ description: "Lesbare Referenz zum Zeitpunkt" }),
      })
      .nullable(),
    details: z.record(z.string(), z.unknown()),
    count: z.number().int().openapi({ description: "Zugriffe im Fenster (verdichtet), sonst 1" }),
    lastAt: z.string().nullable().openapi({ description: "Letzter Zugriff im Fenster" }),
    requestId: z.string().nullable(),
  })
  .openapi("AuditEvent");

const AuditList = z
  .object({
    items: z.array(AuditEventSchema),
    nextCursor: z
      .string()
      .optional()
      .openapi({ description: "Nächste Seite (als `cursor`); fehlt auf der letzten" }),
  })
  .openapi("AuditList");

type AuditEventDto = z.infer<typeof AuditEventSchema>;

/** Zeile als DTO; `dedupe_key`, `expires_at` und das Token des Akteurs bleiben intern. */
function toAuditEventDto(row: AuditRow, refs: ReturnType<typeof auditPageRefs>): AuditEventDto {
  const user = row.actorId ? refs.users.get(row.actorId) : undefined;
  return {
    id: row.id,
    at: row.createdAt.toISOString(),
    action: row.action as AuditAction,
    actor: {
      auth: row.auth,
      id: row.actorId,
      handle: row.actorHandle,
      kind: user?.kind ?? null,
      disabled: user?.disabled ?? false,
    },
    via: row.via,
    project: row.projectId
      ? { id: row.projectId, slug: refs.projectSlugs.get(row.projectId) ?? null }
      : null,
    target:
      row.targetType && row.targetId
        ? { type: row.targetType as AuditTargetType, id: row.targetId, ref: row.targetRef }
        : null,
    details: row.details,
    count: row.count,
    lastAt: row.lastAt?.toISOString() ?? null,
    requestId: row.requestId,
  };
}

export function auditRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/audit",
      tags,
      middleware: [adminOnly] as const,
      summary: "Protokoll lesen, neueste zuerst",
      description:
        "Nur mit Admin-Anmeldung oder Admin-Token; ein API-Token bekommt 403 `token_not_allowed`, auch das eines Admins. Filter lassen sich kombinieren; fehlt `nextCursor`, war es die letzte Seite. Neue Einträge verschieben spätere Seiten nicht.",
      request: { query: AuditQuery },
      responses: { 200: json(AuditList, "Einträge"), ...errorResponses(404) },
    }),
    (c) => {
      const q = c.req.valid("query");
      const projectId = q.project === undefined ? undefined : getProject(db, q.project).id;
      const actorId = q.actor === undefined ? undefined : auditActorId(db, q.actor);
      if (q.actor !== undefined && actorId === undefined) return c.json({ items: [] }, 200);
      const page = listAudit(db, {
        projectId,
        actorId,
        actions: q.action === undefined ? undefined : actionsOf(q.action),
        target: q.target === undefined ? undefined : targetOf(q.target),
        from: q.from === undefined ? undefined : new Date(q.from),
        to: q.to === undefined ? undefined : new Date(q.to),
        cursor: q.cursor,
        limit: q.limit,
      });
      const refs = auditPageRefs(db, page.items);
      return c.json(
        {
          items: page.items.map((row) => toAuditEventDto(row, refs)),
          nextCursor: page.nextCursor,
        },
        200,
      );
    },
  );

  return router;
}
