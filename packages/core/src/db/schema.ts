import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { Anchor } from "../anchors.ts";
import {
  ACCOUNT_LINK_KINDS,
  ASSET_KINDS,
  ASSET_TYPES,
  AUDIT_AUTH,
  AUDIT_VIA,
  COMMENT_STATES,
  COMMENT_SYSTEM_KINDS,
  ISSUER_KINDS,
  type OutcomeReason,
  PROJECT_COLORS,
  PROJECT_ROLES,
  type ProjectRole,
  SET_DECISIONS,
  type TokenScope,
  USER_KINDS,
  VERSION_STATUSES,
} from "../index.ts";
import type { UploadTarget } from "./uploads.ts";

// Timestamps as milliseconds, set in app code (no SQLite specialties, Postgres stays possible).
// IDs as UUIDv7 (sortable, see `newId`).
const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date());
const updatedAt = () =>
  integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date());

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  /** For login and @mentions: unique, lowercase, `[a-z0-9-]`. */
  handle: text("handle").notNull().unique(),
  name: text("name").notNull(),
  email: text("email").unique(),
  kind: text("kind", { enum: USER_KINDS }).notNull(),
  /** Argon2id in PHC format; empty for agents. */
  passwordHash: text("password_hash"),
  isAdmin: integer("is_admin", { mode: "boolean" }).notNull().default(false),
  /** Disabled: no sign-in, no valid tokens, missing from `GET /users` (ADR 0008). */
  disabledAt: integer("disabled_at", { mode: "timestamp_ms" }),
  createdAt: createdAt(),
});

