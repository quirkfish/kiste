// One-time links for accounts (F-71, ADR 0017): issuing, listing and revoking invitations; issuing password reset
// links; looking up and redeeming both. The token exists in plain text exactly once, in the return value of issuing;
// its SHA-256 is stored.
import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import {
  type AccountLinkKind,
  AUDIT_MEMBERSHIPS_MAX,
  type AuditContext,
  type AuditTarget,
  DomainError,
  INVITATION_DAYS,
  INVITATION_DEFAULT_DAYS,
  INVITATION_MEMBERSHIPS_MAX,
  INVITATION_NOTE_MAX_LENGTH,
  INVITATION_PREFIX,
  NAME_MAX_LENGTH,
  newId,
  PROJECT_ROLES,
  type ProjectRole,
  RESET_DEFAULT_HOURS,
  RESET_HOURS_MAX,
  RESET_HOURS_MIN,
  RESET_PREFIX,
} from "../index.ts";
import { hashSecret, newSecret } from "../secrets.ts";
import { recordAudit, userTarget } from "./audit.ts";
import { getProject } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { setMember } from "./members.ts";
import { hashPassword } from "./password-hash.ts";
import { accountLinks, apiTokens, projects, sessions, users } from "./schema.ts";
import {
  assertHandleFree,
  checkHandle,
  checkNewPassword,
  getHuman,
  revokeResetLinks,
  setupRequired,
  type User,
  type UserRef,
  userRefLookup,
} from "./users.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Issuing clears rows that expired more than this many days ago (pattern of the sessions, no job). */
const CLEANUP_AFTER_MS = 30 * DAY_MS;

/** Derived, never stored; checked in this order. */
export type AccountLinkStatus = "used" | "revoked" | "expired" | "pending";

type LinkRow = typeof accountLinks.$inferSelect;

export function accountLinkStatus(
  link: Pick<LinkRow, "usedAt" | "revokedAt" | "expiresAt">,
  now = new Date(),
): AccountLinkStatus {
  if (link.usedAt) return "used";
  if (link.revokedAt) return "revoked";
  if (link.expiresAt <= now) return "expired";
  return "pending";
}

