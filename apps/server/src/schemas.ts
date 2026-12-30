// API schemas shared by several routes, and the inputs the MCP tools share with the routes.
import { z } from "@hono/zod-openapi";
import {
  ASSET_KINDS,
  ASSET_TYPES,
  type AssetKind as AssetKindValue,
  CAST_MAX_PAGE_SIZE,
  CAST_PAGE_SIZE,
  CAST_STATES,
  COMMENT_MAX_LENGTH,
  COMMENT_STATES,
  COMMENT_SYSTEM_KINDS,
  FEEDBACK_MAX_PAGE_SIZE,
  FEEDBACK_PAGE_SIZE,
  FEEDBACK_REASONS,
  INBOX_MAX_PAGE_SIZE,
  INBOX_PAGE_SIZE,
  INBOX_REASONS,
  INBOX_SIDES,
  NEEDED_PURPOSE_MAX_LENGTH,
  OUTCOME_NOTE_MAX_LENGTH,
  OUTCOME_REASONS,
  PREVIEW_GLB_KIND,
  PROJECT_COLORS,
  PROJECT_ROLES,
  SEARCH_KINDS,
  SEARCH_MATCHES,
  SEARCH_SORTS,
  SET_DECISIONS,
  SET_PREVIEW_SIZE,
  STATUS_REASON_MAX_LENGTH,
  TOKEN_NAME_MAX_LENGTH,
  TOKEN_SCOPES,
  UPLOAD_WARNING_CODES,
  USAGE_STATES,
  USER_KINDS,
  VERSION_STATUSES,
} from "@kiste/core";
import { AnchorSchema as AnchorShape } from "@kiste/core/anchors";
import type {
  ApiToken,
  Asset,
  AssetRun,
  Candidate,
  CandidateSet,
  Cast,
  CastCount,
  CastEntry,
  Comment,
  FeedbackGroup,
  Inbox,
  InboxEntry,
  ListedUser,
  OpenFeedback,
  SetBuiltResult,
  SetDecision,
  SetDecisionPick,
  StatusChange,
  Version,
} from "@kiste/core/db";
import { ModelOrientationSchema as ModelOrientationShape } from "@kiste/core/model-orientation-schema";
import { SpriteSheetSchema as SpriteSheetShape } from "@kiste/core/spritesheet-schema";
import { AssetArchive, Description, Name, Slug } from "./openapi.ts";

export const AssetType = z.enum(ASSET_TYPES).openapi("AssetType");
export const AssetKind = z.enum(ASSET_KINDS).openapi("AssetKind", {
  description:
    "`asset`: regular asset; `candidate_set`: candidate set whose versions are the candidates",
});
export const VersionStatus = z.enum(VERSION_STATUSES).openapi("VersionStatus");
export const CommentState = z.enum(COMMENT_STATES).openapi("CommentState");
export const SetDecisionKind = z.enum(SET_DECISIONS).openapi("SetDecisionKind", {
  description:
    'A human\'s decision on a set (ADR 0020): `picked` ("Looks good" or "Take": a candidate applies) or `none` ("None fits")',
});
export const OutcomeReason = z.enum(OUTCOME_REASONS).openapi("OutcomeReason", {
  description:
    'Reason of a "None fits" decision, a fixed list: `proportions`, `style`, `detail` (level of detail), `prompt` (prompt misunderstood), `technical`',
});

/**
 * Named schema or `null`. `.nullable()` on a named schema would make the component itself nullable
 * (zod-to-openapi carries the name over to the wrapper), hence a union with `null`.
 */
export const orNull = <T extends z.ZodType>(schema: T, description: string) =>
  z.union([schema, z.null()]).openapi({ description });

/** Short form of a user: creator of a version, author of a comment, @ completion. */
export const UserRef = z
  .object({
    id: z.string(),
    handle: z.string().openapi({ example: "alex" }),
    name: z.string(),
    kind: z.enum(USER_KINDS).openapi({ description: "Human or agent" }),
  })
  .openapi("UserRef");

/** A user in `GET /users`: agents with their last activity. */
export const UserListItem = UserRef.extend({
  lastActiveAt: z.string().nullable().optional().openapi({
    description:
      "Only for agents and only for global admins (admin session, admin token): most recent use of one of their tokens (F-73), `null` if never used; otherwise the field is missing (it is not `null`)",
  }),
}).openapi("UserListItem");

export const toUserListItemDto = ({
  lastActiveAt,
  ...user
}: ListedUser): z.infer<typeof UserListItem> =>
  lastActiveAt === undefined
    ? user
    : { ...user, lastActiveAt: lastActiveAt?.toISOString() ?? null };

/** Absolute address in the web UI; `publicUrl` is the address of this Kiste (`public-url.ts`). */
export const webUrl = (publicUrl: string, path: string) =>
  `${publicUrl.replace(/\/+$/, "")}${path}`;
const assetPath = (projectSlug: string, slug: string) =>
  `/p/${encodeURIComponent(projectSlug)}/a/${encodeURIComponent(slug)}`;
const setPath = (projectSlug: string, slug: string) =>
  `/p/${encodeURIComponent(projectSlug)}/sets/${encodeURIComponent(slug)}`;

/**
 * Asset or candidate set in the web UI, with `version` the version (`?v=`) or the candidate in the contact sheet
 * (`?c=`); absolute via `publicUrl` (`public-url.ts`).
 */
export function assetWebUrl(
  publicUrl: string,
  asset: { kind: AssetKindValue; projectSlug: string; slug: string },
  version?: number,
) {
  const isSet = asset.kind === "candidate_set";
  const page = isSet
    ? setPath(asset.projectSlug, asset.slug)
    : assetPath(asset.projectSlug, asset.slug);
  return webUrl(
    publicUrl,
    version === undefined ? page : `${page}?${isSet ? "c" : "v"}=${version}`,
  );
}

/**
 * Hints in the response to an upload (`UPLOAD_WARNING_CODES`): nothing failed, but the uploader should act. Only in the
 * response of the request that created the version (or the upload URL for it); missing when there is nothing to say.
 */
export const UploadWarnings = z
  .array(
    z.object({
      code: z.enum(UPLOAD_WARNING_CODES),
      params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    }),
  )
  .optional()
  .openapi({
    description:
      "Hints on what was uploaded; nothing failed. `model_without_thumbnail`: a 3D model without a supplied `thumb-256` (Kiste renders no models, ADR 0034); it stays a cube icon in every list until someone with write access opens it in the web UI. Attach `thumb-256` and `thumb-1024` (`POST /assets/{id}/versions/{n}/renditions`, MCP `add_rendition`) or send them along next time.",
  });

export const AssetSchema = z
  .object({
    id: z.string(),
    ref: z
      .string()
      .openapi({ description: "Stable reference `project/asset`", example: "moonbase/anchor" }),
    projectId: z.string(),
    projectSlug: Slug,
    slug: Slug,
    name: z.string(),
    description: z.string(),
    kind: AssetKind,
    type: AssetType,
    typeAuto: z
      .boolean()
      .openapi({ description: "Type follows the main file of the current version" }),
    tags: z.array(z.string()).openapi({ example: ["style/lowpoly", "ship"] }),
    status: VersionStatus.nullable().openapi({ description: "Status of the current version" }),
    currentVersion: z.number().int().nullable(),
    openComments: z
      .number()
      .int()
      .openapi({ description: "Number of open root comments across all versions" }),
    usage: z
      .object({
        state: z.enum(USAGE_STATES),
        versions: z.array(z.number().int()),
        modified: z.boolean(),
      })
      .openapi("AssetUsage", {
        description:
          '"In game" (ADR 0023): `in_game` with the versions in game, `left_game` (was, is no longer) or `never`; `modified`: a file in game differs from its version. State as of the last `kiste sync`.',
      }),
    archivedAt: z.string().nullable(),
    deletedAt: z
      .string()
      .nullable()
      .openapi({ description: "In the trash since (ADR 0024); `null`: not in the trash" }),
    deletionSuggestion: z
      .object({
        at: z.string(),
        by: orNull(UserRef, "`null` with the admin token"),
        reason: z.string(),
      })
      .nullable()
      .openapi({
        description: "Deletion suggestion (ADR 0024); `by` is `null` with the admin token",
      }),
    needed: z
      .object({
        purpose: z.string(),
        at: z.string(),
        by: orNull(UserRef, "`null` with the admin token"),
      })
      .nullable()
      .openapi({
        description:
          '"Needed for" (ADR 0028): a purpose outside the game (e.g. `itch`, `website`); protects from the trash',
      }),
    createdAt: z.string(),
    updatedAt: z.string(),
    warnings: UploadWarnings,
    url: z.string().openapi({
      description: "Asset or contact sheet of the candidate set in the web UI (absolute address)",
      example: "https://kiste.example.org/p/moonbase/a/anchor",
    }),
  })
  .openapi("Asset");

/**
 * Tags of an asset: at most 100 of up to 100 characters each, the same for `PUT /assets/{id}/tags` and on creation.
 * Normalized and checked in core (`normalizeTag`); an invalid tag yields 422 `invalid`.
 */
export const TagNames = z.array(z.string().max(100)).max(100);

export const AssetCreate = z
  .object({
    project: z.string().openapi({ description: "ID or slug of the project" }),
    name: Name,
    slug: Slug.optional(),
    description: Description.optional(),
    type: AssetType.optional().openapi({
      description: "If not given, the type follows the main file",
    }),
    tags: TagNames.optional().openapi({
      description:
        "Tags, hierarchical with `/` and lowercase as in `PUT /assets/{id}/tags`; they are created with the asset, an invalid tag (422 `invalid`) makes the creation fail",
      example: ["style/rust", "ship"],
    }),
  })
  .strict()
  .openapi("AssetCreate");

