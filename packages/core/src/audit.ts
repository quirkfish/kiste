// Catalog of the audit log (F-75, ADR 0018): actions with class and target type, the shape of their `details`, the
// actor's context and the helpers for time bounds via UUIDv7. Without database and Node imports, so the entry point
// `@kiste/core` stays browser-safe; writing and reading live in `db/audit.ts`.

import type {
  AssetType,
  OutcomeReason,
  ProjectColor,
  SetDecisionKind,
  TokenScope,
  UserKind,
  VersionStatus,
} from "./index.ts";
import type { ProjectRole } from "./roles.ts";

/** How the actor was signed in: admin token, session, API token or Kiste itself (cleanup, lockouts). */
export const AUDIT_AUTH = ["admin", "session", "token", "system"] as const;
export type AuditAuth = (typeof AUDIT_AUTH)[number];

/**
 * By which path: directly, via a presigned URL (the issuer acts, ADR 0009) or via an invitation or reset link (the new
 * or reset account acts, ADR 0017).
 */
export const AUDIT_VIA = ["direct", "presigned", "account_link"] as const;
export type AuditVia = (typeof AUDIT_VIA)[number];

/** Target types; a set is an `asset`. */
export const AUDIT_TARGET_TYPES = [
  "project",
  "asset",
  "version",
  "comment",
  "user",
  "token",
  "invitation",
  "share_link",
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

/**
 * Classes with their own retention: `security` (security and accounts) and `content` after
 * `KISTE_AUDIT_RETENTION_DAYS`, `access` (accesses, condensed) after `KISTE_AUDIT_ACCESS_RETENTION_DAYS`.
 */
export const AUDIT_CLASSES = ["security", "content", "access"] as const;
export type AuditClass = (typeof AUDIT_CLASSES)[number];

type CatalogEntry = { class: AuditClass; target: AuditTargetType | null };

// The class stays a literal type so `AuditAccessAction` can be derived from the catalog.
const content = <T extends AuditTargetType>(target: T) => ({ class: "content", target }) as const;
const security = <T extends AuditTargetType | null>(target: T) =>
  ({ class: "security", target }) as const;
const access = <T extends AuditTargetType>(target: T) => ({ class: "access", target }) as const;

/** All actions with class and target type (`null`: without a target). */
export const AUDIT_CATALOG = {
  "project.created": content("project"),
  "project.updated": content("project"),
  "project.archived": content("project"),
  "project.unarchived": content("project"),
  "project.deleted": content("project"),
  "asset.created": content("asset"),
  "asset.updated": content("asset"),
  "asset.archived": content("asset"),
  "asset.unarchived": content("asset"),
  "asset.trashed": content("asset"),
  "asset.restored": content("asset"),
  "asset.purged": content("asset"),
  "asset.deletion_suggested": content("asset"),
  "asset.deletion_suggestion_cleared": content("asset"),
  "asset.moved": content("asset"),
  "asset.tags_changed": content("asset"),
  "asset.needed_set": content("asset"),
  "asset.needed_cleared": content("asset"),
  "version.created": content("version"),
  "candidates.added": content("asset"),
  "candidate_set.created": content("asset"),
  "version.updated": content("version"),
  "version.made_current": content("version"),
  "version.status_changed": content("version"),
  "version.rendition_added": content("version"),
  "version.renditions_regenerated": content("version"),
  "candidates.promoted": content("asset"),
  // Outcome of a run (ADR 0014): nobody writes it anymore; old rows stay readable and filterable.
  "set.outcome_set": content("asset"),
  "set.outcome_cleared": content("asset"),
  "set.favorite_set": content("asset"),
  "set.decided": content("asset"),
  "set.built": content("asset"),
  "usage.synced": content("project"),
  "usage.consumer_removed": content("project"),
  "comment.deleted": content("comment"),
  "comment.edited_by_other": content("comment"),
  "comment.reopened": content("comment"),
  "setup.completed": security("user"),
  "password.changed": security("user"),
  "token.created": security("token"),
  "token.revoked": security("token"),
  "agent.created": security("user"),
  "agent.renamed": security("user"),
  "user.created": security("user"),
  "invitation.created": security("invitation"),
  "invitation.revoked": security("invitation"),
  "invitation.redeemed": security("invitation"),
  "reset.issued": security("user"),
  "reset.redeemed": security("user"),
  "user.renamed": security("user"),
  "user.disabled": security("user"),
  "user.enabled": security("user"),
  "user.admin_granted": security("user"),
  "user.admin_revoked": security("user"),
  "member.added": security("user"),
  "member.role_changed": security("user"),
  "member.removed": security("user"),
  "share_link.created": security("share_link"),
  "share_link.revoked": security("share_link"),
  "audit.pruned": security(null),
  "login.locked": access("user"),
  "file.downloaded": access("version"),
  "download_url.issued": access("version"),
} as const satisfies Record<string, CatalogEntry>;

export type AuditAction = keyof typeof AUDIT_CATALOG;
export const AUDIT_ACTIONS = Object.keys(AUDIT_CATALOG) as AuditAction[];

/** Actions of the access class: condensed, fail-open, short retention (`recordAccess`). */
export type AuditAccessAction = {
  [A in AuditAction]: (typeof AUDIT_CATALOG)[A]["class"] extends "access" ? A : never;
}[AuditAction];
/** Actions of the security and content classes: one row per change (`recordAudit`). */
export type AuditChangeAction = Exclude<AuditAction, AuditAccessAction>;
export const AUDIT_ACCESS_ACTIONS = AUDIT_ACTIONS.filter(
  (a) => AUDIT_CATALOG[a].class === "access",
) as AuditAccessAction[];

export function auditClassOf(action: AuditAction): AuditClass {
  return AUDIT_CATALOG[action].class;
}

/**
 * All actions starting with `prefix` (`asset.`), in catalog order; empty if none matches. A prefix thus becomes
 * `action IN (…)` instead of `LIKE` or a range (ADR 0018, section "Reading").
 */
export function actionsWithPrefix(prefix: string): AuditAction[] {
  return AUDIT_ACTIONS.filter((a) => a.startsWith(prefix));
}

// Limits of the lists in `details` (ADR 0018): this keeps `details` below 2 KB in the worst case; where a list is cut,
// a counter with the full number sits next to it.
/** Maximum number of tags per list in `asset.tags_changed`. */
export const AUDIT_TAGS_MAX = 10;
/** Maximum length of a tag in `asset.tags_changed`, in characters. */
export const AUDIT_TAG_MAX_LENGTH = 60;
/** Maximum number of memberships in `invitation.created`. */
export const AUDIT_MEMBERSHIPS_MAX = 20;
/** Maximum number of project IDs in `token.created`. */
export const AUDIT_TOKEN_PROJECTS_MAX = 20;
/** At most this many asset slugs in `leftGame` of `usage.synced` and `usage.consumer_removed`. */
export const AUDIT_USAGE_ASSETS_MAX = 50;

type FromTo<T> = { from: T; to: T };
type Empty = Record<string, never>;
type ProjectRef = { projectId: string; projectSlug: string };
/** What `assets.set_outcome` could also contain before migration 0028: the old outcome `refine` (ADR 0014). */
type StoredOutcome = SetDecisionKind | "refine";
type OutcomeRef = { outcome: StoredOutcome; byId: string | null };
/** The target of a set that a favorite or a pick went into (ADR 0020). */
type PickTarget = { assetId: string; ref: string; isNew: boolean };
/** What was delivered or linked: a file of the version or a rendition. */
type FileRef = { number: number; path: string } | { number: number; rendition: string };

/**
 * The shape of `details` per action. Only identifiers and numbers (slugs, handles, paths, tags, roles, statuses, IDs,
 * names up to 200 characters, timestamps as ISO strings), never free text, metadata, token, hash, password or link.
 */
export type AuditDetailsMap = {
  "project.created": { name: string; slug: string };
  "project.updated": {
    name?: FromTo<string>;
    slug?: FromTo<string>;
    color?: FromTo<ProjectColor>;
    description?: true;
  };
  "project.archived": Empty;
  "project.unarchived": Empty;
  /** ADR 0035: name and slug as they were, and what went with the project. */
  "project.deleted": {
    name: string;
    slug: string;
    assets: number;
    candidateSets: number;
    versions: number;
    comments: number;
    guestLinks: number;
    members: number;
    inGame: number;
    needed: number;
    files: number;
    bytes: number;
    tokensRevoked: number;
    tokensNarrowed: number;
    invitations: number;
  };
  "asset.created": { name: string; type: AssetType };
  "asset.updated": {
    name?: FromTo<string>;
    slug?: FromTo<string>;
    type?: FromTo<AssetType>;
    description?: true;
  };
  "asset.archived": Empty;
  "asset.unarchived": Empty;
  "asset.trashed": Empty;
  /** "Needed for" (ADR 0028): the purpose, when removed the previous one. */
  "asset.needed_set": { purpose: string };
  "asset.needed_cleared": { purpose: string };
  "asset.restored": Empty;
  /** `admin`: early, by a project admin; `deadline`: after `KISTE_TRASH_DAYS`. */
  "asset.purged": { name: string; versions: number; reason: "admin" | "deadline" };
  "asset.deletion_suggested": { reason: string };
  "asset.deletion_suggestion_cleared": Empty;
  /** Two rows: `out` with the source project, `in` with the target project as `project_id`. */
  "asset.moved": {
    direction: "out" | "in";
    from: ProjectRef;
    to: ProjectRef;
    slugBefore: string;
    slugAfter: string;
  };
  /** Lists at most `AUDIT_TAGS_MAX`, each tag at most `AUDIT_TAG_MAX_LENGTH` characters; the counters name all. */
  "asset.tags_changed": {
    added: string[];
    removed: string[];
    addedCount: number;
    removedCount: number;
  };
  /** `intentId` only when an upload URL is redeemed (`via = presigned`). */
  "version.created": {
    number: number;
    mainPath: string;
    sha256: string;
    size: number;
    intentId?: string;
  };
  "candidates.added": { count: number; firstNumber: number; lastNumber: number };
  /** `derivedFrom`: number of references, only if greater than 0. */
  "candidate_set.created": {
    name: string;
    derivedFrom?: number;
    /** The set's target (ADR 0020), given or inherited; only with a target. */
    target?: { assetId: string; ref: string };
  };
  "version.updated": { number: number; fields: ("note" | "metadata" | "metadata.auto")[] };
  "version.made_current": { number: number; previousNumber: number | null };
  /**
   * A rendition attached to an existing version (#23); `mime` as stored for it. `origin` `viewer`: a still from the web
   * UI's 3D viewer; `replaced`: it took the place of an existing one of the kind (ADR 0034).
   */
  "version.rendition_added": {
    number: number;
    kind: string;
    sha256: string;
    mime: string;
    origin?: "viewer";
    replaced?: true;
  };
  /** Generated renditions and metadata queued again (#23); the job replaces generated ones in place. */
  "version.renditions_regenerated": { number: number };
  "version.status_changed": {
    number: number;
    from: VersionStatus;
    to: VersionStatus;
    statusChangeId: string;
  };
  /** `isNew`: the target was a new asset (then there is an `asset.created` row for it). */
  "candidates.promoted": {
    numbers: number[];
    target: { assetId: string; ref: string; isNew: boolean };
    versionNumbers: number[];
  };
  /**
   * Only in old rows (the outcome of a run, ADR 0014): `basis` at most 100 numbers of the favorites, `basisCount` all;
   * `rejected` the number of candidates rejected with it.
   */
  "set.outcome_set": {
    outcome: "refine" | "none";
    reasons: OutcomeReason[];
    basis: number[];
    basisCount: number;
    rejectAll: boolean;
    rejected: number;
    replaced?: OutcomeRef;
  };
  /** Only in old rows: taking back the outcome. */
  "set.outcome_cleared": { previous: OutcomeRef };
  /**
   * An agent's favorite (ADR 0020): `number` is the candidate, `target` the target (`isNew`: it was created for it, then
   * with an `asset.created` row), `versionNumber` its version there (`created`: newly created, otherwise current again),
   * `previous` the favorite before.
   */
  "set.favorite_set": {
    number: number;
    target: PickTarget;
    versionNumber: number;
    created: boolean;
    previous: number | null;
  };
  /**
   * A human's decision (ADR 0020, ADR 0021): `number` the pick (for `none` the stored one, otherwise `null`); `target`
   * and `versionNumber` only with a pick, the target and the candidate's version there. `makeCurrent` only for `picked`
   * (missing in old rows): `true` for "Take", then as with `set.favorite_set` (newly created or current again); `false`
   * for "Looks good", then `target`/`versionNumber` name the pick's existing version, and the target's current version
   * stays (`isNew: false`). For an unbuilt pick in a raw set (ADR 0021) `versionNumber` is missing, and `target`
   * (`isNew: false`) is there only if the set has a target. `replaced` is the decision before (in old rows also an
   * outcome `refine`).
   */
  "set.decided": {
    kind: SetDecisionKind;
    number: number | null;
    reasons: OutcomeReason[];
    target?: PickTarget;
    versionNumber?: number;
    makeCurrent?: boolean;
    replaced?: { kind: StoredOutcome; byId: string | null };
  };
  /**
   * The agent reports a built version (ADR 0021, `set_built`): `number` is the candidate, `target` the set's target (if
   * it had none, this became it), `versionNumber` the version there that now belongs to the candidate.
   */
  "set.built": {
    number: number;
    target: { assetId: string; ref: string };
    versionNumber: number;
  };
  /**
   * `kiste sync` changed a consumer's "in game" list (ADR 0023, 0026): how many paths new, removed, changed. Entries from
   * before ADR 0026 have no `consumer` (`default` was meant). Since issue #36: `emptied` when the list held rows and is
   * now empty, and the assets that no consumer uses anymore, i.e. lost the "in game" protection (`leftGame`, slugs, at
   * most `AUDIT_USAGE_ASSETS_MAX`; `leftGameCount` all); older entries lack all three.
   */
  "usage.synced": {
    consumer: string;
    added: number;
    removed: number;
    changed: number;
    emptied?: boolean;
    leftGame?: string[];
    leftGameCount?: number;
  };
  /** A consumer was unregistered (ADR 0026): `closed` open rows closed; `leftGame` as for `usage.synced`. */
  "usage.consumer_removed": {
    consumer: string;
    closed: number;
    leftGame?: string[];
    leftGameCount?: number;
  };
  "comment.deleted": {
    assetId: string;
    version: number;
    authorId: string | null;
    authorHandle: string | null;
    replies: number;
  };
  "comment.edited_by_other": {
    assetId: string;
    authorId: string | null;
    authorHandle: string | null;
  };
  "comment.reopened": { assetId: string; previousResolvedById: string | null };
  "setup.completed": Empty;
  /** `revokedLinks`: the account's open reset links, revoked with the change (issue #42); older entries lack it. */
  "password.changed": { endedSessions: number; revokedLinks?: number };
  /** `projectIds` at most `AUDIT_TOKEN_PROJECTS_MAX`, `projectCount` all; empty means all projects. */
  "token.created": {
    name: string;
    scopes: TokenScope[];
    projectCount: number;
    projectIds: string[];
    expiresAt: string | null;
    ownerHandle: string;
  };
  "token.revoked": { name: string; ownerHandle: string };
  "agent.created": { name: string };
  "agent.renamed": FromTo<string>;
  "user.created": { invitationId: string };
  /** `memberships` at most `AUDIT_MEMBERSHIPS_MAX`, `membershipsCount` all. */
  "invitation.created": {
    expiresAt: string;
    memberships: { projectId: string; role: ProjectRole }[];
    membershipsCount: number;
  };
  "invitation.revoked": Empty;
  /** `memberships`: number of memberships the acceptance created. */
  "invitation.redeemed": { userId: string; memberships: number };
  "reset.issued": {
    linkId: string;
    expiresAt: string;
    revokeTokens: boolean;
    revokedTokens: number;
    supersededLinks: number;
  };
  "reset.redeemed": { linkId: string; endedSessions: number };
  "user.renamed": FromTo<string>;
  /**
   * `revokedLinks`: revoked open reset links (not guest links); `revokedShareLinks`: the human's revoked guest links (plus
   * one `share_link.revoked` row per link), `0` for agents; `revokedInvitations`: the open invitations the human issued
   * (issue #42, plus one `invitation.revoked` row per invitation; older entries lack it).
   */
  "user.disabled": {
    kind: UserKind;
    endedSessions: number;
    revokedLinks: number;
    revokedShareLinks: number;
    revokedInvitations?: number;
  };
  "user.enabled": { kind: UserKind };
  "user.admin_granted": Empty;
  /** `revokedInvitations`: the open invitations the demoted admin issued (each also `invitation.revoked`; older entries lack it). */
  "user.admin_revoked": { revokedInvitations?: number };
  "member.added": { role: ProjectRole; invitationId?: string };
  "member.role_changed": FromTo<ProjectRole>;
  "member.removed": { role: ProjectRole };
  /** Never token, hash or label (no free text, F-75). */
  "share_link.created": { versionNumber: number; expiresAt: string };
  "share_link.revoked": Empty;
  /** `olderThan`: the time up to which expired rows were deleted. */
  "audit.pruned": { deleted: number; olderThan: string };
  /** `lockedUntil` of the first lockout of the day; `count` and `last_at` count the further ones. */
  "login.locked": { lockedUntil: string };
  "file.downloaded": FileRef;
  "download_url.issued": FileRef;
};

export type AuditDetails<A extends AuditAction = AuditAction> = AuditDetailsMap[A];

/** Target of a row: type, ID and readable reference at that time (`project/asset`, `project/asset@3`, `@handle`, prefix). */
export type AuditTarget = { type: AuditTargetType; id: string; ref: string };

/** An event as a domain function reports it; discriminated by `action`. */
export type AuditEvent<A extends AuditAction = AuditAction> = {
  [K in A]: {
    action: K;
    /** Project the event belongs to; `null` for accounts, tokens, invitations and lockouts. */
    projectId: string | null;
    target: AuditTarget | null;
    details: AuditDetailsMap[K];
  };
}[A];

/**
 * Who acts. Handle and token prefix are deliberately not in it: `recordAudit` reads them from `users` and `api_tokens`
 * when writing, so the snapshot has one source.
 */
export type AuditContext = {
  auth: AuditAuth;
  /** `users.id`; `null` for `admin` and `system`. */
  actorId: string | null;
  /** For `auth = token`, also when redeeming a presigned URL of the token. */
  tokenId: string | null;
  via: AuditVia;
  requestId: string | null;
};

/** Milliseconds from the timestamp of a UUIDv7 (the first 48 bits). */
export function idTimestamp(id: string): number {
  const hex = id.slice(0, 8) + id.slice(9, 13);
  if (!/^[0-9a-f]{12}$/i.test(hex)) throw new Error(`Not a UUIDv7: ${id}`);
  return Number.parseInt(hex, 16);
}

/**
 * The smallest UUIDv7 for a point in time (timestamp first, the rest zero). Every ID with `idTimestamp(id) >= ms` is at
 * least as large, every earlier one smaller: a time filter thus becomes a range on the primary key.
 */
export function idBoundary(ms: number): string {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms >= 2 ** 48) {
    throw new Error(`Time outside the UUIDv7 range: ${ms}`);
  }
  const hex = ms.toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-0000-0000-000000000000`;
}
