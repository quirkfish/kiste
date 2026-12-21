// Guest links (F-76, ADR 0019): creating, listing, revoking (one at a time and all of an account when it is disabled)
// and the validity check, which is bound to the active creator with a role. The token exists in plain text exactly
// once, in the return value of creating; its SHA-256 is stored. Whether a link is valid is never in the row: revocation
// and expiry are, everything else (creator's role, archive state, asset's project) is read anew on every check.
import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  type AssetType,
  type AuditContext,
  DomainError,
  gltfFormat,
  meshFormat,
  newId,
  PREVIEW_GLB_KIND,
  roleAtLeast,
  SHARE_LINK_DEFAULT_DAYS,
  SHARE_LINK_LABEL_MAX_LENGTH,
  SHARE_LINK_MAX_DAYS,
  type ShareLinkState,
} from "../index.ts";
import { type ModelOrientation, modelOrientationOf, sizeInMeters } from "../model-orientation.ts";
import { hashSecret, newSecret } from "../secrets.ts";
import { recordAudit } from "./audit.ts";
import type { Conn } from "./index.ts";
import {
  assets,
  blobs,
  projectMembers,
  projects,
  renditions,
  shareLinks,
  users,
  versionFiles,
  versions,
} from "./schema.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** `last_accessed_at` is written at most this often (N-2), like `last_used_at` for API tokens (`TOKEN_TOUCH_MS`). */
export const SHARE_LINK_TOUCH_MS = 60 * 1000;

type Person = { id: string; handle: string; name: string; kind: "human" | "agent" };

/** A guest link for the list on the asset: never token or hash. */
export type ShareLink = {
  id: string;
  assetId: string;
  /** The asset's **current** project (it may have been moved since creation). */
  projectId: string;
  label: string;
  /** Number of the frozen version. */
  version: number;
  createdBy: Person;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  /** Also `null` if the admin token revoked it when disabling the creator. */
  revokedBy: Person | null;
  lastAccessedAt: Date | null;
  state: ShareLinkState;
};

/** A valid link as the guest routes need it: asset and version come from the row, never from the client. */
export type ResolvedShareLink = {
  id: string;
  assetId: string;
  versionId: string;
  versionNumber: number;
  projectId: string;
  expiresAt: Date;
  lastAccessedAt: Date | null;
};

export type ShareLinkInput = {
  assetId: string;
  /** Number of the version; if omitted the current one. */
  version?: number;
  /** An active human. */
  createdBy: string;
  /** Integer from 1 to `SHARE_LINK_MAX_DAYS`, default `SHARE_LINK_DEFAULT_DAYS`. */
  expiresInDays?: number;
  /** Trimmed, at most `SHARE_LINK_LABEL_MAX_LENGTH` characters. */
  label?: string;
};

const creator = alias(users, "creator");
const revoker = alias(users, "revoker");

/**
 * The one query behind list, check and revocation: link, frozen version, the current asset with its project, the
 * creator and their membership in the asset's **current** project. Joined only via primary keys; a missing version or
 * membership (left join) suspends the link.
 */
function selectLinks(db: Conn) {
  return db
    .select({
      id: shareLinks.id,
      tokenSha256: shareLinks.tokenSha256,
      assetId: shareLinks.assetId,
      versionId: shareLinks.versionId,
      label: shareLinks.label,
      expiresAt: shareLinks.expiresAt,
      revokedAt: shareLinks.revokedAt,
      lastAccessedAt: shareLinks.lastAccessedAt,
      createdAt: shareLinks.createdAt,
      versionNumber: versions.number,
      versionAssetId: versions.assetId,
      assetKind: assets.kind,
      assetSlug: assets.slug,
      assetArchivedAt: assets.archivedAt,
      projectId: assets.projectId,
      projectSlug: projects.slug,
      projectArchivedAt: projects.archivedAt,
      creator: {
        id: creator.id,
        handle: creator.handle,
        name: creator.name,
        kind: creator.kind,
      },
      creatorIsAdmin: creator.isAdmin,
      creatorDisabledAt: creator.disabledAt,
      memberRole: projectMembers.role,
      revoker: { id: revoker.id, handle: revoker.handle, name: revoker.name, kind: revoker.kind },
    })
    .from(shareLinks)
    .innerJoin(assets, eq(assets.id, shareLinks.assetId))
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .innerJoin(creator, eq(creator.id, shareLinks.createdBy))
    .leftJoin(versions, eq(versions.id, shareLinks.versionId))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, assets.projectId),
        eq(projectMembers.userId, shareLinks.createdBy),
      ),
    )
    .leftJoin(revoker, eq(revoker.id, shareLinks.revokedBy));
}

