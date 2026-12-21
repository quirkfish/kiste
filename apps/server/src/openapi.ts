import { OpenAPIHono, type OpenAPIHonoOptions, z } from "@hono/zod-openapi";
import { DESCRIPTION_MAX_LENGTH, NAME_MAX_LENGTH } from "@kiste/core";
import type { RequestIdVariables } from "hono/request-id";
import type { AuthVariables } from "./auth.ts";
import { ErrorSchema, errorBody } from "./errors.ts";

/**
 * `suspicious`: reason set by `markSuspicious`; the request log then logs the request at `warn`. `requestId` is set
 * by the `requestId()` middleware of the outer app (`app.ts`); the audit context reads it (`audit.ts`).
 */
export type Env = { Variables: AuthVariables & RequestIdVariables & { suspicious?: string } };

/** Maximum size of a JSON body of the API and the MCP endpoint; files go through their own routes with their own limits. */
export const JSON_BODY_LIMIT = 2 * 1024 * 1024;

/** What a router does after validating a request (`defaultHook`); a returned response replaces the route's. */
export type RequestHook = NonNullable<OpenAPIHonoOptions<Env>["defaultHook"]>;

/** The default of every route: a request that violates the schema yields 400. */
export const invalidRequestHook: RequestHook = (result, c) => {
  if (!result.success) {
    return c.json(errorBody("validation_failed", "Invalid request", result.error.issues), 400);
  }
};

/** Router with a uniform response to validation errors (400), or with the response of `hook`. */
export function createRouter(hook: RequestHook = invalidRequestHook) {
  return new OpenAPIHono<Env>({ defaultHook: hook });
}

const ERROR_DESCRIPTIONS = {
  400: "Invalid request",
  401: "Not signed in or token invalid",
  403: "Forbidden, e.g. the token lacks the scope (`insufficient_scope`), the role in the project is not enough (`insufficient_role`, `details.required` names the one needed; a token acts at most as editor), admins only (`admin_required`), not with an API token (`token_not_allowed`), someone else's comment or a foreign origin (CSRF)",
  404: "Not found, or in a project the actor may not see (same response)",
  409: "Conflict, e.g. slug taken",
  410: "No longer valid",
  413: "Body too large",
  422: "Semantically invalid",
  429: "Too many failed attempts (`locked`), or too many password checks at once (`busy`; retry after `Retry-After` seconds)",
} as const;

/** Error responses for the OpenAPI description of a route. */
export function errorResponses(...codes: (keyof typeof ERROR_DESCRIPTIONS)[]) {
  return Object.fromEntries(
    [400, 401, 403, ...codes].map((code) => [
      code,
      {
        description: ERROR_DESCRIPTIONS[code as keyof typeof ERROR_DESCRIPTIONS],
        content: { "application/json": { schema: ErrorSchema } },
      },
    ]),
  );
}

/** An error response with its own description, e.g. instead of the general one from `errorResponses`. */
export const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: ErrorSchema } },
});

export const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

export const jsonBody = <T extends z.ZodType>(schema: T) => ({
  body: { required: true, content: { "application/json": { schema } } },
});

export const Slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .openapi({ example: "moonbase" });

export const Name = z.string().trim().min(1).max(NAME_MAX_LENGTH);
export const Description = z.string().max(DESCRIPTION_MAX_LENGTH);
export const Archive = z.enum(["active", "archived", "all"]).default("active").openapi({
  description: "Only active (default), only archived, or all",
});
/** Like `Archive`, plus the trash (ADR 0024); `archived` and `all` do not include it. */
export const AssetArchive = z
  .enum(["active", "archived", "all", "trash"])
  .default("active")
  .openapi({
    description:
      "Only active (default), only archived, all, or the trash (`trash`); `archived` and `all` exclude the trash",
  });