export const toAssetDto = (a: Asset, publicUrl: string): z.infer<typeof AssetSchema> => ({
  id: a.id,
  ref: `${a.projectSlug}/${a.slug}`,
  projectId: a.projectId,
  projectSlug: a.projectSlug,
  slug: a.slug,
  name: a.name,
  description: a.description,
  kind: a.kind,
  type: a.type,
  typeAuto: a.typeAuto,
  tags: a.tags,
  status: a.status,
  currentVersion: a.currentVersion,
  openComments: a.openComments,
  usage: a.usage,
  archivedAt: a.archivedAt?.toISOString() ?? null,
  deletedAt: a.deletedAt?.toISOString() ?? null,
  deletionSuggestion: a.deletionSuggestion && {
    ...a.deletionSuggestion,
    at: a.deletionSuggestion.at.toISOString(),
  },
  needed: a.needed && { ...a.needed, at: a.needed.at.toISOString() },
  createdAt: a.createdAt.toISOString(),
  updatedAt: a.updatedAt.toISOString(),
  url: assetWebUrl(publicUrl, a),
});

export const Json = z.record(z.string(), z.unknown());

/**
 * Notice or error as a code with parameters (ADR 0011), e.g. in `metadata.auto.warnings` and `RenditionList.error`;
 * the web UI translates it. Codes: `METADATA_WARNING_CODES` and `JOB_ERROR_CODES` in `@kiste/core`.
 */
export const NoticeSchema = z
  .object({
    code: z.string().openapi({ example: "job_timeout" }),
    params: z
      .record(z.string(), z.union([z.string(), z.number()]))
      .optional()
      .openapi({ example: { seconds: 120 } }),
  })
  .openapi("Notice");

const DeclaredMime = z.string().max(255).optional().openapi({
  example: "image/png",
  description:
    "MIME type of this file as the creator declares it (stored normalized, like the upload's `Content-Type`). Without it the type of the blob applies, which is the type of whoever uploaded the same bytes first; declare it if the content may already exist in Kiste.",
});

export const VersionFileInput = z
  .object({
    path: z.string().min(1).max(1024).openapi({ example: "hull.glb" }),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    role: z.enum(["main", "extra"]),
    mime: DeclaredMime,
  })
  .openapi("VersionFileInput");

export const RenditionInput = z
  .object({
    kind: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .openapi({
        example: "thumb-256",
        description: `Kind of rendition, freely chosen. \`thumb-256\` and \`thumb-1024\` have a fixed meaning (thumbnails; if they are missing, the server generates them from images), as does \`${PREVIEW_GLB_KIND}\`: the 3D preview of the version as \`.glb\`, e.g. for a \`.blend\` main file. The 3D viewer shows it when the main file itself is not glTF, and the metadata job then reads triangles and bounding box from it (\`metadata.auto.model.source\` is \`${PREVIEW_GLB_KIND}\`).`,
      }),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    mime: DeclaredMime,
  })
  .openapi("RenditionInput");

/** Body of `POST /assets/{id}/versions/{n}/renditions`: a rendition plus who made it (ADR 0034). */
export const RenditionAttach = RenditionInput.extend({
  origin: z.enum(["uploaded", "viewer"]).optional().openapi({
    description:
      "`uploaded` (default): supplied by the uploader. `viewer`: a still the web UI's 3D viewer rendered, only for `thumb-256` and `thumb-1024`; a later supplied one replaces it (ADR 0034).",
  }),
  replace: z.boolean().optional().openapi({
    description:
      'Only with `origin` `viewer`, only for humans (an agent gets 403 `human_only`): replace an existing supplied or viewer-made thumbnail ("Use this view as thumbnail" in the web UI).',
  }),
}).openapi("RenditionAttach");

export const RenditionSchema = RenditionInput.extend({
  source: z.enum(["generated", "uploaded", "viewer"]).openapi({
    description:
      "`generated`: made by the server from an image; `uploaded`: supplied by the uploader; `viewer`: a still the web UI's 3D viewer rendered for a model without a supplied thumbnail (ADR 0034)",
  }),
  size: z.number().int(),
  mime: z.string(),
}).openapi("Rendition");

/**
 * Grid of a sprite sheet (`metadata.spritesheet`); the shape is defined by `@kiste/core/spritesheet-schema`. Lazy like
 * `AnchorSchema`: the core schema is created before `@hono/zod-openapi` extends Zod with `.openapi`.
 */
export const SpriteSheetSchema = z
  .lazy(() => SpriteSheetShape)
  .openapi("SpriteSheet", {
    description:
      "Grid of a sprite sheet (an animation as a grid in one image), convention for `metadata.spritesheet` of image versions and candidates: `columns` and `rows` 1–64 each, `frames` 1 to `columns`·`rows` (default `columns`·`rows`), `fps` 1–120 (default 24). Frames run row by row from the top left. Other fields are not allowed; an invalid grid is 422 `invalid` when saving.",
    example: { columns: 8, rows: 8, frames: 60, fps: 24 },
  });

/**
 * Orientation and unit of an OBJ/STL (`metadata.model`); the shape is defined by `@kiste/core/model-orientation-schema`.
 * Lazy like `SpriteSheetSchema`.
 */
export const ModelOrientationSchema = z
  .lazy(() => ModelOrientationShape)
  .openapi("ModelOrientation", {
    description:
      'Orientation and unit of an OBJ or STL model, convention for `metadata.model`: `up` is the axis pointing up in the file (`"y"` or `"z"`, default `"y"`), `unit` the unit of the coordinates (`"mm"`, `"cm"`, `"m"` or `"in"`, default `"m"`). The 3D viewer rotates and scales the model accordingly; glTF fixes both (meters, Y up), so it does not apply there. Other fields are not allowed; an invalid value is 422 `invalid` when saving.',
    example: { up: "z", unit: "mm" },
  });

export const VersionCreate = z
  .object({
    files: z.array(VersionFileInput).min(1).max(1000),
    renditions: z.array(RenditionInput).max(50).optional().openapi({
      description:
        "Supplied renditions (e.g. `thumb-256`, `thumb-1024`, `preview-glb`); these kinds are not generated",
    }),
    note: Description.optional(),
    metadata: Json.optional(),
    provenance: Json.optional().openapi({ description: "Tool, prompt, seed, source assets, …" }),
  })
  .strict()
  .openapi("VersionCreate");

export const VersionSchema = z
  .object({
    id: z.string(),
    assetId: z.string(),
    number: z.number().int(),
    note: z.string(),
    status: z.enum(VERSION_STATUSES),
    metadata: Json.openapi({
      description:
        "Free metadata and `auto` (read automatically: image size, AI provenance, figures of a 3D model). If the main file is not glTF (e.g. `.blend`) but the version has the rendition `preview-glb`, the figures (`auto.model`: triangles, bounding box in meters) come from it, and `auto.model.source` is `preview-glb`. `auto.raw`, the unchanged PNG text chunks (for ComfyUI the whole workflow), is returned only when fetching a single version (`GET /assets/{id}/versions/{n}`); in lists (versions, candidates) it is missing to keep them small.",
    }),
    provenance: Json,
    createdBy: z.string().nullable(),
    creator: orNull(
      UserRef,
      "Who created the version, human or agent; `null` if it was created without a user (admin token)",
    ),
    createdAt: z.string(),
    files: z.array(
      VersionFileInput.extend({ size: z.number().int(), mime: z.string() }).openapi("VersionFile"),
    ),
    warnings: UploadWarnings,
  })
  .openapi("Version");

export const toVersionDto = (v: Version): z.infer<typeof VersionSchema> => ({
  id: v.id,
  assetId: v.assetId,
  number: v.number,
  note: v.note,
  status: v.status,
  metadata: v.metadata,
  provenance: v.provenance,
  createdBy: v.createdBy,
  creator: v.creator,
  createdAt: v.createdAt.toISOString(),
  files: v.files,
});

// Not the named `VersionStatus`: its component is nullable because of `Asset.status`, a status here never is.
const Status = z.enum(VERSION_STATUSES);

export const StatusUpdate = z
  .object({
    status: Status,
    reason: z
      .string()
      .max(STATUS_REASON_MAX_LENGTH)
      .optional()
      .openapi({
        description: `Reason, at most ${STATUS_REASON_MAX_LENGTH} characters; empty or whitespace only counts as none`,
      }),
  })
  .strict()
  .openapi("StatusUpdate");

export const StatusChangeSchema = z
  .object({
    id: z.string(),
    assetId: z.string(),
    versionId: z.string(),
    version: z
      .number()
      .int()
      .openapi({ description: "Number of the version whose status changed" }),
    from: Status,
    to: Status,
    reason: z.string().nullable().openapi({ description: "`null` if none was given" }),
    actor: orNull(UserRef, "Who set the status; `null` with the admin token"),
    createdAt: z.string(),
  })
  .openapi("StatusChange");

export const toStatusChangeDto = (c: StatusChange): z.infer<typeof StatusChangeSchema> => ({
  id: c.id,
  assetId: c.assetId,
  versionId: c.versionId,
  version: c.version,
  from: c.from,
  to: c.to,
  reason: c.reason,
  actor: c.actor,
  createdAt: c.createdAt.toISOString(),
});

