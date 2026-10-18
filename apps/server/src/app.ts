import { serveStatic } from "@hono/node-server/serve-static";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { DomainError, PRODUCT_NAME } from "@kiste/core";
import type { Db } from "@kiste/core/db";
import type { BlobStore } from "@kiste/core/storage";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { type RequestIdVariables, requestId } from "hono/request-id";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Logger } from "pino";
import pkg from "../package.json" with { type: "json" };
import { bearerAuth } from "./auth.ts";
import { errorBody } from "./errors.ts";
import { createRouter } from "./openapi.ts";
import { assetRoutes } from "./routes/assets.ts";
import { blobRoutes } from "./routes/blobs.ts";
import { projectRoutes } from "./routes/projects.ts";
import { searchRoutes } from "./routes/search.ts";
import { versionRoutes } from "./routes/versions.ts";

const healthRoute = createRoute({
  method: "get",
  path: "/health",
  tags: ["System"],
  security: [],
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

const PUBLIC_PATHS = new Set(["/api/v1/health", "/api/v1/openapi.json"]);

const DOMAIN_STATUS = { not_found: 404, conflict: 409, invalid: 422 } as const;

export type AppOptions = {
  logger: Logger;
  db: Db;
  blobs: BlobStore;
  /** Verzeichnis für unfertige tus-Uploads. */
  uploadDir: string;
  /** SHA-256 des Admin-Tokens (siehe auth.ts). */
  adminTokenHash: Buffer;
  /** Gebaute Web-App (apps/web/dist); ohne sie liefert der Server nur die API. */
  webDir?: string;
};

export function createApp({ logger, db, blobs, uploadDir, adminTokenHash, webDir }: AppOptions) {
  const api = createRouter();

  const auth = bearerAuth(adminTokenHash);
  api.use("*", (c, next) => (PUBLIC_PATHS.has(c.req.path) ? next() : auth(c, next)));
  // JSON-Bodies klein halten; Dateien kommen über /blobs und /uploads mit eigenen Grenzen.
  const jsonLimit = bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: (c) => c.json(errorBody("too_large", "JSON-Body größer als 2 MB"), 413),
  });
  api.use("*", (c, next) =>
    c.req.header("content-type")?.startsWith("application/json") ? jsonLimit(c, next) : next(),
  );

  api.openapi(healthRoute, (c) => c.json({ status: "ok" as const, version: pkg.version }, 200));
  api.route("/", projectRoutes(db));
  api.route("/", assetRoutes(db));
  api.route("/", versionRoutes(db, blobs));
  api.route("/", searchRoutes(db));
  api.route("/", blobRoutes({ db, blobs, uploadDir, logger }));

  api.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: { title: `${PRODUCT_NAME} API`, version: pkg.version },
    servers: [{ url: "/api/v1" }],
    security: [{ bearerAuth: [] }],
  });
  api.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
  });

  const app = new OpenAPIHono<{ Variables: RequestIdVariables }>();

  app.use(requestId());
  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    // Healthchecks (Docker alle 30 s) nur auf debug, sonst fluten sie das Log.
    const level = c.req.path === "/api/v1/health" ? "debug" : "info";
    logger[level](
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

  if (webDir) {
    const isApi = (path: string) => path === "/api" || path.startsWith("/api/");
    const files = serveStatic({ root: webDir });
    const spaFallback = serveStatic({ root: webDir, path: "index.html" });
    app.use("*", async (c, next) => {
      await next();
      if (isApi(c.req.path)) return;
      // Dateien unter /assets/ tragen einen Hash im Namen; alles andere ist index.html.
      const immutable = c.req.path.startsWith("/assets/");
      c.res.headers.set(
        "Cache-Control",
        immutable ? "public, max-age=31536000, immutable" : "no-cache",
      );
    });
    app.use("*", (c, next) => (isApi(c.req.path) ? next() : files(c, next)));
    app.get("*", (c, next) => (isApi(c.req.path) ? next() : spaFallback(c, next)));
  }

  app.notFound((c) => c.json(errorBody("not_found", "Nicht gefunden"), 404));
  app.onError((err, c) => {
    if (err instanceof DomainError) {
      return c.json(errorBody(err.code, err.message), DOMAIN_STATUS[err.code]);
    }
    if (err instanceof HTTPException) {
      return c.json(errorBody("http_error", err.message), err.status as ContentfulStatusCode);
    }
    logger.error({ err, reqId: c.get("requestId") }, "unbehandelter Fehler");
    return c.json(errorBody("internal_error", "Interner Fehler"), 500);
  });

  return app;
}
