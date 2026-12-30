import { randomBytes } from "node:crypto";
import { serveStatic } from "@hono/node-server/serve-static";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { DomainError, PRODUCT_NAME } from "@kiste/core";
import {
  configureAuditRetention,
  type Db,
  PASSWORD_BUSY_RETRY_SECONDS,
  PasswordBusyError,
} from "@kiste/core/db";
import type { BlobStore } from "@kiste/core/storage";
import type { Context } from "hono";
import { every } from "hono/combine";
import { HTTPException } from "hono/http-exception";
import { type RequestIdVariables, requestId } from "hono/request-id";
import { TrieRouter } from "hono/router/trie-router";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Logger } from "pino";
import pkg from "../package.json" with { type: "json" };
import { API_PREFIX, apiMiddleware, authorize, endpointKey } from "./access.ts";
import { createAccessRecorder, createLockRecorder } from "./audit.ts";
import { auditPruneMiddleware, createAuditPruner } from "./audit-prune.ts";
import {
  authenticate,
  createPasswordGuard,
  type PasswordGuard,
  reauthenticate,
  SECURE_SESSION_COOKIE,
  SESSION_COOKIE,
} from "./auth.ts";
import { readBody } from "./body.ts";
import { CLI_BUNDLE_PATH, cliBundleRoute } from "./cli-bundle.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "./config.ts";
import { ApiError, errorBody } from "./errors.ts";
import { MCP_PATH, mcpRoute } from "./mcp.ts";
import { createRouter, JSON_BODY_LIMIT } from "./openapi.ts";
import { createPresigner } from "./presign.ts";
import { publicUrlResolver } from "./public-url.ts";
import { requestLog } from "./request-log.ts";
import { accountLinkRoutes } from "./routes/account-links.ts";
import { accountRoutes } from "./routes/accounts.ts";
import { agentRoutes } from "./routes/agents.ts";
import { assetRoutes } from "./routes/assets.ts";
import { auditRoutes } from "./routes/audit.ts";
import { authRoutes } from "./routes/auth.ts";
import { blobRoutes } from "./routes/blobs.ts";
import { candidateRoutes } from "./routes/candidates.ts";
import { castRoutes } from "./routes/cast.ts";
import { commentRoutes } from "./routes/comments.ts";
import { feedbackRoutes } from "./routes/feedback.ts";
import { inboxRoutes } from "./routes/inbox.ts";
import { invitationRoutes } from "./routes/invitations.ts";
import { memberRoutes } from "./routes/members.ts";
import { presignedRoutes } from "./routes/presigned.ts";
import { projectRoutes } from "./routes/projects.ts";
import { searchRoutes } from "./routes/search.ts";
import { shareLinkRoutes } from "./routes/share-links.ts";
import { sharedRoutes } from "./routes/shared.ts";
import { statusRoutes } from "./routes/status.ts";
import { storageRoutes } from "./routes/storage.ts";
import { tokenRoutes } from "./routes/tokens.ts";
import { usageRoutes } from "./routes/usage.ts";
import { userRoutes } from "./routes/users.ts";
import { versionRoutes } from "./routes/versions.ts";
import { PUBLIC_ROUTES, RAW_BODY_ROUTES } from "./scopes.ts";

const healthRoute = createRoute({
  method: "get",
  path: "/health",
  tags: ["System"],
  security: [],
  responses: {
    200: {
      description: "Server is running",
      content: {
        "application/json": {
          schema: z.object({ status: z.literal("ok"), version: z.string() }).openapi("Health"),
        },
      },
    },
  },
});

/**
 * Security headers of the app shell (`index.html`, `/assets/`, `theme.js`), ADR 0007. The API and the file responses
 * (`download.ts`, with their own, stricter CSP) do not carry them.
 */
export const APP_SHELL_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  // Radix dialogs (react-style-singleton) append a <style> with the measured scrollbar width when opening,
  // without a nonce and with changing content (no hash possible). Only elements, not style="…" attributes; ADR 0007.
  "style-src-elem 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  // The three.js loader reads `data:` buffers and `blob:` textures created from buffer views via fetch (ADR 0007).
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