/** Web sessions (ADR 0004). Only the SHA-256 of the cookie's token is stored. */
export const sessions = sqliteTable(
  "sessions",
  {
    tokenSha256: text("token_sha256").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user").on(t.userId)],
);

/**
 * API tokens for humans (CLI, MCP) and agents (F-73, F-74, ADR 0008). Only the token's SHA-256 is stored; `prefix` are
 * the first characters after `kiste_`, so a token can be recognized in lists. Empty `project_ids` means: all projects.
 */
export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    tokenSha256: text("token_sha256").notNull().unique(),
    prefix: text("prefix").notNull(),
    scopes: text("scopes", { mode: "json" }).$type<TokenScope[]>().notNull(),
    projectIds: text("project_ids", { mode: "json" }).$type<string[]>().notNull(),
    /** Empty: does not expire. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    /** Written at most once per minute (N-2: little write load). */
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (t) => [index("api_tokens_user").on(t.userId)],
);

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  /**
   * Project color (ADR 0029): a key from `PROJECT_COLORS`, checked in code like `users.kind`. The default only serves the
   * migration (SQLite requires it for `ADD COLUMN … NOT NULL`); `createProject` always assigns one explicitly.
   */
  color: text("color", { enum: PROJECT_COLORS }).notNull().default("amber"),
  archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
  /** Last `kiste sync` (ADR 0023): "in game" is current up to then; empty as long as nothing was ever reported. */
  usageSyncedAt: integer("usage_synced_at", { mode: "timestamp_ms" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * A human's membership in a project with their role (F-72, ADR 0016). No row means no access. `role` is from
 * `PROJECT_ROLES`, checked in code like `users.kind`; agents have no rows.
 */
export const projectMembers = sqliteTable(
  "project_members",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role", { enum: PROJECT_ROLES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    // The per-request query: a human's roles (`projectRolesOf`).
    index("project_members_user").on(t.userId),
  ],
);

export const assets = sqliteTable(
  "assets",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    type: text("type", { enum: ASSET_TYPES }).notNull(),
    /** true: the type follows the main file of the current version; false: set by the user. */
    typeAuto: integer("type_auto", { mode: "boolean" }).notNull().default(true),
    /** `candidate_set`: candidate set, each version is a candidate (ADR 0006). */
    kind: text("kind", { enum: ASSET_KINDS }).notNull().default("asset"),
    /**
     * Only for candidate sets: shared provenance of all candidates (e.g. workflow). It goes into each candidate's
     * provenance on creation; the candidate's own values win.
     */
    sharedProvenance: text("shared_provenance", { mode: "json" }).$type<Record<string, unknown>>(),
    /**
     * Only for candidate sets: a human's decision on the set (ADR 0020), `picked` (a candidate counts) or `none` ("None
     * fits"), `NULL` without a decision; the other four belong to it and are set then, otherwise `NULL`. The name comes
     * from the outcome of a run (ADR 0014), whose `refine` migration 0028 turned into `none`.
     */
    setOutcome: text("set_outcome", { enum: SET_DECISIONS }),
    /** Reasons from `OUTCOME_REASONS`, once per set; empty is allowed (always for `picked`). */
    setOutcomeReasons: text("set_outcome_reasons", { mode: "json" }).$type<OutcomeReason[]>(),
    /** Free text, at most `OUTCOME_NOTE_MAX_LENGTH` characters; empty is allowed. */
    setOutcomeNote: text("set_outcome_note"),
    /** Who decided; empty if the admin token acted. */
    setOutcomeBy: text("set_outcome_by").references(() => users.id),
    /** Time of the decision; a follow-up set (`provenance.derivedFrom`) must be created after it. */
    setOutcomeAt: integer("set_outcome_at", { mode: "timestamp_ms" }),
    /** Only for candidate sets (ADR 0020): the agent's favorite, a candidate of the set; empty without a favorite. */
    setFavoriteId: text("set_favorite_id").references((): AnySQLiteColumn => versions.id),
    /** Only for candidate sets: the pick, the candidate that counts (first the favorite, then a human's). */
    setPickId: text("set_pick_id").references((): AnySQLiteColumn => versions.id),
    /** Only for candidate sets: the target, the normal asset in which the pick lies as a version; immutable afterwards. */
    setTargetId: text("set_target_id").references((): AnySQLiteColumn => assets.id),
    /**
     * Only for candidate sets: the most recently created "Picked: … instead of …" thread, since ADR 0021 on the pick's
     * candidate (older ones are on the pick's version in the target).
     */
    setPickThreadId: text("set_pick_thread_id").references((): AnySQLiteColumn => comments.id),
    /**
     * Only for candidate sets: raw material (ADR 0021). The agent first builds the asset from a candidate; Kiste never
     * copies a candidate into the target, and the agent reports every built version with `set_built`. Fixed on creation
     * (or inherited from the predecessors), immutable afterwards; always false for assets.
     */
    setRaw: integer("set_raw", { mode: "boolean" }).notNull().default(false),
    currentVersionId: text("current_version_id").references((): AnySQLiteColumn => versions.id),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    /**
     * In the trash since (ADR 0024); then `archived_at` is set too. After `KISTE_TRASH_DAYS` Kiste clears it away.
     */
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    /** Who put it in the trash; empty for the admin token. */
    deletedBy: text("deleted_by").references(() => users.id),
    /** Deletion suggestion (ADR 0024): since when, by whom (empty for the admin token) and why; empty without a suggestion. */
    deletionSuggestedAt: integer("deletion_suggested_at", { mode: "timestamp_ms" }),
    deletionSuggestedBy: text("deletion_suggested_by").references(() => users.id),
    deletionSuggestionReason: text("deletion_suggestion_reason"),
    /** "Needed for" (ADR 0028): purpose outside the game, since when, by whom (empty for the admin token); empty without. */
    neededFor: text("needed_for"),
    neededAt: integer("needed_at", { mode: "timestamp_ms" }),
    neededBy: text("needed_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("assets_project_slug").on(t.projectId, t.slug),
    index("assets_created").on(t.createdAt),
    index("assets_updated").on(t.updatedAt),
    index("assets_type").on(t.type),
    // The trash and the cleanup after the deadline read only the few deleted ones.
    index("assets_deleted").on(t.deletedAt).where(sql`${t.deletedAt} IS NOT NULL`),
    // Open rejections: is the rejected version still the current one of its asset?
    index("assets_current_version").on(t.currentVersionId),
    // Decided sets: feedback and inbox find the few sets with a decision without reading all assets.
    index("assets_set_outcome").on(t.setOutcomeAt).where(sql`${t.setOutcome} IS NOT NULL`),
    // Superseded sets (ADR 0020): the inbox looks for a later set with the same target per waiting set.
    index("assets_set_target")
      .on(t.setTargetId, t.createdAt)
      .where(sql`${t.setTargetId} IS NOT NULL`),
    // Foreign-key lookups when versions and comments are deleted (ADR 0035): without them deleting a project with
    // thousands of versions scans the table once per deleted row.
    index("assets_set_favorite").on(t.setFavoriteId).where(sql`${t.setFavoriteId} IS NOT NULL`),
    index("assets_set_pick").on(t.setPickId).where(sql`${t.setPickId} IS NOT NULL`),
    index("assets_set_pick_thread")
      .on(t.setPickThreadId)
      .where(sql`${t.setPickThreadId} IS NOT NULL`),
  ],
);

export const versions = sqliteTable(
  "versions",
  {
    id: text("id").primaryKey(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    number: integer("number").notNull(),
    note: text("note").notNull().default(""),
    status: text("status", { enum: VERSION_STATUSES }).notNull().default("draft"),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    provenance: text("provenance", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    /**
     * Prompt for the full-text index, derived from `metadata.auto.generator.prompt` and `provenance.prompt`
     * (`searchPromptOf`): the index reads it instead of parsing the metadata including `auto.raw` (with ComfyUI the whole
     * workflow), and a set uses it to check cheaply whether a candidate brings a new prompt.
     */
    searchPrompt: text("search_prompt").notNull().default(""),
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("versions_asset_number").on(t.assetId, t.number),
    // Open feedback: an actor's own versions, with the status the rejected ones right away.
    index("versions_created_by").on(t.createdBy, t.status),
    // Does another candidate of the set have the same prompt? (`setPromptsChanged`), without reading the rows.
    index("versions_asset_prompt").on(t.assetId, t.searchPrompt),
  ],
);

export const blobs = sqliteTable("blobs", {
  sha256: text("sha256").primaryKey(),
  size: integer("size").notNull(),
  mime: text("mime").notNull(),
  createdAt: createdAt(),
});

/**
 * Who uploaded a blob (#34, ADR 0008 amendment): an uploader may read and attach it by its SHA-256 before any version
 * of a project they can read references it. One row per user and blob; the admin token has no user and reads every
 * blob anyway. Rows stay when a version references the blob: the reference grants the same.
 */
export const blobUploaders = sqliteTable(
  "blob_uploaders",
  {
    sha256: text("sha256")
      .notNull()
      .references(() => blobs.sha256),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.sha256] })],
);

