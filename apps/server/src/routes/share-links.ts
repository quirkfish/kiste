// Gast-Links verwalten (F-76, ADR 0019): anlegen, die Links eines Assets auflisten, widerrufen. Nur ein Mensch mit
// Session ab Bearbeiter: Tokens sperrt `noToken` in `scopes.ts` (403 `token_not_allowed`), das Admin-Token hat keinen
// Benutzer (403 `forbidden`, `sessionOnly`). Die Liste prüft ihr Projekt über den Pfad (`authorize`); Anlegen und
// Widerrufen nehmen es aus Body bzw. Link-Zeile und prüfen nach der Validierung erst 404, dann 403. Kein
// `Idempotency-Key`: ADR 0011 speichert die Antwort, und die enthielte das Token. Das Ausliefern an Gäste kommt mit #213.
import { createRoute, z } from "@hono/zod-openapi";
import {
  SHARE_LINK_DEFAULT_DAYS,
  SHARE_LINK_LABEL_MAX_LENGTH,
  SHARE_LINK_MAX_DAYS,
  SHARE_LINK_STATES,
} from "@kiste/core";
import {
  createShareLink,
  type Db,
  getShareLink,
  listShareLinks,
  owningProjectId,
  revokeShareLink,
  type ShareLink,
} from "@kiste/core/db";
import { createMiddleware } from "hono/factory";
import { assertProjectRole, assertRole } from "../access.ts";
import { auditContext } from "../audit.ts";
import type { Actor, AuthVariables } from "../auth.ts";
import { ApiError } from "../errors.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import { orNull, UserRef, webUrl } from "../schemas.ts";

/** Pfad der Gast-Seite in der Web-UI (#215); das Token steht im Pfad, damit relative Adressen es mittragen (ADR 0019). */
export const SHARE_LINK_PAGE = "/s/";

const ASSET_NOT_FOUND = "Asset nicht gefunden";
const LINK_NOT_FOUND = "Gast-Link nicht gefunden";

export const ShareLinkSchema = z
  .object({
    id: z.string(),
    label: z
      .string()
      .openapi({ description: "Privater Zettel des Erstellers; Gäste sehen ihn nie" }),
    version: z.number().int().openapi({ description: "Nummer der eingefrorenen Version" }),
    createdBy: UserRef,
    createdAt: z.string(),
    expiresAt: z.string(),
    revokedAt: z.string().nullable(),
    revokedBy: orNull(
      UserRef,
      "Wer widerrufen hat; `null` ohne Widerruf und beim Widerruf durch das Admin-Token (Deaktivieren des Erstellers)",
    ),
    lastAccessedAt: z.string().nullable().openapi({
      description:
        "Letzter Abruf eines Gasts mit gültigem Link, auf eine Minute genau; `null` ohne",
    }),
    state: z.enum(SHARE_LINK_STATES).openapi({
      description:
        "Abgeleitet, in dieser Reihenfolge: `revoked`, `expired`, `suspended` (zeitlich gültig, aber der Gast bekäme 404: Der Ersteller hat im jetzigen Projekt keine Rolle ab Bearbeiter mehr oder ist nicht aktiv, oder Asset bzw. Projekt sind archiviert; der Link gilt wieder, sobald das nicht mehr zutrifft), sonst `active`",
    }),
  })
  .openapi("ShareLink");

const ShareLinkCreated = z
  .object({
    id: z.string(),
    url: z.string().openapi({
      description:
        "Der Link zum Weitergeben, `<KISTE_PUBLIC_URL>/s/<token>`; das Token steht nur hier",
    }),
    label: z.string(),
    version: z.number().int(),
    expiresAt: z.string(),
    createdAt: z.string(),
  })
  .openapi("ShareLinkCreated");

const ShareLinkCreate = z
  .object({
    assetId: z.string().max(200).openapi({ description: "ID eines Assets (kein Kandidaten-Set)" }),
    version: z.number().int().min(1).optional().openapi({
      description:
        "Nummer der Version, die der Link zeigt (eingefroren); Standard die aktuelle. Spätere Versionen und `make-current` ändern den Link nicht",
    }),
    expiresInDays: z
      .number()
      .int()
      .min(1)
      .max(SHARE_LINK_MAX_DAYS)
      .optional()
      .openapi({
        description: `Laufzeit in ganzen Tagen, 1 bis ${SHARE_LINK_MAX_DAYS}, Standard ${SHARE_LINK_DEFAULT_DAYS}; nie unbegrenzt`,
      }),
    label: z
      .string()
      .trim()
      .max(SHARE_LINK_LABEL_MAX_LENGTH)
      .optional()
      .openapi({ description: "Privater Zettel, etwa für wen der Link ist; wird getrimmt" }),
  })
  .strict()
  .openapi("ShareLinkCreate");

const AssetParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID des Assets" }),
});
const LinkParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID des Gast-Links" }),
});

export const toShareLinkDto = (l: ShareLink): z.infer<typeof ShareLinkSchema> => ({
  id: l.id,
  label: l.label,
  version: l.version,
  createdBy: l.createdBy,
  createdAt: l.createdAt.toISOString(),
  expiresAt: l.expiresAt.toISOString(),
  revokedAt: l.revokedAt?.toISOString() ?? null,
  revokedBy: l.revokedBy,
  lastAccessedAt: l.lastAccessedAt?.toISOString() ?? null,
  state: l.state,
});