const DOMAIN_STATUS = { not_found: 404, conflict: 409, invalid: 422, forbidden: 403 } as const;

export type AppOptions = {
  logger: Logger;
  db: Db;
  blobs: BlobStore;
  /** Directory for unfinished tus uploads. */
  uploadDir: string;
  /** SHA-256 of the admin token (see auth.ts). */
  adminTokenHash: Buffer;
  /** Key of presigned URLs (`presignSecret` in presign.ts); a random one if not given (URLs then die with the app). */
  presignSecret?: Buffer;
  /**
   * KISTE_PUBLIC_URL: allowed origin (CSRF), `Secure` cookie with HTTPS, base of absolute links and URLs. If not given,
   * all of that follows the address of each request (`public-url.ts`).
   */
  publicUrl?: string;
  /** KISTE_MAX_UPLOAD_BYTES: maximum size of a file uploaded through a presigned upload URL (default 4 GiB). */
  maxUploadBytes?: number;
  /** Built web app (apps/web/dist); without it the server serves only the API. */
  webDir?: string;
  /** Bundled CLI (packages/cli/dist/kiste.mjs) for `GET /cli/kiste.mjs`; if it is missing, the route answers 404. */
  cliBundle?: string;
  /** Lock against password guessing; a new one if not given. Tests pass in their own. */
  passwordGuard?: PasswordGuard;
  /**
   * Retention of the audit log in days, 0 means unlimited (`config.auditRetention`). Default as in the configuration:
   * events unlimited, accesses 90 days. A process setting in core, because `recordAudit` runs in domain functions
   * without access to the configuration.
   */
  auditRetention?: { eventsDays: number; accessDays: number };
  /** Delete expired audit log rows after API responses (default `true`; `testApp()` turns it off). */
  auditPrune?: boolean;
  /** KISTE_TRASH_DAYS: days in the trash, after which the `auditPrune` run clears it; 0 means never (default 30). */
  trashDays?: number;
};