/** An invitation for the admin list: never token or hash. */
export type Invitation = {
  id: string;
  status: AccountLinkStatus;
  note: string;
  suggestedName: string | null;
  memberships: { project: { id: string; slug: string; name: string }; role: ProjectRole }[];
  /** `null` for the admin token. */
  createdBy: UserRef | null;
  /** Who accepted the invitation. */
  usedBy: UserRef | null;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export type InvitationInput = {
  /** Issuer; `null` for the admin token. */
  createdBy: string | null;
  note?: string;
  suggestedName?: string | null;
  /** One of `INVITATION_DAYS`, default `INVITATION_DEFAULT_DAYS`. */
  expiresInDays?: number;
  /** Project as ID or slug; each project at most once, archived ones count. */
  memberships?: { project: string; role: ProjectRole }[];
};

/** The one message for every invalid link: unknown, used, expired or revoked (no oracle). */
const linkInvalid = () =>
  new DomainError(
    "not_found",
    "The link is invalid, expired or already used; please request a new one",
    "link_invalid",
  );

/** An invitation as a target in the audit log; it has nothing readable except its ID (never the token). */
const invitationTarget = (id: string): AuditTarget => ({ type: "invitation", id, ref: id });

/** Deletes links that expired more than 30 days ago; runs along with issuing of any kind. */
function cleanUpLinks(tx: Conn, now: Date) {
  tx.delete(accountLinks)
    .where(lt(accountLinks.expiresAt, new Date(now.getTime() - CLEANUP_AFTER_MS)))
    .run();
}

/** Project ID for an ID or slug; an unknown project is invalid input (as with tokens). */
function resolveProject(db: Conn, idOrSlug: string): string {
  try {
    return getProject(db, idOrSlug).id;
  } catch (err) {
    if (err instanceof DomainError && err.code === "not_found") {
      throw new DomainError("invalid", `Unknown project "${idOrSlug}"`);
    }
    throw err;
  }
}

function toInvitations(db: Conn, rows: LinkRow[], now: Date): Invitation[] {
  const user = userRefLookup(
    db,
    rows.flatMap((r) => [r.createdBy, r.usedBy]),
  );
  const projectIds = [...new Set(rows.flatMap((r) => r.memberships.map((m) => m.projectId)))];
  const projectById = new Map(
    (projectIds.length === 0
      ? []
      : db
          .select({ id: projects.id, slug: projects.slug, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, projectIds))
          .all()
    ).map((p) => [p.id, p]),
  );
  return rows.map((row) => ({
    id: row.id,
    status: accountLinkStatus(row, now),
    note: row.note,
    suggestedName: row.suggestedName,
    // A project that no longer exists is missing (deleting a project removes it from invitations, ADR 0035).
    memberships: row.memberships.flatMap(({ projectId, role }) => {
      const project = projectById.get(projectId);
      return project ? [{ project, role }] : [];
    }),
    createdBy: user(row.createdBy),
    usedBy: user(row.usedBy),
    expiresAt: row.expiresAt,
    usedAt: row.usedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  }));
}

/**
 * Issues an invitation and returns the token (`inv_` plus 43 characters) in plain text, the only time. As long as there
 * is no human, `conflict` `setup_required`: otherwise accepting would create the first human without admin rights.
 * Unknown or duplicate projects and inadmissible values are `invalid`. Clears long-expired links along the way. With
 * context `invitation.created` (never token, note or name).
 */
export function createInvitation(
  db: Conn,
  input: InvitationInput,
  now = new Date(),
  audit?: AuditContext,
): { token: string; invitation: Invitation } {
  const note = input.note ?? "";
  if (note.length > INVITATION_NOTE_MAX_LENGTH) {
    throw new DomainError(
      "invalid",
      `The note may have at most ${INVITATION_NOTE_MAX_LENGTH} characters`,
    );
  }
  const suggestedName = input.suggestedName?.trim() || null;
  if (suggestedName && suggestedName.length > NAME_MAX_LENGTH) {
    throw new DomainError("invalid", `The name may have at most ${NAME_MAX_LENGTH} characters`);
  }
  const days = input.expiresInDays ?? INVITATION_DEFAULT_DAYS;
  if (!(INVITATION_DAYS as readonly number[]).includes(days)) {
    throw new DomainError("invalid", `Lifetime: ${INVITATION_DAYS.join(", ")} days`);
  }
  const requested = input.memberships ?? [];
  if (requested.length > INVITATION_MEMBERSHIPS_MAX) {
    throw new DomainError(
      "invalid",
      `At most ${INVITATION_MEMBERSHIPS_MAX} memberships per invitation`,
    );
  }
  for (const { role } of requested) {
    if (!PROJECT_ROLES.includes(role)) throw new DomainError("invalid", `Invalid role "${role}"`);
  }

  return db.transaction((tx) => {
    if (setupRequired(tx)) {
      throw new DomainError(
        "conflict",
        "Complete the initial setup first, then invite",
        "setup_required",
      );
    }
    const memberships = requested.map(({ project, role }) => ({
      projectId: resolveProject(tx, project),
      role,
    }));
    const seen = new Set<string>();
    for (const { projectId } of memberships) {
      if (seen.has(projectId)) {
        throw new DomainError("invalid", "Each project at most once");
      }
      seen.add(projectId);
    }
    cleanUpLinks(tx, now);

    const token = newSecret(INVITATION_PREFIX);
    const row = tx
      .insert(accountLinks)
      .values({
        id: newId(),
        kind: "invite",
        tokenSha256: hashSecret(token),
        createdBy: input.createdBy,
        note,
        suggestedName,
        memberships,
        expiresAt: new Date(now.getTime() + days * DAY_MS),
        createdAt: now,
      })
      .returning()
      .get();
    recordAudit(tx, audit, () => ({
      action: "invitation.created",
      projectId: null,
      target: invitationTarget(row.id),
      details: {
        expiresAt: row.expiresAt.toISOString(),
        memberships: memberships.slice(0, AUDIT_MEMBERSHIPS_MAX),
        membershipsCount: memberships.length,
      },
    }));
    return { token, invitation: toInvitations(tx, [row], now)[0] as Invitation };
  });
}

/** All invitations (not the reset links), newest first, with derived status. */
export function listInvitations(db: Conn, now = new Date()): Invitation[] {
  const rows = db
    .select()
    .from(accountLinks)
    .where(eq(accountLinks.kind, "invite"))
    .orderBy(desc(accountLinks.id))
    .all();
  return toInvitations(db, rows, now);
}

/**
 * Revokes an open invitation; idempotent like `revokeApiToken`. A used, revoked or expired one stays as it is (only an
 * open one changes, and only then does the context write `invitation.revoked`). An unknown ID or a reset link gives
 * `not_found`.
 */
export function revokeInvitation(
  db: Conn,
  id: string,
  now = new Date(),
  audit?: AuditContext,
): Invitation {
  return db.transaction((tx) => {
    const where = and(eq(accountLinks.id, id), eq(accountLinks.kind, "invite"));
    const row = tx.select().from(accountLinks).where(where).get();
    if (!row) throw new DomainError("not_found", "Invitation not found");
    if (accountLinkStatus(row, now) !== "pending") {
      return toInvitations(tx, [row], now)[0] as Invitation;
    }
    const updated = tx.update(accountLinks).set({ revokedAt: now }).where(where).returning().get();
    recordAudit(tx, audit, () => ({
      action: "invitation.revoked",
      projectId: null,
      target: invitationTarget(id),
      details: {},
    }));
    return toInvitations(tx, [updated], now)[0] as Invitation;
  });
}

export type PasswordResetInput = {
  /** The account; only a human. */
  userId: string;
  /** Issuer; `null` for the admin token. */
  createdBy: string | null;
  /** Revoke all non-revoked personal tokens of the account at once; off by default. */
  revokeTokens?: boolean;
  /** Whole hours from `RESET_HOURS_MIN` to `RESET_HOURS_MAX`, default `RESET_DEFAULT_HOURS`. */
  expiresInHours?: number;
};

export type PasswordResetCreated = {
  id: string;
  /** The token (`rst_` plus 43 characters) in plain text, only here. */
  token: string;
  expiresAt: Date;
  /** Number of tokens revoked along the way; already revoked ones do not count. */
  revokedTokens: number;
  /** Number of open reset links revoked along the way (at most one). */
  supersededLinks: number;
};

/**
 * Issues a password reset link for a human (ADR 0017), all in one transaction: agents and unknown ones `not_found`, a
 * disabled account `conflict` `account_disabled`. An open reset link of the account is revoked, so at most one is open.
 * With `revokeTokens` the personal tokens stop working right now (and with them their presigned URLs); sessions end
 * only on redemption (deliberate gap, ADR 0017). With context `reset.issued` (never token or link).
 */
export function createPasswordReset(
  db: Conn,
  input: PasswordResetInput,
  now = new Date(),
  audit?: AuditContext,
): PasswordResetCreated {
  const hours = input.expiresInHours ?? RESET_DEFAULT_HOURS;
  if (!Number.isInteger(hours) || hours < RESET_HOURS_MIN || hours > RESET_HOURS_MAX) {
    throw new DomainError(
      "invalid",
      `Lifetime: ${RESET_HOURS_MIN} to ${RESET_HOURS_MAX} whole hours`,
    );
  }
  return db.transaction((tx) => {
    const account = getHuman(tx, input.userId, now);
    if (account.disabledAt) {
      throw new DomainError(
        "conflict",
        "The account is disabled; enable it first, then issue a reset link",
        "account_disabled",
      );
    }
    const supersededLinks = revokeResetLinks(tx, account.id, now);
    const revokedTokens = input.revokeTokens
      ? tx
          .update(apiTokens)
          .set({ revokedAt: now })
          .where(and(eq(apiTokens.userId, account.id), isNull(apiTokens.revokedAt)))
          .run().changes
      : 0;
    cleanUpLinks(tx, now);

    const token = newSecret(RESET_PREFIX);
    const row = tx
      .insert(accountLinks)
      .values({
        id: newId(),
        kind: "reset",
        tokenSha256: hashSecret(token),
        userId: account.id,
        createdBy: input.createdBy,
        expiresAt: new Date(now.getTime() + hours * HOUR_MS),
        createdAt: now,
      })
      .returning()
      .get();
    recordAudit(tx, audit, () => ({
      action: "reset.issued",
      projectId: null,
      target: userTarget(tx, account.id),
      details: {
        linkId: row.id,
        expiresAt: row.expiresAt.toISOString(),
        revokeTokens: !!input.revokeTokens,
        revokedTokens,
        supersededLinks,
      },
    }));
    return { id: row.id, token, expiresAt: row.expiresAt, revokedTokens, supersededLinks };
  });
}

/**
 * The link for a token if it can be redeemed right now, otherwise `link_invalid`. The lookup goes via the unique index,
 * which confirms a hit in constant time. An invitation counts only if a human already exists; a reset link only as long
 * as its account is an active human. Returns the account too for a reset.
 */
function pendingLink(
  db: Conn,
  token: string,
  now: Date,
): { link: LinkRow; account: { id: string; handle: string; name: string } | null } {
  const hashed = hashSecret(token);
  const row = db.select().from(accountLinks).where(eq(accountLinks.tokenSha256, hashed)).get();
  if (!row || !timingSafeEqual(Buffer.from(row.tokenSha256, "hex"), Buffer.from(hashed, "hex"))) {
    throw linkInvalid();
  }
  if (accountLinkStatus(row, now) !== "pending") throw linkInvalid();
  if (row.kind === "invite") {
    if (setupRequired(db) || !issuerMayInvite(db, row.createdBy)) throw linkInvalid();
    return { link: row, account: null };
  }
  const account = activeHuman(db, row.userId);
  if (!account) throw linkInvalid();
  return { link: row, account };
}

/**
 * Whether an invitation's issuer still may invite: the admin token (`null`) always, a human only while they are an
 * active admin. Revoking on demotion and disabling covers this too; the check also holds for invitations that slipped
 * past it (e.g. issued before that revocation existed).
 */
function issuerMayInvite(db: Conn, createdBy: string | null) {
  if (createdBy === null) return true;
  return !!db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.id, createdBy),
        eq(users.kind, "human"),
        eq(users.isAdmin, true),
        isNull(users.disabledAt),
      ),
    )
    .get();
}