/**
 * Gast-Links verwaltet nur ein Mensch mit Session (ADR 0019); Tokens hält schon `noToken` ab. Das Admin-Token hat keinen
 * Benutzer (`created_by` bliebe leer) und bekommt 403 `forbidden`, wie bei den eigenen Tokens, vor der Validierung.
 */
const sessionOnly = createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
  if (c.get("actor").kind !== "session") {
    throw new ApiError(
      403,
      "forbidden",
      "Gast-Links nur mit Anmeldung, nie mit einem Token, auch nicht mit dem Admin-Token",
    );
  }
  await next();
});

/** Der angemeldete Mensch; `sessionOnly` hat das Admin-Token schon abgewiesen. */
const sessionUserId = (actor: Actor) => {
  if (actor.kind !== "session") throw new Error("sessionOnly fehlt an der Route");
  return actor.user.id;
};

const tags = ["Gast-Links"];
const WHO =
  "Nur mit Anmeldung (Session) ab der Rolle Bearbeiter im Projekt des Assets; jedes API-Token 403 `token_not_allowed`, das Admin-Token 403 `forbidden`.";

export function shareLinkRoutes(db: Db, publicUrl: string) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "post",
      path: "/share-links",
      tags,
      security: [{ cookieAuth: [] }],
      middleware: [sessionOnly] as const,
      summary: "Gast-Link anlegen; der Link mit dem Token steht nur in dieser Antwort",
      description: `${WHO} Ein Gast-Link zeigt ohne Konto **eine** eingefrorene Version eines Assets, nur zur Ansicht, bis zum Ablauf, bis zum Widerruf oder solange sein Ersteller im Projekt des Assets mindestens Bearbeiter ist (sonst ruht er). Gespeichert ist nur der SHA-256 des Tokens. Unbekanntes oder unsichtbares Asset 404; Kandidaten-Set oder Asset ohne Version 422 \`invalid\`; archiviertes Asset oder Projekt 409 \`conflict\`; unbekannte Version 404. Kein \`Idempotency-Key\`: Ging die Antwort verloren, den Link in der Liste widerrufen und neu anlegen.`,
      request: jsonBody(ShareLinkCreate),
      responses: {
        201: json(ShareLinkCreated, "Angelegt"),
        ...errorResponses(403, 404, 409, 422),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const body = c.req.valid("json");
      assertProjectRole(
        actor,
        owningProjectId(db, "asset", body.assetId),
        "editor",
        ASSET_NOT_FOUND,
      );
      const { token, shareLink } = createShareLink(
        db,
        {
          assetId: body.assetId,
          version: body.version,
          createdBy: sessionUserId(actor),
          expiresInDays: body.expiresInDays,
          label: body.label,
        },
        undefined,
        auditContext(c),
      );
      return c.json(
        {
          id: shareLink.id,
          url: `${webUrl(publicUrl, SHARE_LINK_PAGE)}${token}`,
          label: shareLink.label,
          version: shareLink.version,
          expiresAt: shareLink.expiresAt.toISOString(),
          createdAt: shareLink.createdAt.toISOString(),
        },
        201,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/share-links",
      tags,
      security: [{ cookieAuth: [] }],
      middleware: [sessionOnly] as const,
      summary:
        "Gast-Links eines Assets, neueste zuerst, auch abgelaufene, widerrufene und ruhende; nie das Token",
      description: `${WHO} Jeder Bearbeiter sieht alle Links des Assets, auch die anderer; widerrufen darf er nur die eigenen.`,
      request: { params: AssetParam },
      responses: {
        200: json(
          z.object({ items: z.array(ShareLinkSchema) }).openapi("ShareLinkList"),
          "Gast-Links",
        ),
        ...errorResponses(403, 404),
      },
    }),
    (c) => {
      const { id } = c.req.valid("param");
      // Beschränkte Akteure hat `authorize` schon geprüft; unbeschränkte (globale Admins) brauchen das 404 hier.
      assertProjectRole(
        c.get("actor"),
        owningProjectId(db, "asset", id),
        "editor",
        ASSET_NOT_FOUND,
      );
      return c.json({ items: listShareLinks(db, id).map(toShareLinkDto) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/share-links/{id}/revoke",
      tags,
      security: [{ cookieAuth: [] }],
      middleware: [sessionOnly] as const,
      summary:
        "Gast-Link widerrufen; er gilt ab dem nächsten Abruf nicht mehr. Nochmals widerrufen ändert nichts",
      description: `${WHO} Widerrufen darf der Ersteller (solange er Bearbeiter ist), ein Projekt-Admin des jetzigen Projekts des Assets und ein globaler Admin; ein anderer Bearbeiter bekommt 403 \`insufficient_role\`. Ein unbekannter oder fremder Link 404.`,
      request: { params: LinkParam },
      responses: { 200: json(ShareLinkSchema, "Widerrufen"), ...errorResponses(403, 404) },
    }),
    (c) => {
      const actor = c.get("actor");
      const userId = sessionUserId(actor);
      const link = getShareLink(db, c.req.valid("param").id);
      assertProjectRole(actor, link.projectId, "editor", LINK_NOT_FOUND);
      // Fremde Links nur ab Projekt-Admin; globale Admins haben die Rolle in jedem Projekt.
      if (link.createdBy.id !== userId) assertRole(actor, link.projectId, "project_admin");
      const revoked = revokeShareLink(db, link.id, userId, undefined, auditContext(c));
      return c.json(toShareLinkDto(revoked), 200);
    },
  );

  return router;
}
