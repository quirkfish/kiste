// Local user accounts, agents and web sessions (F-70, F-73, N-4, ADR 0004, ADR 0008).
import { createHash, randomBytes } from "node:crypto";
// Argon2id with the defaults of @node-rs/argon2 (19 MiB, 2 iterations; OWASP recommendation).
import { hash } from "@node-rs/argon2";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  type AuditContext,
  DomainError,
  HANDLE_MAX_LENGTH,
  HANDLE_PATTERN,
  newId,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  RESERVED_HANDLES,
  type UserKind,
} from "../index.ts";
import { recordAudit, userTarget } from "./audit.ts";
import type { Conn } from "./index.ts";
import { hashPassword, verifyPasswordHash } from "./password-hash.ts";
import { accountLinks, apiTokens, sessions, users } from "./schema.ts";
import { revokeShareLinksOf } from "./share-links.ts";

export type User = { id: string; handle: string; name: string; kind: UserKind; isAdmin: boolean };

/** Short form of a user, e.g. creator of a version or author of a comment; `kind` separates humans from agents. */
export type UserRef = Pick<User, "id" | "handle" | "name" | "kind">;

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** The sliding extension writes at most this often (N-2: little write load). */
const SESSION_TOUCH_MS = 60 * 60 * 1000;

const sha256 = (token: string) => createHash("sha256").update(token).digest("hex");
const toUser = (u: typeof users.$inferSelect): User => ({
  id: u.id,
  handle: u.handle,
  name: u.name,
  kind: u.kind,
  isAdmin: u.isAdmin,
});

const userRefColumns = { id: users.id, handle: users.handle, name: users.name, kind: users.kind };

/** Looks up users by ID; empty IDs (admin token, without a user) and unknown ones give `null`. */
export function userRefLookup(db: Conn, ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((id) => id !== null))];
  const rows =
    unique.length === 0
      ? []
      : db.select(userRefColumns).from(users).where(inArray(users.id, unique)).all();
  const byId = new Map<string, UserRef>(rows.map((u) => [u.id, u]));
  return (id: string | null) => (id ? byId.get(id) : undefined) ?? null;
}

/**
 * A user in `listUsers`. `lastActiveAt` exists only for agents and only for global admins (`UserView` `all`): the latest
 * use of one of their tokens (F-73), `null` without use; otherwise the field is missing (it is not `null`).
 */
export type ListedUser = UserRef & { lastActiveAt?: Date | null };

/**
 * Whom an actor sees among the users (ADR 0016). Everyone sees agents (handle and name). `all`: global admins (admin
 * token, admin session) see all active humans and `lastActiveAt` for agents. `members`: everyone else sees humans only
 * as members of the projects `projectIds` (the actor's reach; `null`: any project, `[]`: none) plus themselves
 * (`selfId`), without `lastActiveAt`. Nobody sees disabled users.
 */
export type UserView =
  | { kind: "all" }
  | { kind: "members"; projectIds: readonly string[] | null; selfId: string | null };

export type UserListFilter = {
  view: UserView;
  /**
   * Only humans who are members of this project (ID), plus all agents; the actor too only as a member. The caller checks
   * whether the actor may see the project.
   */
  projectId?: string;
  /** Handle or name starts with it, case-insensitive, also beyond ASCII; a leading `@` does not count. */
  prefix?: string;
  /** Default 20. */
  limit?: number;
};

/**
 * Humans who are members of one of the projects (`null`: any). With a list via the primary key `(project_id, user_id)`
 * of `project_members`, without a list via `project_members_user`; never a scan of the table.
 */
function memberOf(projectIds: readonly string[] | null): SQL {
  if (projectIds === null) {
    return sql`EXISTS (SELECT 1 FROM project_members m WHERE m.user_id = ${users.id})`;
  }
  if (projectIds.length === 0) return sql`0`;
  return sql`${users.id} IN (SELECT m.user_id FROM project_members m WHERE m.project_id IN (${sql.join(
    projectIds.map((id) => sql`${id}`),
    sql`, `,
  )}))`;
}

