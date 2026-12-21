// Projects, assets, blobs and versions.
// ponytail: synchronous, because better-sqlite3 only knows synchronous transactions; make it async for Postgres (P2).
import { isDeepStrictEqual } from "node:util";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  or,
  sql,
} from "drizzle-orm";
import { checkChecks } from "../checks-schema.ts";
import {
  type AssetKind,
  type AssetType,
  type AuditContext,
  DomainError,
  deriveAssetType,
  LIST_THUMBNAIL_KIND,
  newId,
  nextProjectColor,
  normalizeMime,
  type ProjectColor,
  slugify,
  type VersionStatus,
} from "../index.ts";
import type { ModelOrientation } from "../model-orientation.ts";
import { checkModelOrientation, parseModelOrientation } from "../model-orientation-schema.ts";
import type { SpriteSheet } from "../spritesheet.ts";
import { checkMetadata, parseSpriteSheet, SpriteSheetSchema } from "../spritesheet-schema.ts";
import { assetTarget, projectTarget, recordAudit, versionTarget } from "./audit.ts";
import { openCommentsOf } from "./comments.ts";
import type { Conn } from "./index.ts";
import {
  assets,
  blobs,
  blobTokenUploaders,
  blobUploaders,
  candidates,
  comments,
  projects,
  renditions,
  users,
  versionFiles,
  versions,
} from "./schema.ts";
import { indexAsset, setAssetTags, setPromptsChanged, tagsOf } from "./search.ts";
import { type AssetUsage, usageOf } from "./usage.ts";
import { type UserRef, userRefLookup } from "./users.ts";

/** First free slug: `base`, `base-2`, `base-3`, … */
function freeSlug(base: string, taken: (slug: string) => boolean): string {
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!taken(slug)) return slug;
  }
}

function checkSlug(slug: string, taken: boolean) {
  if (slugify(slug) !== slug) throw new DomainError("invalid", `Invalid slug "${slug}"`);
  if (taken) throw new DomainError("conflict", `Slug "${slug}" is already taken`);
}

/**
 * Archive filter for lists: only active, only archived or all. `trash` (assets only, ADR 0024): the trash; assets in it
 * are archived too, but appear neither under `archived` nor under `all`.
 */
export type ArchiveFilter = "active" | "archived" | "all" | "trash";

function archiveCondition(
  column: typeof projects.archivedAt | typeof assets.archivedAt,
  filter: ArchiveFilter,
) {
  if (filter === "active") return isNull(column);
  if (filter === "archived") return isNotNull(column);
  return undefined;
}

/** Like `archiveCondition` for assets, with the trash (ADR 0024). */
function assetArchiveCondition(filter: ArchiveFilter) {
  if (filter === "trash") return isNotNull(assets.deletedAt);
  return and(archiveCondition(assets.archivedAt, filter), isNull(assets.deletedAt));
}

// ---------------------------------------------------------------- Projects

export type Project = typeof projects.$inferSelect;

/** A slug is taken if a project carries it or it is a project's ID: a project is identified unambiguously. */
const projectSlugTaken = (db: Conn, slug: string) =>
  db
    .select({ id: projects.id })
    .from(projects)
    .where(or(eq(projects.slug, slug), eq(projects.id, slug)))
    .get() !== undefined;

/**
 * Project by ID or slug, the ID first (ADR 0016): if a slug once equaled another project's ID, `authorize` and handlers
 * would otherwise hit different projects.
 */
const findProject = (db: Conn, idOrSlug: string) =>
  db.select().from(projects).where(eq(projects.id, idOrSlug)).get() ??
  db.select().from(projects).where(eq(projects.slug, idOrSlug)).get();

/**
 * What applies when a new project's slug is already taken: `suffix` (web UI) takes the first free one with an appended
 * number for a slug from the name (`moonbase-2`); a given one gives 409 `conflict`. `fail` (agents, ADR 0020) gives 409
 * `slug_taken` for both, with the existing project in `details.project` (`id`, `slug`, `name`): so an agent in a new
 * session recognizes that the project already exists.
 */
export type TakenSlug = "suffix" | "fail";

/**
 * `color`: if omitted, the next free palette color (`nextProjectColor`) across all projects, archived ones included
 * (ADR 0029). `audit`: the actor's context; then `project.created` is in the audit log, in the same transaction.
 * `takenSlug`: see `TakenSlug`, default `suffix`.
 */
export function createProject(
  db: Conn,
  input: { name: string; slug?: string; description?: string; color?: ProjectColor },
  audit?: AuditContext,
  options: { takenSlug?: TakenSlug } = {},
) {
  return db.transaction((tx) => {
    const wanted = input.slug ?? slugify(input.name);
    // The project the slug would hit as a reference (an ID first, like `getProject`): the agent continues with it.
    const existing = options.takenSlug === "fail" ? findProject(tx, wanted) : undefined;
    if (existing) {
      throw new DomainError(
        "conflict",
        `Slug "${wanted}" is already taken: project "${existing.name}" (${existing.slug})`,
        "slug_taken",
        { project: { id: existing.id, slug: existing.slug, name: existing.name } },
      );
    }
    const slug = input.slug ?? freeSlug(wanted, (s) => projectSlugTaken(tx, s));
    if (input.slug) checkSlug(slug, projectSlugTaken(tx, slug));
    const color =
      input.color ??
      nextProjectColor(
        tx
          .select({ color: projects.color })
          .from(projects)
          .all()
          .map((p) => p.color),
      );
    const project = tx
      .insert(projects)
      .values({ id: newId(), slug, name: input.name, description: input.description ?? "", color })
      .returning()
      .get();
    recordAudit(tx, audit, () => ({
      action: "project.created",
      ...projectTarget(tx, project.id),
      details: { name: project.name, slug: project.slug },
    }));
    return project;
  });
}

/**
 * Project by ID or slug (an ID wins). With `allowed` (allowed project IDs of a restricted token, ADR 0008) another
 * project counts as not found, with the same message, so nothing leaks about other projects.
 */
export function getProject(db: Conn, idOrSlug: string, allowed?: readonly string[]): Project {
  const project = findProject(db, idOrSlug);
  if (!project || (allowed && !allowed.includes(project.id))) {
    throw new DomainError("not_found", "Project not found");
  }
  return project;
}

/** Projects by name; `ids` limits to these (allowed projects of a token). */
export function listProjects(
  db: Conn,
  filter: { archive?: ArchiveFilter; ids?: readonly string[] } = {},
): Project[] {
  return db
    .select()
    .from(projects)
    .where(
      and(
        archiveCondition(projects.archivedAt, filter.archive ?? "active"),
        filter.ids ? inArray(projects.id, [...filter.ids]) : undefined,
      ),
    )
    .orderBy(projects.name)
    .all();
}

/** What a route refers to: project (ID or slug), asset, candidate set or comment. */
export type ProjectBound = "project" | "asset" | "candidate_set" | "comment";

/**
 * ID of the project the object belongs to, or `undefined` if the object does not exist. Basis of the project restriction
 * of tokens (ADR 0008); a candidate set is just an asset of kind `candidate_set`.
 */
export function owningProjectId(db: Conn, kind: ProjectBound, id: string): string | undefined {
  if (kind === "project") return findProject(db, id)?.id;
  if (kind === "comment") {
    return db
      .select({ projectId: assets.projectId })
      .from(comments)
      .innerJoin(assets, eq(assets.id, comments.assetId))
      .where(eq(comments.id, id))
      .get()?.projectId;
  }
  return db
    .select({ projectId: assets.projectId })
    .from(assets)
    .where(
      and(
        eq(assets.id, id),
        kind === "candidate_set" ? eq(assets.kind, "candidate_set") : undefined,
      ),
    )
    .get()?.projectId;
}