type LinkRow = NonNullable<ReturnType<ReturnType<typeof selectLinks>["get"]>>;

/**
 * Whether the link's binding holds (ADR 0019): the creator is an active human and global admin or at least editor in the
 * asset's current project; the asset has `kind = asset`, neither asset nor project is archived, and the version belongs
 * to the asset. Fail closed: whatever is missing counts as broken.
 */
function bindingHolds(row: LinkRow): boolean {
  if (row.creator.kind !== "human" || row.creatorDisabledAt !== null) return false;
  const editor = row.memberRole !== null && roleAtLeast(row.memberRole, "editor");
  if (row.creatorIsAdmin !== true && !editor) return false;
  if (row.assetKind !== "asset" || row.assetArchivedAt !== null || row.projectArchivedAt !== null) {
    return false;
  }
  return row.versionAssetId !== null && row.versionAssetId === row.assetId;
}

/**
 * The state of a row, in this order: `revoked`, `expired` (`expires_at = now` counts as expired), `suspended` (binding
 * broken), otherwise `active`. The same check decides `resolveShareLink`: only `active` counts.
 */
function stateOf(row: LinkRow, now: Date): ShareLinkState {
  if (row.revokedAt !== null) return "revoked";
  if (row.expiresAt <= now) return "expired";
  return bindingHolds(row) ? "active" : "suspended";
}

function toShareLink(row: LinkRow, now: Date): ShareLink {
  return {
    id: row.id,
    assetId: row.assetId,
    projectId: row.projectId,
    label: row.label,
    // A missing version exists only with broken data; the link is suspended then anyway.
    version: row.versionNumber ?? 0,
    createdBy: row.creator,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    revokedBy: row.revoker,
    lastAccessedAt: row.lastAccessedAt,
    state: stateOf(row, now),
  };
}

const linkNotFound = () => new DomainError("not_found", "Guest link not found");

/** A guest link as a target in the audit log: the link ID with the reference `project/asset`, never token or label. */
const auditTarget = (row: Pick<LinkRow, "id" | "projectId" | "projectSlug" | "assetSlug">) => ({
  projectId: row.projectId,
  target: { type: "share_link" as const, id: row.id, ref: `${row.projectSlug}/${row.assetSlug}` },
});

/**
 * Creates a guest link and returns the token in plain text, the only time (32 random bytes as base64url, without a
 * prefix), along with the link. Errors: lifetime outside 1 to 90 whole days, label too long or creator not an active
 * human `invalid`; unknown asset `not_found`; candidate set `invalid` (ADR 0006); archived asset or project `conflict`;
 * asset without a version `invalid`; unknown version `not_found`. The route checks roles. With context
 * `share_link.created` in the same transaction.
 */
