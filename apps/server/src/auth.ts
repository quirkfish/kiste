// Authentication (ADR 0004, ADR 0008): web UI via session cookie, scripts and agents via bearer token
// (admin token or API token). What an actor may do is checked by `access.ts`.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { type ProjectRole, TOKEN_SCOPES, type TokenScope } from "@kiste/core";
import {
  type ApiToken,
  type Db,
  deleteSession,
  deleteSetting,
  getActiveUser,
  getSession,
  getSetting,
  getUsableApiToken,
  isSetupCode,
  issuerConsistent,
  PasswordBusyError,
  passwordWorkAvailable,
  projectRolesOf,
  SESSION_TTL_MS,
  sessionAlive,
  type User,
  verifyApiToken,
  verifyPassword,
} from "@kiste/core/db";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { mayModerate } from "./access.ts";
import { errorBody } from "./errors.ts";
import type { PublicUrl } from "./public-url.ts";

/**
 * Who makes a request (ADR 0008, ADR 0016):
 * - `admin`: the admin token (scripts, initial setup), without a user;
 * - `session`: a human signed in to the web UI;
 * - `token`: an API token of a human (CLI, MCP) or agent.
 *
 * `scopes` only restrict tokens; admin token and session have all. `projectIds` is the visibility: `null` all
 * projects, `[]` none (never "empty means all", that only exists in the stored `api_tokens.project_ids`). The role
 * in a visible project comes from `fixedRole` (the same in each: project admin for the admin token and for global
 * admins, editor for agents) or from `roles` (the memberships), at most `ceiling` (editor for every token); `roleOf`
 * in `access.ts` computes it. `isAdmin` are the admin rights of this request: admin token or admin session, never a
 * token, not even an admin's personal token. `user.isAdmin`, by contrast, is only the account's attribute.
 */
export type Actor = {
  scopes: readonly TokenScope[];
  projectIds: readonly string[] | null;
  roles: ReadonlyMap<string, ProjectRole> | null;
  fixedRole: ProjectRole | null;
  ceiling: ProjectRole | null;
} & (
  | { kind: "admin"; user: null; isAdmin: true }
  | {
      kind: "session";
      user: User;
      isAdmin: boolean;
      /** The session (`getSession(…).ref`) presigned URLs are bound to (ADR 0009); `null` only in tests. */
      sessionRef: string | null;
    }
  | {
      kind: "token";
      user: User;
      isAdmin: false;
      tokenId: string;
      /** Whether the token names projects (stored list not empty); it then reads only its own uploads (`blobReachOf`). */
      projectRestricted: boolean;
    }
);
/** `projectId`: the project of the object in the path, where `authorize` knows it (rule `path`, restricted actors). */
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

/** The ceiling of every API token (ADR 0016): administration, moderation and moving only work via session. */
const TOKEN_CEILING: ProjectRole = "editor";

/**
 * The actor for the domain logic: the acting user (`null` with the admin token), as `createdBy`, author, marker or
 * actor of a status change, and whether they may moderate other people's comments in project `projectId`
 * (`mayModerate` in `access.ts`; the comment routes pass the project from the context). `mayJudge`: whether it may give
 * or undo a human's verdict (issue #35): a session, the admin token or a token with the scope `verdict`; the domain
 * logic refuses agents in any case.
 */
export const actingUser = (actor: Actor, projectId?: string) => ({
  userId: actor.user?.id ?? null,
  mayModerate: mayModerate(actor, projectId),
  mayJudge: actor.kind !== "token" || actor.scopes.includes("verdict"),
});

/** The session cookie over plain http. */
export const SESSION_COOKIE = "kiste_session";
/**
 * The session cookie over https. A name of its own, because one host name can lead to Kiste both ways (`tailscale serve`
 * next to port 3000): browsers neither send a `Secure` cookie over http nor let a plain one replace it, so with one name
 * a sign-in over https would silently break every later one over http.
 */
export const SECURE_SESSION_COOKIE = "__Host-kiste_session";

/** The session token of the request. Over https both cookies can arrive; the one only https can set counts. */
export const sessionToken = (c: Context) =>
  getCookie(c, SECURE_SESSION_COOKIE) ?? getCookie(c, SESSION_COOKIE);

const sha256 = (value: string) => createHash("sha256").update(value).digest();

