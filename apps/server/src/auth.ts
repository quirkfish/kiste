// Authentifizierung (ADR 0004, ADR 0008): Web-UI per Session-Cookie, Skripte und Agenten per Bearer-Token
// (Admin-Token oder API-Token). Was ein Akteur darf, prüft `access.ts`.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { type ProjectRole, TOKEN_SCOPES, type TokenScope } from "@kiste/core";
import {
  type ApiToken,
  type Db,
  getActiveUser,
  getSession,
  getSetting,
  getUsableApiToken,
  issuerConsistent,
  projectRolesOf,
  SESSION_TTL_MS,
  setSetting,
  type User,
  verifyApiToken,
  verifyPassword,
} from "@kiste/core/db";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { mayModerate } from "./access.ts";
import { errorBody } from "./errors.ts";

/**
 * Wer einen Request stellt (ADR 0008, ADR 0016):
 * - `admin`: das Admin-Token (Skripte, Ersteinrichtung), ohne Benutzer;
 * - `session`: ein in der Web-UI angemeldeter Mensch;
 * - `token`: ein API-Token eines Menschen (CLI, MCP) oder Agenten.
 *
 * `scopes` beschränken nur Tokens; Admin-Token und Session haben alle. `projectIds` ist die Sichtbarkeit: `null` alle
 * Projekte, `[]` keines (nie „leer heißt alle“, das gibt es nur am gespeicherten `api_tokens.project_ids`). Die Rolle
 * in einem sichtbaren Projekt kommt aus `fixedRole` (dieselbe in jedem: Projekt-Admin beim Admin-Token und bei globalen
 * Admins, Bearbeiter bei Agenten) oder aus `roles` (die Mitgliedschaften), höchstens `ceiling` (Bearbeiter bei jedem
 * Token); `roleOf` in `access.ts` rechnet das aus. `isAdmin` sind die Admin-Rechte dieses Requests: Admin-Token oder
 * Admin-Session, nie ein Token, auch nicht das persönliche Token eines Admins. `user.isAdmin` ist dagegen nur das
 * Merkmal des Kontos.
 */
export type Actor = {
  scopes: readonly TokenScope[];
  projectIds: readonly string[] | null;
  roles: ReadonlyMap<string, ProjectRole> | null;
  fixedRole: ProjectRole | null;
  ceiling: ProjectRole | null;
} & (
  | { kind: "admin"; user: null; isAdmin: true }
  | { kind: "session"; user: User; isAdmin: boolean }
  | { kind: "token"; user: User; isAdmin: false; tokenId: string }
);
/** `projectId`: das Projekt des Objekts im Pfad, wo `authorize` es kennt (Regel `path`, beschränkte Akteure). */
export type AuthVariables = { actor: Actor; projectId?: string };

const ADMIN: Actor = {
  kind: "admin",
  user: null,
  isAdmin: true,
  scopes: TOKEN_SCOPES,
  projectIds: null,
  roles: null,
  fixedRole: "project_admin",
  ceiling: null,
};

/** Die Obergrenze jedes API-Tokens (ADR 0016): Verwaltung, Moderation und Verschieben gehen nur per Session. */
const TOKEN_CEILING: ProjectRole = "editor";

/**
 * Der Akteur für die Domänenlogik: der handelnde Benutzer (`null` beim Admin-Token), als `createdBy`, Autor,
 * Markierender oder Akteur eines Statuswechsels, und ob er im Projekt `projectId` fremde Kommentare moderieren darf
 * (`mayModerate` in `access.ts`; die Kommentar-Routen geben das Projekt aus dem Kontext mit).
 */
export const actingUser = (actor: Actor, projectId?: string) => ({
  userId: actor.user?.id ?? null,
  mayModerate: mayModerate(actor, projectId),
});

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
 * Die Sichtbarkeit eines Tokens eines Menschen: erst den gespeicherten Wert übersetzen (leer: die ganze Sichtbarkeit
 * des Menschen; sonst die Token-Projekte), dann mit der Sichtbarkeit des Menschen schneiden (`null`: alle). Ein leeres
 * Ergebnis bleibt `[]` und wird nie zu `null`: Ein Token auf A, dessen Mensch nur noch in B ist, sieht nichts.
 */
export function tokenReach(
  stored: readonly string[],
  visibility: readonly string[] | null,
): string[] | null {
  if (stored.length === 0) return visibility && [...visibility];
  if (visibility === null) return [...stored];
  return stored.filter((id) => visibility.includes(id));
}

/** Mitgliedschaften eines Menschen als Rollen und Sichtbarkeit, mit einer Abfrage je Request (kein Cache). */
function memberships(db: Db, user: User) {
  const roles = projectRolesOf(db, user.id);
  return { roles, visibility: [...roles.keys()] };
}