export function createShareLink(
  db: Conn,
  input: ShareLinkInput,
  now = new Date(),
  audit?: AuditContext,
): { token: string; shareLink: ShareLink } {
  const days = input.expiresInDays ?? SHARE_LINK_DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > SHARE_LINK_MAX_DAYS) {
    throw new DomainError(
      "invalid",
      `The lifetime is an integer from 1 to ${SHARE_LINK_MAX_DAYS} days`,
    );
  }
  const label = (input.label ?? "").trim();
  if (label.length > SHARE_LINK_LABEL_MAX_LENGTH) {
    throw new DomainError(
      "invalid",
      `The label has at most ${SHARE_LINK_LABEL_MAX_LENGTH} characters`,
    );
  }
  return db.transaction((tx) => {
    const person = tx
      .select({ kind: users.kind, disabledAt: users.disabledAt })
      .from(users)
      .where(eq(users.id, input.createdBy))
      .get();
    if (person?.kind !== "human" || person.disabledAt !== null) {
      throw new DomainError("invalid", "Only an active human creates guest links");
    }
    const asset = tx
      .select({
        kind: assets.kind,
        name: assets.name,
        type: assets.type,
        archivedAt: assets.archivedAt,
        currentVersionId: assets.currentVersionId,
        projectArchivedAt: projects.archivedAt,
      })
      .from(assets)
      .innerJoin(projects, eq(projects.id, assets.projectId))
      .where(eq(assets.id, input.assetId))
      .get();
    if (!asset) throw new DomainError("not_found", "Asset not found");
    if (asset.kind !== "asset") {
      throw new DomainError(
        "invalid",
        "A candidate set has no current version and cannot be shared",
      );
    }
    if (asset.archivedAt || asset.projectArchivedAt) {
      throw new DomainError(
        "conflict",
        "Archived assets and assets of archived projects cannot be shared",
      );
    }
    let versionId: string;
    if (input.version === undefined) {
      if (!asset.currentVersionId) {
        throw new DomainError("invalid", "The asset has no version yet");
      }
      versionId = asset.currentVersionId;
    } else {
      const version = tx
        .select({ id: versions.id })
        .from(versions)
        .where(and(eq(versions.assetId, input.assetId), eq(versions.number, input.version)))
        .get();
      if (!version) throw new DomainError("not_found", "Version not found");
      versionId = version.id;
    }

    // What guests see is frozen now (#22): a later rename or an attached rendition does not reach them.
    const frozen = Object.fromEntries(
      tx
        .select({ kind: renditions.kind, sha256: renditions.blobSha256, mime: renditions.mime })
        .from(renditions)
        .where(
          and(
            eq(renditions.versionId, versionId),
            // A still from the 3D viewer (ADR 0034) is bytes an editor sent, like a supplied one: frozen too.
            inArray(renditions.source, ["uploaded", "viewer"]),
            inArray(renditions.kind, [...SHARED_RENDITION_KINDS]),
          ),
        )
        .all()
        .map(({ kind, sha256, mime }) => [kind, { sha256, mime }]),
    );
    const token = newSecret("");
    const id = newId();
    tx.insert(shareLinks)
      .values({
        id,
        tokenSha256: hashSecret(token),
        assetId: input.assetId,
        versionId,
        label,
        assetName: asset.name,
        assetType: asset.type,
        renditions: frozen,
        createdBy: input.createdBy,
        expiresAt: new Date(now.getTime() + days * DAY_MS),
        createdAt: now,
      })
      .run();
    const row = selectLinks(tx).where(eq(shareLinks.id, id)).get() as LinkRow;
    recordAudit(tx, audit, () => ({
      action: "share_link.created",
      ...auditTarget(row),
      details: { versionNumber: row.versionNumber ?? 0, expiresAt: row.expiresAt.toISOString() },
    }));
    return { token, shareLink: toShareLink(row, now) };
  });
}

/** All links of an asset, including expired, revoked and suspended ones, newest first, each with `state`. */
export function listShareLinks(db: Conn, assetId: string, now = new Date()): ShareLink[] {
  return selectLinks(db)
    .where(eq(shareLinks.assetId, assetId))
    .orderBy(desc(shareLinks.createdAt), desc(shareLinks.id))
    .all()
    .map((row) => toShareLink(row, now));
}

/** A link by ID (for revocation: project and creator), otherwise `not_found` "Guest link not found". */
export function getShareLink(db: Conn, id: string, now = new Date()): ShareLink {
  const row = selectLinks(db).where(eq(shareLinks.id, id)).get();
  if (!row) throw linkNotFound();
  return toShareLink(row, now);
}

/**
 * Revokes a link (`revokedBy` `null` only for the admin token); it stops working with the next request. An already
 * revoked one stays unchanged and writes no second row. The route checks who may revoke. With context
 * `share_link.revoked` in the same transaction.
 */
export function revokeShareLink(
  db: Conn,
  id: string,
  revokedBy: string | null,
  now = new Date(),
  audit?: AuditContext,
): ShareLink {
  return db.transaction((tx) => {
    const row = selectLinks(tx).where(eq(shareLinks.id, id)).get();
    if (!row) throw linkNotFound();
    if (row.revokedAt !== null) return toShareLink(row, now);
    tx.update(shareLinks).set({ revokedAt: now, revokedBy }).where(eq(shareLinks.id, id)).run();
    recordAudit(tx, audit, () => ({
      action: "share_link.revoked",
      ...auditTarget(row),
      details: {},
    }));
    return toShareLink(selectLinks(tx).where(eq(shareLinks.id, id)).get() as LinkRow, now);
  });
}

/**
 * Revokes all links `userId` created that are neither revoked nor expired, suspended ones too (for `setUserDisabled`, in
 * its transaction). One `share_link.revoked` row per link with the actor's context; `revokedBy` is the acting admin
 * (`null` for the admin token). Returns the number.
 */