/** The condition for visible users: active, and an agent or a human the view shows. */
function visibleUsers(view: UserView, projectId?: string): SQL | undefined {
  const humans =
    projectId !== undefined
      ? memberOf([projectId])
      : view.kind === "all"
        ? undefined
        : or(
            memberOf(view.projectIds),
            view.selfId === null ? undefined : eq(users.id, view.selfId),
          );
  return and(isNull(users.disabledAt), humans && or(eq(users.kind, "agent"), humans));
}

/**
 * Whether the user can appear in `listUsers` with this view (without prefix and limit): active, and an agent or a human
 * the view shows. The same rule for the members API: whom a project admin does not see, they cannot add.
 */
export function isUserVisible(db: Conn, view: UserView, userId: string): boolean {
  return !!db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), visibleUsers(view)))
    .get();
}

/** For the prefix: Unicode compatibility form, lowercased (like `suggestTags`). */
const fold = (text: string) => text.normalize("NFKC").toLowerCase();

/**
 * Visible active users (`UserView`) for @ completion: handle or name starts with `prefix` (case-insensitive), by
 * handle. Disabled users are missing.
 */
export function listUsers(db: Conn, filter: UserListFilter): ListedUser[] {
  const prefix = fold(filter.prefix?.trim().replace(/^@/, "") ?? "");
  const limit = filter.limit ?? 20;
  // ponytail: with a prefix JS filters, because SQLite folds case only for ASCII ("ömer" would not find "Ömer"). All
  // visible active users are loaded for it, a few hundred rows for an instance for one team; from many thousands on,
  // create a folded column with an index.
  const query = db
    .select(userRefColumns)
    .from(users)
    .where(visibleUsers(filter.view, filter.projectId))
    .orderBy(asc(users.handle));
  const page = prefix
    ? query
        .all()
        .filter((u) => fold(u.handle).startsWith(prefix) || fold(u.name).startsWith(prefix))
        .slice(0, limit)
    : query.limit(limit).all();
  if (filter.view.kind !== "all") return page;
  const agentIds = page.filter((u) => u.kind === "agent").map((u) => u.id);
  // Revoked and expired tokens too: when the agent last did something stays true.
  const lastUsed = new Map(
    agentIds.length === 0
      ? []
      : db
          .select({ userId: apiTokens.userId, at: max(apiTokens.lastUsedAt) })
          .from(apiTokens)
          .where(inArray(apiTokens.userId, agentIds))
          .groupBy(apiTokens.userId)
          .all()
          .map((r) => [r.userId, r.at]),
  );
  return page.map((user) =>
    user.kind === "agent" ? { ...user, lastActiveAt: lastUsed.get(user.id) ?? null } : user,
  );
}

let dummyHash: Promise<string> | undefined;

export function getUser(db: Conn, id: string): User {
  const user = db.select().from(users).where(eq(users.id, id)).get();
  if (!user) throw new DomainError("not_found", "User not found");
  return toUser(user);
}

/** User by ID if it exists and is not disabled; otherwise `undefined`. */
export function getActiveUser(db: Conn, id: string): User | undefined {
  const user = db
    .select()
    .from(users)
    .where(and(eq(users.id, id), isNull(users.disabledAt)))
    .get();
  return user && toUser(user);
}

/**
 * ID of the user with exactly this handle, also disabled or an agent; otherwise `undefined`. For `login.locked`: only
 * the lockout of an existing handle goes into the audit log.
 */
export function userIdByHandle(db: Conn, handle: string): string | undefined {
  return db.select({ id: users.id }).from(users).where(eq(users.handle, handle)).get()?.id;
}

/** true as long as there is no human, i.e. the initial setup is still pending. */
export function setupRequired(db: Conn): boolean {
  return !db.select({ id: users.id }).from(users).where(eq(users.kind, "human")).limit(1).get();
}

/**
 * Handle of a new account (ADR 0017): pattern, length and block list (`handle_reserved`). Nobody re-checks existing
 * accounts.
 */
export function checkHandle(handle: string) {
  if (!HANDLE_PATTERN.test(handle) || handle.length > HANDLE_MAX_LENGTH) {
    throw new DomainError("invalid", `Invalid handle "${handle}"`);
  }
  if (RESERVED_HANDLES.includes(handle)) {
    throw new DomainError("invalid", `The handle "${handle}" is reserved`, "handle_reserved");
  }
}