/** Name, slug, type or color as `{ from, to }`, only the fields from `keys` whose value changes. */
function changedFields<T, K extends keyof T>(before: T, patch: Partial<T>, keys: readonly K[]) {
  const changed: { [P in K]?: { from: T[P]; to: T[P] } } = {};
  for (const key of keys) {
    const to = patch[key];
    if (to !== undefined && to !== before[key])
      changed[key] = { from: before[key], to: to as T[K] };
  }
  return changed;
}

/** Whether `patch` changes the description; the audit log then only has `description: true`, never the text. */
const descriptionChanged = (before: { description: string }, patch: { description?: string }) =>
  patch.description !== undefined && patch.description !== before.description;

/**
 * Changes name, slug, description or color. `audit`: `project.updated` with the changed fields; if no value changes,
 * nothing goes into the audit log.
 */
export function updateProject(
  db: Conn,
  idOrSlug: string,
  patch: { name?: string; slug?: string; description?: string; color?: ProjectColor },
  audit?: AuditContext,
): Project {
  return db.transaction((tx) => {
    const project = getProject(tx, idOrSlug);
    if (patch.slug !== undefined && patch.slug !== project.slug) {
      checkSlug(patch.slug, projectSlugTaken(tx, patch.slug));
    }
    if (Object.keys(patch).length === 0) return project;
    const updated = tx
      .update(projects)
      .set(patch)
      .where(eq(projects.id, project.id))
      .returning()
      .get();
    const changed = changedFields(project, patch, ["name", "slug", "color"] as const);
    const description = descriptionChanged(project, patch);
    if (Object.keys(changed).length > 0 || description) {
      recordAudit(tx, audit, () => ({
        action: "project.updated",
        ...projectTarget(tx, project.id),
        details: { ...changed, ...(description ? { description: true as const } : {}) },
      }));
    }
    return updated;
  });
}

/**
 * Archives a project or brings it back; `archived_at` is set anew on every call. `audit`: `project.archived` or
 * `project.unarchived`, only when the state changes.
 */
export function setProjectArchived(
  db: Conn,
  idOrSlug: string,
  archived: boolean,
  audit?: AuditContext,
): Project {
  return db.transaction((tx) => {
    const project = getProject(tx, idOrSlug);
    const updated = tx
      .update(projects)
      .set({ archivedAt: archived ? new Date() : null })
      .where(eq(projects.id, project.id))
      .returning()
      .get();
    if ((project.archivedAt !== null) !== archived) {
      recordAudit(tx, audit, () => ({
        action: archived ? "project.archived" : "project.unarchived",
        ...projectTarget(tx, project.id),
        details: {},
      }));
    }
    return updated;
  });
}

// ---------------------------------------------------------------- Assets

const assetSlugTaken = (db: Conn, projectId: string, slug: string) =>
  db
    .select({ id: assets.id })
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.slug, slug)))
    .get() !== undefined;

/** Asset with project slug and status/number of the current version. */
const assetSelect = (db: Conn) =>
  db
    .select({
      ...getTableColumns(assets),
      projectSlug: projects.slug,
      status: versions.status,
      currentVersion: versions.number,
    })
    .from(assets)
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .leftJoin(versions, eq(versions.id, assets.currentVersionId));

type AssetRow = NonNullable<ReturnType<ReturnType<typeof assetSelect>["get"]>>;
/** Deletion suggestion (ADR 0024): since when, by whom (`null` for the admin token) and why. */
export type DeletionSuggestion = { at: Date; by: UserRef | null; reason: string };
/** "Needed for" (ADR 0028): purpose, since when, by whom (`null` for the admin token). */
export type Needed = { purpose: string; at: Date; by: UserRef | null };
/**
 * `openComments`: number of open root comments across all versions; `usage`: "in game" (ADR 0023);
 * `deletionSuggestion`: `null` without a suggestion; `needed`: `null` without "needed for".
 */
export type Asset = AssetRow & {
  tags: string[];
  openComments: number;
  usage: AssetUsage;
  deletionSuggestion: DeletionSuggestion | null;
  needed: Needed | null;
};

const NEVER_USED: AssetUsage = { state: "never", versions: [], modified: false };

/** Tags and comment counters for a whole page, one query each. */
function withDetails(db: Conn, rows: AssetRow[]): Asset[] {
  const ids = rows.map((r) => r.id);
  const tags = tagsOf(db, ids);
  const open = openCommentsOf(db, ids);
  const used = usageOf(db, ids);
  const userOf = userRefLookup(
    db,
    rows.flatMap((r) => [r.deletionSuggestedBy, r.neededBy]),
  );
  return rows.map((r) => ({
    ...r,
    tags: tags.get(r.id) ?? [],
    openComments: open.get(r.id) ?? 0,
    usage: used.get(r.id) ?? NEVER_USED,
    deletionSuggestion: r.deletionSuggestedAt
      ? {
          at: r.deletionSuggestedAt,
          by: userOf(r.deletionSuggestedBy),
          reason: r.deletionSuggestionReason ?? "",
        }
      : null,
    needed:
      r.neededFor !== null && r.neededAt
        ? { purpose: r.neededFor, at: r.neededAt, by: userOf(r.neededBy) }
        : null,
  }));
}

export function getAsset(db: Conn, id: string): Asset {
  const [asset] = withDetails(db, assetSelect(db).where(eq(assets.id, id)).all());
  if (!asset) throw new DomainError("not_found", "Asset not found");
  return asset;
}

/** Several assets by ID, e.g. for search hits. */
export function assetsByIds(db: Conn, ids: string[]): Map<string, Asset> {
  if (ids.length === 0) return new Map();
  return new Map(
    withDetails(db, assetSelect(db).where(inArray(assets.id, ids)).all()).map((a) => [a.id, a]),
  );
}

/** SHA-256 of the current version's list thumbnail per asset; assets without a thumbnail are missing. */
export function thumbnailsOf(db: Conn, assetIds: string[]): Map<string, string> {
  if (assetIds.length === 0) return new Map();
  const rows = db
    .select({ assetId: assets.id, sha256: renditions.blobSha256 })
    .from(assets)
    .innerJoin(
      renditions,
      and(
        eq(renditions.versionId, assets.currentVersionId),
        eq(renditions.kind, LIST_THUMBNAIL_KIND),
      ),
    )
    .where(inArray(assets.id, assetIds))
    .all();
  return new Map(rows.map((r) => [r.assetId, r.sha256]));
}

/**
 * The grid (`metadata.spritesheet`) of the current version per asset, one query for all; like `thumbnailsOf` via
 * `current_version_id`. Only valid grids, as stored (without resolved defaults).
 */
export function spriteSheetsOf(db: Conn, assetIds: string[]): Map<string, SpriteSheet> {
  if (assetIds.length === 0) return new Map();
  const rows = db
    .select({
      assetId: assets.id,
      // Guarded with `json_valid`: JSON nested deeper than SQLite's limit (1000) would make `json_extract` throw and the
      // whole list fail (S-18 of #8); such a row simply has no grid.
      sheet: sql<
        string | null
      >`CASE WHEN json_valid(${versions.metadata}) THEN json_extract(${versions.metadata}, '$.spritesheet') END`,
    })
    .from(assets)
    .innerJoin(versions, eq(versions.id, assets.currentVersionId))
    .where(
      and(
        inArray(assets.id, assetIds),
        sql`CASE WHEN json_valid(${versions.metadata}) THEN json_type(${versions.metadata}, '$.spritesheet') END = 'object'`,
      ),
    )
    .all();
  const result = new Map<string, SpriteSheet>();
  for (const row of rows) {
    const parsed = SpriteSheetSchema.safeParse(row.sheet === null ? null : JSON.parse(row.sheet));
    if (parsed.success) result.set(row.assetId, parsed.data);
  }
  return result;
}