export function revokeShareLinksOf(
  db: Conn,
  userId: string,
  revokedBy: string | null,
  now = new Date(),
  audit?: AuditContext,
): number {
  return db.transaction((tx) => {
    const open = and(
      eq(shareLinks.createdBy, userId),
      isNull(shareLinks.revokedAt),
      gt(shareLinks.expiresAt, now),
    );
    const rows = selectLinks(tx).where(open).orderBy(shareLinks.id).all();
    if (rows.length === 0) return 0;
    tx.update(shareLinks)
      .set({ revokedAt: now, revokedBy })
      .where(
        and(
          open,
          inArray(
            shareLinks.id,
            rows.map((r) => r.id),
          ),
        ),
      )
      .run();
    for (const row of rows) {
      recordAudit(tx, audit, () => ({
        action: "share_link.revoked",
        ...auditTarget(row),
        details: {},
      }));
    }
    return rows.length;
  });
}

/**
 * The link for a token if it is valid now, otherwise `undefined`, without distinguishing the reasons (no oracle):
 * unknown, revoked, expired, creator not an active human with a role of editor or higher in the current project (or
 * global admin), asset not an `asset`, asset or project archived, version does not belong to the asset. One query via
 * the unique index on `token_sha256`, without a cache; the hit is compared in constant time. Writes nothing (the guest
 * request calls `touchShareLink` itself).
 */
export function resolveShareLink(
  db: Conn,
  token: string,
  now = new Date(),
): ResolvedShareLink | undefined {
  const hashed = hashSecret(token);
  const row = selectLinks(db).where(eq(shareLinks.tokenSha256, hashed)).get();
  if (!row || !timingSafeEqual(Buffer.from(row.tokenSha256, "hex"), Buffer.from(hashed, "hex"))) {
    return undefined;
  }
  if (stateOf(row, now) !== "active" || row.versionNumber === null) return undefined;
  return {
    id: row.id,
    assetId: row.assetId,
    versionId: row.versionId,
    versionNumber: row.versionNumber,
    projectId: row.projectId,
    expiresAt: row.expiresAt,
    lastAccessedAt: row.lastAccessedAt,
  };
}

/**
 * Records a guest's access in `last_accessed_at`, at most once per minute (N-2). Only for valid links, only from the
 * guest view request. Returns whether it wrote.
 */
export function touchShareLink(db: Conn, id: string, now = new Date()): boolean {
  const due: SQL | undefined = or(
    isNull(shareLinks.lastAccessedAt),
    lte(shareLinks.lastAccessedAt, new Date(now.getTime() - SHARE_LINK_TOUCH_MS)),
  );
  return (
    db
      .update(shareLinks)
      .set({ lastAccessedAt: now })
      .where(and(eq(shareLinks.id, id), due))
      .run().changes > 0
  );
}

// ---------------------------------------------------------------- Guest view

/**
 * Rendition kinds guests see and fetch (ADR 0019): the large thumbnail and the 3D preview. The uploader chooses a
 * rendition's kind freely (`prompt-txt`, `workflow-json`, …); anything except these does not exist for guests.
 * `thumb-256` is the library's card, and the guest page shows no cards. One more kind needs a reason.
 */
export const SHARED_RENDITION_KINDS: readonly string[] = ["thumb-1024", PREVIEW_GLB_KIND];

/** A file or rendition as `serveBlob` delivers it. The SHA-256 stays in the server (ETag), never in the DTO. */
export type SharedBlob = { sha256: string; size: number; mime: string };
export type SharedFile = SharedBlob & { path: string };
export type SharedRendition = SharedBlob & { kind: string };

/**
 * The guest view of a frozen version (ADR 0019, "Guest view: whitelist DTO"), already checked: `image` only for images
 * with two finite dimensions greater than 0, `model` only for models with valid `triangles` or `size` and for every
 * OBJ/STL (then with `up` and `unit` from `metadata.model`, resolved, so the viewer sets it up correctly).
 */
export type SharedView = {
  name: string;
  type: AssetType;
  expiresAt: Date;
  version: {
    number: number;
    file: { path: string; size: number; mime: string };
    renditions: { kind: string; size: number; mime: string }[];
    image?: { width: number; height: number };
    model?: {
      triangles?: number;
      /** In meters, Y up, also for OBJ/STL (converted with `metadata.model`). */
      size?: [number, number, number];
      fromPreview: boolean;
    } & ModelOrientation;
  };
};

/** What the guest functions need from the valid link: asset and version come from the row, never from the client. */
export type SharedLink = Pick<ResolvedShareLink, "id" | "assetId" | "versionId" | "expiresAt">;