/**
 * Hash of the valid admin token. Without KISTE_ADMIN_TOKEN (`configured`) there is none, and the hash of random bytes
 * matches nothing: the initial setup has its own code (`setupCode` in core), everything after it an admin account.
 * Kiste up to 0.3 generated a token on first start; that one stays valid until KISTE_ADMIN_TOKEN is set.
 *
 * A configured token deletes the stored hash of a generated one (`dropped`, to be logged): otherwise, once the variable
 * is removed again, the old generated token, printed once in the container log, would be valid again without notice.
 */
export function adminTokenHash(db: Db, configured?: string): { hash: Buffer; dropped?: true } {
  if (configured) {
    return deleteSetting(db, "admin_token_sha256")
      ? { hash: sha256(configured), dropped: true }
      : { hash: sha256(configured) };
  }
  const stored = getSetting(db, "admin_token_sha256");
  return { hash: stored ? Buffer.from(stored, "hex") : randomBytes(32) };
}

/** Session cookie: `HttpOnly`, `SameSite=Lax`, `Secure` with an HTTPS address (any spelling of the scheme). */
export function sessionCookie(publicUrl: PublicUrl) {
  // A browser that sends the https cookie is on https, also when a proxy does not say so (no `X-Forwarded-Proto`).
  const secure = (c: Context) =>
    new URL(publicUrl(c)).protocol === "https:" ||
    getCookie(c, SECURE_SESSION_COOKIE) !== undefined;
  return {
    set: (c: Context, token: string) => {
      const https = secure(c);
      // The https cookie takes the place of a plain one. Kiste up to 0.3 used the plain name over https too, and such a
      // `Secure` cookie left behind would keep blocking every sign-in over http.
      if (https && !getCookie(c, SECURE_SESSION_COOKIE) && getCookie(c, SESSION_COOKIE)) {
        deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
      }
      setCookie(c, https ? SECURE_SESSION_COOKIE : SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: "Lax",
        path: "/",
        secure: https,
        maxAge: SESSION_TTL_MS / 1000,
      });
    },
    /** Ends every session this browser sent along and deletes the cookies it lets go of. */
    end: (c: Context, db: Db) => {
      for (const name of [SECURE_SESSION_COOKIE, SESSION_COOKIE]) {
        const token = getCookie(c, name);
        if (token) deleteSession(db, token);
      }
      if (secure(c)) deleteCookie(c, SECURE_SESSION_COOKIE, { path: "/", secure: true });
      deleteCookie(c, SESSION_COOKIE, { path: "/", secure: secure(c) });
    },
  };
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The visibility of a human's token: first translate the stored value (empty: the human's whole visibility;
 * otherwise the token projects), then intersect with the human's visibility (`null`: all). An empty result stays
 * `[]` and never becomes `null`: a token on A whose human is now only in B sees nothing.
 */
export function tokenReach(
  stored: readonly string[],
  visibility: readonly string[] | null,
): string[] | null {
  if (stored.length === 0) return visibility && [...visibility];
  if (visibility === null) return [...stored];
  return stored.filter((id) => visibility.includes(id));
}

/** A human's memberships as roles and visibility, with one query per request (no cache). */
function memberships(db: Db, user: User) {
  const roles = projectRolesOf(db, user.id);
  return { roles, visibility: [...roles.keys()] };
}

/**
 * Actor of a valid API token (ADR 0016), never admin, effectively at most editor. An agent stays token-defined
 * (stored empty: all projects, including ones created later; editor in each). A human acts as the intersection of
 * token projects and their visibility, with their role; a global admin sees all (project admin everywhere).
 */