/**
 * Creator of the current version per asset, one query for all (candidate sets: `setCreatorsOf`); `null` without a
 * version or if it was created without a user (admin token).
 */
export function currentCreatorsOf(db: Conn, assetIds: string[]): Map<string, UserRef | null> {
  if (assetIds.length === 0) return new Map();
  const rows = db
    .select({ assetId: assets.id, createdBy: versions.createdBy })
    .from(assets)
    .innerJoin(versions, eq(versions.id, assets.currentVersionId))
    .where(inArray(assets.id, assetIds))
    .all();
  const userOf = userRefLookup(
    db,
    rows.map((r) => r.createdBy),
  );
  return new Map(rows.map((r) => [r.assetId, userOf(r.createdBy)]));
}

/** Upload time of the current version per asset, for candidate sets of the newest candidate; missing without a version. */
export function currentVersionTimesOf(db: Conn, assetIds: string[]): Map<string, Date> {
  if (assetIds.length === 0) return new Map();
  const rows = db
    .select({ assetId: assets.id, createdAt: versions.createdAt })
    .from(assets)
    .innerJoin(versions, eq(versions.id, assets.currentVersionId))
    .where(inArray(assets.id, assetIds))
    .all();
  return new Map(rows.map((r) => [r.assetId, r.createdAt]));
}

/** Asset by reference `project-slug/asset-slug`; with `allowed` one from another project counts as not found. */
export function getAssetByRef(db: Conn, ref: string, allowed?: readonly string[]): Asset {
  const [projectSlug, assetSlug, ...rest] = ref.split("/");
  const row =
    projectSlug && assetSlug && rest.length === 0
      ? assetSelect(db)
          .where(and(eq(projects.slug, projectSlug), eq(assets.slug, assetSlug)))
          .get()
      : undefined;
  if (!row || (allowed && !allowed.includes(row.projectId))) {
    throw new DomainError("not_found", `Asset "${ref}" not found`);
  }
  return getAsset(db, row.id);
}

export type AssetInput = {
  project: string;
  name: string;
  type?: AssetType;
  slug?: string;
  description?: string;
  /** Normalized as in `setAssetTags`; an invalid tag makes the whole creation fail (`invalid`). */
  tags?: string[];
};

/**
 * New asset; only `createCandidateSet` sets `kind` and `sharedProvenance` (ADR 0006). `audit`: `asset.created`; the
 * tags on creation write no row of their own.
 */
export function createAsset(
  db: Conn,
  input: AssetInput & { kind?: AssetKind; sharedProvenance?: Record<string, unknown> },
  audit?: AuditContext,
): Asset {
  // One transaction: if a tag fails, the asset does not exist either.
  return db.transaction((tx) => {
    const project = getProject(tx, input.project);
    const slug =
      input.slug ?? freeSlug(slugify(input.name), (s) => assetSlugTaken(tx, project.id, s));
    if (input.slug) checkSlug(slug, assetSlugTaken(tx, project.id, slug));
    const { id } = tx
      .insert(assets)
      .values({
        id: newId(),
        projectId: project.id,
        slug,
        name: input.name,
        type: input.type ?? "other",
        typeAuto: input.type === undefined,
        description: input.description ?? "",
        kind: input.kind ?? "asset",
        sharedProvenance: input.sharedProvenance,
      })
      .returning({ id: assets.id })
      .get();
    if (input.tags?.length) setAssetTags(tx, id, input.tags);
    indexAsset(tx, id);
    const asset = getAsset(tx, id);
    recordAudit(tx, audit, () => assetCreatedEvent(tx, asset));
    return asset;
  });
}

/** The `asset.created` row for a just-created asset (also for `createVersions` with target `asset`). */
export function assetCreatedEvent(db: Conn, asset: { id: string; name: string; type: AssetType }) {
  return {
    action: "asset.created" as const,
    ...assetTarget(db, asset.id),
    details: { name: asset.name, type: asset.type },
  };
}

export type AssetFilter = {
  project?: string;
  /**
   * Only assets of these projects (allowed projects of a token, ADR 0008); not part of the API. Another `project`
   * counts as not found.
   */
  projectIds?: readonly string[];
  /** Default `asset`: candidate sets appear only when explicitly asked for (ADR 0006). */
  kind?: AssetKind;
  type?: AssetType;
  status?: VersionStatus;
  archive?: ArchiveFilter;
  /** ID of the last asset of the previous page. */
  cursor?: string;
  limit?: number;
};

/**
 * Newest first. The page ends before `cursor`; since IDs are sorted by time, newly created assets do not shift later
 * pages.
 */
export function listAssets(db: Conn, filter: AssetFilter = {}) {
  const limit = filter.limit ?? 50;
  const projectId = filter.project
    ? getProject(db, filter.project, filter.projectIds).id
    : undefined;
  const rows = assetSelect(db)
    .where(
      and(
        projectId ? eq(assets.projectId, projectId) : undefined,
        filter.projectIds ? inArray(assets.projectId, [...filter.projectIds]) : undefined,
        eq(assets.kind, filter.kind ?? "asset"),
        filter.type ? eq(assets.type, filter.type) : undefined,
        filter.status ? eq(versions.status, filter.status) : undefined,
        assetArchiveCondition(filter.archive ?? "active"),
        filter.cursor ? lt(assets.id, filter.cursor) : undefined,
      ),
    )
    .orderBy(desc(assets.id))
    .limit(limit + 1)
    .all();
  const items = withDetails(db, rows.slice(0, limit));
  return { items, nextCursor: rows.length > limit ? items.at(-1)?.id : undefined };
}

/**
 * Changes name, slug, description or type. `audit`: `asset.updated` with the changed fields; if no value changes,
 * nothing goes into the audit log.
 */
export function updateAsset(
  db: Conn,
  id: string,
  patch: { name?: string; slug?: string; description?: string; type?: AssetType },
  audit?: AuditContext,
): Asset {
  return db.transaction((tx) => {
    const asset = getAsset(tx, id);
    if (patch.slug !== undefined && patch.slug !== asset.slug) {
      checkSlug(patch.slug, assetSlugTaken(tx, asset.projectId, patch.slug));
    }
    if (Object.keys(patch).length > 0) {
      // An explicitly set type stays, even if later versions have other files.
      const typeAuto = patch.type === undefined ? asset.typeAuto : false;
      tx.update(assets)
        .set({ ...patch, typeAuto })
        .where(eq(assets.id, id))
        .run();
      indexAsset(tx, id);
    }
    const changed = changedFields(asset, patch, ["name", "slug", "type"] as const);
    const description = descriptionChanged(asset, patch);
    if (Object.keys(changed).length > 0 || description) {
      recordAudit(tx, audit, () => ({
        action: "asset.updated",
        ...assetTarget(tx, id),
        details: { ...changed, ...(description ? { description: true as const } : {}) },
      }));
    }
    return getAsset(tx, id);
  });
}

