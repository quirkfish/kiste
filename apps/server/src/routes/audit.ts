// Reading the audit log (F-75, ADR 0018): only the global admin (session) and the admin token, never an API token,
// not even an admin's (`no-token` in the scope table); project admins do not read the audit log.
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

const tags = ["Audit log"];

const isAction = (value: string): value is AuditAction =>
  (AUDIT_ACTIONS as readonly string[]).includes(value);
const isTargetType = (value: string): value is AuditTargetType =>
  (AUDIT_TARGET_TYPES as readonly string[]).includes(value);

/** An action of the catalog or a prefix `object.` that matches at least one. */
function actionsOf(value: string): AuditAction[] {
  if (isAction(value)) return [value];
  return /^[a-z_]+\.$/.test(value) ? actionsWithPrefix(value) : [];
}

/** `type:id` with a type from `AUDIT_TARGET_TYPES`; otherwise `undefined`. */
function targetOf(value: string) {
  const at = value.indexOf(":");
  const type = value.slice(0, at);
  const id = value.slice(at + 1);
  return at > 0 && id.length > 0 && isTargetType(type) ? { type, id } : undefined;
}

/** An ISO time that a UUIDv7 can represent (from 1970). */
const Instant = z.iso
  .datetime({ offset: true })
  .refine((v) => Date.parse(v) >= 0 && Date.parse(v) < 2 ** 48, {
    message: "Time outside the audit log",
  });

const AuditQuery = z
  .object({
    project: z.string().max(100).optional().openapi({
      description: "ID or slug; an unknown project yields 404",
    }),
    actor: z.string().max(100).optional().openapi({
      description:
        "User ID or handle, also of a disabled user; an unknown one yields an empty list",
    }),
    action: z
      .string()
      .max(100)
      .refine((v) => actionsOf(v).length > 0, {
        message: "Unknown action or prefix without a match",
      })
      .optional()
      .openapi({
        description:
          "Exactly one action of the catalog (`asset.archived`) or a prefix `object.` (`asset.`)",
        example: "asset.",
      }),
    target: z
      .string()
      .max(200)
      .refine((v) => targetOf(v) !== undefined, {
        message: `Target as type:id with a type from ${AUDIT_TARGET_TYPES.join(", ")}`,
      })
      .optional()
      .openapi({
        description: "Target as `type:id`",
        example: "asset:01920000-0000-7000-8000-000000000000",
      }),
    from: Instant.optional().openapi({ description: "From this time (inclusive)" }),
    to: Instant.optional().openapi({ description: "Up to this time (exclusive)" }),
    cursor: z
      .string()
      .max(64)
      .optional()
      .openapi({ description: "`nextCursor` of the previous page" }),
    limit: z.coerce.number().int().min(1).max(AUDIT_MAX_PAGE_SIZE).default(AUDIT_PAGE_SIZE),
  })
  .refine(
    (q) => q.from === undefined || q.to === undefined || Date.parse(q.from) < Date.parse(q.to),
    {
      message: "`from` must be before `to`",
      path: ["from"],
    },
  );

const AuditEventSchema = z
  .object({
    id: z.string(),
    at: z.string().openapi({ description: "Time (from the ID)" }),
    action: z.enum(AUDIT_ACTIONS as [AuditAction, ...AuditAction[]]),
    actor: z.object({
      auth: z.enum(AUDIT_AUTH).openapi({
        description: "Admin token, session, API token or Kiste itself",
      }),
      id: z.string().nullable().openapi({ description: "User; `null` for `admin` and `system`" }),
      handle: z.string().nullable().openapi({ description: "Handle at the time (snapshot)" }),
      kind: z.enum(USER_KINDS).nullable().openapi({
        description: "Today; `null` without a user or if it no longer exists",
      }),
      disabled: z.boolean().openapi({ description: "Disabled today" }),
    }),
    via: z.enum(AUDIT_VIA),
    project: z
      .object({
        id: z.string(),
        slug: z.string().nullable().openapi({
          description: "Today's slug; `null` if the project no longer exists",
        }),
      })
      .nullable()
      .openapi({ description: "`null` for events without a project" }),
    target: z
      .object({
        type: z.enum(AUDIT_TARGET_TYPES),
        id: z.string(),
        ref: z.string().nullable().openapi({ description: "Readable reference at the time" }),
      })
      .nullable(),
    details: z.record(z.string(), z.unknown()),
    count: z
      .number()
      .int()
      .openapi({ description: "Accesses in the window (condensed), otherwise 1" }),
    lastAt: z.string().nullable().openapi({ description: "Last access in the window" }),
    requestId: z.string().nullable(),
  })
  .openapi("AuditEvent");

const AuditList = z
  .object({
    items: z.array(AuditEventSchema),
    nextCursor: z
      .string()
      .optional()
      .openapi({ description: "Next page (as `cursor`); missing on the last one" }),
  })
  .openapi("AuditList");

type AuditEventDto = z.infer<typeof AuditEventSchema>;

/** Row as DTO; `dedupe_key`, `expires_at` and the actor's token stay internal. */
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
      summary: "Read the audit log, newest first",
      description:
        "Only with admin sign-in or admin token; an API token gets 403 `token_not_allowed`, even an admin's. Filters can be combined; if `nextCursor` is missing, it was the last page. New entries do not shift later pages.",
      request: { query: AuditQuery },
      responses: { 200: json(AuditList, "Entries"), ...errorResponses(404) },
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
