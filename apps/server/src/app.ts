import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { PRODUCT_NAME } from "@kiste/core";
import { HTTPException } from "hono/http-exception";
import { type RequestIdVariables, requestId } from "hono/request-id";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Logger } from "pino";
import pkg from "../package.json" with { type: "json" };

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

const healthRoute = createRoute({
  method: "get",
  path: "/health",
  tags: ["System"],
  responses: {
    200: {
      description: "Server läuft",
      content: {
        "application/json": {
          schema: z.object({ status: z.literal("ok"), version: z.string() }).openapi("Health"),
        },
      },
    },
  },
});

export function createApp(logger: Logger) {
  const api = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          errorBody("validation_failed", "Ungültige Anfrage", result.error.issues),
          400,
        );
      }
    },
  });

  api.openapi(healthRoute, (c) => c.json({ status: "ok" as const, version: pkg.version }, 200));

  api.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: { title: `${PRODUCT_NAME} API`, version: pkg.version },
    servers: [{ url: "/api/v1" }],
  });

  const app = new OpenAPIHono<{ Variables: RequestIdVariables }>();

  app.use(requestId());
  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    logger.info(
      {
        reqId: c.get("requestId"),
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Math.round(performance.now() - start),
      },
      "request",
    );
  });

  app.route("/api/v1", api);

  app.notFound((c) => c.json(errorBody("not_found", "Nicht gefunden"), 404));
  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json(errorBody("http_error", err.message), err.status as ContentfulStatusCode);
    }
    logger.error({ err, reqId: c.get("requestId") }, "unbehandelter Fehler");
    return c.json(errorBody("internal_error", "Interner Fehler"), 500);
  });

  return app;
}
