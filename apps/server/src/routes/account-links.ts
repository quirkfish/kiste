// Öffentliche Routen der Konto-Links (F-71, ADR 0017): nachschlagen und annehmen, ohne Anmeldung. Das Token kommt nur
// im Body, nie im Pfad oder in der Query: Der Request-Logger und jeder Proxy schreiben den Pfad. Die Origin-Prüfung
// gegen Login-CSRF macht `authenticate` schon vor dem Test auf öffentliche Routen. Kein `Idempotency-Key`, keine
// Sperre (256 Bit; der teure Schritt läuft erst nach gültigem Token und freiem Handle).
import { createRoute, z } from "@hono/zod-openapi";
import { ACCOUNT_LINK_TOKEN_MAX_LENGTH } from "@kiste/core";
import {
  createSession,
  type Db,
  deleteSession,
  lookupAccountLink,
  redeemAccountLink,
} from "@kiste/core/db";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE, sessionCookie } from "../auth.ts";
import { createRouter, errorResponses, json, jsonBody, Name } from "../openapi.ts";
import { Handle, NewPassword, UserSchema } from "./auth.ts";

/** Bis zur Höchstlänge ungeprüft: Jeder Wert soll zu 404 `link_invalid` führen, nicht zu einem anderen Fehler. */
const Token = z.string().max(ACCOUNT_LINK_TOKEN_MAX_LENGTH).openapi({
  description: "Das Token aus dem Fragment des Links (`#t=…`)",
});

const AccountLinkLookup = z
  .object({
    kind: z.literal("invite").openapi({ description: "Art des Links; `reset` folgt" }),
    expiresAt: z.string(),
    suggestedName: z.string().optional().openapi({ description: "Namensvorschlag des Admins" }),
    invitedBy: z
      .object({ handle: z.string(), name: z.string() })
      .nullable()
      .optional()
      .openapi({ description: "Wer eingeladen hat; `null` beim Admin-Token" }),
  })
  .openapi("AccountLinkLookup");

const tags = ["Anmeldung"];
const INVALID =
  "Unbekannt, benutzt, abgelaufen und widerrufen ergeben dasselbe 404 `link_invalid` mit demselben Body.";

export function accountLinkRoutes(db: Db, publicUrl: string) {
  const router = createRouter();
  const cookie = sessionCookie(publicUrl);

  router.openapi(
    createRoute({
      method: "post",
      path: "/account-links/lookup",
      tags,
      security: [],
      summary: "Einen Link nachschlagen, ohne ihn zu verbrauchen",
      description: `Nennt nie Notiz, Projekte oder Rolle. ${INVALID}`,
      request: jsonBody(z.object({ token: Token }).openapi("AccountLinkToken")),
      responses: { 200: json(AccountLinkLookup, "Gültig"), ...errorResponses(403, 404) },
    }),
    (c) => {
      const link = lookupAccountLink(db, c.req.valid("json").token);
      return c.json(
        {
          kind: link.kind,
          expiresAt: link.expiresAt.toISOString(),
          ...(link.suggestedName === null ? {} : { suggestedName: link.suggestedName }),
          invitedBy: link.invitedBy,
        },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/account-links/redeem",
      tags,
      security: [],
      summary: "Einladung annehmen: Konto anlegen und anmelden",
      description: `Legt einen Menschen ohne Admin-Recht an, samt den Mitgliedschaften der Einladung, beendet eine vorhandene Session dieses Browsers und setzt ein neues Session-Cookie. ${INVALID} Erst danach: fehlt \`handle\` oder \`name\`, 422 \`invalid\`; Handle reserviert 422 \`handle_reserved\`, vergeben 409 \`handle_taken\` (der Link bleibt gültig).`,
      request: jsonBody(
        z
          .object({
            token: Token,
            password: NewPassword,
            handle: Handle.optional(),
            name: Name.optional(),
          })
          .openapi("AccountLinkRedeem"),
      ),
      responses: {
        201: json(UserSchema, "Konto angelegt; Session-Cookie gesetzt"),
        ...errorResponses(403, 404, 409, 422),
      },
    }),
    async (c) => {
      const user = await redeemAccountLink(db, c.req.valid("json"));
      const previous = getCookie(c, SESSION_COOKIE);
      if (previous) deleteSession(db, previous);
      cookie.set(c, createSession(db, user.id));
      return c.json(user, 201);
    },
  );

  return router;
}