/** Activity (F-43): comments, status changes and tags set `updated_at`, which the `updated` sort order looks at. */
export function touchAsset(db: Conn, assetId: string) {
  db.update(assets).set({ updatedAt: new Date() }).where(eq(assets.id, assetId)).run();
}

/**
 * Archives an asset or brings it back; `archived_at` is set anew on every call. `audit`: `asset.archived` or
 * `asset.unarchived`, only when the state changes.
 */
export function setAssetArchived(
  db: Conn,
  id: string,
  archived: boolean,
  audit?: AuditContext,
): Asset {
  return db.transaction((tx) => {
    const before = getAsset(tx, id);
    if (before.deletedAt) {
      throw new DomainError(
        "conflict",
        "The asset is in the trash; restore it from the trash instead of unarchiving it",
        "trashed",
      );
    }
    tx.update(assets)
      .set({ archivedAt: archived ? new Date() : null })
      .where(eq(assets.id, id))
      .run();
    if ((before.archivedAt !== null) !== archived) {
      recordAudit(tx, audit, () => ({
        action: archived ? "asset.archived" : "asset.unarchived",
        ...assetTarget(tx, id),
        details: {},
      }));
    }
    return getAsset(tx, id);
  });
}

/**
 * Moves an asset; if the slug is taken in the target project, it gets a free one. `audit`: two `asset.moved` rows,
 * `out` in the source and `in` in the target project (reference before and after); none within the same project.
 */
export function moveAsset(db: Conn, id: string, project: string, audit?: AuditContext): Asset {
  return db.transaction((tx) => {
    const asset = getAsset(tx, id);
    const target = getProject(tx, project);
    if (target.id === asset.projectId) return asset;
    const before = audit && assetTarget(tx, id);
    const slug = freeSlug(asset.slug, (s) => assetSlugTaken(tx, target.id, s));
    tx.update(assets).set({ projectId: target.id, slug }).where(eq(assets.id, id)).run();
    const details = {
      from: { projectId: asset.projectId, projectSlug: asset.projectSlug },
      to: { projectId: target.id, projectSlug: target.slug },
      slugBefore: asset.slug,
      slugAfter: slug,
    };
    if (before) {
      recordAudit(tx, audit, () => ({
        action: "asset.moved",
        ...before,
        details: { direction: "out", ...details },
      }));
    }
    recordAudit(tx, audit, () => ({
      action: "asset.moved",
      ...assetTarget(tx, id),
      details: { direction: "in", ...details },
    }));
    return getAsset(tx, id);
  });
}

// ---------------------------------------------------------------- Blobs and versions

/**
 * Creates the record for a stored blob; existing blobs stay unchanged. It normalizes the MIME type (`normalizeMime`)
 * that the uploader sent as `Content-Type`: `blobs.mime` never has parameters or uppercase, and if it is missing it holds
 * `application/octet-stream`.
 */
export function registerBlob(
  db: Conn,
  blob: { sha256: string; size: number; mime: string | null | undefined },
  /**
   * Who uploaded it (#34): the user may attach and read it by its SHA-256 from then on; `tokenId` is the API token used
   * (`null` for a session), which counts alone for a token restricted to projects (`BlobReach.restrictedTokenId`).
   */
  uploadedBy?: { userId: string | null; tokenId?: string | null } | null,
) {
  db.insert(blobs)
    .values({ ...blob, mime: normalizeMime(blob.mime) })
    .onConflictDoNothing()
    .run();
  if (uploadedBy?.userId) {
    db.insert(blobUploaders)
      .values({ sha256: blob.sha256, userId: uploadedBy.userId })
      .onConflictDoNothing()
      .run();
    if (uploadedBy.tokenId) {
      db.insert(blobTokenUploaders)
        .values({ sha256: blob.sha256, tokenId: uploadedBy.tokenId })
        .onConflictDoNothing()
        .run();
    }
  }
  return db.select().from(blobs).where(eq(blobs.sha256, blob.sha256)).get();
}

/**
 * What an upload answers about its blob (review of #66/#71): the stored record if the uploader could read the blob
 * before, otherwise its own normalized MIME type. The stored type is that of the first upload; answering it for a blob
 * someone else uploaded first would tell the caller that the file already existed.
 */
export function uploadedBlobView(
  stored: { sha256: string; size: number; mime: string },
  sentMime: string | null | undefined,
  readableBefore: boolean,
) {
  const { sha256, size } = stored;
  return { sha256, size, mime: readableBefore ? stored.mime : normalizeMime(sentMime) };
}

/**
 * Who reads or attaches blobs by their SHA-256 (#34, ADR 0008 amendment): the projects they can read (`"all"` for the
 * admin token, global admins and agent tokens without project restriction) and the user who may have uploaded them.
 * `restrictedTokenId`: an API token restricted to projects; of the user's uploads only those made with this token count
 * (review of #66/#71), so a project token does not read what its human uploaded elsewhere.
 */
export type BlobReach = {
  projectIds: readonly string[] | "all";
  userId: string | null;
  restrictedTokenId?: string | null;
};

/**
 * The blobs among `shas` that exist and that `reach` may read: referenced by a file or rendition of a version in a
 * project it can read (any asset, trashed ones and sets included), or uploaded by its user (by a restricted token: by
 * that token). Everything else counts as
 * unknown, like a foreign object (404, or "Unknown blobs"); storage deduplication stays global.
 */
export function readableBlobs(db: Conn, shas: readonly string[], reach: BlobReach): Set<string> {
  const unique = [...new Set(shas)];
  if (unique.length === 0) return new Set();
  const known = db
    .select({ sha256: blobs.sha256 })
    .from(blobs)
    .where(inArray(blobs.sha256, unique))
    .all()
    .map((b) => b.sha256);
  if (reach.projectIds === "all" || known.length === 0) return new Set(known);
  const readable = new Set<string>();
  if (reach.restrictedTokenId) {
    for (const row of db
      .select({ sha256: blobTokenUploaders.sha256 })
      .from(blobTokenUploaders)
      .where(
        and(
          eq(blobTokenUploaders.tokenId, reach.restrictedTokenId),
          inArray(blobTokenUploaders.sha256, known),
        ),
      )
      .all())
      readable.add(row.sha256);
  } else if (reach.userId) {
    for (const row of db
      .select({ sha256: blobUploaders.sha256 })
      .from(blobUploaders)
      .where(and(eq(blobUploaders.userId, reach.userId), inArray(blobUploaders.sha256, known)))
      .all())
      readable.add(row.sha256);
  }
  const rest = known.filter((sha) => !readable.has(sha));
  if (rest.length === 0 || reach.projectIds.length === 0) return readable;
  const projectIds = [...reach.projectIds];
  for (const table of [versionFiles, renditions]) {
    for (const row of db
      .selectDistinct({ sha256: table.blobSha256 })
      .from(table)
      .innerJoin(versions, eq(versions.id, table.versionId))
      .innerJoin(assets, eq(assets.id, versions.assetId))
      .where(and(inArray(table.blobSha256, rest), inArray(assets.projectId, projectIds)))
      .all())
      readable.add(row.sha256);
  }
  return readable;
}

export function getBlob(db: Conn, sha256: string) {
  const blob = db.select().from(blobs).where(eq(blobs.sha256, sha256)).get();
  return blob && { sha256: blob.sha256, size: blob.size, mime: blob.mime };
}

export type VersionFileInput = {
  path: string;
  sha256: string;
  role: "main" | "extra";
  /**
   * The type the creator declares for this file (normalized on save). Without it the reference takes `blobs.mime`,
   * the type of whoever uploaded the bytes first (#31).
   */
  mime?: string | null;
};

