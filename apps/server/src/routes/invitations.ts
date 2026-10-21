// Einladungen (F-71, ADR 0017): ausstellen, auflisten und widerrufen, nur mit Admin-Session oder Admin-Token, nie mit
// einem API-Token (`no-token`). Kein `Idempotency-Key` (ADR 0011 speichert die Antwort, und die enthielte das Token).
// Das Token steht genau einmal im Klartext in der Antwort des Ausstellens; der Link trägt es im Fragment.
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
import { orNull, ProjectRole, UserRef, webUrl } from "../schemas.ts";

/** Pfad der Annahme-Seite in der Web-UI (#202); das Token kommt ins Fragment, nie in den Pfad. */
export const INVITATION_PAGE = "/einladung";

export const InvitationSchema = z
  .object({
    id: z.string(),
    status: z.enum(["pending", "used", "revoked", "expired"]).openapi({
      description:
        "Abgeleitet, in dieser Reihenfolge: `used` (angenommen), `revoked`, `expired` (Ablauf erreicht), sonst `pending`",
    }),
    note: z
      .string()
      .openapi({ description: "Nur für die Admin-Liste; der Empfänger sieht sie nie" }),
    suggestedName: z.string().nullable(),
    memberships: z.array(
      z.object({
        project: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
        role: ProjectRole,
      }),
    ),
    createdBy: orNull(UserRef, "Wer eingeladen hat; `null` beim Admin-Token"),
    usedBy: orNull(UserRef, "Das neue Konto, sobald angenommen"),
    expiresAt: z.string(),
    usedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("Invitation");

const InvitationCreated = InvitationSchema.extend({
  token: z.string().openapi({
    description: "Das Token im Klartext (`inv_…`), nur in dieser Antwort",
  }),
  url: z.string().openapi({
    description:
      "Der Link zum Weitergeben: `<KISTE_PUBLIC_URL>/einladung#t=<token>`, nur in dieser Antwort",
  }),
}).openapi("InvitationCreated");

const InvitationCreate = z
  .object({
    note: z.string().max(INVITATION_NOTE_MAX_LENGTH).optional(),
    suggestedName: Name.optional().openapi({ description: "Vorbelegung des Namens" }),
    expiresInDays: z
      .literal([...INVITATION_DAYS])
      .optional()
      // Ohne `enum` übernimmt die OpenAPI-Erzeugung nur den ersten Wert eines Literals mit mehreren Werten (der Client
      // kannte dann nur `1`).
      .openapi({
        enum: [...INVITATION_DAYS],
        description: `Laufzeit in Tagen, Standard ${INVITATION_DEFAULT_DAYS}`,
      }),
    memberships: z
      .array(
        z
          .object({
            project: z.string().max(200).openapi({ description: "ID oder Slug" }),
            role: ProjectRole,
          })
          .strict(),
      )
      .max(INVITATION_MEMBERSHIPS_MAX)
      .optional()
      .openapi({
        description:
          "Mitgliedschaften, die mit dem Konto entstehen; jedes Projekt höchstens einmal, archivierte zählen",
      }),
  })
  .strict()
  .openapi("InvitationCreate");

const InvitationParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID der Einladung" }),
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

const tags = ["Konten"];
const ADMIN_ONLY = "Nur mit Admin-Anmeldung oder Admin-Token, nie mit einem API-Token.";

export function invitationRoutes(db: Db, publicUrl: string) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "post",
      path: "/invitations",
      tags,
      middleware: [adminOnly] as const,
      summary: "Einladung ausstellen; Token und Link stehen nur in dieser Antwort",
      description: `${ADMIN_ONLY} Einmalig, nie mit Admin-Recht (befördert wird danach per \`PATCH /accounts/{id}\`); den Handle wählt der Eingeladene. Solange es keinen Menschen gibt, 409 \`setup_required\`. Unbekanntes oder doppeltes Projekt 422 \`invalid\`. Kein \`Idempotency-Key\`: Ging die Antwort verloren, widerrufen und neu ausstellen.`,
      request: jsonBody(InvitationCreate),
      responses: {
        201: json(InvitationCreated, "Ausgestellt"),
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
      const url = `${webUrl(publicUrl, INVITATION_PAGE)}#t=${token}`;
      return c.json({ ...toInvitationDto(invitation), token, url }, 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/invitations",
      tags,
      middleware: [adminOnly] as const,
      summary: "Einladungen, neueste zuerst, mit Status, Aussteller, Konto und Mitgliedschaften",
      description: `${ADMIN_ONLY} Nie Token oder Hash.`,
      responses: {
        200: json(
          z.object({ items: z.array(InvitationSchema) }).openapi("InvitationList"),
          "Einladungen",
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
      summary: "Einladung widerrufen; idempotent, eine angenommene bleibt angenommen",
      description: ADMIN_ONLY,
      request: { params: InvitationParam },
      responses: { 200: json(InvitationSchema, "Widerrufen"), ...errorResponses(403, 404) },
    }),
    (c) => {
      const revoked = revokeInvitation(db, c.req.valid("param").id, undefined, auditContext(c));
      return c.json(toInvitationDto(revoked), 200);
    },
  );

  return router;
}
