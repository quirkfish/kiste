// Invitations (F-71, ADR 0017): issue, list and revoke, only with an admin session or the admin token, never with an
// API token (`no-token`). No `Idempotency-Key` (ADR 0011 stores the response, and it would contain the token). The
// token is in plain text exactly once, in the response of issuing; the link carries it in the fragment.
import { createRoute, z } from "@hono/zod-openapi";
import {
  INVITATION_DAYS,
  INVITATION_DEFAULT_DAYS,
  INVITATION_MEMBERSHIPS_MAX,
  INVITATION_NOTE_MAX_LENGTH,
} from "@kiste/core";
import {
  createInvitation,
  type Db,
  type Invitation,
  listInvitations,
  revokeInvitation,
} from "@kiste/core/db";
import { adminOnly } from "../access.ts";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { createRouter, errorResponses, json, jsonBody, Name } from "../openapi.ts";
import type { PublicUrl } from "../public-url.ts";
import { orNull, ProjectRole, UserRef, webUrl } from "../schemas.ts";

/** Path of the acceptance page in the web UI; the token goes into the fragment, never into the path. */
export const INVITATION_PAGE = "/invitation";

export const InvitationSchema = z
  .object({
    id: z.string(),
    status: z.enum(["pending", "used", "revoked", "expired"]).openapi({
      description:
        "Derived, in this order: `used` (accepted), `revoked`, `expired` (expiry reached), otherwise `pending`",
    }),
    note: z
      .string()
      .openapi({ description: "Only for the admin list; the recipient never sees it" }),
    suggestedName: z.string().nullable(),
    memberships: z.array(
      z.object({
        project: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
        role: ProjectRole,
      }),
    ),
    createdBy: orNull(UserRef, "Who invited; `null` with the admin token"),
    usedBy: orNull(UserRef, "The new account, once accepted"),
    expiresAt: z.string(),
    usedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("Invitation");

const InvitationCreated = InvitationSchema.extend({
  token: z.string().openapi({
    description: "The token in plain text (`inv_…`), only in this response",
  }),
  url: z.string().openapi({
    description:
      "The link to pass on: `<address of this Kiste>/invitation#t=<token>`, only in this response",
  }),
}).openapi("InvitationCreated");

const InvitationCreate = z
  .object({
    note: z.string().max(INVITATION_NOTE_MAX_LENGTH).optional(),
    suggestedName: Name.optional().openapi({ description: "Prefilled name" }),
    expiresInDays: z
      .literal([...INVITATION_DAYS])
      .optional()
      // Without `enum`, OpenAPI generation takes only the first value of a literal with several values (the client
      // then only knew `1`).
      .openapi({
        enum: [...INVITATION_DAYS],
        description: `Lifetime in days, default ${INVITATION_DEFAULT_DAYS}`,
      }),
    memberships: z
      .array(
        z
          .object({
            project: z.string().max(200).openapi({ description: "ID or slug" }),
            role: ProjectRole,
          })
          .strict(),
      )
      .max(INVITATION_MEMBERSHIPS_MAX)
      .optional()
      .openapi({
        description:
          "Memberships created with the account; each project at most once, archived ones count",
      }),
  })
  .strict()
  .openapi("InvitationCreate");

const InvitationParam = z.object({
  id: z
    .string()
    .openapi({ param: { name: "id", in: "path" }, description: "ID of the invitation" }),
});

export const toInvitationDto = (i: Invitation): z.infer<typeof InvitationSchema> => ({
  id: i.id,
  status: i.status,
  note: i.note,
  suggestedName: i.suggestedName,
  memberships: i.memberships,
  createdBy: i.createdBy,
  usedBy: i.usedBy,
  expiresAt: i.expiresAt.toISOString(),
  usedAt: i.usedAt?.toISOString() ?? null,
  revokedAt: i.revokedAt?.toISOString() ?? null,
  createdAt: i.createdAt.toISOString(),
});

const tags = ["Accounts"];
const ADMIN_ONLY = "Only with admin sign-in or admin token, never with an API token.";

export function invitationRoutes(db: Db, publicUrl: PublicUrl) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "post",
      path: "/invitations",
      tags,
      middleware: [adminOnly] as const,
      summary: "Issue an invitation; token and link appear only in this response",
      description: `${ADMIN_ONLY} Single use, never with admin rights (promotion happens afterwards via \`PATCH /accounts/{id}\`); the invitee chooses the handle. As long as there is no human, 409 \`setup_required\`. Unknown or duplicate project 422 \`invalid\`. No \`Idempotency-Key\`: if the response got lost, revoke and issue anew.`,
      request: jsonBody(InvitationCreate),
      responses: {
        201: json(InvitationCreated, "Issued"),
        ...errorResponses(403, 409, 422),
      },
    }),
    (c) => {
      const body = c.req.valid("json");
      const { token, invitation } = createInvitation(
        db,
        {
          createdBy: actingUser(c.get("actor")).userId,
          note: body.note,
          suggestedName: body.suggestedName,
          expiresInDays: body.expiresInDays,
          memberships: body.memberships,
        },
        undefined,
        auditContext(c),
      );
      const url = `${webUrl(publicUrl(c), INVITATION_PAGE)}#t=${token}`;
      return c.json({ ...toInvitationDto(invitation), token, url }, 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/invitations",
      tags,
      middleware: [adminOnly] as const,
      summary: "Invitations, newest first, with status, issuer, account and memberships",
      description: `${ADMIN_ONLY} Never the token or hash.`,
      responses: {
        200: json(
          z.object({ items: z.array(InvitationSchema) }).openapi("InvitationList"),
          "Invitations",
        ),
        ...errorResponses(403),
      },
    }),
    (c) => c.json({ items: listInvitations(db).map(toInvitationDto) }, 200),
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/invitations/{id}/revoke",
      tags,
      middleware: [adminOnly] as const,
      summary: "Revoke an invitation; idempotent, an accepted one stays accepted",
      description: ADMIN_ONLY,
      request: { params: InvitationParam },
      responses: { 200: json(InvitationSchema, "Revoked"), ...errorResponses(403, 404) },
    }),
    (c) => {
      const revoked = revokeInvitation(db, c.req.valid("param").id, undefined, auditContext(c));
      return c.json(toInvitationDto(revoked), 200);
    },
  );

  return router;
}