/**
 * The API token a blob was uploaded with (review of #66/#71): a token restricted to projects reads, of its user's
 * uploads, only those made with itself. Sessions and the admin token have no row here; `blob_uploaders` holds the user.
 */
export const blobTokenUploaders = sqliteTable(
  "blob_token_uploaders",
  {
    sha256: text("sha256")
      .notNull()
      .references(() => blobs.sha256),
    tokenId: text("token_id")
      .notNull()
      .references(() => apiTokens.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.tokenId, t.sha256] })],
);

export const versionFiles = sqliteTable(
  "version_files",
  {
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    path: text("path").notNull(),
    blobSha256: text("blob_sha256")
      .notNull()
      .references(() => blobs.sha256),
    role: text("role", { enum: ["main", "extra"] }).notNull(),
    /**
     * The type this reference's creator declared (normalized like `blobs.mime`), not that of whoever uploaded the same
     * bytes first (#31). The default only serves migration 0038; every insert sets it.
     */
    mime: text("mime").notNull().default("application/octet-stream"),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.path] }),
    index("version_files_blob").on(t.blobSha256),
  ],
);

export const renditions = sqliteTable(
  "renditions",
  {
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    kind: text("kind").notNull(),
    blobSha256: text("blob_sha256")
      .notNull()
      .references(() => blobs.sha256),
    /**
     * `generated`: made by the server from the main file; `uploaded`: supplied by whoever uploads (agent, CLI, REST);
     * `viewer`: a still the web UI's 3D viewer rendered for a model without a supplied thumbnail (ADR 0034). A supplied
     * rendition replaces a viewer-made one of the same kind.
     */
    source: text("source", { enum: ["generated", "uploaded", "viewer"] }).notNull(),
    /** Like `version_files.mime`: the type declared for this rendition (#31). */
    mime: text("mime").notNull().default("application/octet-stream"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.kind] }),
    index("renditions_blob").on(t.blobSha256),
  ],
);

export const tags = sqliteTable("tags", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
});

export const assetTags = sqliteTable(
  "asset_tags",
  {
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id),
  },
  (t) => [primaryKey({ columns: [t.assetId, t.tagId] }), index("asset_tags_tag").on(t.tagId)],
);