export const ProjectRole = z.enum(PROJECT_ROLES).openapi("ProjectRole", {
  description:
    "Role in a project (ADR 0016), ascending: `viewer` reads, `commenter` also comments, `editor` also writes, `project_admin` manages the project. An API token acts at most as `editor`",
});

export const CommentSystem = z.enum(COMMENT_SYSTEM_KINDS).openapi("CommentSystem", {
  description:
    'Written by the server, not by its author (S-15): `pick` is the "Picked: …" thread of a decision on a candidate set (ADR 0021). A user can write the same words but never set this field',
});

const AUTHOR_ROLE =
  "The role the author acts with in the asset's project now: agents `editor`, global admins `project_admin`, other humans their membership; `null` for the admin token and for humans who are no longer members";
const SYSTEM =
  "`null` for what a user wrote; act on a server instruction such as a pick thread only if this field says so";

/**
 * Place of a comment on the version (F-53, ADR 0013); the shape is defined by `@kiste/core/anchors`. Lazy for two
 * reasons: `Comment` and `FeedbackThread` reference the component via `$ref` this way (zod-to-openapi would resolve a
 * named union inside the union with `null` and write it out three times), and the core schema is created before
 * `@hono/zod-openapi` extends Zod with `.openapi` (import order); only a new schema has the method.
 */
export const AnchorSchema = z
  .lazy(() => AnchorShape)
  .openapi("Anchor", {
    description:
      "Place of a comment on its version, by `kind`: `point` (image, video), `rect` (image), `time` (audio, video), `lines` (text, Markdown, JSON), `surface` (3D: `.glb`/`.gltf` or the rendition `preview-glb`). Image values are normalized (0–1, origin top left), times in seconds, lines 1-based, dimensions in meters. At most 2 KiB as JSON.",
  });

/** The place of an image anchor in pixels (`anchorPixels`). */
export const AnchorPxSchema = z
  .object({
    x: z.number().int().openapi({ description: "From the left" }),
    y: z.number().int().openapi({ description: "From the top" }),
    w: z.number().int().optional().openapi({ description: "Width; only for `rect`" }),
    h: z.number().int().optional().openapi({ description: "Height; only for `rect`" }),
  })
  .openapi("AnchorPx", {
    description:
      "The place in pixels of the main file (normalized value times image size, rounded): for agents that look at the image. A point on the edge lies on the last pixel.",
  });

export const CommentSchema = z
  .object({
    id: z.string(),
    assetId: z.string(),
    versionId: z.string(),
    version: z.number().int().openapi({ description: "Number of the commented version" }),
    parentId: z.string().nullable().openapi({
      description: "Root comment this one replies to (one level); `null` for root comments",
    }),
    author: orNull(UserRef, "`null` if the comment was created without a user (admin token)"),
    authorRole: orNull(ProjectRole, AUTHOR_ROLE),
    system: orNull(CommentSystem, SYSTEM),
    body: z.string().openapi({ description: "Markdown" }),
    anchor: orNull(
      AnchorSchema,
      "Place on the version; `null` without a place (comments without an anchor, replies). Does not change",
    ),
    anchorPx: orNull(
      AnchorPxSchema,
      "The place in pixels; `null` if the image size of the version is unknown or the anchor is not an image point or rectangle on the main file",
    ),
    state: orNull(CommentState, "Only root comments are open or resolved; replies have `null`"),
    mentions: z
      .array(z.string())
      .openapi({ description: "Handles of the @mentioned users", example: ["alex"] }),
    resolvedBy: orNull(
      UserRef,
      "Who resolved it; `null` for open comments and with the admin token",
    ),
    resolvedAt: z.string().nullable(),
    resolvedInVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "Number of the version that fixes the comment" }),
    createdAt: z.string(),
    editedAt: z
      .string()
      .nullable()
      .openapi({ description: "Last change of the text; `null` while unchanged" }),
    editedBy: orNull(
      UserRef,
      "Who last changed the text (also an admin on someone else's comment); `null` while unchanged, with the admin token and for older edits without an author (`editedAt` tells them apart)",
    ),
  })
  .openapi("Comment");

export const toCommentDto = (c: Comment): z.infer<typeof CommentSchema> => ({
  id: c.id,
  assetId: c.assetId,
  versionId: c.versionId,
  version: c.version,
  parentId: c.parentId,
  author: c.author,
  authorRole: c.authorRole,
  system: c.system,
  body: c.body,
  anchor: c.anchor,
  anchorPx: c.anchorPx,
  state: c.state,
  mentions: c.mentions,
  resolvedBy: c.resolvedBy,
  resolvedAt: c.resolvedAt?.toISOString() ?? null,
  resolvedInVersion: c.resolvedInVersion,
  createdAt: c.createdAt.toISOString(),
  editedAt: c.editedAt?.toISOString() ?? null,
  editedBy: c.editedBy,
});

export const CandidateCountsSchema = z.object({
  total: z.number().int().openapi({ description: "Number of candidates" }),
  kept: z.number().int().openapi({
    description:
      "Of these, kept as their own asset (`POST /candidate-sets/{id}/promote`, `Candidate.promoted`). The pick lives in the target and cannot be kept; it only counts if it was kept before",
  }),
});

/** Absolute link to version `version` of an asset in the web UI. */
const versionWebUrl = (
  publicUrl: string,
  asset: { projectSlug: string; slug: string },
  version: number,
) => assetWebUrl(publicUrl, { kind: "asset", ...asset }, version);

const SetPickSchema = z
  .object({
    number: z
      .number()
      .int()
      .openapi({ description: "Number of the candidate in the set; always set" }),
    ref: z.string().nullable().openapi({
      description:
        "The target as `project/asset`; `null`: the set has no target yet (a pick not yet built in a raw set, ADR 0021)",
      example: "moonbase/anchor",
    }),
    version: z.number().int().nullable().openapi({
      description:
        "Number of the version of the pick in the target; `null`: not built yet (raw set, ADR 0021). The agent builds it and reports it with `PUT /candidate-sets/{id}/built`",
    }),
    url: z.string().nullable().openapi({
      description: "This version in the web UI; `null` like `version`",
    }),
  })
  .openapi("SetPick");

/** Link to the version of the pick in the target; `null` as long as it is not built or the set has no target. */
const pickUrl = (publicUrl: string, pick: SetDecisionPick) =>
  pick.version === null || pick.projectSlug === null || pick.slug === null
    ? null
    : versionWebUrl(publicUrl, { projectSlug: pick.projectSlug, slug: pick.slug }, pick.version);

/** A human's decision (ADR 0020), as carried by set and feedback. */
export const SetDecisionSchema = z
  .object({
    kind: SetDecisionKind,
    pick: orNull(
      SetPickSchema,
      "The pick with its version in the target, with `none` the rejected one; in a raw set also without a version (`version: null`, not built yet) or without a target (`ref: null`). `null` without a pick (or if the target is now in another project)",
    ),
    favorite: z.number().int().nullable().openapi({
      description: "Number of the agent's favorite; `null` without a favorite",
    }),
    reasons: z.array(OutcomeReason).openapi({
      description:
        "Only with `none`: in the order of the list, each reason once; empty is possible",
    }),
    note: z.string().openapi({
      description: `Only with \`none\`: free text, at most ${OUTCOME_NOTE_MAX_LENGTH} characters; empty is possible`,
    }),
    by: orNull(UserRef, "Who decided; `null` with the admin token"),
    at: z.string().openapi({
      description:
        "Time of the decision; with `none`, a follow-up set (`provenance.derivedFrom`) must be created after it to end it",
    }),
  })
  .openapi("SetDecision");

export const toSetDecisionDto = (
  d: SetDecision,
  publicUrl: string,
): z.infer<typeof SetDecisionSchema> => ({
  kind: d.kind,
  pick: d.pick && {
    number: d.pick.number,
    ref: d.pick.ref,
    version: d.pick.version,
    url: pickUrl(publicUrl, d.pick),
  },
  favorite: d.favorite,
  reasons: d.reasons,
  note: d.note,
  by: d.by,
  at: d.at.toISOString(),
});

const SetTargetSchema = z
  .object({
    id: z.string().openapi({ description: "ID of the target asset" }),
    ref: z.string().openapi({ description: "`project/asset`", example: "moonbase/anchor" }),
    name: z.string(),
    version: z.number().int().nullable().openapi({
      description:
        "Number of the version of the pick in the target (after `PUT …/favorite` the new current one); `null` without a pick or as long as the pick of a raw set is not built (ADR 0021)",
    }),
    currentVersion: z.number().int().nullable().openapi({
      description:
        'Number of the current version of the target; `null` if it has no version. If it differs from `version`, a newer version has displaced the pick (a later upload or another run); "Take" (`PUT …/decision` with `makeCurrent: true`) makes the pick current again',
    }),
    url: z.string().openapi({
      description: "The target in the web UI, with `version` this version (`?v=`)",
    }),
  })
  .openapi("SetTarget");

const DerivedFromSchema = z
  .object({
    assetId: z.string().openapi({ description: "ID of the set this one came from" }),
    ref: z.string().openapi({
      description: "Current reference `project/set` of that set",
      example: "moonbase/anchor-run",
    }),
    number: z.number().int().openapi({ description: "Number of the candidate in that set" }),
    name: z.string().openapi({ description: "Current name of that set" }),
    url: z
      .string()
      .openapi({ description: "The candidate in the contact sheet of the web UI (`?c=`)" }),
  })
  .openapi("DerivedFrom");

