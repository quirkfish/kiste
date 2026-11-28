import { serveStatic } from "@hono/node-server/serve-static";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { DomainError, PRODUCT_NAME } from "@kiste/core";
import { configureAuditRetention, type Db } from "@kiste/core/db";
import type { BlobStore } from "@kiste/core/storage";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { type RequestIdVariables, requestId } from "hono/request-id";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Logger } from "pino";
import pkg from "../package.json" with { type: "json" };
import { apiMiddleware, authorize, endpointKey } from "./access.ts";
import { createAccessRecorder, createLockRecorder } from "./audit.ts";
import { auditPruneMiddleware, createAuditPruner } from "./audit-prune.ts";
import { authenticate, createPasswordGuard, type PasswordGuard, SESSION_COOKIE } from "./auth.ts";
import { CLI_BUNDLE_PATH, cliBundleRoute } from "./cli-bundle.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "./config.ts";
import { ApiError, errorBody } from "./errors.ts";
import { MCP_PATH, mcpRoute } from "./mcp.ts";
import { createRouter, JSON_BODY_LIMIT } from "./openapi.ts";
import { createPresigner, presignSecret } from "./presign.ts";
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
      description: "Server läuft",
      content: {
        "application/json": {
          schema: z.object({ status: z.literal("ok"), version: z.string() }).openapi("Health"),
        },
      },
    },
  },
});

/**
 * Sicherheits-Header der App-Shell (`index.html`, `/assets/`, `theme.js`), ADR 0007. Die API und die Dateiantworten
 * (`download.ts`, eigene, strengere CSP) tragen sie nicht.
 */
export const APP_SHELL_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  // Radix-Dialoge (react-style-singleton) hängen beim Öffnen ein <style> mit der gemessenen Scrollbar-Breite an,
  // ohne Nonce und mit wechselndem Inhalt (kein Hash möglich). Nur Elemente, nicht style="…"-Attribute; ADR 0007.
  "style-src-elem 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  // Der Loader von three.js liest `data:`-Buffer und aus Buffer-Views erzeugte `blob:`-Texturen per fetch (ADR 0007).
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
  /** Verzeichnis für unfertige tus-Uploads. */
  uploadDir: string;
  /** SHA-256 des Admin-Tokens (siehe auth.ts). */
  adminTokenHash: Buffer;
  /** KISTE_PUBLIC_URL: erlaubter Origin (CSRF), `Secure`-Cookie bei HTTPS, Basis absoluter Links und URLs. */
  publicUrl: string;
  /** KISTE_MAX_UPLOAD_BYTES: Höchstgröße einer Datei über eine vorsignierte Upload-URL (Standard 4 GiB). */
  maxUploadBytes?: number;
  /** Gebaute Web-App (apps/web/dist); ohne sie liefert der Server nur die API. */
  webDir?: string;
  /** Gebündelte CLI (packages/cli/dist/kiste.mjs) für `GET /cli/kiste.mjs`; fehlt sie, antwortet die Route mit 404. */
  cliBundle?: string;
  /** Sperre gegen Durchprobieren von Passwörtern; ohne Angabe eine neue. Tests reichen eine eigene herein. */
  passwordGuard?: PasswordGuard;
  /**
   * Aufbewahrung im Audit-Log in Tagen, 0 heißt unbegrenzt (`config.auditRetention`). Standard wie die Konfiguration:
   * Ereignisse unbegrenzt, Zugriffe 90 Tage. Eine Prozess-Einstellung im Core, weil `recordAudit` in Domänenfunktionen
   * ohne Zugriff auf die Konfiguration läuft.
   */
  auditRetention?: { eventsDays: number; accessDays: number };
  /** Abgelaufene Zeilen des Audit-Logs nach API-Antworten löschen (Standard `true`; `testApp()` schaltet es ab). */
  auditPrune?: boolean;
  /** KISTE_TRASH_DAYS: Frist im Papierkorb, danach räumt der Lauf von `auditPrune` es weg; 0 heißt nie (Standard 30). */
  trashDays?: number;
};

