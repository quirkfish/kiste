// Request-Log (stdout, pino): eine Zeile je Request; abgewiesene Anfragen mit Fehlercode und Akteur (ADR 0018).
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { RequestIdVariables } from "hono/request-id";
import type { Logger } from "pino";
import { type AuthVariables, SESSION_COOKIE } from "./auth.ts";
import type { Env } from "./openapi.ts";

/**
 * Fehlercodes, die auch ohne 401, 403 oder 429 auf `warn` gehören (ADR 0018, „Fehlversuche“): ungültige Einladungs-
 * und Reset-Links (404 `link_invalid`), ein falsches Passwort bei der Anmeldung und beim Passwortwechsel.
 */
export const SUSPICIOUS_CODES: ReadonlySet<string> = new Set([
  "link_invalid",
  "invalid_credentials",
  "wrong_password",
]);

/**
 * Schwärzung von Pfaden, die ein Geheimnis tragen, angewandt auf `path` vor dem Schreiben (`redactedPath`). Jede Regel
 * ersetzt per `String.replace`; ein Muster, das mehrfach treffen kann, braucht das Flag `g`. Gast-Links (ADR 0019):
 * Das Token ist das Segment nach `/api/v1/shared/` und nach `/s/` (Gast-Seite der Web-App); der Rest des Pfads
 * (Dateipfad, Art) bleibt lesbar. Groß- und Kleinschreibung und doppelte Schrägstriche am Anfang zählen nicht: Auch
 * `//S/<token>` liefert der SPA-Fallback aus.
 */
export const PATH_REDACTIONS: { pattern: RegExp; replacement: string }[] = [
  { pattern: /^(\/+api\/+v1\/+shared\/+)[^/]+/i, replacement: "$1[redacted]" },
  { pattern: /^(\/+s\/+)[^/]+/i, replacement: "$1[redacted]" },
];

/** Der Pfad, wie er ins Log kommt: mit allen Regeln aus `PATH_REDACTIONS` geschwärzt. */
export function redactedPath(path: string) {
  let redacted = path;
  for (const { pattern, replacement } of PATH_REDACTIONS) {
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted;
}

/**
 * Markiert den Request als verdächtig: Das Log schreibt ihn auf `warn` mit `reason`, auch bei einer Antwort, die das
 * sonst nicht wäre (etwa ein ungültiger Gast-Link, der mit dem allgemeinen `not_found` antwortet, ADR 0019).
 */
export function markSuspicious(c: Context<Env>, reason: string) {
  c.set("suspicious", reason);
}

// Healthchecks (Docker alle 30 s) nur auf debug, sonst fluten sie das Log.
const HEALTH_PATH = "/api/v1/health";
/** Nur Codes dieser Form kommen ins Log; was anders aussieht, ist kein Fehlercode von Kiste. */
const CODE_FORMAT = /^[a-z0-9_]{1,64}$/;

/** `error.code` einer JSON-Fehlerantwort, aus einer Kopie; nie `message` oder `details`. Unlesbar: `undefined`. */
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

/** Art, Benutzer-ID und Token-ID des Akteurs, wo es sie gibt; nie der Handle. */
function actorOf(actor: AuthVariables["actor"] | undefined) {
  if (!actor) return undefined;
  return {
    auth: actor.kind,
    ...(actor.user ? { userId: actor.user.id } : {}),
    ...(actor.kind === "token" ? { tokenId: actor.tokenId } : {}),
  };
}

/**
 * Schreibt je Request `reqId`, `method`, `path` (ohne Query, geschwärzt), `status` und `ms`; Erfolge auf `info`, der
 * Healthcheck auf `debug`. Bei 400 bis 499 kommen `code` und, soweit angemeldet, `actor` dazu. Auf `warn` stehen 403,
 * 429, ein 401 mit mitgeschickten (und abgelehnten) Anmeldedaten, die Codes aus `SUSPICIOUS_CODES` und mit
 * `markSuspicious` markierte Requests (samt `reason`). Ein 401 ganz ohne Anmeldedaten bleibt auf `info`: Die Web-UI
 * fragt für Abgemeldete bei jedem Aufruf `GET /auth/me`.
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
      // Ohne Anmeldung (401, öffentliche Routen) ist `actor` nicht gesetzt, trotz des Typs.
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
