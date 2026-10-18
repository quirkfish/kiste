// Authentifizierung (ADR 0004): Web-UI per Session-Cookie, Skripte und Agenten per Bearer-Token.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  type Db,
  getSession,
  getSetting,
  SESSION_TTL_MS,
  setSetting,
  type User,
  verifyPassword,
} from "@kiste/core/db";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { errorBody } from "./errors.ts";

/** Wer einen Request stellt: das Admin-Token (Skripte, Ersteinrichtung) oder ein angemeldeter Benutzer. */
export type Actor = { kind: "admin"; id: "admin" } | { kind: "user"; id: string; isAdmin: boolean };
export type AuthVariables = { actor: Actor };

export const SESSION_COOKIE = "kiste_session";

const sha256 = (value: string) => createHash("sha256").update(value).digest();

/**
 * Hash des gültigen Admin-Tokens. Ist `configured` (KISTE_ADMIN_TOKEN) leer, wird beim ersten Start
 * ein Token erzeugt und nur sein Hash gespeichert; `generated` enthält es dann dieses eine Mal.
 */
export function adminTokenHash(db: Db, configured?: string): { hash: Buffer; generated?: string } {
  if (configured) return { hash: sha256(configured) };
  const stored = getSetting(db, "admin_token_sha256");
  if (stored) return { hash: Buffer.from(stored, "hex") };
  const token = randomBytes(32).toString("base64url");
  const hash = sha256(token);
  setSetting(db, "admin_token_sha256", hash.toString("hex"));
  return { hash, generated: token };
}

/** Session-Cookie: `HttpOnly`, `SameSite=Lax`, `Secure` bei HTTPS-Adresse. */
export function sessionCookie(publicUrl: string) {
  const secure = publicUrl.startsWith("https:");
  return {
    set: (c: Context, token: string) =>
      setCookie(c, SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: "Lax",
        path: "/",
        secure,
        maxAge: SESSION_TTL_MS / 1000,
      }),
    clear: (c: Context) => deleteCookie(c, SESSION_COOKIE, { path: "/", secure }),
  };
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Setzt `actor` aus `Authorization: Bearer …` (Admin-Token) oder dem Session-Cookie.
 * `publicRoutes` (z. B. `POST /api/v1/auth/login`) gehen auch ohne Anmeldung durch.
 *
 * CSRF (N-4): Ändernde Requests mit Cookie oder `Origin` müssen vom eigenen Origin kommen. Anders als
 * Hono `csrf()` gilt das für jeden Content-Type, also auch JSON und Uploads. Bearer-Requests sind
 * ausgenommen, weil Browser das Token nie von selbst mitschicken.
 */
export function authenticate(options: {
  db: Db;
  adminTokenHash: Buffer;
  publicUrl: string;
  publicRoutes: Set<string>;
}) {
  const { db, adminTokenHash, publicRoutes } = options;
  const origin = new URL(options.publicUrl).origin;
  const cookie = sessionCookie(options.publicUrl);

  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const unauthorized = () => {
      c.header("WWW-Authenticate", 'Bearer realm="kiste"');
      return c.json(errorBody("unauthorized", "Nicht angemeldet oder Token ungültig"), 401);
    };

    const header = c.req.header("authorization");
    if (header !== undefined) {
      const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
      if (!token || !timingSafeEqual(sha256(token), adminTokenHash)) return unauthorized();
      c.set("actor", { kind: "admin", id: "admin" });
      return next();
    }

    const token = getCookie(c, SESSION_COOKIE);
    const requestOrigin = c.req.header("origin");
    if (!SAFE_METHODS.has(c.req.method) && (token || requestOrigin) && requestOrigin !== origin) {
      return c.json(
        errorBody("forbidden", `Origin passt nicht zu KISTE_PUBLIC_URL (${origin})`),
        403,
      );
    }

    const session = token ? getSession(db, token) : undefined;
    if (session && token) {
      if (session.renewed) cookie.set(c, token);
      c.set("actor", { kind: "user", id: session.user.id, isAdmin: session.user.isAdmin });
    } else if (!publicRoutes.has(`${c.req.method} ${c.req.path}`)) {
      return unauthorized();
    }
    await next();
  });
}

const MAX_FAILURES = 10;
const LOCK_MS = 15 * 60 * 1000;

/**
 * Passwortprüfung mit Sperre gegen Durchprobieren: nach 10 Fehlversuchen pro Handle innerhalb von
 * 15 Minuten ist der Handle 15 Minuten gesperrt, auch für das richtige Passwort. Unbekannte Handles
 * zählen genauso, damit die Sperre nicht verrät, welche es gibt.
 */
export function createPasswordGuard(db: Db) {
  // ponytail: im Speicher, also pro Prozess und nach Neustart leer; reicht für einen Server (N-2).
  const failures = new Map<string, { count: number; until: number }>();

  return async (handle: string, password: string): Promise<User | "locked" | undefined> => {
    const now = Date.now();
    const entry = failures.get(handle);
    const active = entry && entry.until > now ? entry : undefined;
    if (active && active.count >= MAX_FAILURES) return "locked";
    // Vorab zählen, damit parallele Versuche die Grenze nicht überholen; Erfolg setzt zurück.
    failures.set(handle, { count: (active?.count ?? 0) + 1, until: now + LOCK_MS });
    if (failures.size > 10_000) {
      for (const [key, value] of failures) if (value.until <= now) failures.delete(key);
    }
    const user = await verifyPassword(db, handle, password);
    if (user) failures.delete(handle);
    return user;
  };
}