/** `conflict` with `handle_taken` if a human or agent already has the handle. */
export function assertHandleFree(db: Conn, handle: string) {
  if (db.select({ id: users.id }).from(users).where(eq(users.handle, handle)).get()) {
    throw new DomainError("conflict", `The handle "${handle}" is already taken`, "handle_taken");
  }
}

/** Length of a new password (ADR 0017); login does not check it, older shorter passwords stay valid. */
export function checkNewPassword(password: string) {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new DomainError(
      "invalid",
      `The password needs at least ${PASSWORD_MIN_LENGTH} characters`,
      "password_too_short",
    );
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new DomainError(
      "invalid",
      `The password may have at most ${PASSWORD_MAX_LENGTH} characters`,
      "password_too_long",
    );
  }
}

/** Initial setup: creates the first human as admin; afterwards `conflict`. With context `setup.completed`. */
export async function createFirstAdmin(
  db: Conn,
  input: { handle: string; name: string; password: string },
  audit?: AuditContext,
): Promise<User> {
  checkHandle(input.handle);
  checkNewPassword(input.password);
  const passwordHash = await hashPassword(input.password);
  return db.transaction((tx) => {
    // "Already set up" first, then the handle: after the setup nobody should learn which handles exist.
    if (!setupRequired(tx)) throw new DomainError("conflict", "Kiste is already set up");
    assertHandleFree(tx, input.handle);
    const user = tx
      .insert(users)
      .values({ id: newId(), ...input, kind: "human", passwordHash, isAdmin: true })
      .returning()
      .get();
    recordAudit(tx, audit, () => ({
      action: "setup.completed",
      projectId: null,
      target: userTarget(tx, user.id),
      details: {},
    }));
    return toUser(user);
  });
}

/**
 * User for handle and password, or `undefined`. Unknown handles are checked against a dummy hash so the run time does
 * not reveal whether the handle exists. Disabled users get the same answer as for a wrong password.
 *
 * Argon2 takes a while, and meanwhile the password may change (`setPassword`, a redeemed reset link) or the account
 * may be disabled. So after the check the row is read again, and only if it still holds the hash that was checked and
 * is active does the password count; otherwise the answer is the same as for a wrong password. The caller creates the
 * session right after, without awaiting anything in between, so no change can slip in (issue #19).
 */
export async function verifyPassword(
  db: Conn,
  handle: string,
  password: string,
): Promise<User | undefined> {
  const before = db.select().from(users).where(eq(users.handle, handle)).get();
  dummyHash ??= hash(randomBytes(16).toString("hex"));
  const checked = before?.passwordHash;
  const ok = await verifyPasswordHash(checked ?? dummyHash, password);
  if (!ok || !before || !checked) return undefined;
  const now = db.select().from(users).where(eq(users.id, before.id)).get();
  return now && now.passwordHash === checked && !now.disabledAt ? toUser(now) : undefined;
}

/**
 * Sets a new password, ends all of the user's sessions except `keepSessionToken` and revokes their open reset links. With context `password.changed`
 * (only `POST /auth/password`; accepting a reset writes `reset.redeemed`, ADR 0018).
 */
export async function setPassword(
  db: Conn,
  userId: string,
  password: string,
  keepSessionToken?: string,
  audit?: AuditContext,
) {
  checkNewPassword(password);
  const passwordHash = await hashPassword(password);
  db.transaction((tx) => {
    tx.update(users).set({ passwordHash }).where(eq(users.id, userId)).run();
    const keep = keepSessionToken ? ne(sessions.tokenSha256, sha256(keepSessionToken)) : undefined;
    const endedSessions = tx
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), keep))
      .run().changes;
    // A reset link issued before would otherwise still replace the password just chosen (issue #42).
    const revokedLinks = revokeResetLinks(tx, userId);
    recordAudit(tx, audit, () => ({
      action: "password.changed",
      projectId: null,
      target: userTarget(tx, userId),
      details: { endedSessions, revokedLinks },
    }));
  });
}