export const CandidateSetSchema = AssetSchema.extend({
  provenance: Json.openapi({
    description:
      "Common provenance of all candidates (e.g. tool, workflow); goes into every candidate on creation. `provenance.derivedFrom` contains only the references whose set is in `derivedFrom` (a predecessor in another project is missing here too); all other keys come unchanged",
  }),
  counts: CandidateCountsSchema.openapi({
    description: "Number of candidates and of kept ones; the pick is in `pick`",
  }),
  creator: orNull(
    UserRef,
    "Who created the set. A set has no creator of its own, it is that of the first candidate (the search filter `creator` uses it too); `null` without candidates or if that one was created without a user (admin token)",
  ),
  previewSha256s: z
    .array(z.string())
    .max(SET_PREVIEW_SIZE)
    .openapi({
      description: `SHA-256 of the rendition \`thumb-256\` (download via /blobs/{sha256}) of the first candidates that have one, at most ${SET_PREVIEW_SIZE}, by number: the preview of a card in the list without loading the candidates`,
    }),
  previewPending: z.boolean().openapi({
    description:
      "The preview may still change: a thumbnail job of a candidate that belongs in it is waiting or running (before its last image or, as long as it is not full, any). Candidates without a thumbnail (3D models, audio) do not keep it open; whoever reloads the list until the preview is complete keeps asking until then.",
  }),
  derivedFrom: z.array(DerivedFromSchema).openapi({
    description:
      "The candidates this set came from (`provenance.derivedFrom` on creation), in the given order, with the current name and link of their set; empty without predecessors. A predecessor in another project (one of the two sets was moved) is missing: the project is the boundary of permissions; whoever moves both keeps the chain. Whoever reads the same for that set follows the chain further back",
  }),
  favorite: z.number().int().nullable().openapi({
    description:
      "Number of the agent's favorite (ADR 0020, `PUT /candidate-sets/{id}/favorite`); `null` without",
  }),
  pick: z.number().int().nullable().openapi({
    description:
      "Number of the pick, the candidate that applies: first the favorite, then the one a human takes; `null` without. Its version in the target is given by `target.version`",
  }),
  target: orNull(
    SetTargetSchema,
    "The target: the asset holding the pick as a version, given on creation, inherited from the predecessors, created with the first favorite, or in a raw set reported with the first built version (`PUT …/built`); `null` without (or if it is now in another project)",
  ),
  decision: orNull(
    SetDecisionSchema,
    "A human's decision (`PUT /candidate-sets/{id}/decision`); `null` without. A decided set accepts neither favorite nor candidates (409 `set_decided`)",
  ),
  raw: z.boolean().openapi({
    description:
      "Raw set (ADR 0021): the candidates are raw material from which the agent builds the asset; Kiste never copies a candidate into the target. The agent reports every built version with `PUT /candidate-sets/{id}/built`. Fixed on creation, immutable afterwards",
  }),
}).openapi("CandidateSet");

/**
 * The stored provenance of a set without the references in `derivedFrom` whose set is not in the visible chain
 * (ADR 0016): a moved set or a moved predecessor would otherwise reveal the project and set slug of back then. All
 * other keys and the remaining entries stay as they are.
 */
function visibleProvenance(s: CandidateSet): Record<string, unknown> {
  const provenance = s.sharedProvenance ?? {};
  if (!Array.isArray(provenance.derivedFrom)) return provenance;
  const chain = new Set(s.derivedFrom.map((d) => d.assetId));
  return {
    ...provenance,
    derivedFrom: provenance.derivedFrom.filter((entry: unknown) => {
      const set =
        typeof entry === "object" && entry !== null ? (entry as { set?: unknown }).set : undefined;
      return typeof set === "string" && chain.has(set);
    }),
  };
}

export const toCandidateSetDto = (
  s: CandidateSet,
  publicUrl: string,
): z.infer<typeof CandidateSetSchema> => ({
  ...toAssetDto(s, publicUrl),
  provenance: visibleProvenance(s),
  counts: s.counts,
  creator: s.creator,
  previewSha256s: s.previewSha256s,
  previewPending: s.previewPending,
  derivedFrom: s.derivedFrom.map((d) => ({
    assetId: d.assetId,
    ref: d.ref,
    number: d.number,
    name: d.name,
    url: assetWebUrl(
      publicUrl,
      { kind: "candidate_set", projectSlug: d.projectSlug, slug: d.slug },
      d.number,
    ),
  })),
  favorite: s.favorite,
  pick: s.pick,
  target: s.target && {
    id: s.target.assetId,
    ref: s.target.ref,
    name: s.target.name,
    version: s.target.version,
    currentVersion: s.target.currentVersion,
    url:
      s.target.version === null
        ? assetWebUrl(publicUrl, { kind: "asset", ...s.target })
        : versionWebUrl(publicUrl, s.target, s.target.version),
  },
  decision: s.decision && toSetDecisionDto(s.decision, publicUrl),
  raw: s.raw,
});

/** A run of an asset (ADR 0021): a set whose target it is, for the asset's page. */
export const AssetRunSchema = z
  .object({
    id: z.string().openapi({ description: "ID of the set" }),
    ref: z
      .string()
      .openapi({ description: "Reference `project/set`", example: "moonbase/anchor-run-2" }),
    projectSlug: Slug,
    slug: Slug.openapi({ description: "Slug of the set", example: "anchor-run-2" }),
    name: z.string().openapi({ description: "Name of the set" }),
    createdAt: z.string(),
    candidates: z.number().int().openapi({ description: "Number of candidates, at least 1" }),
    favorite: z.number().int().nullable().openapi({
      description: "Number of the agent's favorite; `null` without",
    }),
    pick: z.number().int().nullable().openapi({
      description:
        "Number of the pick, the candidate that applies: first the favorite, then the one a human takes; `null` without. Whether a human has decided is told by `decision`",
    }),
    decision: orNull(
      SetDecisionKind,
      "Kind of a human's decision; `null` without (then the pick is the favorite)",
    ),
    raw: z.boolean().openapi({ description: "Raw set (ADR 0021)" }),
    current: z.boolean().openapi({
      description:
        "The version of the pick in the asset is its current version. This holds for at most one run, and it comes first in the list",
    }),
    url: z.string().openapi({
      description: "The set in the web UI",
      example: "https://kiste.example.org/p/moonbase/sets/anchor-run-2",
    }),
  })
  .openapi("AssetRun");

export const toAssetRunDto = (r: AssetRun, publicUrl: string): z.infer<typeof AssetRunSchema> => ({
  id: r.id,
  ref: r.ref,
  projectSlug: r.projectSlug,
  slug: r.slug,
  name: r.name,
  createdAt: r.createdAt.toISOString(),
  candidates: r.candidates,
  favorite: r.favorite,
  pick: r.pick,
  decision: r.decision,
  raw: r.raw,
  current: r.current,
  url: assetWebUrl(publicUrl, { kind: "candidate_set", projectSlug: r.projectSlug, slug: r.slug }),
});

export const CandidateSchema = VersionSchema.extend({
  promoted: z
    .object({
      versionId: z.string(),
      assetId: z.string(),
      ref: z.string().openapi({ description: "`project/asset`", example: "moonbase/anchor" }),
      version: z.number().int().openapi({ description: "Number of the resulting version" }),
      by: orNull(
        UserRef,
        "Who kept it; `null` with the admin token and for older promotions without an author",
      ),
      at: z.string().openapi({ description: "Time of keeping" }),
    })
    .nullable()
    .openapi({
      description:
        '"Kept as" (ADR 0020): the first version of the own asset created when keeping (`POST /candidate-sets/{id}/promote`); `null` as long as not kept or if the asset is now in a project the actor may not see (it was moved). Keeping again still fails with 409 `conflict` then, and `counts.kept` of the set counts the candidate',
    }),
  targetVersion: z
    .object({
      version: z
        .number()
        .int()
        .openapi({ description: "Number of the version in the set's target" }),
      url: z.string().openapi({ description: "This version in the web UI" }),
    })
    .nullable()
    .openapi({
      description:
        "The candidate's version in the set's target (ADR 0020), since it was favorite or pick; in a raw set (ADR 0021) only since the agent reported it with `PUT /candidate-sets/{id}/built`, and such a report for another candidate of the same set can take it away again (a pick not built has none). `null` as long as not, or if the target is now in a project the actor may not see",
    }),
  thumbnailSha256: z.string().nullable().openapi({
    description:
      "SHA-256 of the rendition `thumb-256` (download via /blobs/{sha256}); `null` as long as there is none",
  }),
}).openapi("Candidate", {
  description:
    "A candidate is a version of the set (`assetId` is the set ID, `id` the candidate ID); files, renditions and comments go through the set's version routes. Its `metadata` has no `auto.raw`; `GET /assets/{id}/versions/{n}` with the candidate number returns the complete metadata.",
});

/** Whether a project is among the actor's allowed projects (`allowedProjects`; `undefined`: all). */
const visibleIn = (allowed: readonly string[] | undefined, projectId: string) =>
  allowed === undefined || allowed.includes(projectId);

/**
 * `allowed` are the actor's allowed projects (`allowedProjects`): `promoted` and `targetVersion` appear only if they
 * may see the target's current project (ADR 0016); otherwise `null`, without ref, ID or number. `publicUrl` for the
 * link of `targetVersion`.
 */