/** Handle and name of an active human, or `undefined` (unknown, agent, disabled). */
function activeHuman(db: Conn, userId: string | null) {
  if (!userId) return undefined;
  return db
    .select({ id: users.id, handle: users.handle, name: users.name })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.kind, "human"), isNull(users.disabledAt)))
    .get();
}

export type AccountLinkLookup =
  | {
      kind: "invite";
      expiresAt: Date;
      suggestedName: string | null;
      /** Handle and name of the issuer; `null` for the admin token. */
      invitedBy: { handle: string; name: string } | null;
    }
  | {
      kind: "reset";
      expiresAt: Date;
      /** The account whose password the link sets anew. */
      account: { handle: string; name: string };
    };

/**
 * What the link's page needs, without consuming anything: kind and expiry; for an invitation the name suggestion and the
 * issuer, for a reset handle and name of the account. Never note, projects or role: a leaked link should reveal nothing
 * about the projects. Otherwise `link_invalid`.
 */
export function lookupAccountLink(db: Conn, token: string, now = new Date()): AccountLinkLookup {
  const { link, account } = pendingLink(db, token, now);
  if (account) {
    return {
      kind: "reset",
      expiresAt: link.expiresAt,
      account: { handle: account.handle, name: account.name },
    };
  }
  const issuer = link.createdBy
    ? db
        .select({ handle: users.handle, name: users.name })
        .from(users)
        .where(eq(users.id, link.createdBy))
        .get()
    : undefined;
  return {
    kind: "invite",
    expiresAt: link.expiresAt,
    suggestedName: link.suggestedName,
    invitedBy: issuer ?? null,
  };
}