/** Relative path with `/`, without `..`, `.` or empty parts (paths later end up in downloads and exports). */
function checkPath(path: string) {
  const parts = path.split("/");
  if (path.includes("\\") || parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new DomainError("invalid", `Invalid file path "${path}"`);
  }
}

export type RenditionInput = { kind: string; sha256: string; mime?: string | null };

/** The type stored on a reference: the declared one if given, otherwise the blob's (#31). */
const referenceMime = (declared: string | null | undefined, blobMime: string | undefined) =>
  declared ? normalizeMime(declared) : (blobMime ?? normalizeMime(undefined));

/** `blobs.mime` of the given blobs. */
function blobMimes(db: Conn, shas: string[]) {
  if (shas.length === 0) return new Map<string, string>();
  return new Map(
    db
      .select({ sha256: blobs.sha256, mime: blobs.mime })
      .from(blobs)
      .where(inArray(blobs.sha256, [...new Set(shas)]))
      .all()
      .map((b) => [b.sha256, b.mime]),
  );
}

export type VersionInput = {
  files: VersionFileInput[];
  /** Renditions supplied by the uploader (F-82); nothing is generated for these kinds. */
  renditions?: RenditionInput[];
  note?: string;
  metadata?: Record<string, unknown>;
  provenance?: Record<string, unknown>;
  createdBy?: string;
  /**
   * Who attaches the blobs (#34): only blobs this reach may read, others give "Unknown blobs". Every route of an actor
   * sets it; without it (internal paths such as copying a candidate) any known blob counts.
   */
  blobReach?: BlobReach;
};

/**
 * Maximum size of the free JSON of a version, `metadata` and `provenance` each, serialized as UTF-8 (security review
 * S-05): the JSON body limit alone (2 MB) would allow a list of 500 versions to grow to a gigabyte.
 */
export const MAX_FREE_JSON_BYTES = 256 * 1024;

/** 422 `too_large` if `value` serializes to more than `MAX_FREE_JSON_BYTES`. */
export function checkFreeJsonSize(field: string, value: Record<string, unknown> | undefined) {
  if (value === undefined) return;
  const size = Buffer.byteLength(JSON.stringify(value));
  if (size > MAX_FREE_JSON_BYTES) {
    throw new DomainError(
      "invalid",
      `${field} is ${size} bytes as JSON, at most ${MAX_FREE_JSON_BYTES} are allowed; store large data (e.g. a whole workflow) as a file of the version`,
      "too_large",
      { field, size, max: MAX_FREE_JSON_BYTES },
    );
  }
}

/**
 * How deep `metadata` and `provenance` may nest (the object itself is level 1). Real ones (a ComfyUI workflow included)
 * stay below 10; SQLite's JSON functions fail above 1000 (S-18 of #8).
 */
export const MAX_JSON_DEPTH = 32;

/** `invalid` if `value` nests deeper than `MAX_JSON_DEPTH`; `field` names it in the message. */
export function checkJsonDepth(value: unknown, field: string) {
  const tooDeep = (v: unknown, depth: number): boolean => {
    if (typeof v !== "object" || v === null) return false;
    if (depth > MAX_JSON_DEPTH) return true;
    for (const child of Object.values(v)) if (tooDeep(child, depth + 1)) return true;
    return false;
  };
  if (tooDeep(value, 1)) {
    throw new DomainError("invalid", `${field} is nested deeper than ${MAX_JSON_DEPTH} levels`);
  }
}

/**
 * Checks a version without a database: exactly one main file, valid and unique paths and rendition kinds, a valid
 * `metadata.spritesheet`, valid `metadata.checks` and a valid `metadata.model` (if given), and `metadata` and
 * `provenance` neither nested deeper than `MAX_JSON_DEPTH` nor larger than `MAX_FREE_JSON_BYTES`.
 */
export function checkVersionInput(input: VersionInput) {
  const { files } = input;
  const main = files.filter((f) => f.role === "main");
  if (main.length !== 1 || !main[0]) {
    throw new DomainError("invalid", "A version needs exactly one main file");
  }
  for (const f of files) checkPath(f.path);
  checkJsonDepth(input.metadata, "metadata");
  checkJsonDepth(input.provenance, "provenance");
  checkFreeJsonSize("metadata", input.metadata);
  checkFreeJsonSize("provenance", input.provenance);
  checkMetadata(input.metadata);
  checkChecks(input.metadata);
  checkModelOrientation(input.metadata);
  const uploaded = input.renditions ?? [];
  for (const r of uploaded) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(r.kind)) {
      throw new DomainError("invalid", `Invalid rendition kind "${r.kind}"`);
    }
  }
  if (new Set(uploaded.map((r) => r.kind)).size !== uploaded.length) {
    throw new DomainError("invalid", "Each rendition kind only once");
  }
  if (new Set(files.map((f) => f.path)).size !== files.length) {
    throw new DomainError("invalid", "File paths must be unique");
  }
  return main[0];
}

/**
 * Blobs that are not uploaded (yet), among the files and renditions of one or more versions. An input with `blobReach`
 * also counts the blobs that reach may not read as missing (#34): a foreign blob looks like an unknown one.
 */
export function missingBlobs(db: Conn, inputs: VersionInput[]): string[] {
  const missing = new Set<string>();
  for (const input of inputs) {
    const shas = [...input.files, ...(input.renditions ?? [])].map((f) => f.sha256);
    const found = readableBlobs(db, shas, input.blobReach ?? { projectIds: "all", userId: null });
    for (const sha of shas) if (!found.has(sha)) missing.add(sha);
  }
  return [...missing];
}

/** The text of a value if it is one; anything else (number, object, missing) does not count. */
const textOf = (value: unknown) => (typeof value === "string" ? value : "");
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/** Longer prompts are indexed only up to here; real ones are a few hundred characters. */
export const MAX_SEARCH_PROMPT_LENGTH = 16 * 1024;

/** Without spaces at both ends; a loop, because `/^ +| +$/g` is quadratic on long inner runs of spaces (S-02 of #8). */
function trimSpaces(text: string) {
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === " ") start++;
  while (end > start && text[end - 1] === " ") end--;
  return text.slice(start, end);
}

/**
 * Prompt of a version for the full-text index (`versions.search_prompt`): `metadata.auto.generator.prompt` (read from the
 * file, e.g. ComfyUI) and `provenance.prompt`, with a space in between, trimmed. Like migration 0018, which fills older
 * rows with it. At most `MAX_SEARCH_PROMPT_LENGTH` characters.
 */
export function searchPromptOf(
  metadata: Record<string, unknown>,
  provenance: Record<string, unknown>,
): string {
  const generated = textOf(fieldOf(fieldOf(metadata.auto, "generator"), "prompt"));
  const prompt = trimSpaces(`${generated} ${textOf(provenance.prompt)}`);
  return prompt.length > MAX_SEARCH_PROMPT_LENGTH
    ? trimSpaces(prompt.slice(0, MAX_SEARCH_PROMPT_LENGTH))
    : prompt;
}

/**
 * Updates the index after a version's prompt may have changed (`before` → `after`). A normal asset shows the prompt of
 * the current version, a candidate set those of all candidates (`setPromptsChanged`).
 */
function indexAfterPromptChange(db: Conn, versionId: string, before: string, after: string) {
  if (before === after) return;
  const asset = db
    .select({ id: assets.id, kind: assets.kind, currentVersionId: assets.currentVersionId })
    .from(versions)
    .innerJoin(assets, eq(assets.id, versions.assetId))
    .where(eq(versions.id, versionId))
    .get();
  if (!asset) return;
  const changed =
    asset.kind === "candidate_set"
      ? setPromptsChanged(db, asset.id, [{ versionId, before, after }])
      : asset.currentVersionId === versionId;
  if (changed) indexAsset(db, asset.id);
}