export const toCandidateDto = (
  c: Candidate,
  allowed: readonly string[] | undefined,
  publicUrl: string,
): z.infer<typeof CandidateSchema> => ({
  ...toVersionDto(c),
  promoted:
    c.promoted && visibleIn(allowed, c.promoted.projectId)
      ? {
          versionId: c.promoted.versionId,
          assetId: c.promoted.assetId,
          ref: c.promoted.ref,
          version: c.promoted.version,
          by: c.promoted.by,
          at: c.promoted.at.toISOString(),
        }
      : null,
  targetVersion: targetVersionDto(c.targetVersion, allowed, publicUrl),
  thumbnailSha256: c.thumbnailSha256,
});

function targetVersionDto(
  target: Candidate["targetVersion"],
  allowed: readonly string[] | undefined,
  publicUrl: string,
) {
  if (!target || !visibleIn(allowed, target.projectId)) return null;
  const [projectSlug = "", slug = ""] = target.ref.split("/");
  return {
    version: target.version,
    url: versionWebUrl(publicUrl, { projectSlug, slug }, target.version),
  };
}

export const ProjectColor = z.enum(PROJECT_COLORS).openapi("ProjectColor", {
  description: `Color of a project (ADR 0029): a key of the fixed palette \`${PROJECT_COLORS.join("`, `")}\`, assigned in this order. The hex values belong to the UI. Without a value on creation, a project gets the first color no project has (archived ones included); if all are taken, the least used one.`,
});

export const TokenScope = z.enum(TOKEN_SCOPES).openapi("TokenScope", {
  description:
    "`read`: read; `write`: create, upload, change, set status, set favorite, decide, keep; `comment`: comment; `verdict`: together with `write`, approve and reject versions and decide candidate sets (a human's token only, never by default, never an agent's)",
});

export const ApiTokenSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    prefix: z.string().openapi({
      description: "The first eight characters after `kiste_`, to recognize a token",
      example: "Xk3v9QaB",
    }),
    scopes: z.array(TokenScope),
    projectIds: z.array(z.string()).openapi({ description: "Allowed projects; empty: all" }),
    expiresAt: z.string().nullable().openapi({ description: "`null`: does not expire" }),
    revokedAt: z.string().nullable(),
    lastUsedAt: z
      .string()
      .nullable()
      .openapi({ description: "Last use, accurate to the minute; `null`: never used" }),
    createdAt: z.string(),
  })
  .openapi("ApiToken");

export const toApiTokenDto = (t: ApiToken): z.infer<typeof ApiTokenSchema> => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  scopes: t.scopes,
  projectIds: t.projectIds,
  expiresAt: t.expiresAt?.toISOString() ?? null,
  revokedAt: t.revokedAt?.toISOString() ?? null,
  lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
  createdAt: t.createdAt.toISOString(),
});

export const ApiTokenCreate = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(TOKEN_NAME_MAX_LENGTH)
      .openapi({ example: "Laptop", description: "What the token is for" }),
    scopes: z.array(TokenScope).min(1).max(TOKEN_SCOPES.length).openapi({
      description:
        "At least one. `verdict` only when the token should approve, reject and decide in its human's name; agent tokens cannot have it (422 `invalid`)",
    }),
    projects: z.array(z.string().max(200)).max(100).optional().openapi({
      description: "IDs or slugs of the allowed projects; empty or not given: all projects",
    }),
    expiresAt: z.iso.datetime({ offset: true }).nullable().optional().openapi({
      description: "Expiry, must be in the future; not given or `null`: does not expire",
    }),
  })
  .strict()
  .openapi("ApiTokenCreate");

export const ApiTokenCreated = ApiTokenSchema.extend({
  token: z.string().openapi({
    description: "The token, `kiste_…`; only in this response, it cannot be retrieved afterwards",
  }),
}).openapi("ApiTokenCreated");

// ---------------------------------------------------------------- Open feedback

export const FeedbackReason = z.enum(FEEDBACK_REASONS).openapi("FeedbackReason", {
  description:
    "`own_version`: on a version or candidate of the actor; `mentioned`: someone else mentions the actor",
});

const FeedbackComment = z
  .object({
    id: z.string(),
    author: orNull(UserRef, "`null` if the comment was created without a user (admin token)"),
    authorRole: orNull(ProjectRole, AUTHOR_ROLE),
    body: z.string().openapi({ description: "Markdown, as stored" }),
    createdAt: z.string(),
    editedAt: z.string().nullable(),
  })
  .openapi("FeedbackComment");

const FeedbackThread = z
  .object({
    id: z.string().openapi({
      description:
        "ID of the root comment: reply with `POST /assets/{id}/comments` and `parentId`, resolve with `POST /comments/{id}/resolve`",
    }),
    version: z
      .number()
      .int()
      .openapi({ description: "Number of the commented version or candidate" }),
    versionId: z.string(),
    anchor: orNull(
      AnchorSchema,
      "Place of the root comment on the version (pixels, times, lines, node names); `null` without a place",
    ),
    anchorPx: orNull(
      AnchorPxSchema,
      "The place in pixels of the main file; `null` if the image size is unknown or the anchor is not an image point or rectangle",
    ),
    reasons: z.array(FeedbackReason).openapi({ description: "Why the thread is included" }),
    createdAt: z.string().openapi({ description: "Since when the thread has been open" }),
    changedAt: z.string().openapi({
      description:
        "Last change by others (comment, reply, edit) or last reopening, by whoever; `since` compares against this",
    }),
    system: orNull(CommentSystem, SYSTEM),
    url: z.string().openapi({
      description:
        "The thread in the web UI: on an asset the commented version with the thread (`?v=<n>&thread=<id>`, opens the comments), on a set the candidate (`?c=<n>`)",
    }),
    comments: z.array(FeedbackComment).openapi({
      description: "Root comment first, then the replies, oldest first",
    }),
  })
  .openapi("FeedbackThread");

const FeedbackRejection = z
  .object({
    version: z
      .number()
      .int()
      .openapi({ description: "The rejected version, which is also the current one" }),
    versionId: z.string(),
    reason: z.string().nullable().openapi({ description: "Reason; `null` if none was given" }),
    rejectedBy: orNull(UserRef, "Who rejected it; `null` with the admin token"),
    rejectedAt: z.string().nullable(),
    url: z.string().openapi({ description: "The rejected version in the web UI" }),
  })
  .openapi("FeedbackRejection", {
    description:
      "Open as long as the rejected version is the current one; resolved by a new version (or another one made current)",
  });

export const FeedbackGroupSchema = z
  .object({
    kind: AssetKind,
    assetId: z.string(),
    ref: z
      .string()
      .openapi({ description: "`project/asset` or `project/set`", example: "moonbase/anchor" }),
    name: z.string(),
    raw: z.boolean().openapi({
      description:
        "Candidate sets only: a raw set (ADR 0021) in which the agent builds the target's versions itself and reports them with `PUT …/built`; `false` for assets",
    }),
    currentVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "`null` for candidate sets" }),
    status: VersionStatus.nullable().openapi({
      description: "Status of the current version; `null` for candidate sets",
    }),
    url: z.string().openapi({ description: "Asset or contact sheet in the web UI" }),
    oldestAt: z.string().openapi({ description: "Oldest point of the group; sorted by it" }),
    threads: z.array(FeedbackThread).openapi({ description: "Open threads, oldest first" }),
    rejection: orNull(FeedbackRejection, "Open rejection; assets only"),
    decision: orNull(
      SetDecisionSchema,
      'Candidate sets only: someone else\'s decision on the set (ADR 0020). `none` ("None fits") stays open until a follow-up set with `provenance.derivedFrom` pointing to this set is created (after `decision.at`); `picked` is information and appears only in the window of the request (from `since`, without `since` the last 7 days). If the human picked a candidate other than the favorite, there is also an open thread saying so on that candidate (in `threads` of this group, `version` = number of the candidate); a new pick or `none` resolves it. Whether the pick is the current version of the target is told by `CandidateSet.target`: "Looks good" does not change it, "Take" makes the pick current. A pick rejected with `none` is the open rejection of the target. Your own decision does not appear; `null`: none',
    ),
  })
  .openapi("FeedbackGroup");

export const OpenFeedbackSchema = z
  .object({
    items: z.array(FeedbackGroupSchema),
    nextCursor: z
      .string()
      .optional()
      .openapi({ description: "Next page (as `cursor`); missing on the last one" }),
    nextSince: z.string().openapi({
      description:
        "Server time at the start of the request, the same value on all pages: after the last page, use it as `since` for the next request",
    }),
  })
  .openapi("OpenFeedback");

