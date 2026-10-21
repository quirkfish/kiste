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
import { accountLinkContext } from "../audit.ts";
import { type PasswordGuard, SESSION_COOKIE, sessionCookie } from "../auth.ts";
import { createRouter, errorResponses, json, jsonBody, Name } from "../openapi.ts";
import { Handle, NewPassword, UserSchema } from "./auth.ts";

/** Bis zur Höchstlänge ungeprüft: Jeder Wert soll zu 404 `link_invalid` führen, nicht zu einem anderen Fehler. */
const Token = z.string().max(ACCOUNT_LINK_TOKEN_MAX_LENGTH).openapi({
  description: "Das Token aus dem Fragment des Links (`#t=…`)",
});

const AccountLinkLookup = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("invite").openapi({ description: "Einladung: Konto anlegen" }),
        expiresAt: z.string(),
        suggestedName: z.string().optional().openapi({ description: "Namensvorschlag des Admins" }),
        invitedBy: z
          .object({ handle: z.string(), name: z.string() })
          .nullable()
          .optional()
          .openapi({ description: "Wer eingeladen hat; `null` beim Admin-Token" }),
      })
      .openapi("InvitationLookup"),
    z
      .object({
        kind: z.literal("reset").openapi({ description: "Passwort-Reset: neues Passwort wählen" }),
        expiresAt: z.string(),
        account: z
          .object({ handle: z.string(), name: z.string() })
          .openapi({ description: "Das Konto, dessen Passwort der Link neu setzt" }),
      })
      .openapi("ResetLookup"),
  ])
  .openapi("AccountLinkLookup");

const tags = ["Anmeldung"];
const INVALID =
  "Unbekannt, benutzt, abgelaufen und widerrufen ergeben dasselbe 404 `link_invalid` mit demselben Body.";

export function accountLinkRoutes(db: Db, publicUrl: string, guard: PasswordGuard) {
  const router = createRouter();
  const cookie = sessionCookie(publicUrl);

  router.openapi(
    createRoute({
      method: "post",
      path: "/account-links/lookup",
      tags,
      security: [],
      summary: "Einen Link nachschlagen, ohne ihn zu verbrauchen",
      description: `Art und Ablauf; bei einer Einladung Namensvorschlag und Aussteller, beim Reset Handle und Name des Kontos. Nennt nie Notiz, Projekte oder Rolle. ${INVALID} Ein Reset-Link gilt nur, solange sein Konto aktiv ist.`,
      request: jsonBody(z.object({ token: Token }).openapi("AccountLinkToken")),
      responses: { 200: json(AccountLinkLookup, "Gültig"), ...errorResponses(403, 404) },
    }),
    (c) => {
      const link = lookupAccountLink(db, c.req.valid("json").token);
      if (link.kind === "reset") {
        return c.json(
          { kind: link.kind, expiresAt: link.expiresAt.toISOString(), account: link.account },
          200,
        );
      }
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
      summary: "Link einlösen: Einladung annehmen oder Passwort neu setzen, und anmelden",
      description: `Beendet eine vorhandene Session dieses Browsers und setzt ein neues Session-Cookie. ${INVALID} Einladung (201): legt einen Menschen ohne Admin-Recht an, samt den Mitgliedschaften der Einladung; erst nach der Tokenprüfung: fehlt \`handle\` oder \`name\`, 422 \`invalid\`; Handle reserviert 422 \`handle_reserved\`, vergeben 409 \`handle_taken\` (der Link bleibt gültig). Reset (200): setzt das Passwort des Kontos, beendet alle seine Sessions und hebt eine Login-Sperre des Handles auf; \`handle\` oder \`name\` im Body ergeben 422 \`invalid\`; ist das Konto deaktiviert, 404 \`link_invalid\`.`,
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
        200: json(UserSchema, "Passwort neu gesetzt (Reset); Session-Cookie gesetzt"),
        201: json(UserSchema, "Konto angelegt (Einladung); Session-Cookie gesetzt"),
        ...errorResponses(403, 404, 409, 422),
      },
    }),
    async (c) => {
      const requestId = c.get("requestId") ?? null;
      const { kind, user } = await redeemAccountLink(db, c.req.valid("json"), undefined, (userId) =>
        accountLinkContext(userId, requestId),
      );
      // Wer fremde Fehlversuche ausgelöst hat, soll das neue Passwort nicht weiter aussperren.
      if (kind === "reset") guard.reset(user.handle);
      const previous = getCookie(c, SESSION_COOKIE);
      if (previous) deleteSession(db, previous);
      cookie.set(c, createSession(db, user.id));
      return kind === "reset" ? c.json(user, 200) : c.json(user, 201);
    },
  );

  return router;
}