export type RedeemInput = { token: string; password: string; handle?: string; name?: string };

export type RedeemResult = {
  kind: AccountLinkKind;
  /** The new account (invitation) or the account of the reset link. */
  user: User;
  /** Only for a reset: number of the account's ended sessions. */
  endedSessions: number;
};

/**
 * Redeems a link; the route handles session and cookie. Order cheap before expensive: link, required fields, handle and
 * password length, only then Argon2, and finally a synchronous transaction with the claim (all conditions in the
 * `WHERE`, so the second of two simultaneous acceptances loses). If something throws, everything rolls back and the link
 * stays valid: a handle collision does not burn the invitation.
 *
 * - Invitation: creates the human (`kind human`, never admin) with memberships; `handle` and `name` required.
 * - Reset: sets the account's password anew and ends all its sessions; `handle` or `name` in the body are `invalid`
 *   (checked after the token, so no oracle). If the account is disabled at the claim, `link_invalid`.
 *
 * `auditFor` builds the context from the acting account (the new or reset one, ADR 0018), which is known only in the
 * transaction. The invitation writes `user.created`, `invitation.redeemed` and `member.added` per membership, the reset
 * `reset.redeemed`; all in the transaction, so no row on an error.
 */
export async function redeemAccountLink(
  db: Conn,
  input: RedeemInput,
  now = new Date(),
  auditFor?: (userId: string) => AuditContext,
): Promise<RedeemResult> {
  const { link, account } = pendingLink(db, input.token, now);
  return account
    ? redeemReset(db, link, input, now, auditFor)
    : redeemInvitation(db, link, input, now, auditFor);
}

