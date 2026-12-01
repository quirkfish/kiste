// Personal API tokens (F-74, ADR 0008): every human manages their own, signed in to the web UI. Tokens manage no
// tokens (`no-token` in the scope table); the admin token has no user and therefore none.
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
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID of the token" }),
});

/** Input from `ApiTokenCreate` for `createApiToken`. */
export const tokenInput = (userId: string, input: z.infer<typeof ApiTokenCreate>) => ({
  userId,
  name: input.name,
  scopes: input.scopes,
  projects: input.projects,
  expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
});

const tags = ["Tokens"];

/** The signed-in human; the scope table already blocks token actors, the admin token has no user. */
function sessionUser(actor: Actor): string {
  if (actor.kind !== "session") {
    throw new ApiError(403, "forbidden", "Own tokens only when signed in, not with a token");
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
      summary: "Own API tokens, newest first, including revoked and expired ones",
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
        "Create your own API token, e.g. for CLI or MCP; the token appears only in this response",
      description:
        "A token is never admin, not even an admin's, and cannot manage tokens or agents. `projects` may only name projects the human reaches themselves (a global admin any); another one yields 422 `invalid` like an unknown one. Scopes are not trimmed by role: what the token may do applies per request (scope and role, at most editor).",
      request: jsonBody(ApiTokenCreate),
      responses: { 201: json(ApiTokenCreated, "Created"), ...errorResponses(403, 422) },
    }),
    (c) => {
      const actor = c.get("actor");
      const userId = sessionUser(actor);
      // Other projects like unknown ones (no oracle for slugs); the admin's agent tokens stay unrestricted.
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
        "Revoke your own token; it stops working immediately. Revoking again changes nothing",
      request: { params: TokenParam },
      responses: { 200: json(ApiTokenSchema, "Revoked"), ...errorResponses(403, 404) },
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