/**
 * Akteur eines gültigen API-Tokens (ADR 0016), nie Admin, wirksam höchstens Bearbeiter. Ein Agent bleibt token-definiert
 * (gespeichert leer: alle Projekte, auch später angelegte; Bearbeiter in jedem). Ein Mensch wirkt als Schnittmenge aus
 * Token-Projekten und seiner Sichtbarkeit, mit seiner Rolle; ein globaler Admin sieht alle (Projekt-Admin überall).
 */
export function tokenActor(db: Db, { apiToken, user }: { apiToken: ApiToken; user: User }): Actor {
  const base = {
    kind: "token",
    user,
    isAdmin: false,
    tokenId: apiToken.id,
    scopes: apiToken.scopes,
    ceiling: TOKEN_CEILING,
  } as const;
  if (user.kind === "agent") {
    return {
      ...base,
      projectIds: tokenReach(apiToken.projectIds, null),
      roles: null,
      fixedRole: "editor",
    };
  }
  if (user.isAdmin) {
    return {
      ...base,
      projectIds: tokenReach(apiToken.projectIds, null),
      roles: null,
      fixedRole: "project_admin",
    };
  }
  const { roles, visibility } = memberships(db, user);
  return {
    ...base,
    projectIds: tokenReach(apiToken.projectIds, visibility),
    roles,
    fixedRole: null,
  };
}

/**
 * Akteur einer Session (ADR 0016): alle Scopes; ein globaler Admin sieht alle Projekte als Projekt-Admin, jeder andere
 * Mensch nur seine Mitgliedschaften mit deren Rolle (ohne: nichts). Eine Session eines Agenten gibt es nur in Tests
 * (Agenten haben kein Passwort); sie hat keine Reichweite und keine Admin-Rechte (fail closed).
 */
export function sessionActor(db: Db, user: User): Actor {
  const base = { kind: "session", user, scopes: TOKEN_SCOPES, ceiling: null } as const;
  if (user.kind === "agent") {
    return { ...base, isAdmin: false, projectIds: [], roles: new Map(), fixedRole: null };
  }
  if (user.isAdmin) {
    return { ...base, isAdmin: true, projectIds: null, roles: null, fixedRole: "project_admin" };
  }
  const { roles, visibility } = memberships(db, user);
  return { ...base, isAdmin: false, projectIds: visibility, roles, fixedRole: null };
}

/** Das Token aus `Authorization: Bearer …`; leer bei einem anderen Schema. */
export const bearerToken = (header: string) =>
  header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";

/**
 * Akteur zu einem Bearer-Token: zuerst das Admin-Token, in konstanter Zeit verglichen; jedes andere ist ein API-Token
 * (`kiste_…`). Unbekannt, widerrufen, abgelaufen oder Benutzer deaktiviert: `undefined`, alles dieselbe Antwort. Auch
 * für den MCP-Endpunkt (`mcp.ts`), der außerhalb der API liegt.
 */
export function bearerActor(db: Db, adminTokenHash: Buffer, token: string): Actor | undefined {
  if (!token) return undefined;
  if (timingSafeEqual(sha256(token), adminTokenHash)) return ADMIN;
  const found = verifyApiToken(db, token);
  return found && tokenActor(db, found);
}

/**
 * Wer eine vorsignierte URL ausgestellt hat (ADR 0009): womit (`kind`, wie beim Akteur), der Benutzer (`null` beim
 * Admin-Token) und das Token, mit dem er es tat (`null` bei Session und Admin-Token). Gespeichert ist ein `string`;
 * erst `issuerActor` prüft, ob es eine bekannte Art ist und alles dazu passt.
 */
export type Issuer = { kind: string; userId: string | null; tokenId: string | null };

export const issuerOf = (actor: Actor): Issuer & { kind: Actor["kind"] } => ({
  kind: actor.kind,
  userId: actor.user?.id ?? null,
  tokenId: actor.kind === "token" ? actor.tokenId : null,
});

/**
 * Der Aussteller einer vorsignierten URL als Akteur, wie er jetzt dastünde, oder `undefined`, wenn er nicht mehr gilt:
 * ein Token widerrufen oder abgelaufen, der Benutzer deaktiviert (dieselben Regeln wie bei der Anmeldung). Über eine
 * Session ausgestellt zählt nur der Benutzer, nicht die Session; über das Admin-Token ausgestellt gilt bis zum Ablauf.
 * Fail closed: Passen Art, Benutzer und Token nicht zusammen (etwa ein Token-Aussteller ohne Token, weil eine Zeile
 * später geleert wurde, oder ein Token eines anderen Benutzers), gilt er nicht; nie wird daraus das Admin-Token.
 */
