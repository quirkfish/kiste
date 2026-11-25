import { OpenAPIHono, type OpenAPIHonoOptions, z } from "@hono/zod-openapi";
import { DESCRIPTION_MAX_LENGTH, NAME_MAX_LENGTH } from "@kiste/core";
import type { RequestIdVariables } from "hono/request-id";
import type { AuthVariables } from "./auth.ts";
import { ErrorSchema, errorBody } from "./errors.ts";

/**
 * `suspicious`: Grund, den `markSuspicious` setzt; das Request-Log schreibt den Request dann auf `warn`. `requestId`
 * setzt die Middleware `requestId()` der äußeren App (`app.ts`); der Audit-Kontext liest sie (`audit.ts`).
 */
export type Env = { Variables: AuthVariables & RequestIdVariables & { suspicious?: string } };

/** Höchstgröße eines JSON-Bodys der API und des MCP-Endpunkts; Dateien gehen über eigene Routen mit eigenen Grenzen. */
export const JSON_BODY_LIMIT = 2 * 1024 * 1024;

/** Was ein Router nach dem Prüfen einer Anfrage tut (`defaultHook`); eine Antwort ersetzt die der Route. */
export type RequestHook = NonNullable<OpenAPIHonoOptions<Env>["defaultHook"]>;

/** Der Standard jeder Route: Ein Verstoß gegen das Schema der Anfrage ergibt 400. */
export const invalidRequestHook: RequestHook = (result, c) => {
  if (!result.success) {
    return c.json(errorBody("validation_failed", "Ungültige Anfrage", result.error.issues), 400);
  }
};

/** Router mit einheitlicher Antwort auf Validierungsfehler (400), oder mit der Antwort von `hook`. */
export function createRouter(hook: RequestHook = invalidRequestHook) {
  return new OpenAPIHono<Env>({ defaultHook: hook });
}

const ERROR_DESCRIPTIONS = {
  400: "Ungültige Anfrage",
  401: "Nicht angemeldet oder Token ungültig",
  403: "Verboten, z. B. dem Token fehlt der Scope (`insufficient_scope`), die Rolle im Projekt reicht nicht (`insufficient_role`, `details.required` nennt die nötige; ein Token wirkt höchstens als Bearbeiter), nur für Admins (`admin_required`), nicht mit einem API-Token (`token_not_allowed`), fremder Kommentar oder fremder Origin (CSRF)",
  404: "Nicht gefunden, oder in einem Projekt, das der Akteur nicht sehen darf (dieselbe Antwort)",
  409: "Konflikt, z. B. Slug vergeben",
  410: "Nicht mehr gültig",
  413: "Body zu groß",
  422: "Fachlich ungültig",
  429: "Zu viele Fehlversuche",
} as const;

/** Fehlerantworten für die OpenAPI-Beschreibung einer Route. */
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

/** Eine Fehlerantwort mit eigener Beschreibung, etwa statt der allgemeinen aus `errorResponses`. */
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
  .openapi({ example: "space-boys" });

export const Name = z.string().trim().min(1).max(NAME_MAX_LENGTH);
export const Description = z.string().max(DESCRIPTION_MAX_LENGTH);
export const Archive = z.enum(["active", "archived", "all"]).default("active").openapi({
  description: "Nur aktive (Standard), nur archivierte oder alle",
});
/** Wie `Archive`, dazu der Papierkorb (ADR 0024); `archived` und `all` enthalten ihn nicht. */
export const AssetArchive = z
  .enum(["active", "archived", "all", "trash"])
  .default("active")
  .openapi({
    description:
      "Nur aktive (Standard), nur archivierte, alle oder der Papierkorb (`trash`); `archived` und `all` ohne Papierkorb",
  });