export function tokenActor(db: Db, { apiToken, user }: { apiToken: ApiToken; user: User }): Actor {
  const base = {
    kind: "token",
    user,
    isAdmin: false,
    tokenId: apiToken.id,
    projectRestricted: apiToken.projectIds.length > 0,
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
 * Actor of a session (ADR 0016): all scopes; a global admin sees all projects as project admin, any other human only
 * their memberships with their role (without: nothing). A session of an agent exists only in tests (agents have no
 * password); it has no reach and no admin rights (fail closed).
 */
export function sessionActor(db: Db, user: User, sessionRef: string | null = null): Actor {
  const base = { kind: "session", user, sessionRef, scopes: TOKEN_SCOPES, ceiling: null } as const;
  if (user.kind === "agent") {
    return { ...base, isAdmin: false, projectIds: [], roles: new Map(), fixedRole: null };
  }
  if (user.isAdmin) {
    return { ...base, isAdmin: true, projectIds: null, roles: null, fixedRole: "project_admin" };
  }
  const { roles, visibility } = memberships(db, user);
  return { ...base, isAdmin: false, projectIds: visibility, roles, fixedRole: null };
}

/** The token from `Authorization: Bearer …`; empty with another scheme. */
export const bearerToken = (header: string) =>
  header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";

/**
 * Actor for a bearer token: first the admin token, compared in constant time; any other is an API token
 * (`kiste_…`). Unknown, revoked, expired or user disabled: `undefined`, all the same response. Also used by the
 * MCP endpoint (`mcp.ts`), which lies outside the API.
 */
export function bearerActor(db: Db, adminTokenHash: Buffer, token: string): Actor | undefined {
  if (!token) return undefined;
  if (timingSafeEqual(sha256(token), adminTokenHash)) return ADMIN;
  const found = verifyApiToken(db, token);
  return found && tokenActor(db, found);
}

/** Whether the request is `POST /setup`, the only one the setup code signs in to. */
type IsSetup = (c: Context) => boolean;

/** The setup code stands in for the admin token at the initial setup, and nowhere else (ADR 0038). */
const setupActor = (db: Db, isSetup: boolean, token: string): Actor | undefined =>
  isSetup && isSetupCode(db, token) ? ADMIN : undefined;

/**
 * Who issued a presigned URL (ADR 0009): by what means (`kind`, as for the actor), the user (`null` with the admin
 * token), the token they used (`null` with session and admin token) and the session (`null` with token and admin
 * token). Stored as a `string`; only `issuerActor` checks whether it is a known kind and everything fits together.
 */
export type Issuer = {
  kind: string;
  userId: string | null;
  tokenId: string | null;
  sessionRef: string | null;
};

export const issuerOf = (actor: Actor): Issuer & { kind: Actor["kind"] } => ({
  kind: actor.kind,
  userId: actor.user?.id ?? null,
  tokenId: actor.kind === "token" ? actor.tokenId : null,
  sessionRef: actor.kind === "session" ? actor.sessionRef : null,
});

/**
 * The issuer of a presigned URL as an actor, as they would stand now, or `undefined` if they no longer apply: a
 * token revoked or expired, the user disabled (the same rules as at sign-in). Issued via a session, that session must
 * still exist (signing out ends it, issue #38); issued via the admin token, it applies until expiry (the signature
 * binds it to the admin token, `presign.ts`). Fail closed: if kind, user and token
 * do not fit together (e.g. a token issuer without a token because a row was cleared later, or a token of another
 * user), it does not apply; it never turns into the admin token.
 */
export function issuerActor(db: Db, issuer: Issuer, now = new Date()): Actor | undefined {
  if (!issuerConsistent(issuer)) return undefined;
  if (issuer.kind === "admin") return ADMIN;
  if (issuer.kind === "token" && issuer.tokenId) {
    const found = getUsableApiToken(db, issuer.tokenId, now);
    return found?.user.id === issuer.userId ? tokenActor(db, found) : undefined;
  }
  if (issuer.kind === "session" && issuer.userId && issuer.sessionRef) {
    if (!sessionAlive(db, issuer.userId, issuer.sessionRef, now)) return undefined;
    const user = getActiveUser(db, issuer.userId);
    return user && sessionActor(db, user, issuer.sessionRef);
  }
  return undefined;
}

/**
 * Sets `actor` from `Authorization: Bearer …` (admin token or API token) or the session cookie.
 * Public routes (`isPublic`, e.g. `POST /api/v1/auth/login`) also pass without sign-in.
 *
 * CSRF (N-4): mutating requests with a cookie or `Origin` must come from the own origin. Unlike Hono `csrf()`,
 * this applies to every content type, including JSON and uploads. Bearer requests are exempt because browsers never
 * send the token on their own.
 */
export function authenticate(options: {
  db: Db;
  adminTokenHash: Buffer;
  publicUrl: PublicUrl;
  /** Whether the request goes to a route without sign-in (see `PUBLIC_ROUTES`). */
  isPublic: (c: Context) => boolean;
  isSetup: IsSetup;
}) {
  const { db, adminTokenHash, publicUrl, isPublic, isSetup } = options;
  const cookie = sessionCookie(publicUrl);

  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const unauthorized = () => {
      c.header("WWW-Authenticate", 'Bearer realm="kiste"');
      return c.json(errorBody("unauthorized", "Not signed in or token invalid"), 401);
    };

    const header = c.req.header("authorization");
    if (header !== undefined) {
      const token = bearerToken(header);
      const actor = bearerActor(db, adminTokenHash, token) ?? setupActor(db, isSetup(c), token);
      if (!actor) return unauthorized();
      c.set("actor", actor);
      return next();
    }

    const token = sessionToken(c);
    if (
      !SAFE_METHODS.has(c.req.method) &&
      (token || c.req.header("origin")) &&
      !publicUrl.isOwnOrigin(c)
    ) {
      return c.json(errorBody("forbidden", publicUrl.refusal), 403);
    }

    const session = token ? getSession(db, token) : undefined;
    if (session && token) {
      if (session.renewed) cookie.set(c, token);
      c.set("actor", sessionActor(db, session.user, session.ref));
    } else if (!isPublic(c)) {
      return unauthorized();
    }
    await next();
  });
}