/** New session; returns the token for the cookie. Only its SHA-256 is in the database. */
export function createSession(db: Conn, userId: string, now = new Date()): string {
  const token = randomBytes(32).toString("base64url");
  // ponytail: every login clears expired sessions; a job is only worth it with many users.
  db.delete(sessions).where(lt(sessions.expiresAt, now)).run();
  db.insert(sessions)
    .values({
      tokenSha256: sha256(token),
      userId,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      lastSeenAt: now,
      createdAt: now,
    })
    .run();
  return token;
}

/**
 * User for the session or `undefined`, also if disabled. The lifetime extends sliding to 30 days from now, but is
 * written at most once per hour; then `renewed` is true (set the cookie again).
 */
export function getSession(
  db: Conn,
  token: string,
  now = new Date(),
): { user: User; renewed: boolean; ref: string } | undefined {
  const row = db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenSha256, sha256(token)))
    .get();
  if (!row || row.session.expiresAt <= now || row.user.disabledAt) return undefined;
  const renewed = now.getTime() - row.session.lastSeenAt.getTime() >= SESSION_TOUCH_MS;
  if (renewed) {
    db.update(sessions)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) })
      .where(eq(sessions.tokenSha256, row.session.tokenSha256))
      .run();
  }
  return { user: toUser(row.user), renewed, ref: sessionRef(row.session.tokenSha256) };
}

/**
 * What a presigned URL issued with a session records of it (ADR 0009): derived from the stored hash, so neither the
 * URL nor `upload_intents` carry the key of the `sessions` table.
 */
const sessionRef = (tokenSha256: string) => sha256(`presign\n${tokenSha256}`);

/**
 * Whether the session behind `ref` (`getSession(…).ref`) of this user still exists and has not expired: signing out,
 * a password change or disabling ends it, and with it the presigned URLs issued with it (ADR 0009). One query over
 * the user's sessions (few, index `sessions_user`).
 */
export function sessionAlive(db: Conn, userId: string, ref: string, now = new Date()): boolean {
  return db
    .select({ tokenSha256: sessions.tokenSha256 })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, now)))
    .all()
    .some((row) => sessionRef(row.tokenSha256) === ref);
}

export function deleteSession(db: Conn, token: string) {
  db.delete(sessions)
    .where(eq(sessions.tokenSha256, sha256(token)))
    .run();
}

// ---------------------------------------------------------------- Agents

/** Agent (service account, F-73) for administration; `disabledAt` is set while it is disabled. */
export type Agent = Pick<User, "id" | "handle" | "name"> & {
  disabledAt: Date | null;
  createdAt: Date;
  /** Latest use of one of its tokens, also revoked or expired ones; `null` as long as none was used. */
  lastActiveAt: Date | null;
};

const agentColumns = {
  id: users.id,
  handle: users.handle,
  name: users.name,
  disabledAt: users.disabledAt,
  createdAt: users.createdAt,
  // `users.id` written out as in `selectAccounts`; `max` skips NULL (unused tokens), `mapWith` turns it into a date.
  lastActiveAt:
    sql<Date | null>`(SELECT max(t.last_used_at) FROM api_tokens t WHERE t.user_id = users.id)`.mapWith(
      apiTokens.lastUsedAt,
    ),
};

function checkName(name: string) {
  if (name.trim().length === 0) throw new DomainError("invalid", "The name must not be empty");
}

/** Agent by ID; humans count as not found. */
export function getAgent(db: Conn, id: string): Agent {
  const agent = db
    .select(agentColumns)
    .from(users)
    .where(and(eq(users.id, id), eq(users.kind, "agent")))
    .get();
  if (!agent) throw new DomainError("not_found", "Agent not found");
  return agent;
}

/** All agents, disabled ones too, by handle. */
export function listAgents(db: Conn): Agent[] {
  return db
    .select(agentColumns)
    .from(users)
    .where(eq(users.kind, "agent"))
    .orderBy(asc(users.handle))
    .all();
}

/**
 * New agent without a password and never admin; it works only with tokens. A taken handle gives `conflict` with
 * `handle_taken`, a reserved one `invalid` with `handle_reserved`.
 */