export function createApp(options: AppOptions) {
  const { logger, db, blobs, uploadDir, adminTokenHash, publicUrl, webDir, cliBundle } = options;
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const api = createRouter();
  configureAuditRetention(options.auditRetention ?? { eventsDays: 0, accessDays: 90 });

  // Zuerst, damit es nach jeder Antwort läuft, auch nach einer abgewiesenen (ADR 0018: nicht in der Transaktion einer
  // Änderung, auch ein nur lesend genutzter Server räumt auf).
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

  // Erst wer (Session, Admin-Token, API-Token), dann was: Scope und Projekt eines Tokens (ADR 0008, `scopes.ts`).
  const isPublic = (c: Context) => PUBLIC_ROUTES.has(endpointKey(c) ?? "");
  api.use("*", apiMiddleware(authenticate({ db, adminTokenHash, publicUrl, isPublic })));
  api.use("*", authorize(db));
  // JSON-Bodies klein halten; Dateien kommen über /blobs, /uploads und vorsignierte URLs mit eigenen Grenzen. Dort ist
  // auch eine JSON-Datei kein JSON-Body (`RAW_BODY_ROUTES`).
  const jsonLimit = bodyLimit({
    maxSize: JSON_BODY_LIMIT,
    onError: (c) =>
      c.json(errorBody("too_large", `JSON-Body größer als ${JSON_BODY_LIMIT / 1024 ** 2} MB`), 413),
  });
  api.use(
    "*",
    apiMiddleware((c, next) =>
      c.req.header("content-type")?.startsWith("application/json") &&
      !RAW_BODY_ROUTES.has(endpointKey(c) ?? "")
        ? jsonLimit(c, next)
        : next(),
    ),
  );

  api.openapi(healthRoute, (c) => c.json({ status: "ok" as const, version: pkg.version }, 200));
  // Ein Guard für alle Routen, die Passwörter prüfen oder neu setzen: Sie teilen Zähler und Sperre.
  const guard = options.passwordGuard ?? createPasswordGuard(db);
  // Der Eintritt einer Sperre kommt als `login.locked` ins Audit-Log (fail-open, ADR 0018).
  guard.onLock(createLockRecorder({ db, logger }));
  // Ein Recorder für alle Routen, die Dateien ausliefern oder Download-URLs ausstellen (fail-open, ADR 0018).
  const access = createAccessRecorder({ db, logger });
  api.route("/", authRoutes(db, publicUrl, guard));
  api.route("/", projectRoutes(db));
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
  // Gast-Routen (ADR 0019): öffentlich, mit eigener Prüfung über die Link-Zeile; nie über `/blobs`.
  api.route("/", sharedRoutes(db, blobs));
  api.route("/", blobRoutes({ db, blobs, uploadDir, logger }));
  api.route(
    "/",
    presignedRoutes({
      db,
      blobs,
      publicUrl,
      maxUploadBytes,
      access,
      presigner: createPresigner(presignSecret(db)),
    }),
  );

  api.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: { title: `${PRODUCT_NAME} API`, version: pkg.version },
    servers: [{ url: "/api/v1" }],
    security: [{ bearerAuth: [] }, { cookieAuth: [] }],
  });
  api.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
  });
  api.openAPIRegistry.registerComponent("securitySchemes", "cookieAuth", {
    type: "apiKey",
    in: "cookie",
    name: SESSION_COOKIE,
  });

  const app = new OpenAPIHono<{ Variables: RequestIdVariables }>();

  app.use(requestId());
  app.use(requestLog(logger));

  app.route("/api/v1", api);

  // Vor dem SPA-Fallback und ohne Anmeldung (ADR 0010). Außerhalb von /api/v1, deshalb nicht in `ROUTE_ACCESS`.
  app.get(CLI_BUNDLE_PATH, cliBundleRoute(cliBundle));
  // MCP (ADR 0001, ADR 0008): ebenfalls vor dem SPA-Fallback (keine CSP der App-Shell, nie HTML) und außerhalb der
  // Scope-Tabelle. Der Endpunkt prüft das Bearer-Token selbst; jedes Werkzeug ruft die API mit diesem Token auf.
  app.all(
    MCP_PATH,
    mcpRoute({
      db,
      adminTokenHash,
      publicUrl,
      version: pkg.version,
      request: (path, init) => app.request(path, init),
    }),
  );
  // `/.well-known/` gehört nicht der Web-App: MCP-Clients wie Claude Code suchen nach einem 401 dort OAuth-Metadaten
  // (`oauth-protected-resource`, `oauth-authorization-server`). Kiste hat keine; die Antwort ist 404 als JSON, nie die
  // App-Shell, die als 200 mit HTML wie kaputte Metadaten aussähe.
  const wellKnownNotFound = (c: Context) => c.json(errorBody("not_found", "Nicht gefunden"), 404);
  app.all("/.well-known", wellKnownNotFound);
  app.all("/.well-known/*", wellKnownNotFound);

  if (webDir) {
    const isApi = (path: string) => path === "/api" || path.startsWith("/api/");
    // Die Gast-Seite (`/s/<token>`, ADR 0019) gehört in keinen Suchindex; sonst ist sie eine Shell-Adresse wie jede.
    const isGuestPage = (path: string) => path === "/s" || path.startsWith("/s/");
    const files = serveStatic({ root: webDir });
    const spaFallback = serveStatic({ root: webDir, path: "index.html" });
    app.use("*", async (c, next) => {
      await next();
      if (isApi(c.req.path)) return;
      // Dateien unter /assets/ tragen einen Hash im Namen; alles andere ist index.html.
      // Nur eine gefundene Datei: Ein 404 darf der Browser nicht ein Jahr lang behalten.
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
    // Ein fehlender Teil des Bundles (alter Tab nach einem Deploy) ist 404, nicht die App-Shell: Sonst bekäme der Browser
    // HTML statt JavaScript.
    app.get("*", (c, next) =>
      isApi(c.req.path) || c.req.path.startsWith("/assets/") ? next() : spaFallback(c, next),
    );
  }

  app.notFound((c) => c.json(errorBody("not_found", "Nicht gefunden"), 404));
  app.onError((err, c) => {
    if (err instanceof DomainError) {
      return c.json(
        errorBody(err.reason ?? err.code, err.message, err.details),
        DOMAIN_STATUS[err.code],
      );
    }
    if (err instanceof ApiError) {
      if (err.status === 429) c.header("Retry-After", "900");
      return c.json(errorBody(err.code, err.message, err.details), err.status);
    }
    if (err instanceof HTTPException) {
      return c.json(errorBody("http_error", err.message), err.status as ContentfulStatusCode);
    }
    logger.error({ err, reqId: c.get("requestId") }, "unbehandelter Fehler");
    return c.json(errorBody("internal_error", "Interner Fehler"), 500);
  });

  return app;
}