/**
 * The renditions guests get, by kind (#22): the supplied ones frozen in the link row when it was created, plus the
 * generated ones of the version that are read live (the server makes them from the frozen main file; thumbnails may
 * still be in the making when the link is created). A rendition supplied later never counts; a frozen kind wins over a
 * live row of the same kind. Only `SHARED_RENDITION_KINDS`; a frozen rendition whose blob is gone is left out.
 */
function sharedRenditionsOf(db: Conn, link: SharedLink): SharedRendition[] {
  const row = db
    .select({ renditions: shareLinks.renditions })
    .from(shareLinks)
    .where(eq(shareLinks.id, link.id))
    .get();
  const frozen = Object.entries(row?.renditions ?? {}).filter(([kind]) =>
    SHARED_RENDITION_KINDS.includes(kind),
  );
  const sizes = new Map(
    frozen.length === 0
      ? []
      : db
          .select({ sha256: blobs.sha256, size: blobs.size })
          .from(blobs)
          .where(
            inArray(
              blobs.sha256,
              frozen.map(([, r]) => r.sha256),
            ),
          )
          .all()
          .map((b) => [b.sha256, b.size]),
  );
  const result = new Map<string, SharedRendition>();
  for (const [kind, { sha256, mime }] of frozen) {
    const size = sizes.get(sha256);
    if (size !== undefined) result.set(kind, { kind, sha256, size, mime });
  }
  const generated = db
    .select({
      kind: renditions.kind,
      sha256: blobs.sha256,
      size: blobs.size,
      mime: renditions.mime,
    })
    .from(renditions)
    .innerJoin(blobs, eq(blobs.sha256, renditions.blobSha256))
    .where(
      and(
        eq(renditions.versionId, link.versionId),
        eq(renditions.source, "generated"),
        inArray(renditions.kind, [...SHARED_RENDITION_KINDS]),
      ),
    )
    .all();
  for (const r of generated) if (!result.has(r.kind)) result.set(r.kind, r);
  return [...result.values()].sort((a, b) => a.kind.localeCompare(b.kind));
}

/** The main file of a version with its blob; without a main file (broken data) `undefined`. */
function mainFileOf(db: Conn, versionId: string): SharedFile | undefined {
  return db
    .select({
      path: versionFiles.path,
      sha256: blobs.sha256,
      size: blobs.size,
      mime: versionFiles.mime,
    })
    .from(versionFiles)
    .innerJoin(blobs, eq(blobs.sha256, versionFiles.blobSha256))
    .where(and(eq(versionFiles.versionId, versionId), eq(versionFiles.role, "main")))
    .get();
}

/**
 * A file of the link's version by path, if guests may fetch it: always the main file, an `extra` file only if the main
 * file is a `.gltf` (only there do buffers and textures load relatively; a `.glb` brings everything along, other formats
 * the viewer shows via `preview-glb`). Otherwise `undefined`, also for an unknown path. The path is compared exactly;
 * there is no way to files of other versions.
 */
export function sharedFile(db: Conn, link: SharedLink, path: string): SharedFile | undefined {
  const row = db
    .select({
      path: versionFiles.path,
      role: versionFiles.role,
      sha256: blobs.sha256,
      size: blobs.size,
      mime: versionFiles.mime,
    })
    .from(versionFiles)
    .innerJoin(blobs, eq(blobs.sha256, versionFiles.blobSha256))
    .where(and(eq(versionFiles.versionId, link.versionId), eq(versionFiles.path, path)))
    .get();
  if (!row) return undefined;
  const { role, ...file } = row;
  if (role === "main") return file;
  const main = mainFileOf(db, link.versionId);
  return main && gltfFormat(main) === "gltf" ? file : undefined;
}

/** A rendition of the link's version by kind, only for `SHARED_RENDITION_KINDS`; otherwise `undefined`. */
export function sharedRendition(
  db: Conn,
  link: SharedLink,
  kind: string,
): SharedRendition | undefined {
  if (!SHARED_RENDITION_KINDS.includes(kind)) return undefined;
  return sharedRenditionsOf(db, link).find((r) => r.kind === kind);
}

/**
 * A leaf from `metadata`, only if it has the JSON type `types`, otherwise `NULL`. Numbers only as `integer`/`real`, not
 * `true` (which SQLite would otherwise return as 1). If `metadata` is not JSON per RFC 8259 (say with `NaN`, which SQLite
 * would otherwise read as JSON5), there is nothing; `case` evaluates only after that, so a broken row does not throw.
 */