export function createAgent(
  db: Conn,
  input: { handle: string; name: string },
  audit?: AuditContext,
): Agent {
  checkHandle(input.handle);
  checkName(input.name);
  return db.transaction((tx) => {
    assertHandleFree(tx, input.handle);
    const id = newId();
    tx.insert(users)
      .values({ id, handle: input.handle, name: input.name, kind: "agent", isAdmin: false })
      .run();
    recordAudit(tx, audit, () => ({
      action: "agent.created",
      projectId: null,
      target: userTarget(tx, id),
      details: { name: input.name },
    }));
    return getAgent(tx, id);
  });
}

/**
 * Only the name can be changed. The handle stays, because @mentions in comments and the creator search use it. The same
 * name changes nothing and writes no `agent.renamed`.
 */
export function renameAgent(db: Conn, id: string, name: string, audit?: AuditContext): Agent {
  checkName(name);
  return db.transaction((tx) => {
    const agent = getAgent(tx, id);
    if (agent.name === name) return agent;
    tx.update(users).set({ name }).where(eq(users.id, id)).run();
    recordAudit(tx, audit, () => ({
      action: "agent.renamed",
      projectId: null,
      target: userTarget(tx, id),
      details: { from: agent.name, to: name },
    }));
    return getAgent(tx, id);
  });
}

// ---------------------------------------------------------------- Accounts (humans, ADR 0017)

/** A human in account management; `disabledAt` is set while they are disabled. */
export type Account = Pick<User, "id" | "handle" | "name" | "isAdmin"> & {
  disabledAt: Date | null;
  createdAt: Date;
  /** Latest use of a session (`last_seen_at`) or a token (`last_used_at`); `null` without either. */
  lastActiveAt: Date | null;
  /** The open reset link (at most one), never its token; `null` without. */
  resetLink: { expiresAt: Date } | null;
};

function selectAccounts(db: Conn, now: Date) {
  return db
    .select({
      id: users.id,
      handle: users.handle,
      name: users.name,
      isAdmin: users.isAdmin,
      disabledAt: users.disabledAt,
      createdAt: users.createdAt,
      // `users.id` written out as in `listUsers`; `max` as an aggregate skips NULL (unused tokens).
      lastActiveAt: sql<number | null>`(SELECT max(v) FROM (
        SELECT s.last_seen_at AS v FROM sessions s WHERE s.user_id = users.id
        UNION ALL SELECT t.last_used_at FROM api_tokens t WHERE t.user_id = users.id))`,
      // Open means: not used, not revoked, not expired; `min` in case two were open after all.
      resetExpiresAt: sql<number | null>`(SELECT min(l.expires_at) FROM account_links l
        WHERE l.kind = 'reset' AND l.user_id = users.id AND l.used_at IS NULL AND l.revoked_at IS NULL
        AND l.expires_at > ${now.getTime()})`,
    })
    .from(users)
    .$dynamic();
}

const toAccount = ({
  lastActiveAt,
  resetExpiresAt,
  ...row
}: Omit<Account, "lastActiveAt" | "resetLink"> & {
  lastActiveAt: number | null;
  resetExpiresAt: number | null;
}): Account => ({
  ...row,
  lastActiveAt: lastActiveAt === null ? null : new Date(lastActiveAt),
  resetLink: resetExpiresAt === null ? null : { expiresAt: new Date(resetExpiresAt) },
});

/** Human by ID; unknown ones and agents give `not_found` (an agent is never the target of an account route). */
export function getHuman(db: Conn, id: string, now = new Date()): Account {
  const row = selectAccounts(db, now)
    .where(and(eq(users.id, id), eq(users.kind, "human")))
    .get();
  if (!row) throw new DomainError("not_found", "Account not found");
  return toAccount(row);
}

/** All humans, disabled ones too, by handle. */
export function listAccounts(db: Conn, now = new Date()): Account[] {
  return selectAccounts(db, now)
    .where(eq(users.kind, "human"))
    .orderBy(asc(users.handle))
    .all()
    .map(toAccount);
}

/**
 * Revokes an account's open reset links (ADR 0017); used, revoked and expired ones stay as they are. For a running
 * transaction (new link, disabling). Returns the number of revoked links.
 */
