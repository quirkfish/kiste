// Request log (stdout, pino): one line per request; rejected requests with error code and actor (ADR 0018).
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { RequestIdVariables } from "hono/request-id";
import type { Logger } from "pino";
import { type AuthVariables, SESSION_COOKIE } from "./auth.ts";
import type { Env } from "./openapi.ts";

/**
 * Error codes that belong on `warn` even without 401, 403 or 429 (ADR 0018, "failed attempts"): invalid invitation
 * and reset links (404 `link_invalid`), a wrong password at sign-in and when changing the password.
 */
export const SUSPICIOUS_CODES: ReadonlySet<string> = new Set([
  "link_invalid",
  "invalid_credentials",
  "wrong_password",
]);

/**
 * Redaction of paths that carry a secret, applied to `path` before writing (`redactedPath`). Each rule replaces via
 * `String.replace`; a pattern that can match more than once needs the `g` flag. Guest links (ADR 0019): the token is
 * the segment after `/api/v1/shared/` and after `/s/` (guest page of the web app); the rest of the path (file path,
 * kind) stays readable. Case and doubled leading slashes do not matter: the SPA fallback serves `//S/<token>` too.
 */
export const PATH_REDACTIONS: { pattern: RegExp; replacement: string }[] = [
  { pattern: /^(\/+api\/+v1\/+shared\/+)[^/]+/i, replacement: "$1[redacted]" },
  { pattern: /^(\/+s\/+)[^/]+/i, replacement: "$1[redacted]" },
  // tus upload IDs (S-08): whoever knows one could try to resume it; only its creator may, but it stays out of logs.
  { pattern: /^(\/+api\/+v1\/+uploads\/+)[^/]+/i, replacement: "$1[redacted]" },
];

/** The path as it goes into the log: redacted with all rules from `PATH_REDACTIONS`. */
export function redactedPath(path: string) {
  let redacted = path;
  for (const { pattern, replacement } of PATH_REDACTIONS) {
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted;
}

/**
 * Marks the request as suspicious: the log writes it on `warn` with `reason`, even for a response that would not be
 * otherwise (such as an invalid guest link answered with the general `not_found`, ADR 0019).
 */
export function markSuspicious(c: Context<Env>, reason: string) {
  c.set("suspicious", reason);
}

// Healthchecks (Docker every 30 s) only on debug, otherwise they flood the log.
const HEALTH_PATH = "/api/v1/health";
/** Only codes of this form go into the log; anything else is not a Kiste error code. */
const CODE_FORMAT = /^[a-z0-9_]{1,64}$/;

/** `error.code` of a JSON error response, read from a copy; never `message` or `details`. Unreadable: `undefined`. */
async function errorCodeOf(res: Response) {
  if (!res.headers.get("content-type")?.includes("json")) return undefined;
  try {
    const body: unknown = await res.clone().json();
    const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
    return typeof code === "string" && CODE_FORMAT.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

/** Kind, user ID and token ID of the actor where available; never the handle. */
function actorOf(actor: AuthVariables["actor"] | undefined) {
  if (!actor) return undefined;
  return {
    auth: actor.kind,
    ...(actor.user ? { userId: actor.user.id } : {}),
    ...(actor.kind === "token" ? { tokenId: actor.tokenId } : {}),
  };
}

/**
 * Writes `reqId`, `method`, `path` (without query, redacted), `status` and `ms` per request; successes on `info`, the
 * healthcheck on `debug`. For 400 to 499, `code` and, if signed in, `actor` are added. On `warn` are 403, 429, a 401
 * with credentials sent (and rejected), the codes from `SUSPICIOUS_CODES` and requests marked with `markSuspicious`
 * (including `reason`). A 401 without any credentials stays on `info`: the web UI asks `GET /auth/me` on every call
 * for signed-out users.
 */
export function requestLog(logger: Logger) {
  return createMiddleware<{ Variables: RequestIdVariables & Env["Variables"] }>(async (c, next) => {
    const start = performance.now();
    await next();
    const status = c.res.status;
    const line: Record<string, unknown> = {
      reqId: c.get("requestId"),
      method: c.req.method,
      path: redactedPath(c.req.path),
      status,
      ms: Math.round(performance.now() - start),
    };

    const suspicious = c.get("suspicious");
    let level: "debug" | "info" | "warn" = c.req.path === HEALTH_PATH ? "debug" : "info";
    if (status >= 400 && status < 500) {
      const code = await errorCodeOf(c.res);
      if (code) line.code = code;
      // Without sign-in (401, public routes) `actor` is not set, despite the type.
      const actor = actorOf(c.get("actor") as AuthVariables["actor"] | undefined);
      if (actor) line.actor = actor;
      const sentCredentials =
        c.req.header("authorization") !== undefined || getCookie(c, SESSION_COOKIE) !== undefined;
      if (
        status === 403 ||
        status === 429 ||
        (status === 401 && sentCredentials) ||
        (code && SUSPICIOUS_CODES.has(code))
      ) {
        level = "warn";
      }
    }
    if (suspicious !== undefined) {
      line.reason = suspicious;
      level = "warn";
    }
    logger[level](line, "request");
  });
}
