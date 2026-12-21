// API tokens for humans (CLI, MCP) and agents (F-73, F-74, ADR 0008). As with sessions, only the token's SHA-256 is in
// the database (N-4); the token itself exists exactly once, on creation.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, type SQL } from "drizzle-orm";
import {
  AUDIT_TOKEN_PROJECTS_MAX,
  type AuditContext,
  DomainError,
  newId,
  TOKEN_NAME_MAX_LENGTH,
  TOKEN_PREFIX,
  TOKEN_PREFIX_LENGTH,
  TOKEN_SCOPES,
  type TokenScope,
} from "../index.ts";
import { recordAudit } from "./audit.ts";
import { getProject } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { apiTokens, users } from "./schema.ts";
import type { User } from "./users.ts";

/** `last_used_at` is written at most this often (N-2: little write load), like `last_seen_at` for sessions. */
const TOKEN_TOUCH_MS = 60 * 1000;

/** A token without its hash. Empty `projectIds` means: all projects. */
export type ApiToken = Omit<typeof apiTokens.$inferSelect, "tokenSha256">;

const sha256 = (token: string) => createHash("sha256").update(token).digest();

const tokenColumns = {
  id: apiTokens.id,
  userId: apiTokens.userId,
  name: apiTokens.name,
  prefix: apiTokens.prefix,
  scopes: apiTokens.scopes,
  projectIds: apiTokens.projectIds,
  expiresAt: apiTokens.expiresAt,
  revokedAt: apiTokens.revokedAt,
  lastUsedAt: apiTokens.lastUsedAt,
  createdAt: apiTokens.createdAt,
};

export type ApiTokenInput = {
  userId: string;
  name: string;
  /** At least one scope; duplicates count once. */
  scopes: TokenScope[];
  /** IDs or slugs of the allowed projects; empty or omitted: all projects. */
  projects?: string[];
  /**
   * Project IDs `projects` may name (what the issuer reaches); if omitted, any existing one. A project outside counts as
   * unknown, so `POST /tokens` reveals no foreign slugs.
   */
  allowedProjects?: readonly string[];
  /** If omitted, the token does not expire. */
  expiresAt?: Date | null;
};

/**
 * Creates a token and returns it in plain text, the only time. The token is `kiste_` plus 32 random bytes as base64url;
 * its SHA-256 and the first eight characters after `kiste_` as a prefix are stored. Projects must exist and lie in
 * `allowedProjects`; a disabled user gets no token (`conflict`), an agent no `verdict` scope (`invalid`). With context
 * `token.created` (target the token with prefix, never token or hash); the actor can be someone other than the owner.
 */
export function createApiToken(
  db: Conn,
  input: ApiTokenInput,
  now = new Date(),
  audit?: AuditContext,
): { token: string; apiToken: ApiToken } {
  const name = input.name.trim();
  if (name.length === 0 || name.length > TOKEN_NAME_MAX_LENGTH) {
    throw new DomainError("invalid", `The name needs 1 to ${TOKEN_NAME_MAX_LENGTH} characters`);
  }
  const scopes = TOKEN_SCOPES.filter((scope) => input.scopes.includes(scope));
  if (scopes.length === 0 || input.scopes.some((s) => !TOKEN_SCOPES.includes(s))) {
    throw new DomainError("invalid", `Scopes: at least one of ${TOKEN_SCOPES.join(", ")}`);
  }
  if (input.expiresAt && input.expiresAt <= now) {
    throw new DomainError("invalid", "The expiry date must be in the future");
  }
  return db.transaction((tx) => {
    const user = tx
      .select({ handle: users.handle, kind: users.kind, disabledAt: users.disabledAt })
      .from(users)
      .where(eq(users.id, input.userId))
      .get();
    if (!user) throw new DomainError("not_found", "User not found");
    if (user.disabledAt) throw new DomainError("conflict", "The user is disabled");
    // Agents never judge (ADR 0008): a token that could approve or reject would only ever get 403 from the status rule.
    if (user.kind === "agent" && scopes.includes("verdict")) {
      throw new DomainError("invalid", "An agent token cannot have the scope verdict");
    }
    const projectIds = [
      ...new Set((input.projects ?? []).map((p) => resolveProject(tx, p, input.allowedProjects))),
    ];

    const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const apiToken = tx
      .insert(apiTokens)
      .values({
        id: newId(),
        userId: input.userId,
        name,
        tokenSha256: sha256(token).toString("hex"),
        prefix: token.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + TOKEN_PREFIX_LENGTH),
        scopes,
        projectIds,
        expiresAt: input.expiresAt ?? null,
        createdAt: now,
      })
      .returning(tokenColumns)
      .get();
    recordAudit(tx, audit, () => ({
      action: "token.created",
      projectId: null,
      target: { type: "token", id: apiToken.id, ref: apiToken.prefix },
      details: {
        name: apiToken.name,
        scopes: apiToken.scopes,
        projectCount: apiToken.projectIds.length,
        projectIds: apiToken.projectIds.slice(0, AUDIT_TOKEN_PROJECTS_MAX),
        expiresAt: apiToken.expiresAt?.toISOString() ?? null,
        ownerHandle: user.handle,
      },
    }));
    return { token, apiToken };
  });
}