export function revokeResetLinks(tx: Conn, userId: string, now = new Date()): number {
  return tx
    .update(accountLinks)
    .set({ revokedAt: now })
    .where(
      and(
        eq(accountLinks.kind, "reset"),
        eq(accountLinks.userId, userId),
        isNull(accountLinks.usedAt),
        isNull(accountLinks.revokedAt),
        gt(accountLinks.expiresAt, now),
      ),
    )
    .run().changes;
}

/**
 * Revokes the open invitations a human issued (issue #42), when they are disabled or lose their admin rights: an
 * invitation acts with the rights of its issuer, and a disabled or demoted admin's must not create accounts. Final like guest links: enabling does not revive
 * them. One `invitation.revoked` row each. Returns the number.
 */
function revokeInvitationsOf(tx: Conn, userId: string, now: Date, audit?: AuditContext): number {
  const revoked = tx
    .update(accountLinks)
    .set({ revokedAt: now })
    .where(
      and(
        eq(accountLinks.kind, "invite"),
        eq(accountLinks.createdBy, userId),
        isNull(accountLinks.usedAt),
        isNull(accountLinks.revokedAt),
        gt(accountLinks.expiresAt, now),
      ),
    )
    .returning({ id: accountLinks.id })
    .all();
  for (const { id } of revoked) {
    recordAudit(tx, audit, () => ({
      action: "invitation.revoked",
      projectId: null,
      target: { type: "invitation", id, ref: id },
      details: {},
    }));
  }
  return revoked.length;
}

/** Target of an administration function: does the user of this kind exist? Otherwise `not_found`. */
function getTarget(db: Conn, id: string, kind: UserKind) {
  const user = db
    .select({
      id: users.id,
      name: users.name,
      isAdmin: users.isAdmin,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(and(eq(users.id, id), eq(users.kind, kind)))
    .get();
  if (!user) {
    throw new DomainError("not_found", kind === "agent" ? "Agent not found" : "Account not found");
  }
  return user;
}

/** Self-change lock (ADR 0017): nobody disables or demotes themselves. */
function assertNotSelf(id: string, actingUserId: string | null, message: string) {
  if (actingUserId === id) throw new DomainError("conflict", message, "self_change");
}

/**
 * Last-admin count (ADR 0017), in the transaction **after** the change: if no active human with admin rights and a
 * password remains, it throws, and the transaction rolls back. Transactions on the one connection run one after another,
 * so two simultaneous changes never both see the old state.
 */
function assertAdminLeft(tx: Conn) {
  const left = tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.kind, "human"),
        eq(users.isAdmin, true),
        isNull(users.disabledAt),
        isNotNull(users.passwordHash),
      ),
    )
    .limit(1)
    .get();
  if (!left) {
    throw new DomainError(
      "conflict",
      "Afterwards there would be no active admin left",
      "last_admin",
    );
  }
}

/**
 * Disables a human or agent or enables them again (ADR 0008, ADR 0017); `kind` is the kind the route expects, any other
 * gives `not_found`. Disabling deletes all sessions (otherwise they would be valid again after enabling) and revokes open
 * reset links, a human's active guest links (ADR 0019, with `actingUserId` as `revoked_by`) and the open invitations
 * they issued (enabling revives none of them); tokens only rest and are valid again after enabling, unless revoked or
 * expired. Disabling or enabling twice changes nothing. For humans, disabling first checks the self-change lock
 * (`actingUserId`, `null` for the admin token), then the last-admin count.
 *
 * All in one transaction. With context `user.disabled` or `user.enabled` with `kind`, only on a state change; agents
 * write the same actions. Each revoked guest link is preceded by a `share_link.revoked` row, each revoked invitation by
 * an `invitation.revoked` row.
 */
