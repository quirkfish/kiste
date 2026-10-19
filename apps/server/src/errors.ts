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

/** HTTP-Fehler mit eigenem Code; `app.onError` macht daraus das einheitliche Fehlerformat, samt `details`. */
export class ApiError extends Error {
  readonly status: 401 | 403 | 410 | 413 | 422 | 429;
  readonly code: string;
  readonly details: unknown;

  constructor(status: ApiError["status"], code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