/**
 * Builds the actor again from the same credentials, after the body has arrived (`app.ts` then runs `authorize` again).
 * `authenticate` runs when the headers arrive; a client that stalls its body could otherwise land a write after its
 * token was revoked, its session ended or its account disabled. A request without an actor (public route, not signed
 * in) stays as it is; one whose credentials no longer hold gets 401, as a fresh request would. Role and membership
 * changes are picked up because the actor is rebuilt from the database.
 */
export function reauthenticate(options: { db: Db; adminTokenHash: Buffer; isSetup: IsSetup }) {
  const { db, adminTokenHash, isSetup } = options;
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    if (!c.get("actor")) return next();
    const header = c.req.header("authorization");
    let actor: Actor | undefined;
    if (header !== undefined) {
      const token = bearerToken(header);
      actor = bearerActor(db, adminTokenHash, token) ?? setupActor(db, isSetup(c), token);
    } else {
      const token = sessionToken(c);
      const session = token ? getSession(db, token) : undefined;
      actor = session && sessionActor(db, session.user, session.ref);
    }
    if (!actor) {
      c.header("WWW-Authenticate", 'Bearer realm="kiste"');
      return c.json(errorBody("unauthorized", "Not signed in or token invalid"), 401);
    }
    c.set("actor", actor);
    await next();
  });
}

const MAX_FAILURES = 10;
const LOCK_MS = 15 * 60 * 1000;
/**
 * Handles the lock remembers at most. A flood with a new handle per request would otherwise grow the map without
 * bound; beyond this the oldest entry goes, without scanning the map per attempt (issue #13).
 */
export const MAX_LOCK_ENTRIES = 10_000;

export type PasswordGuard = ReturnType<typeof createPasswordGuard>;

/** A lock kicking in: handle (as entered), end of the lock and the request ID of the attempt that triggered it. */
export type PasswordLock = { handle: string; lockedUntil: Date; requestId: string | null };

/**
 * Password check with a lock against guessing: after 10 failed attempts per handle within 15 minutes, the handle is
 * locked for 15 minutes, even for the right password. Unknown handles count the same, so the lock does not reveal
 * which ones exist. Sign-in and password change share the counter; `reset(handle)` lifts the lock of a handle from
 * outside (e.g. after a new password via link).
 *
 * `onLock(listener)` reports a lock kicking in: exactly the attempt that brings the counter to 10 and fails, not the
 * ones rejected after it (`createApp` writes `login.locked` from it). The listener must not throw.
 */
export function createPasswordGuard(db: Db, maxEntries = MAX_LOCK_ENTRIES) {
  // ponytail: in memory, so per process and empty after a restart; enough for one server (N-2).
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
    // Refused before it counts and before any Argon2 work: a flood must not lock out the handles it names either.
    if (!passwordWorkAvailable()) throw new PasswordBusyError();
    // Count in advance so parallel attempts do not overtake the limit; success resets.
    const counted = { count: (active?.count ?? 0) + 1, until: now + LOCK_MS };
    // Delete first so the map's insertion order is the order of the last attempt: the first key is the oldest.
    failures.delete(handle);
    failures.set(handle, counted);
    if (failures.size > maxEntries) {
      const oldest = failures.keys().next().value;
      if (oldest !== undefined) failures.delete(oldest);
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
  /** Number of remembered handles (tests). */
  const size = () => failures.size;
  const onLock = (next: (lock: PasswordLock) => void) => {
    listener = next;
  };
  return { check, reset, onLock, size };
}