export function setUserDisabled(
  db: Conn,
  id: string,
  kind: UserKind,
  disabled: boolean,
  actingUserId: string | null = null,
  audit?: AuditContext,
) {
  db.transaction((tx) => {
    const target = getTarget(tx, id, kind);
    if (kind === "human" && disabled) {
      assertNotSelf(id, actingUserId, "You cannot disable your own account");
    }
    if (disabled === (target.disabledAt !== null)) return;
    tx.update(users)
      .set({ disabledAt: disabled ? new Date() : null })
      .where(eq(users.id, id))
      .run();
    if (!disabled) {
      recordAudit(tx, audit, () => ({
        action: "user.enabled",
        projectId: null,
        target: userTarget(tx, id),
        details: { kind },
      }));
      return;
    }
    const now = new Date();
    const endedSessions = tx.delete(sessions).where(eq(sessions.userId, id)).run().changes;
    const revokedLinks = revokeResetLinks(tx, id, now);
    // Revoking guest links is final (ADR 0019): enabling would otherwise bring back old public access.
    const revokedShareLinks =
      kind === "human" ? revokeShareLinksOf(tx, id, actingUserId, now, audit) : 0;
    const revokedInvitations = kind === "human" ? revokeInvitationsOf(tx, id, now, audit) : 0;
    if (kind === "human" && target.isAdmin) assertAdminLeft(tx);
    recordAudit(tx, audit, () => ({
      action: "user.disabled",
      projectId: null,
      target: userTarget(tx, id),
      details: { kind, endedSessions, revokedLinks, revokedShareLinks, revokedInvitations },
    }));
  });
}

/**
 * Grants or revokes a human's admin rights; agents give `not_found`, so there is never an agent as admin. Demoting first
 * checks the self-change lock (`actingUserId`, `null` for the admin token), then the last-admin count, and revokes the
 * open invitations the human issued (`revokeInvitationsOf`). Takes a connection or transaction (`PATCH /accounts/{id}`,
 * `updateAccount`).
 */
export function setUserAdmin(
  db: Conn,
  id: string,
  isAdmin: boolean,
  actingUserId: string | null = null,
  audit?: AuditContext,
) {
  db.transaction((tx) => {
    const target = getTarget(tx, id, "human");
    if (!isAdmin) assertNotSelf(id, actingUserId, "You cannot revoke your own admin rights");
    if (target.isAdmin === isAdmin) return;
    tx.update(users).set({ isAdmin }).where(eq(users.id, id)).run();
    if (isAdmin) {
      recordAudit(tx, audit, () => ({
        action: "user.admin_granted",
        projectId: null,
        target: userTarget(tx, id),
        details: {},
      }));
      return;
    }
    assertAdminLeft(tx);
    // Only admins invite: a demoted admin's open invitations go, as on disabling (final, `invitation.revoked` each).
    const revokedInvitations = revokeInvitationsOf(tx, id, new Date(), audit);
    recordAudit(tx, audit, () => ({
      action: "user.admin_revoked",
      projectId: null,
      target: userTarget(tx, id),
      details: { revokedInvitations },
    }));
  });
}

/**
 * Changes a human's name (admins for anyone, every human for themselves); the handle stays fixed. The same name changes
 * nothing and writes no `user.renamed`.
 */
export function renameUser(db: Conn, id: string, name: string, audit?: AuditContext) {
  checkName(name);
  db.transaction((tx) => {
    const target = getTarget(tx, id, "human");
    if (target.name === name) return;
    tx.update(users).set({ name }).where(eq(users.id, id)).run();
    recordAudit(tx, audit, () => ({
      action: "user.renamed",
      projectId: null,
      target: userTarget(tx, id),
      details: { from: target.name, to: name },
    }));
  });
}

/**
 * `PATCH /accounts/{id}`: name and admin rights in **one** transaction. If a check fails (`self_change`, `last_admin`),
 * the name stays unchanged too. Returns the account afterwards. With context, one row per changed field
 * (`user.renamed`, `user.admin_granted` or `user.admin_revoked`).
 */
export function updateAccount(
  db: Conn,
  id: string,
  input: { name?: string; isAdmin?: boolean },
  actingUserId: string | null = null,
  audit?: AuditContext,
): Account {
  return db.transaction((tx) => {
    getTarget(tx, id, "human");
    if (input.name !== undefined) renameUser(tx, id, input.name, audit);
    if (input.isAdmin !== undefined) setUserAdmin(tx, id, input.isAdmin, actingUserId, audit);
    return getHuman(tx, id);
  });
}