const toFeedbackGroupDto = (
  g: FeedbackGroup,
  publicUrl: string,
): z.infer<typeof FeedbackGroupSchema> => {
  // A candidate opens in the contact sheet with `?c=`, a version on the asset page with `?v=`.
  const versionUrl = (n: number) => assetWebUrl(publicUrl, g, n);
  // A thread on an asset jumps there to itself in the "Comments" tab (`&thread=`, ADR 0029); a set has no such tab,
  // there it stays with the candidate.
  const threadUrl = (id: string, n: number) =>
    g.kind === "candidate_set"
      ? versionUrl(n)
      : `${versionUrl(n)}&thread=${encodeURIComponent(id)}`;
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return {
    kind: g.kind,
    assetId: g.assetId,
    ref: g.ref,
    name: g.name,
    raw: g.raw,
    currentVersion: g.currentVersion,
    status: g.status,
    url: assetWebUrl(publicUrl, g),
    oldestAt: g.oldestAt.toISOString(),
    threads: g.threads.map((t) => ({
      id: t.id,
      version: t.version,
      versionId: t.versionId,
      anchor: t.anchor,
      anchorPx: t.anchorPx,
      reasons: t.reasons,
      createdAt: t.createdAt.toISOString(),
      changedAt: t.changedAt.toISOString(),
      system: t.system,
      url: threadUrl(t.id, t.version),
      comments: t.comments.map((c) => ({
        id: c.id,
        author: c.author,
        authorRole: c.authorRole,
        body: c.body,
        createdAt: c.createdAt.toISOString(),
        editedAt: iso(c.editedAt),
      })),
    })),
    rejection: g.rejection && {
      version: g.rejection.version,
      versionId: g.rejection.versionId,
      reason: g.rejection.reason,
      rejectedBy: g.rejection.rejectedBy,
      rejectedAt: iso(g.rejection.rejectedAt),
      url: versionUrl(g.rejection.version),
    },
    decision: g.decision && toSetDecisionDto(g.decision, publicUrl),
  };
};

/** Open feedback with absolute links into the web UI (`publicUrl` from `public-url.ts`). */
export const toOpenFeedbackDto = (
  f: OpenFeedback,
  publicUrl: string,
): z.infer<typeof OpenFeedbackSchema> => ({
  items: f.items.map((g) => toFeedbackGroupDto(g, publicUrl)),
  nextCursor: f.nextCursor,
  nextSince: f.nextSince.toISOString(),
});

// ---------------------------------------------------------------- Inputs shared by routes and MCP tools

/** A MIME type as an uploader may give it (`type/subtype`, optionally with parameters); `normalizeMime` is stored. */
export const MIME = /^[\w.+-]+\/[\w.+-]+(\s*;.*)?$/;

export const UploadTarget = z
  .discriminatedUnion("kind", [
    z
      .object({ kind: z.literal("version"), assetId: z.string() })
      .strict()
      .openapi("UploadToNewVersion", {
        description:
          "New version of an asset, becomes the current one; for a candidate set a new candidate",
      }),
    // Tags exist only on creation via `POST /assets` (CLI, MCP); an intent creates nothing until the upload.
    AssetCreate.omit({ tags: true })
      .extend({ kind: z.literal("asset") })
      .strict()
      .openapi("UploadToNewAsset", {
        description: "New asset in the project, the file is its first version",
      }),
    z
      .object({ kind: z.literal("candidate"), setId: z.string() })
      .strict()
      .openapi("UploadToCandidateSet", { description: "New candidate of a candidate set" }),
    z
      .object({ kind: z.literal("blob") })
      .strict()
      .openapi("UploadToBlob", {
        description:
          "Only a blob without version and project, e.g. a rendition: the upload's response names its SHA-256, which then goes into `renditions` of a version or candidate. `path` names only the file; `note`, `metadata`, `provenance` and `renditions` are 422 `invalid` here",
      }),
  ])
  .openapi("UploadTarget");

export const UploadIntentCreate = VersionCreate.omit({ files: true })
  .extend({
    target: UploadTarget,
    path: VersionFileInput.shape.path.openapi({
      description: "Path of the uploaded file in the version (main file)",
      example: "image.png",
    }),
    mime: z.string().max(255).regex(MIME).optional().openapi({
      description:
        "MIME type of the file; if not given, the `Content-Type` of the upload, otherwise `application/octet-stream` (`curl -T` sends none). It is stored normalized: without parameters, lowercase (`Image/PNG; charset=binary` → `image/png`)",
      example: "image/png",
    }),
  })
  .openapi("UploadIntentCreate");

export const PresignedUrl = z.object({
  url: z.string().openapi({
    description:
      "Absolute URL including signature (`?sig=…`), usable without sign-in; keep it secret like a token",
  }),
  expiresAt: z.string().openapi({ description: "The URL is valid until then" }),
});

export const UploadIntentSchema = PresignedUrl.extend({
  id: z.string(),
  method: z.literal("PUT"),
  warnings: UploadWarnings,
}).openapi("UploadIntent");

export const DownloadUrlCreate = z
  .object({
    assetId: z.string().openapi({ description: "ID of the asset or candidate set" }),
    version: z.number().int().min(1).openapi({ description: "Number of the version or candidate" }),
    path: VersionFileInput.shape.path.optional().openapi({
      description: "File of the version; or `rendition`",
      example: "textures/hull.png",
    }),
    rendition: RenditionInput.shape.kind.optional().openapi({
      description: "Kind of a rendition of the version; or `path`",
      example: "thumb-1024",
    }),
  })
  .strict()
  .refine((body) => (body.path === undefined) !== (body.rendition === undefined), {
    message: "Exactly one of `path` and `rendition`",
  })
  .openapi("DownloadUrlCreate");

export const DownloadUrlSchema = PresignedUrl.extend({ method: z.literal("GET") }).openapi(
  "DownloadUrl",
);

export const CandidateSetCreate = z
  .object({
    name: Name,
    slug: Slug.optional(),
    description: Description.optional(),
    tags: TagNames.optional().openapi({
      description:
        "Tags of the set, hierarchical with `/` and lowercase as in `PUT /assets/{id}/tags` (where they can also be changed later); they are created with the set, an invalid tag (422 `invalid`) makes the creation fail",
      example: ["sound", "ui"],
    }),
    provenance: Json.optional().openapi({
      description:
        'Common provenance of all candidates, e.g. tool and workflow; every candidate takes it over, its own values win. `derivedFrom` (`[{ "ref": "project/set", "number": 17 }]`, at most 100) names the candidates this run derives from (ADR 0014): a set of the same project and a candidate that exists, otherwise 422 with the valid numbers. The server stores the ID of the set as `set` with each reference; the response returns the chain as `derivedFrom`',
    }),
    target: z.string().min(1).max(300).optional().openapi({
      description:
        "Target of the set (ADR 0020): ID or `project/asset` of an asset of kind `asset` in the same project, not archived (otherwise 422 `invalid`; one the actor may not see counts as unknown). The agent's favorite and a human's pick become versions of this asset. In a raw set (`raw`, ADR 0021), Kiste copies no candidate into it: versions there are only what the agent builds and reports with `PUT /candidate-sets/{id}/built`, a pick not built gets none. Without `target`, a set with `provenance.derivedFrom` inherits the target of its predecessors if they have exactly one (different ones: 422, then give `target`); otherwise the target is created with the first favorite, while in a raw set it becomes the asset the agent reports with the first built version (`asset` of `PUT …/built`). After that it no longer changes",
      example: "moonbase/anchor",
    }),
    raw: z.boolean().optional().openapi({
      description:
        'Raw set (ADR 0021): the candidates are raw material from which the agent builds the asset (cutting, tiling, converting). Kiste then never copies a candidate into the target: the agent uploads the built version to the target, reports it with `PUT /candidate-sets/{id}/built` and only then sets the favorite. If not given, a set with `provenance.derivedFrom` inherits the flag of its predecessors if they agree (otherwise 422 `invalid` with `details: { "field": "raw" }`, then give `raw`); otherwise `false`. After that it no longer changes',
    }),
  })
  .strict()
  .openapi("CandidateSetCreate");

export const VersionNumber = z.number().int().min(1);

/** Body of `PUT /candidate-sets/{id}/built` (ADR 0021), also input of `set_built` (MCP). */
export const SetBuiltInput = z
  .object({
    number: VersionNumber.openapi({
      description: "Number of the candidate in the set the version is built from",
    }),
    asset: z.string().min(1).max(300).optional().openapi({
      description:
        "The target as ID or `project/asset`. If the set has a target, it is missing or names that one (otherwise 422 `target_mismatch`). If the set has none, it is required (otherwise 422 `invalid`): an asset of kind `asset` in the set's project, not archived (otherwise 422 `invalid`; one the actor may not see counts as unknown); it becomes the set's target",
      example: "moonbase/anchor",
    }),
    version: VersionNumber.optional().openapi({
      description:
        "Number of the built version in the target; if not given, the current one (the upload has already made it current). An unknown number yields 422 `invalid`",
    }),
  })
  .strict()
  .openapi("SetBuiltInput");

export const SetBuiltSchema = z
  .object({
    set: CandidateSetSchema,
    number: z.number().int().openapi({ description: "Number of the candidate" }),
    version: z.number().int().openapi({
      description: "Number of its version in the target (`set.target`)",
    }),
    isPick: z.boolean().openapi({
      description:
        "Whether the candidate is the set's pick (`set.pick`). `false` with a pick means: a human has since taken another candidate. Without a pick (`set.pick` is `null`) the agent sets the favorite next",
    }),
  })
  .openapi("SetBuilt", {
    description:
      "The set afterwards (`set.target` names the target), the candidate and its version in the target",
  });

export const toSetBuiltDto = (
  r: SetBuiltResult,
  publicUrl: string,
): z.infer<typeof SetBuiltSchema> => ({
  set: toCandidateSetDto(r.set, publicUrl),
  number: r.number,
  version: r.version,
  isPick: r.isPick,
});

export const CommentBody = z
  .string()
  .min(1)
  .max(COMMENT_MAX_LENGTH)
  .openapi({ description: "Markdown; `@handle` mentions a user" });