/**
 * Project ID for an ID or slug; an unknown project is invalid input, not a missing object of the route. One outside
 * `allowed` looks just like an unknown one.
 */
function resolveProject(db: Conn, idOrSlug: string, allowed?: readonly string[]): string {
  try {
    return getProject(db, idOrSlug, allowed).id;
  } catch (err) {
    if (err instanceof DomainError && err.code === "not_found") {
      throw new DomainError("invalid", `Unknown project "${idOrSlug}"`);
    }
    throw err;
  }
}

/** All tokens of a user, including revoked and expired ones, newest first. */
export function listApiTokens(db: Conn, userId: string): ApiToken[] {
  return db
    .select(tokenColumns)
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.id))
    .all();
}

export function getApiToken(db: Conn, id: string): ApiToken {
  const token = db.select(tokenColumns).from(apiTokens).where(eq(apiTokens.id, id)).get();
  if (!token) throw new DomainError("not_found", "Token not found");
  return token;
}

/**
 * Revokes a token of user `userId`; another user's token counts as not found. An already revoked one stays unchanged;
 * only an actual revocation writes with context `token.revoked`.
 */
export function revokeApiToken(
  db: Conn,
  userId: string,
  id: string,
  now = new Date(),
  audit?: AuditContext,
): ApiToken {
  return db.transaction((tx) => {
    const row = tx
      .select({ token: tokenColumns, ownerHandle: users.handle })
      .from(apiTokens)
      .innerJoin(users, eq(users.id, apiTokens.userId))
      .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId)))
      .get();
    if (!row) throw new DomainError("not_found", "Token not found");
    const { token, ownerHandle } = row;
    if (token.revokedAt) return token;
    const revoked = tx
      .update(apiTokens)
      .set({ revokedAt: now })
      .where(eq(apiTokens.id, id))
      .returning(tokenColumns)
      .get();
    recordAudit(tx, audit, () => ({
      action: "token.revoked",
      projectId: null,
      target: { type: "token", id: token.id, ref: token.prefix },
      details: { name: token.name, ownerHandle },
    }));
    return revoked;
  });
}

/** Token with its user; `where` selects exactly one row (hash or ID). */
const tokenRow = (db: Conn, where: SQL) =>
  db
    .select({ token: tokenColumns, hash: apiTokens.tokenSha256, user: users })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(where)
    .get();

/** Token and user if the token is valid: not revoked, not expired, the user not disabled. */
function usable(
  row: NonNullable<ReturnType<typeof tokenRow>>,
  now: Date,
): { apiToken: ApiToken; user: User } | undefined {
  const { token: apiToken, user } = row;
  const expired = apiToken.expiresAt !== null && apiToken.expiresAt <= now;
  if (apiToken.revokedAt || expired || user.disabledAt) return undefined;
  return {
    apiToken,
    user: {
      id: user.id,
      handle: user.handle,
      name: user.name,
      kind: user.kind,
      isAdmin: user.isAdmin,
    },
  };
}

/**
 * Token and user for a plain-text token, or `undefined`: unknown, revoked, expired or the user is disabled. All cases
 * look the same to the caller (no oracle). The lookup goes via the SHA-256 (the index reveals at most parts of the hash
 * by timing, not of the token); the hit is compared in constant time as with the admin token. `lastUsedAt` is written at
 * most once per minute.
 */
export function verifyApiToken(
  db: Conn,
  token: string,
  now = new Date(),
): { apiToken: ApiToken; user: User } | undefined {
  const hash = sha256(token);
  const row = tokenRow(db, eq(apiTokens.tokenSha256, hash.toString("hex")));
  if (!row || !timingSafeEqual(Buffer.from(row.hash, "hex"), hash)) return undefined;
  const found = usable(row, now);
  if (!found) return undefined;

  const { apiToken } = found;
  const last = apiToken.lastUsedAt?.getTime();
  if (last === undefined || now.getTime() - last >= TOKEN_TOUCH_MS) {
    db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, apiToken.id)).run();
    apiToken.lastUsedAt = now;
  }
  return found;
}

/**
 * Token by ID with its user if it is valid (the same rules as `verifyApiToken`), otherwise `undefined`. For presigned
 * URLs (ADR 0009), which check their issuer's token again on redemption; `lastUsedAt` stays.
 */
export function getUsableApiToken(
  db: Conn,
  id: string,
  now = new Date(),
): { apiToken: ApiToken; user: User } | undefined {
  const row = tokenRow(db, eq(apiTokens.id, id));
  return row && usable(row, now);
}