/** Single values of the server, e.g. the hash of the automatically generated admin token. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/** Background jobs (F-80), e.g. thumbnails. `ref` points to the affected object, usually a version. */
export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    ref: text("ref"),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    status: text("status", { enum: ["pending", "running", "done", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAfter: integer("run_after", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    lockedUntil: integer("locked_until", { mode: "timestamp_ms" }),
    /** Technical message of the last error, for logs; older rows have only this, in German. */
    error: text("error"),
    /** The last error as a code with parameters (`JOB_ERROR_CODES`, ADR 0011); the web UI translates it. */
    errorCode: text("error_code"),
    errorParams: text("error_params", { mode: "json" }).$type<Record<string, string | number>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("jobs_due").on(t.status, t.runAfter), index("jobs_ref").on(t.ref, t.type)],
);

/**
 * Comments on versions (F-50, F-51). Replies hang on a root comment (one level) and have no state of their own (`state`
 * empty). Author and `resolved_by` are empty if the admin token acts.
 */
export const comments = sqliteTable(
  "comments",
  {
    id: text("id").primaryKey(),
    /** Denormalized from the version, so lists and counters per asset need no join. */
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    parentId: text("parent_id").references((): AnySQLiteColumn => comments.id),
    authorId: text("author_id").references(() => users.id),
    /** Markdown, at most `COMMENT_MAX_LENGTH` characters. */
    body: text("body").notNull(),
    /**
     * Place on the version (F-53, ADR 0013), JSON per `AnchorSchema`; empty: without a place, like all older comments.
     * Only root comments carry one, and it never changes afterwards.
     */
    anchor: text("anchor", { mode: "json" }).$type<Anchor>(),
    state: text("state", { enum: COMMENT_STATES }),
    resolvedBy: text("resolved_by").references(() => users.id),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
    /** Version that fixes the comment; belongs to the same asset. */
    resolvedInVersionId: text("resolved_in_version_id").references(() => versions.id),
    /**
     * Last reopening (root comments only); counts as a change of the thread in open feedback, except for whoever
     * reopened it.
     */
    reopenedAt: integer("reopened_at", { mode: "timestamp_ms" }),
    /** Who last reopened; empty for the admin token and for older rows (unknown). */
    reopenedBy: text("reopened_by").references(() => users.id),
    createdAt: createdAt(),
    /** Last change of the text; empty while it is unchanged. */
    editedAt: integer("edited_at", { mode: "timestamp_ms" }),
    /** Who last changed the text; empty for the admin token and for older rows (unknown). */
    editedBy: text("edited_by").references(() => users.id),
    /** Written by the server, not typed by its author (S-15), per `COMMENT_SYSTEM_KINDS`; empty for user comments. */
    system: text("system", { enum: COMMENT_SYSTEM_KINDS }),
  },
  (t) => [
    index("comments_asset").on(t.assetId, t.createdAt),
    index("comments_open").on(t.state, t.assetId),
    index("comments_parent").on(t.parentId),
    // Foreign-key lookups when versions are deleted (ADR 0035).
    index("comments_version").on(t.versionId),
    index("comments_resolved_in")
      .on(t.resolvedInVersionId)
      .where(sql`${t.resolvedInVersionId} IS NOT NULL`),
  ],
);

/**
 * History of a version's status changes (F-52): every change to another status with actor, time and optional reason.
 * The actor is empty if the admin token acts. `from`/`to` are called `from_status`/`to_status` in SQL, because `from`
 * and `to` are keywords.
 */
export const statusChanges = sqliteTable(
  "status_changes",
  {
    id: text("id").primaryKey(),
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    /** Denormalized from the version, so an asset's history needs no join. */
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    from: text("from_status", { enum: VERSION_STATUSES }).notNull(),
    to: text("to_status", { enum: VERSION_STATUSES }).notNull(),
    /** At most `STATUS_REASON_MAX_LENGTH` characters; empty if none was given. */
    reason: text("reason"),
    actorId: text("actor_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("status_changes_version").on(t.versionId, t.createdAt),
    index("status_changes_asset").on(t.assetId, t.createdAt),
  ],
);

/**
 * Which version a project's consumer (the game) uses (F-15, ADR 0023): one row per path in `kiste.json` while it is
 * reported. `until` empty means "in game"; if the path drops out of the list or points to another version, the row gets
 * `until` and a new one begins. `modified`: the file in the repo differs from the version.
 */
export const usage = sqliteTable(
  "usage",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    /** Denormalized from the version: state per asset without a join. */
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    path: text("path").notNull(),
    /** The consumer whose list the row belongs to (ADR 0026); rows from before ADR 0026 are called `default`. */
    consumer: text("consumer").notNull().default("default"),
    modified: integer("modified", { mode: "boolean" }).notNull().default(false),
    since: integer("since", { mode: "timestamp_ms" }).notNull(),
    until: integer("until", { mode: "timestamp_ms" }),
  },
  (t) => [
    // Per consumer a path points to at most one version at a time.
    uniqueIndex("usage_open_path")
      .on(t.projectId, t.consumer, t.path)
      .where(sql`${t.until} IS NULL`),
    index("usage_asset").on(t.assetId, t.until),
    // Foreign-key lookups when versions are deleted (ADR 0035).
    index("usage_version").on(t.versionId),
  ],
);

/**
 * A human's last pass through a project (ADR 0025, "New means: since your last pass"): one row per human and project.
 * An asset that changed after `seen_at` and is not judged is "new" for them; without a row everything not judged is new.
 * `seen_at` never goes backwards (`setProjectSeen`).
 */
export const projectSeen = sqliteTable(
  "project_seen",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    seenAt: integer("seen_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.projectId] })],
);

/**
 * Candidates of a candidate set (F-20–F-22, ADR 0006): exactly one row per version of a set, after keeping with the
 * version of an asset of its own that came from it and, since it was favorite or pick, with its version in the set's
 * target (ADR 0020); in a raw set (ADR 0021) only since the agent reported it with `set_built`.
 */
export const candidates = sqliteTable(
  "candidates",
  {
    versionId: text("version_id")
      .primaryKey()
      .references(() => versions.id),
    /**
     * "Kept as" (ADR 0020): the first version of the asset of its own created when keeping (`POST …/promote`,
     * `new-asset`). Older promotions into an asset other than the target are here too.
     */
    promotedVersionId: text("promoted_version_id").references(() => versions.id),
    /** Time of keeping, also `created_at` of the created version. */
    promotedAt: integer("promoted_at", { mode: "timestamp_ms" }),
    /** Who kept it; empty for the admin token and for older rows (unknown). */
    promotedBy: text("promoted_by").references(() => users.id),
    /**
     * The candidate's version in its set's target (ADR 0020): since it was favorite or pick for the first time; if it
     * becomes that again, this version becomes current again instead of a second one being created. In raw sets
     * (ADR 0021) only the agent sets it with `set_built`; if it reports the same version for another candidate of the
     * same set, it moves there.
     */
    targetVersionId: text("target_version_id").references(() => versions.id),
  },
  (t) => [
    // A version belongs to at most one candidate (ADR 0021); `set_built` checks this beforehand (`version_taken`).
    uniqueIndex("candidates_target_version")
      .on(t.targetVersionId)
      .where(sql`${t.targetVersionId} IS NOT NULL`),
    // Foreign-key lookups when versions are deleted (ADR 0035).
    index("candidates_promoted_version")
      .on(t.promotedVersionId)
      .where(sql`${t.promotedVersionId} IS NOT NULL`),
  ],
);

/** Resolved @mentions of a comment; unknown handles stay plain text. */
export const commentMentions = sqliteTable(
  "comment_mentions",
  {
    commentId: text("comment_id")
      .notNull()
      .references(() => comments.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.commentId, t.userId] }),
    index("comment_mentions_user").on(t.userId),
  ],
);

/**
 * Stable integer per asset as `rowid` in the full-text index `asset_fts` (FTS5, see migration 0005).
 * This keeps index updates O(log n) even with many assets.
 */
export const searchDocs = sqliteTable("search_docs", {
  id: integer("id").primaryKey(),
  assetId: text("asset_id")
    .notNull()
    .unique()
    .references(() => assets.id),
});

/**
 * Upload intents (F-61, ADR 0009): what becomes of the file that arrives once without authentication via a presigned
 * URL. It is the main file of a new version with `path`, note, metadata, provenance and supplied renditions (already
 * uploaded blobs). Issuers are the kind of authentication (`issuer_kind`), the user (empty for the admin token) and the
 * token they created the intent with (empty for session and admin token) or the session (`session_ref`, ADR 0009); on
 * redemption their rights at that time count, and if these do not match, the intent is invalid. Redeeming sets
 * `used_at` when it creates the version, and `version_id` in the same transaction: so whoever lost the response to the
 * upload learns on a second `PUT` (`url_used`) which version was created.
 */
export const uploadIntents = sqliteTable(
  "upload_intents",
  {
    id: text("id").primaryKey(),
    target: text("target", { mode: "json" }).$type<UploadTarget>().notNull(),
    path: text("path").notNull(),
    /** Empty: the upload's Content-Type, otherwise `application/octet-stream`. */
    mime: text("mime"),
    note: text("note").notNull().default(""),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    provenance: text("provenance", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    renditions: text("renditions", { mode: "json" })
      .$type<{ kind: string; sha256: string }[]>()
      .notNull(),
    issuerKind: text("issuer_kind", { enum: ISSUER_KINDS }).notNull(),
    issuedBy: text("issued_by").references(() => users.id),
    tokenId: text("token_id").references(() => apiTokens.id),
    /**
     * Issued via a session: the session it was issued with (derived from its hash, `getSession(…).ref`); empty otherwise,
     * and for intents created before this column existed, which therefore no longer apply (ADR 0009).
     */
    sessionRef: text("session_ref"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    usedAt: integer("used_at", { mode: "timestamp_ms" }),
    /** The created version or candidate; empty while unused, and for intents used before this column existed. */
    versionId: text("version_id").references(() => versions.id),
    createdAt: createdAt(),
  },
  // Foreign-key lookups when versions are deleted (ADR 0035).
  (t) => [index("upload_intents_version").on(t.versionId).where(sql`${t.versionId} IS NOT NULL`)],
);

/**
 * Responses for `Idempotency-Key` (ADR 0011): at most one row per actor, route and key. While the first request runs,
 * the response is missing (`response_status` empty) and `claim` identifies this run; afterwards the response of the
 * successful request is here, for 24 hours. Failed requests leave no row. The response contains no secrets: the route
 * derives presigned URLs anew on a repetition.
 */
export const idempotencyKeys = sqliteTable(
  "idempotency_keys",
  {
    /** `admin`, `user:<id>` (session) or `token:<user>:<token>`. */
    actor: text("actor").notNull(),
    /** Method and registered path of the route, as in the scope table. */
    route: text("route").notNull(),
    key: text("key").notNull(),
    claim: text("claim").notNull(),
    /** SHA-256 over method, path and body of the first request; set with the response. */
    fingerprint: text("fingerprint"),
    responseStatus: integer("response_status"),
    responseBody: text("response_body", { mode: "json" }).$type<unknown>(),
    /** Expiry of the response, for a running request of its claim. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.actor, t.route, t.key] }),
    index("idempotency_keys_expires").on(t.expiresAt),
  ],
);

/**
 * Audit log (F-75, ADR 0018): append-only, one row per change or per condensed access. Deliberately without foreign
 * keys, not even to `users`: the log survives the deletion of its targets (F-94) and keeps handle, prefix and reference
 * as they were at the time. Written and read only in `db/audit.ts`; no domain logic reads the table. `created_at` is the
 * ID's timestamp, so time filters go via ID bounds (no index on `created_at`).
 */
export const auditEvents = sqliteTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /** Code from `AUDIT_ACTIONS`. */
    action: text("action").notNull(),
    auth: text("auth", { enum: AUDIT_AUTH }).notNull(),
    /** User and handle at the time; empty for `admin` and `system` (the handle too if the user did not exist). */
    actorId: text("actor_id"),
    actorHandle: text("actor_handle"),
    /** For `auth = token`: the token and its prefix at the time. */
    tokenId: text("token_id"),
    tokenPrefix: text("token_prefix"),
    via: text("via", { enum: AUDIT_VIA }).notNull().default("direct"),
    /** Denormalized; empty for events without a project (accounts, tokens, lockouts). */
    projectId: text("project_id"),
    targetType: text("target_type"),
    targetId: text("target_id"),
    targetRef: text("target_ref"),
    details: text("details", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    requestId: text("request_id"),
    /** Condensing, accesses only: number of accesses in the window and time of the last one. */
    count: integer("count").notNull().default(1),
    lastAt: integer("last_at", { mode: "timestamp_ms" }),
    /** Accesses only: key of the window (`recordAccess`). */
    dedupeKey: text("dedupe_key"),
    /** Expiry after the class's retention; empty means unlimited. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("audit_project").on(t.projectId, t.id),
    index("audit_actor").on(t.actorId, t.id),
    index("audit_target").on(t.targetType, t.targetId, t.id),
    index("audit_action").on(t.action, t.id),
    uniqueIndex("audit_dedupe").on(t.dedupeKey).where(sql`${t.dedupeKey} IS NOT NULL`),
    index("audit_expires").on(t.expiresAt).where(sql`${t.expiresAt} IS NOT NULL`),
  ],
);

/**
 * One-time links for accounts (F-71, ADR 0017): invitation (`invite`) and password reset (`reset`, only with `user_id`).
 * Only the token's SHA-256 is stored. The status is never stored but derived from `used_at`, `revoked_at` and
 * `expires_at`. Deliberately without `is_admin` and `handle`: a link carries neither admin rights nor a preassigned name.
 */
export const accountLinks = sqliteTable(
  "account_links",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ACCOUNT_LINK_KINDS }).notNull(),
    tokenSha256: text("token_sha256").notNull().unique(),
    /** Only `reset`: the account. */
    userId: text("user_id").references(() => users.id),
    /** Issuer; empty for the admin token. */
    createdBy: text("created_by").references(() => users.id),
    /** For the admin list; the recipient never sees it. */
    note: text("note").notNull().default(""),
    /** Only `invite`: prefilled name. */
    suggestedName: text("suggested_name"),
    /** Only `invite`: checked project IDs with role. */
    memberships: text("memberships", { mode: "json" })
      .$type<{ projectId: string; role: ProjectRole }[]>()
      .notNull()
      .default([]),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    usedAt: integer("used_at", { mode: "timestamp_ms" }),
    /** `invite`: the new user; `reset`: the same account. */
    usedBy: text("used_by").references(() => users.id),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("account_links_user").on(t.userId),
    index("account_links_expires").on(t.expiresAt),
    check("account_links_kind_user", sql`(kind = 'reset') = (user_id IS NOT NULL)`),
  ],
);

/**
 * Guest links (F-76, ADR 0019): an expiring capability for **one** frozen version of an asset, view only. Only the
 * token's SHA-256 is stored. Whether a link is valid is derived anew on every request (`resolveShareLink`): only
 * revocation and expiry are in the row; the creator's role and archive state are never stored. `asset_id` and
 * `version_id` are real foreign keys; a board as target would later be another nullable column.
 */
export const shareLinks = sqliteTable(
  "share_links",
  {
    id: text("id").primaryKey(),
    tokenSha256: text("token_sha256").notNull().unique(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    /** The frozen version; belongs to `asset_id` (resolution checks it again). */
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    /** The creator's private note, at most `SHARE_LINK_LABEL_MAX_LENGTH` characters; never sent to guests. */
    label: text("label").notNull().default(""),
    /**
     * What guests see, frozen when the human creates the link (#22): the asset's name and type then, and the supplied
     * renditions of the allowed kinds (`SHARED_RENDITION_KINDS`) by kind. A later rename or a rendition attached
     * afterwards does not reach guests; generated renditions (made by the server from the frozen main file) are read
     * live. The defaults only serve migration 0039, which fills existing links with the state at migration time.
     */
    assetName: text("asset_name").notNull().default(""),
    assetType: text("asset_type", { enum: ASSET_TYPES }).notNull().default("other"),
    renditions: text("renditions", { mode: "json" })
      .$type<Record<string, { sha256: string; mime: string }>>()
      .notNull()
      .default({}),
    /** Always a human with a session. */
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    /** Empty only if the admin token disabled an account and revoked its links along the way. */
    revokedBy: text("revoked_by").references(() => users.id),
    /** Last valid access by a guest, written at most once per minute (N-2). */
    lastAccessedAt: integer("last_accessed_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("share_links_asset").on(t.assetId, t.createdAt),
    // Foreign-key lookups when versions are deleted (ADR 0035).
    index("share_links_version").on(t.versionId),
  ],
);