/**
 * Creates a version and makes it the current one, without its own transaction and without the full-text index
 * (`indexAsset`); both are the caller's business. For a candidate set (ADR 0006) the candidate is created as well, and
 * the set's shared provenance goes into its own (own values win); `candidate` tells the caller. A decided set
 * (ADR 0020) gives `conflict` with the reason `set_decided`. Only keeping sets `createdAt` (one time for all versions of
 * a request); otherwise the clock applies.
 */
export function insertVersion(
  db: Conn,
  input: VersionInput & { assetId: string; createdAt?: Date },
) {
  const mainFile = checkVersionInput(input);
  const { files } = input;
  const uploaded = input.renditions ?? [];
  const asset = db
    .select({
      id: assets.id,
      typeAuto: assets.typeAuto,
      kind: assets.kind,
      sharedProvenance: assets.sharedProvenance,
      setOutcome: assets.setOutcome,
    })
    .from(assets)
    .where(eq(assets.id, input.assetId))
    .get();
  if (!asset) throw new DomainError("not_found", "Asset not found");
  // A decided set gets no more candidates (ADR 0020), by no path: the agent creates a follow-up set.
  if (asset.kind === "candidate_set" && asset.setOutcome !== null) {
    throw new DomainError(
      "conflict",
      "The set is already decided; further candidates belong in a follow-up set (provenance.derivedFrom)",
      "set_decided",
    );
  }

  const missing = missingBlobs(db, [input]);
  if (missing.length > 0) {
    throw new DomainError("invalid", `Unknown blobs: ${missing.join(", ")}`);
  }

  const isCandidate = asset.kind === "candidate_set";
  const last = db
    .select({ n: max(versions.number) })
    .from(versions)
    .where(eq(versions.assetId, input.assetId))
    .get();
  const metadata = input.metadata ?? {};
  const provenance = isCandidate
    ? { ...asset.sharedProvenance, ...input.provenance }
    : (input.provenance ?? {});
  // The set's shared provenance and the candidate's own are each within the limit, together they may not be.
  if (isCandidate) checkFreeJsonSize("provenance", provenance);
  const version = db
    .insert(versions)
    .values({
      id: newId(),
      assetId: input.assetId,
      number: (last?.n ?? 0) + 1,
      note: input.note ?? "",
      metadata,
      provenance,
      searchPrompt: searchPromptOf(metadata, provenance),
      createdBy: input.createdBy,
      createdAt: input.createdAt,
    })
    .returning({
      id: versions.id,
      number: versions.number,
      searchPrompt: versions.searchPrompt,
      createdAt: versions.createdAt,
    })
    .get();
  const known = blobMimes(
    db,
    [...files, ...uploaded].map((f) => f.sha256),
  );
  db.insert(versionFiles)
    .values(
      files.map((f) => ({
        versionId: version.id,
        path: f.path,
        blobSha256: f.sha256,
        role: f.role,
        mime: referenceMime(f.mime, known.get(f.sha256)),
      })),
    )
    .run();

  if (uploaded.length > 0) {
    db.insert(renditions)
      .values(
        uploaded.map((r) => ({
          versionId: version.id,
          kind: r.kind,
          blobSha256: r.sha256,
          source: "uploaded" as const,
          mime: referenceMime(r.mime, known.get(r.sha256)),
        })),
      )
      .run();
  }
  if (isCandidate) db.insert(candidates).values({ versionId: version.id }).run();

  const mainMime = referenceMime(mainFile.mime, known.get(mainFile.sha256));
  db.update(assets)
    .set({
      currentVersionId: version.id,
      ...(asset.typeAuto ? { type: deriveAssetType(mainMime, mainFile.path) } : {}),
    })
    .where(eq(assets.id, input.assetId))
    .run();
  return { ...version, candidate: isCandidate };
}

/**
 * New, immutable version; becomes the asset's current version. For a candidate set it is a new candidate (see
 * `insertVersion`).
 */
export function createVersion(db: Conn, input: VersionInput & { assetId: string }): Version {
  return db.transaction((tx) => {
    const version = insertVersion(tx, input);
    // An asset shows the new, now current version in the index. For a set a new candidate changes the index only with a
    // prompt that no candidate has yet (like `addCandidates`).
    const prompt = { versionId: version.id, before: "", after: version.searchPrompt };
    if (!version.candidate || setPromptsChanged(tx, input.assetId, [prompt])) {
      indexAsset(tx, input.assetId);
    }
    return getVersion(tx, input.assetId, version.number);
  });
}

/** Asset with its first version in one transaction: if the version fails, there is no asset either. */
export function createAssetWithVersion(db: Conn, asset: AssetInput, version: VersionInput) {
  return db.transaction((tx) => {
    const { id } = createAsset(tx, asset);
    const created = createVersion(tx, { ...version, assetId: id });
    return { asset: getAsset(tx, id), version: created };
  });
}

export type Version = ReturnType<typeof getVersion>;

const versionFilesOf = (db: Conn, versionIds: string[]) =>
  db
    .select({
      versionId: versionFiles.versionId,
      path: versionFiles.path,
      sha256: versionFiles.blobSha256,
      role: versionFiles.role,
      size: blobs.size,
      mime: versionFiles.mime,
    })
    .from(versionFiles)
    .innerJoin(blobs, eq(blobs.sha256, versionFiles.blobSha256))
    .where(inArray(versionFiles.versionId, versionIds))
    .orderBy(desc(versionFiles.role), asc(versionFiles.path))
    .all();

function withFiles(db: Conn, version: typeof versions.$inferSelect | undefined, label: string) {
  if (!version) throw new DomainError("not_found", `Version ${label} not found`);
  const files = versionFilesOf(db, [version.id]).map(({ versionId: _, ...f }) => f);
  return { ...version, files, creator: userRefLookup(db, [version.createdBy])(version.createdBy) };
}

/** Version `number` of an asset with files (main file first). */
export function getVersion(db: Conn, assetId: string, number: number) {
  const version = db
    .select()
    .from(versions)
    .where(and(eq(versions.assetId, assetId), eq(versions.number, number)))
    .get();
  return withFiles(db, version, String(number));
}

export function getVersionById(db: Conn, id: string) {
  return withFiles(db, db.select().from(versions).where(eq(versions.id, id)).get(), id);
}

export type Rendition = ReturnType<typeof listRenditions>[number];

export function listRenditions(db: Conn, versionId: string) {
  return db
    .select({
      kind: renditions.kind,
      sha256: renditions.blobSha256,
      source: renditions.source,
      size: blobs.size,
      mime: renditions.mime,
    })
    .from(renditions)
    .innerJoin(blobs, eq(blobs.sha256, renditions.blobSha256))
    .where(eq(renditions.versionId, versionId))
    .orderBy(asc(renditions.kind))
    .all();
}

/**
 * Stores a generated rendition of type `mime` (without it, the blob's). An existing generated one of the kind is
 * replaced in place (regeneration, #23), a supplied one stays untouched.
 */
