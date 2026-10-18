import { z } from "@hono/zod-openapi";

export const ErrorSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      details: z.unknown().optional(),
    }),
  })
  .openapi("Error");

/** Einheitliches Fehlerformat aller API-Antworten. */
export function errorBody(code: string, message: string, details?: unknown) {
  return { error: { code, message, details } };
}