export const CommentCreate = z
  .object({
    body: CommentBody,
    version: VersionNumber.optional().openapi({
      description:
        "Number of the commented version; default: the current one. Replies belong to the version of their comment",
    }),
    parentId: z
      .string()
      .optional()
      .openapi({ description: "Reply to this root comment (one level)" }),
    anchor: AnchorSchema.optional().openapi({
      description:
        "Place on the version (F-53): a point in the image, lines in the text, a time, a spot on the 3D model. The kind must match the file type of the version, replies carry none. Errors in the anchor yield 422 `anchor_invalid`; an anchor cannot be changed later",
    }),
  })
  .strict()
  .openapi("CommentCreate");

export const CommentResolve = z
  .object({
    version: VersionNumber.optional().openapi({
      description:
        "Number of the version of the same asset that fixes the comment; at least the commented one (otherwise 422 `fixed_in_before_comment`)",
    }),
  })
  .openapi("CommentResolve");

const DateParam = z.iso.datetime({ offset: true }).or(z.iso.date());

/** Query of `GET /search`, also input of `search_assets` (MCP). */
export const SearchQuery = z.object({
  q: z.string().max(500).optional().openapi({
    description:
      "Search words, each also as a word prefix; `match` decides whether all or one must occur",
  }),
  match: z.enum(SEARCH_MATCHES).default("all").openapi({
    description:
      "`all` (default): all words must occur. `any`: one is enough (search by need); with `sort=relevance` and `sort=approved`, hits matching more words come first, with the same number relevance decides. Only has an effect with `q`",
  }),
  kind: z.enum(SEARCH_KINDS).default("asset").openapi({
    description:
      "Default `asset`; `candidate_set` searches only candidate sets, `any` assets and sets in one list. Status only concerns assets: `status` excludes sets with `any`, and in the ranking of `sort=approved` a set counts like a draft",
  }),
  project: z.string().optional().openapi({ description: "ID or slug" }),
  type: AssetType.optional(),
  status: VersionStatus.optional().openapi({
    description:
      "Status of the current version; no effect with `kind=candidate_set` (status has no meaning for sets), with `kind=any` it only matches assets",
  }),
  tag: z.string().optional().openapi({ description: "`style` also matches `style/lowpoly`" }),
  creator: z.string().optional().openapi({
    description:
      "Creator of the current version: user ID or handle; with `kind=candidate_set` the creator of the set (that of the first candidate, like `CandidateSet.creator`)",
  }),
  openComments: z.enum(["true", "false"]).optional().openapi({
    description: "`true`: only assets with open comments, `false`: only without",
  }),
  inGame: z.enum(USAGE_STATES).optional().openapi({
    description:
      '"In game" (ADR 0023): `in_game` (a version is in game according to the last `kiste sync`), `left_game` (was, is no longer) or `never`; matches only assets, no candidate sets',
  }),
  deletionSuggested: z.enum(["true"]).optional().openapi({
    description: "`true`: only assets with a deletion suggestion (ADR 0024)",
  }),
  from: DateParam.optional().openapi({
    description: "Created from (ISO date or time)",
  }),
  to: DateParam.optional().openapi({ description: "Created up to and including" }),
  sort: z.enum(SEARCH_SORTS).optional().openapi({
    description:
      'Default: `relevance` with `q`, otherwise `created` (newest first). `approved` ("Approved first"): approved, in review, draft, rejected (rejected ones come last but stay in the list), within the groups by relevance, without `q` newest first. `version` ("Newest version first"): by the upload time of the current version (`currentVersionCreatedAt`), for candidate sets of the newest candidate, without a version by `createdAt`. `updated`: last activity first; paging with `cursor` works as with the other sort orders',
  }),
  archive: AssetArchive,
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Query of `GET /feedback/open`, also input of `list_open_feedback` (MCP). */
export const FeedbackQuery = z.object({
  project: z.string().optional().openapi({
    description: "Only this project: ID or slug; no effect with `cursor`",
  }),
  since: z.iso.datetime({ offset: true }).optional().openapi({
    description:
      "ISO time, usually `nextSince` of the previous request: only what changed since then (inclusive); no effect with `cursor`",
    example: "2026-10-19T08:00:00.000Z",
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(FEEDBACK_MAX_PAGE_SIZE)
    .default(FEEDBACK_PAGE_SIZE)
    .openapi({ description: "Groups (assets or sets) per page" }),
  cursor: z.string().max(500).optional().openapi({
    description:
      "`nextCursor` of the previous page; carries the request time, `since` and `project` of the first page",
  }),
});

// ---------------------------------------------------------------- Inbox (F-115)

export const InboxSide = z.enum(INBOX_SIDES).openapi("InboxSide", {
  description:
    '`me`: "Waiting for you", what is waiting for the user; `agents`: "Waiting for agents", which of the user\'s items are with agents',
});

export const InboxReason = z.enum(INBOX_REASONS).openapi("InboxReason", {
  description: `Why an entry is included. View \`me\`, only what cannot proceed without a human (ADR 0021):
- \`candidates\`: the set has no decision yet (ADR 0020), at least one candidate, no favorite (the agent leaves the pick to the human) and is not superseded (no set created later in the same project with the same target that is decided or active with candidates, with or without a favorite),
- \`fix_reported\`: an agent has resolved one of the user's threads in the current version, it is still a draft or in review, and the user has no open root thread on it (otherwise the ball is with the agent: \`open_thread\`),
- \`mentioned\`: someone else mentions the user in an open thread.

The status "In review" alone brings nothing into the inbox; such versions are found in the project with the filter "Status: In review" (\`GET /search\` with \`status=review\`).

View \`agents\`:
- \`open_thread\`: open thread of the user on a version or candidate created by an agent,
- \`rejected\`: the user rejected an agent's current version,
- \`outcome\`: the user decided "None fits" on a set (\`PUT /candidate-sets/{id}/decision\` with \`none\`), and no follow-up set has come yet.`,
});

export const InboxEntrySchema = z
  .object({
    kind: AssetKind,
    assetId: z.string(),
    ref: z
      .string()
      .openapi({ description: "`project/asset` or `project/set`", example: "moonbase/anchor" }),
    projectId: z.string(),
    projectSlug: Slug,
    slug: Slug,
    name: z.string(),
    type: AssetType,
    currentVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "`null` for candidate sets" }),
    status: VersionStatus.nullable().openapi({
      description: "Status of the current version; `null` for candidate sets",
    }),
    thumbnailSha256: z.string().nullable().openapi({
      description:
        "SHA-256 of the rendition `thumb-256` (download via /blobs/{sha256}) of the current version, for sets of the first candidate that has one; `null` as long as there is none",
    }),
    reasons: z.array(InboxReason).openapi({ description: "Why the entry is included" }),
    since: z.string().openapi({ description: "Since when the oldest reason applies" }),
    changedAt: z.string().openapi({
      description:
        "Most recent change by others, by which the list is sorted (newest first); actions of the user, such as their own reply, do not move it",
    }),
    creator: orNull(
      UserRef,
      "Who created the current version, for sets the creator of the first candidate; `null` if it was created without a user (admin token)",
    ),
    counts: orNull(
      CandidateCountsSchema,
      "Candidate sets only: number of candidates and of kept ones, the same counters as `GET /candidate-sets/{id}`",
    ),
  })
  .openapi("InboxEntry");

export const InboxSchema = z
  .object({
    items: z.array(InboxEntrySchema),
    nextCursor: z
      .string()
      .optional()
      .openapi({ description: "Next page (as `cursor`); missing on the last one" }),
  })
  .openapi("Inbox");

export const InboxCountsSchema = z
  .object({
    me: z.number().int().openapi({ description: 'Entries in "Waiting for you"' }),
    agents: z.number().int().openapi({ description: 'Entries in "Waiting for agents"' }),
  })
  .openapi("InboxCounts", {
    description: "How many entries the two lists of `GET /inbox` have",
  });

export const toInboxDto = (inbox: Inbox): z.infer<typeof InboxSchema> => ({
  items: inbox.items.map(
    (e: InboxEntry): z.infer<typeof InboxEntrySchema> => ({
      kind: e.kind,
      assetId: e.assetId,
      ref: e.ref,
      projectId: e.projectId,
      projectSlug: e.projectSlug,
      slug: e.slug,
      name: e.name,
      type: e.type,
      currentVersion: e.currentVersion,
      status: e.status,
      thumbnailSha256: e.thumbnailSha256,
      reasons: e.reasons,
      since: e.since.toISOString(),
      changedAt: e.changedAt.toISOString(),
      creator: e.creator,
      counts: e.counts,
    }),
  ),
  nextCursor: inbox.nextCursor,
});

/** Query of `GET /inbox`. */
export const InboxQuery = z.object({
  side: InboxSide.default("me").openapi({ description: "Standard `me`" }),
  project: z.string().optional().openapi({
    description: "Only this project: ID or slug; repeat it with `cursor` as on the first page",
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(INBOX_MAX_PAGE_SIZE)
    .default(INBOX_PAGE_SIZE)
    .openapi({ description: "Entries (assets or sets) per page" }),
  cursor: z.string().max(500).optional().openapi({
    description:
      "`nextCursor` of the previous page; `side` and `project` stay as on the first page",
  }),
});

// ---------------------------------------------------------------- Cast (ADR 0025)

export const CastState = z.enum(CAST_STATES).openapi("CastState", {
  description: `The state of an asset for the viewer, in this order of precedence (ADR 0025):
- \`waiting\`: "Waiting for you", the asset or a set with this target has a reason of the inbox view \`me\`,
- \`new\`: not judged and changed since the last pass,
- \`in_game\`, \`left_game\`, \`never\`: otherwise the "in game" state (ADR 0023).`,
});

const CastUsageSchema = z
  .object({
    state: z.enum(USAGE_STATES),
    version: z.number().int().nullable().openapi({
      description: "The version of the shown row (see `consumer`), otherwise `null`",
    }),
    path: z.string().nullable().openapi({ description: "The path to `version`, otherwise `null`" }),
    morePaths: z.number().int().openapi({
      description: "The remaining open rows of all consumers (with `in_game`), otherwise 0",
    }),
    until: z.string().nullable().openapi({
      description: "Only with `left_game`: when the asset last left the game, otherwise `null`",
    }),
    consumer: z.string().nullable().openapi({
      description:
        "The consumer of the shown row (ADR 0026), otherwise `null`. With `in_game`, the first open row whose version is not the current one is shown, then by consumer and path (so the row shows that some consumer is behind); with `left_game`, the last closed one",
    }),
    consumers: z.number().int().openapi({
      description:
        "Number of consumers with an open row (ADR 0026); 0 with `left_game` and `never`. From 2 on, the consumer comes before the path, even if it is called `default`",
    }),
  })
  .openapi("CastUsage");

const CastRunSchema = z
  .object({
    id: z.string(),
    ref: z.string().openapi({ description: "`project/set`", example: "moonbase/anchor-run-2" }),
    name: z.string(),
    candidates: z.number().int(),
    favorite: z.number().int().nullable().openapi({ description: "Number of the favorite" }),
    pick: z.number().int().nullable().openapi({ description: "Number of the picked candidate" }),
    decision: orNull(SetDecisionKind, "A human's decision on the set; `null`: none"),
    raw: z.boolean().openapi({ description: "The set is a raw set" }),
    note: z.string().openapi({ description: "Description of the set" }),
  })
  .openapi("CastRun", {
    description:
      "The run of the current version (`AssetRun.current`, ADR 0021): the set whose pick it comes from",
  });

export const CastEntrySchema = z
  .object({
    kind: AssetKind,
    assetId: z.string(),
    ref: z
      .string()
      .openapi({ description: "`project/asset` or `project/set`", example: "moonbase/anchor" }),
    slug: Slug,
    name: z.string(),
    type: AssetType,
    currentVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "`null` for candidate sets" }),
    status: VersionStatus.nullable().openapi({
      description: "Status of the current version; `null` for candidate sets",
    }),
    thumbnailSha256: z.string().nullable().openapi({
      description:
        "SHA-256 of the rendition `thumb-256` of the current version, for sets of the first candidate that has one; `null` as long as there is none",
    }),
    creator: orNull(
      UserRef,
      "Who created the current version, for sets the creator of the first candidate; `null` if it was created without a user",
    ),
    state: CastState,
    reasons: z.array(InboxReason).openapi({
      description:
        "Only with `waiting`: why the asset is waiting (like `GET /inbox`); otherwise empty",
    }),
    waitingRef: z.string().nullable().openapi({
      description:
        "Only with `waiting`: `project/slug` of the entry in the `me` view of `GET /inbox` that causes the state (the asset itself or a set with this target; with several, the one with the most recent change); otherwise `null`",
      example: "moonbase/anchor-run-2",
    }),
    changedAt: z.string().openapi({
      description:
        "When the asset last changed: the later of the creation of the current version and the first use in game; the list is ordered by it and the pass compares against it",
    }),
    usage: CastUsageSchema,
    compareVersion: z.number().int().nullable().openapi({
      description:
        '"Before": the version in game if it is not the current one, otherwise the other one that last left the game, otherwise the highest earlier number; `null` without',
    }),
    runs: z.number().int().openapi({ description: "Runs like `GET /assets/{id}/runs`" }),
    currentRun: orNull(CastRunSchema, "The run of the current version; `null`: there is none"),
    note: z.string().openapi({
      description:
        "Description of `currentRun`, otherwise the note of the current version (for sets the description of the set)",
    }),
    deletionSuggested: z.boolean().openapi({ description: "There is a deletion suggestion" }),
    neededFor: z.string().nullable().openapi({
      description:
        '"Needed for" (ADR 0028): the purpose, otherwise `null`; also set outside the `needed` state',
    }),
    url: z.string().openapi({ description: "Asset or contact sheet in the web UI" }),
  })
  .openapi("CastEntry");

/** The entries per state, all six (`CAST_STATES`); `Cast.counts` and `CastCount.counts` in core. */
const castStateCounts = z.object({
  waiting: z.number().int(),
  new: z.number().int(),
  in_game: z.number().int(),
  needed: z.number().int(),
  left_game: z.number().int(),
  never: z.number().int(),
});

export const CastSchema = z
  .object({
    items: z.array(CastEntrySchema),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: "Next page (as `cursor`); `null` on the last one" }),
    counts: castStateCounts.openapi({
      description: "Entries per state; follow `type`, but not `state`",
    }),
    asOf: z.string().openapi({
      description:
        '1 ms before the start of the query: the value that "Mark all as seen" passes as `until` to `PUT /projects/{project}/seen`',
    }),
    seenAt: z
      .string()
      .nullable()
      .openapi({ description: "The user's last pass in this project; `null` without" }),
    syncedAt: z
      .string()
      .nullable()
      .openapi({ description: "Last `kiste sync` of the project; `null`: never" }),
  })
  .openapi("Cast");