export function addGeneratedRendition(
  db: Conn,
  versionId: string,
  kind: string,
  sha256: string,
  mime?: string,
) {
  db.insert(renditions)
    .values({
      versionId,
      kind,
      blobSha256: sha256,
      source: "generated",
      mime: referenceMime(mime, mime ? undefined : blobMimes(db, [sha256]).get(sha256)),
    })
    .onConflictDoUpdate({
      target: [renditions.versionId, renditions.kind],
      set: { blobSha256: sha256, mime: sql`excluded.mime` },
      setWhere: eq(renditions.source, "generated"),
    })
    .run();
}

/** Who made a rendition attached afterwards: supplied by the uploader, or a still from the web UI's 3D viewer (ADR 0034). */
export type RenditionOrigin = "uploaded" | "viewer";

/** What attaching a rendition did: `added` (new kind), `replaced` (took the place of an existing one), `kept` (unchanged). */
export type RenditionAttach = "added" | "replaced" | "kept";

/**
 * Attaches a rendition to a version that already exists. When a version is created, renditions go along
 * (`renditions` on `createVersion`); for anything uploaded before, there was no way, and so no waveform for audio and
 * video versions, because `createThumbnails` only generates from images (ADR 0022).
 *
 * An existing kind stays as it is (`kept`): a repeated run is harmless, and `renditions/regenerate` (generated ones
 * only) does not get in its way. Exceptions (ADR 0034): a supplied rendition (`origin` `uploaded`) replaces one the 3D
 * viewer made, and a viewer still with `replace` (a human's explicit "Use this view as thumbnail") replaces a viewer-made
 * or supplied one. A generated one is never replaced here.
 */
export function addUploadedRendition(
  db: Conn,
  versionId: string,
  kind: string,
  sha256: string,
  mime?: string | null,
  blobReach?: BlobReach,
  options: { origin?: RenditionOrigin; replace?: boolean } = {},
): RenditionAttach {
  const origin = options.origin ?? "uploaded";
  const known = db
    .select({ sha256: blobs.sha256, mime: blobs.mime })
    .from(blobs)
    .where(eq(blobs.sha256, sha256))
    .get();
  if (!known || (blobReach && !readableBlobs(db, [sha256], blobReach).has(sha256))) {
    throw new DomainError("invalid", `Unknown blobs: ${sha256}`);
  }
  const row = { blobSha256: sha256, source: origin, mime: referenceMime(mime, known.mime) };
  const existing = db
    .select({ source: renditions.source })
    .from(renditions)
    .where(and(eq(renditions.versionId, versionId), eq(renditions.kind, kind)))
    .get();
  if (!existing) {
    db.insert(renditions)
      .values({ versionId, kind, ...row })
      .run();
    return "added";
  }
  const replaces =
    existing.source !== "generated" &&
    (origin === "viewer" ? options.replace === true : existing.source === "viewer");
  if (!replaces) return "kept";
  db.update(renditions)
    .set({ ...row, createdAt: new Date() })
    .where(and(eq(renditions.versionId, versionId), eq(renditions.kind, kind)))
    .run();
  return "replaced";
}

/**
 * Columns of a version for lists: `metadata` without `auto.raw`, the unchanged PNG text chunks (with ComfyUI the whole
 * workflow, easily tens of thousands of bytes per image). A list of 100 candidates would otherwise be megabytes, and the
 * web app reloads it often. SQLite removes the key, so `raw` never even reaches JavaScript. Only a single version
 * (`getVersion`) has the complete `metadata`.
 */
export const listVersionColumns = () => ({
  ...getTableColumns(versions),
  metadata: sql<Record<string, unknown>>`json_remove(${versions.metadata}, '$.auto.raw')`.mapWith(
    versions.metadata,
  ),
});

/** Versions with files (main file first) and creator, one query each for all; order as in `rows`. */
export function withVersionDetails(db: Conn, rows: (typeof versions.$inferSelect)[]): Version[] {
  if (rows.length === 0) return [];
  const files = new Map<string, Version["files"]>();
  for (const { versionId, ...f } of versionFilesOf(
    db,
    rows.map((v) => v.id),
  )) {
    files.set(versionId, [...(files.get(versionId) ?? []), f]);
  }
  const creatorOf = userRefLookup(
    db,
    rows.map((v) => v.createdBy),
  );
  return rows.map((v) => ({ ...v, files: files.get(v.id) ?? [], creator: creatorOf(v.createdBy) }));
}

/**
 * One page of the versions of an asset, oldest first (S-05: a list of every version is unbounded). `cursor` is the
 * `nextCursor` of the previous page, the number of its last version.
 */
export function listVersionPage(
  db: Conn,
  assetId: string,
  page: { cursor?: number; limit?: number } = {},
): { items: Version[]; nextCursor?: number } {
  getAsset(db, assetId);
  const limit = page.limit ?? 50;
  const rows = db
    .select(listVersionColumns())
    .from(versions)
    .where(
      and(
        eq(versions.assetId, assetId),
        page.cursor === undefined ? undefined : gt(versions.number, page.cursor),
      ),
    )
    .orderBy(asc(versions.number))
    .limit(limit + 1)
    .all();
  const items = withVersionDetails(db, rows.slice(0, limit));
  return { items, nextCursor: rows.length > limit ? items.at(-1)?.number : undefined };
}

/** All versions of an asset, oldest first; their `metadata` without `auto.raw` (see `listVersionColumns`). */
export function listVersions(db: Conn, assetId: string): Version[] {
  getAsset(db, assetId);
  const rows = db
    .select(listVersionColumns())
    .from(versions)
    .where(eq(versions.assetId, assetId))
    .orderBy(asc(versions.number))
    .all();
  return withVersionDetails(db, rows);
}

/**
 * Who changes a version: the acting user, `null` for the admin token. Agents have narrower rights (ADR 0025).
 * `mayJudge`: whether the actor may give or undo a human's verdict (issue #35): a session, the admin token or a human's
 * token with the scope `verdict`; `false` for a human's token without it. Without it (internal paths) only the agent
 * rule counts.
 */
export type VersionActor = { userId: string | null; mayJudge?: boolean };

/** Whether the user is an agent; the admin token (`null`) and the system are not. */
export function isAgent(db: Conn, userId: string | null | undefined): boolean {
  if (!userId) return false;
  return (
    db.select({ kind: users.kind }).from(users).where(eq(users.id, userId)).get()?.kind === "agent"
  );
}

/**
 * Why the actor may not touch a human's verdict: `agent` (never, ADR 0025), `scope` (a human's token without the scope
 * `verdict`, issue #35), or `null` if it may.
 */
export function verdictBarrier(
  db: Conn,
  actor: VersionActor | undefined,
): "agent" | "scope" | null {
  if (!actor) return null;
  if (isAgent(db, actor.userId)) return "agent";
  return actor.mayJudge === false ? "scope" : null;
}

/** 403 `insufficient_scope` naming the scope `verdict` (issue #35): what a human's token without it gets. */
export const verdictScopeMissing = (message: string) =>
  new DomainError("forbidden", message, "insufficient_scope", { scope: "verdict" });

/** Statuses that are a human's verdict (ADR 0025). */
const VERDICTS: readonly VersionStatus[] = ["approved", "rejected"];

/**
 * #23 (follow-up, ADR 0025 addendum): once a human has judged a version (approved or rejected), an agent no longer
 * changes its note, metadata or renditions; `forbidden` with the reason `agent_verdict_locked`. Its way forward is a new
 * version. Neither does a human's token without the scope `verdict` (`insufficient_scope`): the change would alter
 * what was judged. Sessions, the admin token and tokens with `verdict` may.
 */
