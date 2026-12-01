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

/** Uniform error format of all API responses. */
export function errorBody(code: string, message: string, details?: unknown) {
  return { error: { code, message, details } };
}

/** HTTP error with its own code; `app.onError` turns it into the uniform error format, including `details`. */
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