const leaf = (path: string, types: string) =>
  sql<unknown>`case when json_valid(${versions.metadata}) then case when json_type(${versions.metadata}, ${path}) in (${sql.raw(types)}) then json_extract(${versions.metadata}, ${path}) end end`;
const numberLeaf = (path: string) => leaf(path, "'integer', 'real'");
const textLeaf = (path: string) => leaf(path, "'text'");

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const BOX_SIZE = "$.auto.model.boundingBox.size";

/**
 * The guest view for the valid link, or `undefined` if asset, version or main file are missing (broken data; the route
 * then answers as for an invalid link). Only the DTO's columns are read: name and type of the asset, number of the
 * version, the main file, the allowed renditions and from `metadata` via `json_extract` exactly the leaves
 * `auto.image.width`, `auto.image.height`, `auto.model.triangles`, `auto.model.boundingBox.size` and
 * `auto.model.source`. Provenance, note, status, creator, tags, description, extra files, SHA-256 and other versions are
 * not even read. Every value from `metadata` is checked (`metadata.auto` can be overwritten freely): `image` only for
 * images with two finite numbers greater than 0, `model` only for models with finite `triangles` or exactly three
 * finite edge lengths; `fromPreview` exactly for `auto.model.source = preview-glb`. For OBJ and STL also `model.up` and
 * `model.unit` (valid, otherwise Y up and meters) and `size` converted from file units to meters if
 * `auto.model.unitAssumed` says so.
 */
export function getSharedView(db: Conn, link: SharedLink): SharedView | undefined {
  // Name and type as they were when the link was created (#22).
  const asset = db
    .select({ name: shareLinks.assetName, type: shareLinks.assetType })
    .from(shareLinks)
    .where(and(eq(shareLinks.id, link.id), eq(shareLinks.assetId, link.assetId)))
    .get();
  const version = db
    .select({
      number: versions.number,
      width: numberLeaf("$.auto.image.width"),
      height: numberLeaf("$.auto.image.height"),
      triangles: numberLeaf("$.auto.model.triangles"),
      boxLength: sql<unknown>`case when json_valid(${versions.metadata}) then json_array_length(${versions.metadata}, ${BOX_SIZE}) end`,
      x: numberLeaf(`${BOX_SIZE}[0]`),
      y: numberLeaf(`${BOX_SIZE}[1]`),
      z: numberLeaf(`${BOX_SIZE}[2]`),
      source: textLeaf("$.auto.model.source"),
      unitAssumed: leaf("$.auto.model.unitAssumed", "'true'"),
      up: textLeaf("$.model.up"),
      unit: textLeaf("$.model.unit"),
    })
    .from(versions)
    .where(and(eq(versions.id, link.versionId), eq(versions.assetId, link.assetId)))
    .get();
  const main = mainFileOf(db, link.versionId);
  if (!asset || !version || !main) return undefined;
  const shared = sharedRenditionsOf(db, link).map(({ kind, size, mime }) => ({ kind, size, mime }));

  const view: SharedView = {
    name: asset.name,
    type: asset.type,
    expiresAt: link.expiresAt,
    version: {
      number: version.number,
      file: { path: main.path, size: main.size, mime: main.mime },
      renditions: shared,
    },
  };
  const { width, height } = version;
  if (asset.type === "image" && finite(width) && finite(height) && width > 0 && height > 0) {
    view.version.image = { width, height };
  }
  if (asset.type === "model") {
    const triangles = finite(version.triangles) ? version.triangles : undefined;
    const box = [version.x, version.y, version.z];
    let size =
      version.boxLength === 3 && box.every(finite) ? (box as [number, number, number]) : undefined;
    // OBJ/STL: orientation and unit, so guests see the model upright and at real size (valid values only).
    const mesh = meshFormat(main) !== undefined;
    const given = Object.fromEntries(
      Object.entries({ up: version.up, unit: version.unit }).filter(([, v]) => v !== null),
    );
    const { up, unit } = modelOrientationOf({ model: given });
    if (mesh && size && version.unitAssumed) size = sizeInMeters(size, { up, unit });
    if (triangles !== undefined || size !== undefined || mesh) {
      view.version.model = {
        ...(triangles !== undefined ? { triangles } : {}),
        ...(size !== undefined ? { size } : {}),
        fromPreview: version.source === PREVIEW_GLB_KIND,
        ...(mesh ? { up, unit } : {}),
      };
    }
  }
  return view;
}