export function assertMayEditJudged(
  db: Conn,
  actor: VersionActor | undefined,
  version: { status: VersionStatus },
) {
  if (!VERDICTS.includes(version.status)) return;
  const barrier = verdictBarrier(db, actor);
  if (barrier === "agent") {
    throw new DomainError(
      "forbidden",
      `A human has ${version.status} this version; an agent no longer changes its note, metadata or renditions. Upload a new version instead`,
      "agent_verdict_locked",
    );
  }
  if (barrier === "scope") {
    throw verdictScopeMissing(
      `This version is ${version.status}; changing its note, metadata or renditions needs a token with the scope "verdict"`,
    );
  }
}

/**
 * Makes an older version current again (F-12); nothing is deleted. A candidate set has no current version in the domain
 * sense; there this is invalid. `audit`: `version.made_current`, only if the current version actually changes.
 * `actor`: an agent may not make a rejected version current (D-4, #37: `forbidden`, `agent_rejected_version`), nor may
 * a human's token without the scope `verdict` (`insufficient_scope`); sessions, the admin token and tokens with
 * `verdict` may. Without it (internal paths) nothing is checked.
 */
export function makeVersionCurrent(
  db: Conn,
  assetId: string,
  number: number,
  audit?: AuditContext,
  actor?: VersionActor,
): Asset {
  return db.transaction((tx) => {
    const asset = getAsset(tx, assetId);
    if (asset.kind === "candidate_set") {
      throw new DomainError(
        "invalid",
        "A candidate set has no current version; a candidate goes into the target as favorite or pick or is kept as an asset of its own",
      );
    }
    const version = getVersion(tx, assetId, number);
    // D-4 (#37): an agent rolls back to its own drafts, but a version a human rejected does not come back through it.
    if (version.status === "rejected" && asset.currentVersionId !== version.id) {
      const barrier = verdictBarrier(tx, actor);
      if (barrier === "agent") {
        throw new DomainError(
          "forbidden",
          "A human rejected this version; an agent does not make it current again. Upload a new version instead",
          "agent_rejected_version",
        );
      }
      if (barrier === "scope") {
        throw verdictScopeMissing(
          'This version is rejected; making it current again needs a token with the scope "verdict"',
        );
      }
    }
    const previousId = asset.currentVersionId;
    tx.update(assets).set({ currentVersionId: version.id }).where(eq(assets.id, assetId)).run();
    indexAsset(tx, assetId);
    if (previousId !== version.id) {
      recordAudit(tx, audit, () => ({
        action: "version.made_current",
        ...versionTarget(tx, assetId, number),
        details: {
          number,
          previousNumber: previousId
            ? (tx
                .select({ number: versions.number })
                .from(versions)
                .where(eq(versions.id, previousId))
                .get()?.number ?? null)
            : null,
        },
      }));
    }
    return getAsset(tx, assetId);
  });
}

/** Writes automatically determined metadata to `metadata.auto`; values set there by the user win. */
export function setAutoMetadata(db: Conn, versionId: string, auto: Record<string, unknown>) {
  const row = db
    .select({
      metadata: versions.metadata,
      provenance: versions.provenance,
      searchPrompt: versions.searchPrompt,
    })
    .from(versions)
    .where(eq(versions.id, versionId))
    .get();
  if (!row) throw new DomainError("not_found", "Version not found");
  const userAuto = (row.metadata.auto ?? {}) as Record<string, unknown>;
  const metadata = { ...row.metadata, auto: { ...auto, ...userAuto } };
  const searchPrompt = searchPromptOf(metadata, row.provenance);
  db.update(versions).set({ metadata, searchPrompt }).where(eq(versions.id, versionId)).run();
  // The prompt often arrives only here (job). It is re-indexed only if it changes and is in the index: for the current
  // version, for a candidate only if the set gains or loses a prompt with it. Otherwise every job of a set would
  // re-index all candidates, 100 times for a run of 100 images.
  indexAfterPromptChange(db, versionId, row.searchPrompt, searchPrompt);
}

/** User metadata without `auto`: only it counts as changed metadata in the audit log. */
function userMetadata(metadata: Record<string, unknown> | null | undefined) {
  const { auto: _, ...rest } = metadata ?? {};
  return rest;
}

/**
 * Only note and metadata can be changed; files and provenance stay immutable, the status changes only via
 * `setVersionStatus` (with history). `metadata` replaces the user metadata; `metadata.auto` is kept if it is not sent.
 * `spritesheet` sets (or with `null` removes) only `metadata.spritesheet` and leaves the other metadata; an invalid grid,
 * also in `metadata`, is `invalid`, as are invalid `metadata.checks`. `model` likewise sets or removes only
 * `metadata.model` (orientation and unit of an OBJ/STL); invalid, it is `invalid`, also in `metadata`. `audit`:
 * `version.updated` with the changed fields (`note`, `metadata` without `auto`), never their content; if none changes,
 * nothing goes into the audit log.
 */
export function updateVersion(
  db: Conn,
  assetId: string,
  number: number,
  patch: {
    note?: string;
    metadata?: Record<string, unknown>;
    spritesheet?: SpriteSheet | null;
    model?: ModelOrientation | null;
  },
  audit?: AuditContext,
  actor?: VersionActor,
): Version {
  checkJsonDepth(patch.metadata, "metadata");
  checkFreeJsonSize("metadata", patch.metadata);
  checkMetadata(patch.metadata);
  checkChecks(patch.metadata);
  checkModelOrientation(patch.metadata);
  const spritesheet = patch.spritesheet && parseSpriteSheet(patch.spritesheet);
  const model = patch.model && parseModelOrientation(patch.model);
  return db.transaction((tx) => {
    const version = getVersion(tx, assetId, number);
    assertMayEditJudged(tx, actor, version);
    let metadata: Record<string, unknown> | undefined = patch.metadata && {
      auto: version.metadata.auto,
      ...patch.metadata,
    };
    if (patch.spritesheet !== undefined) {
      // Only the grid: the other metadata (sent or stored) stays as it is.
      const { spritesheet: _, ...rest } = metadata ?? version.metadata;
      metadata = spritesheet ? { ...rest, spritesheet } : rest;
    }
    if (patch.model !== undefined) {
      // Likewise only orientation and unit.
      const { model: _, ...rest } = metadata ?? version.metadata;
      metadata = model ? { ...rest, model } : rest;
    }
    const searchPrompt = metadata
      ? searchPromptOf(metadata, version.provenance)
      : version.searchPrompt;
    const set = {
      ...(patch.note === undefined ? {} : { note: patch.note }),
      ...(metadata ? { metadata, searchPrompt } : {}),
    };
    if (Object.keys(set).length > 0) {
      tx.update(versions).set(set).where(eq(versions.id, version.id)).run();
    }
    // Own values in `metadata.auto` can replace the prompt.
    indexAfterPromptChange(tx, version.id, version.searchPrompt, searchPrompt);
    const fields: ("note" | "metadata" | "metadata.auto")[] = [];
    if (patch.note !== undefined && patch.note !== version.note) fields.push("note");
    if (metadata && !isDeepStrictEqual(userMetadata(version.metadata), userMetadata(metadata))) {
      fields.push("metadata");
    }
    // `metadata.auto` is what the server read from the file; overwriting it is a change of its own (#23).
    if (metadata && !isDeepStrictEqual(version.metadata.auto, metadata.auto)) {
      fields.push("metadata.auto");
    }
    if (fields.length > 0) {
      recordAudit(tx, audit, () => ({
        action: "version.updated",
        ...versionTarget(tx, assetId, number),
        details: { number, fields },
      }));
    }
    return getVersion(tx, assetId, number);
  });
}