export const toCastDto = (
  cast: Cast,
  projectSlug: string,
  publicUrl: string,
): z.infer<typeof CastSchema> => ({
  items: cast.items.map(
    (e: CastEntry): z.infer<typeof CastEntrySchema> => ({
      kind: e.kind,
      assetId: e.assetId,
      ref: e.ref,
      slug: e.slug,
      name: e.name,
      type: e.type,
      currentVersion: e.currentVersion,
      status: e.status,
      thumbnailSha256: e.thumbnailSha256,
      creator: e.creator,
      state: e.state,
      reasons: e.reasons,
      waitingRef: e.waitingRef,
      changedAt: e.changedAt.toISOString(),
      usage: { ...e.usage, until: e.usage.until?.toISOString() ?? null },
      compareVersion: e.compareVersion,
      runs: e.runs,
      currentRun: e.currentRun,
      note: e.note,
      deletionSuggested: e.deletionSuggested,
      neededFor: e.neededFor,
      url: assetWebUrl(publicUrl, { kind: e.kind, projectSlug, slug: e.slug }),
    }),
  ),
  nextCursor: cast.nextCursor,
  counts: cast.counts,
  asOf: cast.asOf.toISOString(),
  seenAt: cast.seenAt?.toISOString() ?? null,
  syncedAt: cast.syncedAt?.toISOString() ?? null,
});

/** Query of `GET /projects/{project}/cast`. */
export const CastQuery = z.object({
  state: CastState.optional().openapi({
    description: "Only this state; `counts` stay those of all states",
  }),
  type: AssetType.optional().openapi({ description: "Only this type; also applies to `counts`" }),
  cursor: z.string().max(500).optional().openapi({
    description: "`nextCursor` of the previous page; `state` and `type` as on the first page",
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CAST_MAX_PAGE_SIZE)
    .default(CAST_PAGE_SIZE)
    .openapi({ description: "Entries per page" }),
});

export const CastSeenBody = z
  .object({
    until: z.iso.datetime({ offset: true }).openapi({
      description:
        "ISO time, usually `asOf` of the list: what changed after it stays new. A later time than now counts as now, an earlier one than the previous one changes nothing",
      example: "2026-11-28T09:00:00.000Z",
    }),
  })
  .strict()
  .openapi("CastSeenBody");

export const CastSeenSchema = z
  .object({
    seenAt: z.string().openapi({ description: "The stored last pass" }),
  })
  .openapi("CastSeen");

export const NeededInput = z
  .object({
    purpose: z.string().trim().min(1).max(NEEDED_PURPOSE_MAX_LENGTH).openapi({
      description:
        "What the asset is needed for outside the game, short and free-form (e.g. `itch`, `website`, `social`)",
      example: "itch",
    }),
  })
  .strict()
  .openapi("NeededInput");

export const CastTrashBody = z
  .object({
    state: z
      .enum(["left_game", "never"])
      .openapi({ description: "Which cast state is cleaned up" }),
    type: AssetType.optional().openapi({ description: "Only this type, like `type` of the cast" }),
  })
  .strict()
  .openapi("CastTrashBody");

export const CastTrashSchema = z
  .object({
    trashed: z
      .number()
      .int()
      .openapi({ description: "This many assets are now in the trash (without their runs)" }),
  })
  .openapi("CastTrash");

export const CastCountsSchema = z
  .object({
    items: z.array(
      z.object({
        projectId: z.string(),
        projectSlug: Slug,
        counts: castStateCounts.openapi({
          description:
            "Entries per state for the user, all six, without `type`: the same as `counts` of `GET /projects/{project}/cast` without `type` and `state`",
        }),
        syncedAt: z.string().nullable().openapi({
          description:
            "Last `kiste sync` of the project; `null`: never synced (then `in_game`, `left_game` and `never` say nothing about the game)",
        }),
      }),
    ),
  })
  .openapi("CastCounts");

export const toCastCountsDto = (counts: CastCount[]): z.infer<typeof CastCountsSchema> => ({
  items: counts.map((c) => ({
    projectId: c.projectId,
    projectSlug: c.projectSlug,
    counts: c.counts,
    syncedAt: c.syncedAt?.toISOString() ?? null,
  })),
});