export function createApp(options: AppOptions) {
  const { logger, db, blobs, uploadDir, adminTokenHash, webDir, cliBundle } = options;
  const publicUrl = publicUrlResolver(options.publicUrl);
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const api = createRouter();
  configureAuditRetention(options.auditRetention ?? { eventsDays: 0, accessDays: 90 });

  // First, so that it runs after every response, including a rejected one (ADR 0018: not in the transaction of a
  // change, and a server used read-only also cleans up).
  if (options.auditPrune ?? true) {
    api.use(
      "*",
      apiMiddleware(
        auditPruneMiddleware(
          createAuditPruner({ db, logger, trash: { blobs, days: options.trashDays ?? 30 } }),
        ),
      ),
    );
  }

  // First who (session, admin token, API token), then what: scope and project of a token (ADR 0008, `scopes.ts`).
  const isPublic = (c: Context) => PUBLIC_ROUTES.has(endpointKey(c) ?? "");
  const isSetup = (c: Context) => endpointKey(c) === `POST ${API_PREFIX}/setup`;
  api.use("*", apiMiddleware(authenticate({ db, adminTokenHash, publicUrl, isPublic, isSetup })));
  api.use("*", authorize(db));
  const recheck = every(reauthenticate({ db, adminTokenHash, isSetup }), authorize(db));
  // Keep JSON bodies small; files come through /blobs, /uploads and presigned URLs with their own limits
  // (`RAW_BODY_ROUTES`). Every other body is read here with the JSON limit, whatever its `Content-Type` says: the
  // validator parses any `…+json` spelling, and `idempotent()` hashes the body of any type. What the routes see
  // afterwards is the buffered copy.
  const tooLarge = (c: Context) =>
    c.json(errorBody("too_large", `JSON body larger than ${JSON_BODY_LIMIT / 1024 ** 2} MB`), 413);
  api.use(
    "*",
    apiMiddleware(async (c, next) => {
      if (!c.req.raw.body || RAW_BODY_ROUTES.has(endpointKey(c) ?? "")) return next();
      const body = await readBody(c.req.raw, JSON_BODY_LIMIT);
      if (body.state === "too_large") return tooLarge(c);
      if (body.state === "timeout") {
        return c.json(errorBody("timeout", "The request body took too long to arrive"), 408);
      }
      c.req.raw = new Request(c.req.raw, { body: body.bytes });
      // The body may have taken long: who sent it and what they may do is checked again now (issue #20).
      return recheck(c, next);
    }),
  );

  api.openapi(healthRoute, (c) => c.json({ status: "ok" as const, version: pkg.version }, 200));
  // One guard for all routes that check or set passwords: they share counters and lock.
  const guard = options.passwordGuard ?? createPasswordGuard(db);
  // When a lock kicks in, it goes into the audit log as `login.locked` (fail-open, ADR 0018).
  guard.onLock(createLockRecorder({ db, logger }));
  // One recorder for all routes that serve files or issue download URLs (fail-open, ADR 0018).
  const access = createAccessRecorder({ db, logger });
  api.route("/", authRoutes(db, publicUrl, guard));
  api.route("/", projectRoutes(db, blobs));
  api.route("/", storageRoutes(db, uploadDir));
  api.route("/", memberRoutes(db));
  api.route("/", assetRoutes(db, publicUrl, blobs));
  api.route("/", versionRoutes(db, blobs, publicUrl, access));
  api.route("/", statusRoutes(db));
  api.route("/", usageRoutes(db));
  api.route("/", searchRoutes(db, publicUrl));
  api.route("/", commentRoutes(db));
  api.route("/", candidateRoutes(db, publicUrl));
  api.route("/", feedbackRoutes(db, publicUrl));
  api.route("/", inboxRoutes(db));
  api.route("/", castRoutes(db, publicUrl));
  api.route("/", userRoutes(db));
  api.route("/", tokenRoutes(db));
  api.route("/", agentRoutes(db));
  api.route("/", auditRoutes(db));
  api.route("/", accountRoutes(db, publicUrl));
  api.route("/", invitationRoutes(db, publicUrl));
  api.route("/", accountLinkRoutes(db, publicUrl, guard));
  api.route("/", shareLinkRoutes(db, publicUrl));
  // Guest routes (ADR 0019): public, with their own check against the link row; never via `/blobs`.
  api.route("/", sharedRoutes(db, blobs));
  api.route("/", blobRoutes({ db, blobs, uploadDir, logger, maxUploadBytes }));
  api.route(
    "/",
    presignedRoutes({
      db,
      blobs,
      publicUrl,
      maxUploadBytes,
      access,
      presigner: createPresigner(options.presignSecret ?? randomBytes(32), adminTokenHash),
    }),
  );

  // Built once, on the first request (all routes are registered by then), and served as the cached string: building
  // it takes milliseconds of synchronous work, and the route is anonymous.
  let openApiDocument: string | undefined;
  api.get("/openapi.json", (c) => {
    openApiDocument ??= JSON.stringify(
      api.getOpenAPI31Document({
        openapi: "3.1.0",
        info: { title: `${PRODUCT_NAME} API`, version: pkg.version },
        servers: [{ url: "/api/v1" }],
        security: [{ bearerAuth: [] }, { cookieAuth: [] }],
      }),
    );
    return c.body(openApiDocument, 200, { "Content-Type": "application/json" });
  });
  api.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
  });
  api.openAPIRegistry.registerComponent("securitySchemes", "cookieAuth", {
    type: "apiKey",
    in: "cookie",
    name: SESSION_COOKIE,
    description: `Set by signing in on the web. Over https it is called \`${SECURE_SESSION_COOKIE}\`.`,
  });

  // TrieRouter on purpose (S-27): the access checks are wildcard middleware, and hono's default RegExpRouter can skip
  // those for some route sets (GHSA-h7mg-cq63-vhpq). Routes mounted with `route()` are matched by this router.
  const app = new OpenAPIHono<{ Variables: RequestIdVariables }>({ router: new TrieRouter() });

  app.use(requestId());
  app.use(requestLog(logger));

  app.route("/api/v1", api);

  // Before the SPA fallback and without sign-in (ADR 0010). Outside /api/v1, hence not in `ROUTE_ACCESS`.
  app.get(CLI_BUNDLE_PATH, cliBundleRoute(cliBundle));
  // MCP (ADR 0001, ADR 0008): also before the SPA fallback (no app shell CSP, never HTML) and outside the scope
  // table. The endpoint checks the bearer token itself; every tool calls the API with that token.
  app.all(
    MCP_PATH,
    mcpRoute({
      db,
      adminTokenHash,
      publicUrl,
      version: pkg.version,
      request: (url, init) => app.request(url, init),
    }),
  );
  // `/.well-known/` does not belong to the web app: after a 401, MCP clients such as Claude Code look there for OAuth
  // metadata (`oauth-protected-resource`, `oauth-authorization-server`). Kiste has none; the answer is 404 as JSON,
  // never the app shell, which as 200 with HTML would look like broken metadata.
  const wellKnownNotFound = (c: Context) => c.json(errorBody("not_found", "Not found"), 404);
  app.all("/.well-known", wellKnownNotFound);
  app.all("/.well-known/*", wellKnownNotFound);

  if (webDir) {
    const isApi = (path: string) => path === "/api" || path.startsWith("/api/");
    // The guest page (`/s/<token>`, ADR 0019) belongs in no search index; otherwise it is a shell address like any other.
    const isGuestPage = (path: string) => path === "/s" || path.startsWith("/s/");
    const files = serveStatic({ root: webDir });
    const spaFallback = serveStatic({ root: webDir, path: "index.html" });
    app.use("*", async (c, next) => {
      await next();
      if (isApi(c.req.path)) return;
      // Files under /assets/ have a hash in their name; everything else is index.html.
      // Only a file that was found: the browser must not keep a 404 for a year.
      const immutable = c.req.path.startsWith("/assets/") && c.res.status === 200;
      c.res.headers.set(
        "Cache-Control",
        immutable ? "public, max-age=31536000, immutable" : "no-cache",
      );
      c.res.headers.set("Content-Security-Policy", APP_SHELL_CSP);
      c.res.headers.set("X-Content-Type-Options", "nosniff");
      c.res.headers.set("Referrer-Policy", "same-origin");
      if (isGuestPage(c.req.path)) c.res.headers.set("X-Robots-Tag", "noindex, nofollow");
    });
    app.use("*", (c, next) => (isApi(c.req.path) ? next() : files(c, next)));
    // A missing part of the bundle (old tab after a deploy) is 404, not the app shell: otherwise the browser would get
    // HTML instead of JavaScript.
    app.get("*", (c, next) =>
      isApi(c.req.path) || c.req.path.startsWith("/assets/") ? next() : spaFallback(c, next),
    );
  }

  app.notFound((c) => c.json(errorBody("not_found", "Not found"), 404));
  app.onError((err, c) => {
    if (err instanceof DomainError) {
      // A scope the domain logic found missing (`verdict`, issue #35): the same header as from `requireScope`.
      if (err.reason === "insufficient_scope" && typeof err.details?.scope === "string") {
        c.header(
          "WWW-Authenticate",
          `Bearer realm="kiste", error="insufficient_scope", scope="${err.details.scope}"`,
        );
      }
      return c.json(
        errorBody(err.reason ?? err.code, err.message, err.details),
        DOMAIN_STATUS[err.code],
      );
    }
    if (err instanceof PasswordBusyError) {
      c.header("Retry-After", String(PASSWORD_BUSY_RETRY_SECONDS));
      return c.json(errorBody("busy", err.message), 429);
    }
    if (err instanceof ApiError) {
      if (err.status === 429) c.header("Retry-After", "900");
      return c.json(errorBody(err.code, err.message, err.details), err.status);
    }
    if (err instanceof HTTPException) {
      return c.json(errorBody("http_error", err.message), err.status as ContentfulStatusCode);
    }
    logger.error({ err, reqId: c.get("requestId") }, "unhandled error");
    return c.json(errorBody("internal_error", "Internal error"), 500);
  });

  return app;
}