export function issuerActor(db: Db, issuer: Issuer, now = new Date()): Actor | undefined {
  if (!issuerConsistent(issuer)) return undefined;
  if (issuer.kind === "admin") return ADMIN;
  if (issuer.kind === "token" && issuer.tokenId) {
    const found = getUsableApiToken(db, issuer.tokenId, now);
    return found?.user.id === issuer.userId ? tokenActor(db, found) : undefined;
  }
  if (issuer.kind === "session" && issuer.userId) {
    const user = getActiveUser(db, issuer.userId);
    return user && sessionActor(db, user);
  }
  return undefined;
}

/**
 * Setzt `actor` aus `Authorization: Bearer …` (Admin-Token oder API-Token) oder dem Session-Cookie.
 * Öffentliche Routen (`isPublic`, z. B. `POST /api/v1/auth/login`) gehen auch ohne Anmeldung durch.
 *
 * CSRF (N-4): Ändernde Requests mit Cookie oder `Origin` müssen vom eigenen Origin kommen. Anders als
 * Hono `csrf()` gilt das für jeden Content-Type, also auch JSON und Uploads. Bearer-Requests sind
 * ausgenommen, weil Browser das Token nie von selbst mitschicken.
 */
export function authenticate(options: {
  db: Db;
  adminTokenHash: Buffer;
  publicUrl: string;
  /** Ob der Request an eine Route ohne Anmeldung geht (siehe `PUBLIC_ROUTES`). */
  isPublic: (c: Context) => boolean;
}) {
  const { db, adminTokenHash, isPublic } = options;
  const origin = new URL(options.publicUrl).origin;
  const cookie = sessionCookie(options.publicUrl);

  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const unauthorized = () => {
      c.header("WWW-Authenticate", 'Bearer realm="kiste"');
      return c.json(errorBody("unauthorized", "Nicht angemeldet oder Token ungültig"), 401);
    };

    const header = c.req.header("authorization");
    if (header !== undefined) {
      const actor = bearerActor(db, adminTokenHash, bearerToken(header));
      if (!actor) return unauthorized();
      c.set("actor", actor);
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
      c.set("actor", sessionActor(db, session.user));
    } else if (!isPublic(c)) {
      return unauthorized();
    }
    await next();
  });
}

const MAX_FAILURES = 10;
const LOCK_MS = 15 * 60 * 1000;

export type PasswordGuard = ReturnType<typeof createPasswordGuard>;

/** Eintritt einer Sperre: Handle (wie eingegeben), Ende der Sperre und die Request-ID des Versuchs, der sie auslöste. */
export type PasswordLock = { handle: string; lockedUntil: Date; requestId: string | null };

/**
 * Passwortprüfung mit Sperre gegen Durchprobieren: nach 10 Fehlversuchen pro Handle innerhalb von
 * 15 Minuten ist der Handle 15 Minuten gesperrt, auch für das richtige Passwort. Unbekannte Handles
 * zählen genauso, damit die Sperre nicht verrät, welche es gibt. Login und Passwortwechsel teilen den Zähler;
 * `reset(handle)` hebt die Sperre eines Handles von außen auf (z. B. nach einem neuen Passwort per Link).
 *
 * `onLock(listener)` meldet den Eintritt einer Sperre: genau den Versuch, der den Zähler auf 10 bringt und scheitert,
 * nicht die danach abgewiesenen (`createApp` schreibt daraus `login.locked`). Der Listener darf nicht werfen.
 */
export function createPasswordGuard(db: Db) {
  // ponytail: im Speicher, also pro Prozess und nach Neustart leer; reicht für einen Server (N-2).
  const failures = new Map<string, { count: number; until: number }>();
  let listener: ((lock: PasswordLock) => void) | undefined;

  const check = async (
    handle: string,
    password: string,
    requestId: string | null = null,
  ): Promise<User | "locked" | undefined> => {
    const now = Date.now();
    const entry = failures.get(handle);
    const active = entry && entry.until > now ? entry : undefined;
    if (active && active.count >= MAX_FAILURES) return "locked";
    // Vorab zählen, damit parallele Versuche die Grenze nicht überholen; Erfolg setzt zurück.
    const counted = { count: (active?.count ?? 0) + 1, until: now + LOCK_MS };
    failures.set(handle, counted);
    if (failures.size > 10_000) {
      for (const [key, value] of failures) if (value.until <= now) failures.delete(key);
    }
    const user = await verifyPassword(db, handle, password);
    if (user) failures.delete(handle);
    else if (counted.count === MAX_FAILURES) {
      listener?.({ handle, lockedUntil: new Date(counted.until), requestId });
    }
    return user;
  };
  const reset = (handle: string) => {
    failures.delete(handle);
  };
  const onLock = (next: (lock: PasswordLock) => void) => {
    listener = next;
  };
  return { check, reset, onLock };
}
