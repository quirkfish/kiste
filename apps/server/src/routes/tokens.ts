// Persönliche API-Tokens (F-74, ADR 0008): Jeder Mensch verwaltet seine eigenen, angemeldet in der Web-UI. Tokens
// verwalten keine Tokens (`no-token` in der Scope-Tabelle); das Admin-Token hat keinen Benutzer und damit keine.
import { createRoute, z } from "@hono/zod-openapi";
import { createApiToken, type Db, listApiTokens, revokeApiToken } from "@kiste/core/db";
import { allowedProjects } from "../access.ts";
import { auditContext } from "../audit.ts";
import type { Actor } from "../auth.ts";
import { ApiError } from "../errors.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import { ApiTokenCreate, ApiTokenCreated, ApiTokenSchema, toApiTokenDto } from "../schemas.ts";

export const TokenList = z.object({ items: z.array(ApiTokenSchema) }).openapi("ApiTokenList");
export const TokenParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID des Tokens" }),
});

/** Eingabe aus `ApiTokenCreate` für `createApiToken`. */
export const tokenInput = (userId: string, input: z.infer<typeof ApiTokenCreate>) => ({
  userId,
  name: input.name,
  scopes: input.scopes,
  projects: input.projects,
  expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
});

const tags = ["Tokens"];

/** Der angemeldete Mensch; Token-Akteure sperrt schon die Scope-Tabelle, das Admin-Token hat keinen Benutzer. */
function sessionUser(actor: Actor): string {
  if (actor.kind !== "session") {
    throw new ApiError(403, "forbidden", "Eigene Tokens nur mit Anmeldung, nicht mit einem Token");
  }
  return actor.user.id;
}

export function tokenRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/tokens",
      tags,
      security: [{ cookieAuth: [] }],
      summary: "Eigene API-Tokens, neueste zuerst, auch widerrufene und abgelaufene",
      responses: { 200: json(TokenList, "Tokens"), ...errorResponses(403) },
    }),
    (c) => {
      const items = listApiTokens(db, sessionUser(c.get("actor")));
      return c.json({ items: items.map(toApiTokenDto) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/tokens",
      tags,
      security: [{ cookieAuth: [] }],
      summary:
        "Eigenes API-Token anlegen, z. B. für CLI oder MCP; das Token steht nur in dieser Antwort",
      description:
        "Ein Token ist nie Admin, auch nicht das eines Admins, und kann keine Tokens oder Agenten verwalten. `projects` darf nur Projekte nennen, die der Mensch selbst erreicht (ein globaler Admin jedes); ein anderes ergibt 422 `invalid` wie ein unbekanntes. Scopes werden nicht nach der Rolle beschnitten: Was das Token darf, gilt je Request (Scope und Rolle, höchstens Bearbeiter).",
      request: jsonBody(ApiTokenCreate),
      responses: { 201: json(ApiTokenCreated, "Angelegt"), ...errorResponses(403, 422) },
    }),
    (c) => {
      const actor = c.get("actor");
      const userId = sessionUser(actor);
      // Fremde Projekte wie unbekannte (kein Orakel für Slugs); Agenten-Tokens des Admins bleiben unbeschränkt.
      const { token, apiToken } = createApiToken(
        db,
        { ...tokenInput(userId, c.req.valid("json")), allowedProjects: allowedProjects(actor) },
        undefined,
        auditContext(c),
      );
      return c.json({ ...toApiTokenDto(apiToken), token }, 201);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/tokens/{id}/revoke",
      tags,
      security: [{ cookieAuth: [] }],
      summary:
        "Eigenes Token widerrufen; es gilt sofort nicht mehr. Nochmals widerrufen ändert nichts",
      request: { params: TokenParam },
      responses: { 200: json(ApiTokenSchema, "Widerrufen"), ...errorResponses(403, 404) },
    }),
    (c) => {
      const userId = sessionUser(c.get("actor"));
      const revoked = revokeApiToken(
        db,
        userId,
        c.req.valid("param").id,
        undefined,
        auditContext(c),
      );
      return c.json(toApiTokenDto(revoked), 200);
    },
  );

  return router;
}