/** The claim: sets `used_at` only if the link is still open at this moment; otherwise `link_invalid`. */
function claim(tx: Conn, linkId: string, now: Date): LinkRow {
  const claimed = tx
    .update(accountLinks)
    .set({ usedAt: now })
    .where(
      and(
        eq(accountLinks.id, linkId),
        isNull(accountLinks.usedAt),
        isNull(accountLinks.revokedAt),
        gt(accountLinks.expiresAt, now),
      ),
    )
    .returning()
    .get();
  if (!claimed) throw linkInvalid();
  return claimed;
}

async function redeemInvitation(
  db: Conn,
  link: LinkRow,
  input: RedeemInput,
  now: Date,
  auditFor?: (userId: string) => AuditContext,
): Promise<RedeemResult> {
  const handle = input.handle;
  const name = input.name?.trim();
  if (!handle || !name) {
    throw new DomainError("invalid", "An invitation needs a handle and a name");
  }
  checkHandle(handle);
  assertHandleFree(db, handle);
  checkNewPassword(input.password);
  const passwordHash = await hashPassword(input.password);

  return db.transaction((tx) => {
    // Second safeguard next to the 409 on issuing: the first human is created only via the setup. The issuer must still
    // be an active admin at the claim (review of #66/#71).
    if (setupRequired(tx) || !issuerMayInvite(tx, link.createdBy)) throw linkInvalid();
    const claimed = claim(tx, link.id, now);
    assertHandleFree(tx, handle);
    const user = tx
      .insert(users)
      .values({
        id: newId(),
        handle,
        name,
        kind: "human",
        passwordHash,
        isAdmin: false,
        createdAt: now,
      })
      .returning()
      .get();
    // A project that no longer exists is skipped (impossible today: projects are only archived).
    const memberships = claimed.memberships.filter(
      ({ projectId }) =>
        !!tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get(),
    );
    const audit = auditFor?.(user.id);
    recordAudit(tx, audit, () => ({
      action: "user.created",
      projectId: null,
      target: userTarget(tx, user.id),
      details: { invitationId: link.id },
    }));
    recordAudit(tx, audit, () => ({
      action: "invitation.redeemed",
      projectId: null,
      target: invitationTarget(link.id),
      details: { userId: user.id, memberships: memberships.length },
    }));
    for (const { projectId, role } of memberships) {
      setMember(tx, { projectId, userId: user.id, role, invitationId: link.id }, audit);
    }
    tx.update(accountLinks).set({ usedBy: user.id }).where(eq(accountLinks.id, link.id)).run();
    return {
      kind: "invite",
      user: {
        id: user.id,
        handle: user.handle,
        name: user.name,
        kind: user.kind,
        isAdmin: user.isAdmin,
      },
      endedSessions: 0,
    };
  });
}

async function redeemReset(
  db: Conn,
  link: LinkRow,
  input: RedeemInput,
  now: Date,
  auditFor?: (userId: string) => AuditContext,
): Promise<RedeemResult> {
  if (input.handle !== undefined || input.name !== undefined) {
    throw new DomainError("invalid", "A reset link only sets the password; handle and name stay");
  }
  checkNewPassword(input.password);
  const passwordHash = await hashPassword(input.password);

  return db.transaction((tx) => {
    claim(tx, link.id, now);
    // Check on acceptance: if the account was disabled in the meantime (even without a revocation), the link is invalid.
    const account = activeHuman(tx, link.userId);
    if (!account) throw linkInvalid();
    const user = tx
      .update(users)
      .set({ passwordHash })
      .where(eq(users.id, account.id))
      .returning()
      .get();
    // Like `setPassword` without `keepSessionToken`: all sessions of the account end, the route creates the new one.
    const endedSessions = tx.delete(sessions).where(eq(sessions.userId, account.id)).run().changes;
    tx.update(accountLinks).set({ usedBy: account.id }).where(eq(accountLinks.id, link.id)).run();
    // Not `setPassword` with context: one change, one row (ADR 0018).
    recordAudit(tx, auditFor?.(account.id), () => ({
      action: "reset.redeemed",
      projectId: null,
      target: userTarget(tx, account.id),
      details: { linkId: link.id, endedSessions },
    }));
    return {
      kind: "reset",
      user: {
        id: user.id,
        handle: user.handle,
        name: user.name,
        kind: user.kind,
        isAdmin: user.isAdmin,
      },
      endedSessions,
    };
  });
}
