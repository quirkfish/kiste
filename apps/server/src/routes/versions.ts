import { createRoute, z } from "@hono/zod-openapi";
import { DomainError } from "@kiste/core";
import {
  type Db,
  getVersion,
  listVersionPage,
  makeVersionCurrent,
  updateVersion,
  versionTarget,
} from "@kiste/core/db";
import {
  addSuppliedRendition,
  createdVersionWarnings,
  regenerateRenditions,
  renditionStatus,
} from "@kiste/core/jobs";
import {
  ModelOrientationSchema as ModelOrientationShape,
  modelOrientationMessage,
} from "@kiste/core/model-orientation-schema";
import {
  SpriteSheetSchema as SpriteSheetShape,
  spriteSheetMessage,
} from "@kiste/core/spritesheet-schema";
import type { BlobStore } from "@kiste/core/storage";
import { createVersions } from "@kiste/core/versions";
import { type AccessRecorder, auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { blobReachOf } from "../blob-reach.ts";
import { deliversContent, serveBlob } from "../download.ts";
import { errorBody } from "../errors.ts";
import { IdempotencyHeaders, idempotencyErrors, idempotent, replayable } from "../idempotency.ts";
import {
  createRouter,
  Description,
  errorResponses,
  invalidRequestHook,
  json,
  jsonBody,
  type RequestHook,
} from "../openapi.ts";
import type { PublicUrl } from "../public-url.ts";
import {
  AssetSchema,
  Json,
  ModelOrientationSchema,
  NoticeSchema,
  orNull,
  RenditionAttach,
  RenditionSchema,
  SpriteSheetSchema,
  toAssetDto,
  toVersionDto,
  VersionCreate,
  VersionSchema,
} from "../schemas.ts";

const AssetParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
const VersionParams = AssetParam.extend({
  n: z.coerce
    .number()
    .int()
    .min(1)
    .openapi({ param: { name: "n", in: "path" }, description: "Version number" }),
});
const tags = ["Versions"];

/** The fields of `PATCH …/versions/{n}` whose errors are semantic, with core's schema and message. */
const CONVENTIONS = {
  spritesheet: { shape: SpriteSheetShape, message: spriteSheetMessage },
  model: { shape: ModelOrientationShape, message: modelOrientationMessage },
} as const;

/**
 * An error only in the grid (`spritesheet`) or only in orientation and unit (`model`) of `PATCH …/versions/{n}` is
 * semantic, not a format error: 422 `invalid` like an invalid `metadata.spritesheet` or `metadata.model`, with the
 * same message. Everything else stays an invalid request (400).
 */
const conventionHook: RequestHook = (result, c) => {
  const issues = result.success ? [] : result.error.issues;
  const field = issues[0]?.path[0];
  if (
    (field === "spritesheet" || field === "model") &&
    issues.every((issue) => issue.path[0] === field)
  ) {
    const { shape, message } = CONVENTIONS[field];
    // The message from the field itself: the errors of the union with `null` only say "invalid".
    const input = (result as { data?: Record<string, unknown> }).data?.[field];
    const parsed = shape.safeParse(input);
    return c.json(
      errorBody("invalid", message(parsed.success ? issues : parsed.error.issues)),
      422,
    );
  }
  return invalidRequestHook(result, c);
};

export function versionRoutes(
  db: Db,
  blobs: BlobStore,
  publicUrl: PublicUrl,
  access: AccessRecorder,
) {
  const router = createRouter(conventionHook);

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/versions",
      tags,
      description:
        "One page of versions, oldest first; if `nextCursor` is present, request the next page with `cursor` = `nextCursor`. The versions' `metadata` has no `auto.raw` (the raw PNG text chunks, for ComfyUI the whole workflow); it is only in `GET /assets/{id}/versions/{n}`.",
      request: {
        params: AssetParam,
        query: z.object({
          cursor: z
            .string()
            .regex(/^\d{1,15}$/)
            .optional()
            .openapi({ description: "`nextCursor` of the previous page" }),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
      responses: {
        200: json(
          z.object({
            items: z.array(VersionSchema),
            nextCursor: z
              .string()
              .optional()
              .openapi({ description: "Next page (as `cursor`); missing on the last one" }),
          }),
          "Versions, oldest first",
        ),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const { cursor, limit } = c.req.valid("query");
      const page = listVersionPage(db, c.req.valid("param").id, {
        cursor: cursor === undefined ? undefined : Number(cursor),
        limit,
      });
      return c.json(
        {
          items: page.items.map(toVersionDto),
          nextCursor: page.nextCursor === undefined ? undefined : String(page.nextCursor),
        },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/versions",
      tags,
      summary:
        "New version from uploaded blobs; becomes the current one. For a candidate set a new candidate",
      middleware: [idempotent(db)] as const,
      request: { params: AssetParam, ...jsonBody(VersionCreate), headers: IdempotencyHeaders },
      responses: {
        201: replayable(json(VersionSchema, "Created")),
        ...errorResponses(404),
        ...idempotencyErrors(),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const { version } = createVersions(
        db,
        {
          kind: "version",
          assetId: c.req.valid("param").id,
          version: { ...c.req.valid("json"), blobReach: blobReachOf(actor) },
        },
        actingUser(actor).userId ?? undefined,
        auditContext(c),
      );
      return c.json(
        { ...toVersionDto(version), warnings: createdVersionWarnings(db, version) },
        201,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/versions/{n}",
      tags,
      description:
        "With complete `metadata`, including `auto.raw` (the raw PNG text chunks); the version list leaves it out.",
      request: { params: VersionParams },
      responses: { 200: json(VersionSchema, "Version"), ...errorResponses(404) },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      return c.json(toVersionDto(getVersion(db, id, n)), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/assets/{id}/versions/{n}",
      tags,
      summary:
        "Change note or metadata (files and provenance are immutable; `POST …/status` sets the status)",
      description:
        "The route rejects unknown fields, `status` too, with 400. `metadata` replaces the free metadata (`metadata.auto` stays if it does not come along); `spritesheet` only sets `metadata.spritesheet` (with `null`: removes it) and leaves the other metadata in place, likewise `model` only `metadata.model` (orientation and unit of an OBJ/STL). An invalid grid or value, also in `metadata`, is 422 `invalid`. For candidate sets `n` is the candidate number.",
      request: {
        params: VersionParams,
        ...jsonBody(
          z
            .object({
              note: Description,
              metadata: Json,
              spritesheet: orNull(
                SpriteSheetSchema,
                "Set the sprite sheet grid (`metadata.spritesheet`) or remove it with `null`; the other metadata stays",
              ),
              model: orNull(
                ModelOrientationSchema,
                "Set orientation and unit of an OBJ/STL (`metadata.model`) or remove them with `null`; the other metadata stays",
              ),
            })
            .partial()
            .strict()
            .openapi("VersionUpdate"),
        ),
      },
      responses: { 200: json(VersionSchema, "Changed"), ...errorResponses(404, 422) },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      return c.json(
        toVersionDto(
          updateVersion(
            db,
            id,
            n,
            c.req.valid("json"),
            auditContext(c),
            actingUser(c.get("actor")),
          ),
        ),
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/versions/{n}/make-current",
      tags,
      summary: "Make an older version the current one again; 422 for candidate sets",
      request: { params: VersionParams },
      responses: {
        200: json(AssetSchema, "Asset with a new current version"),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      const asset = makeVersionCurrent(db, id, n, auditContext(c), actingUser(c.get("actor")));
      return c.json(toAssetDto(asset, publicUrl(c)), 200);
    },
  );

  const RenditionList = z
    .object({
      status: z.enum(["none", "pending", "done", "failed"]).openapi({
        description: "State of the automatic generation; `none`: nothing to generate",
      }),
      error: z.union([NoticeSchema, z.string()]).optional().openapi({
        description:
          "With `failed`: the error as a code with parameters; for errors from before the codes, their text (German)",
      }),
      items: z.array(RenditionSchema),
    })
    .openapi("RenditionList");

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/versions/{n}/renditions",
      tags,
      summary: "Thumbnails and other derived files; download via /blobs/{sha256}",
      request: { params: VersionParams },
      responses: { 200: json(RenditionList, "Renditions"), ...errorResponses(404) },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      return c.json(renditionStatus(db, getVersion(db, id, n).id), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/versions/{n}/renditions",
      tags,
      summary:
        "Attach a supplied rendition (or a still from the web UI's 3D viewer) to an existing version",
      description:
        'For renditions that did not exist when the version was created (ADR 0022): the blob is uploaded first as always (`POST /uploads` or MCP `upload_rendition`), this route connects it to the version. Above all for `thumb-256` on audio and video versions, because the server generates thumbnails only from images — without one, the tile stays a type icon in every list.\n\nAn existing kind stays untouched: then the route answers `200` instead of `201`, and nothing was overwritten. A repeated run is thus harmless, and `renditions/regenerate` still does not touch supplied ones. One exception (ADR 0034): a thumbnail the web UI\'s 3D viewer made (`source` `viewer`) is replaced by a supplied one of the same kind (`201`). So an agent that forgot the thumbnails of a model can always attach them afterwards.\n\n`origin` `viewer` is what the web UI sends for a still of a model that had no `thumb-256` (only `thumb-256` and `thumb-1024`); with `replace: true` a human replaces an existing supplied or viewer-made one with the current view ("Use this view as thumbnail"; an agent gets 403 `human_only`).\n\nA kind the server generates for this version (`thumb-256` and `thumb-1024` of an image it can read) is refused with 409 `rendition_generated`: a supplied file never takes the place of a generated thumbnail. Every attached rendition is in the audit log (`version.rendition_added`).',
      request: {
        params: VersionParams,
        body: {
          content: { "application/json": { schema: RenditionAttach } },
          description: "Kind and blob of the rendition",
        },
      },
      responses: {
        200: json(RenditionList, "The kind already existed; unchanged"),
        201: json(
          RenditionList,
          "Attached, or replaced a viewer-made one (or, with `replace`, the existing one)",
        ),
        ...errorResponses(404, 409, 422),
      },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      const { id: versionId } = getVersion(db, id, n);
      const actor = c.get("actor");
      const result = addSuppliedRendition(db, versionId, c.req.valid("json"), auditContext(c), {
        ...actingUser(actor),
        blobReach: blobReachOf(actor),
      });
      return c.json(renditionStatus(db, versionId), result === "kept" ? 200 : 201);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/versions/{n}/renditions/regenerate",
      tags,
      summary: "Regenerate generated renditions; supplied ones stay",
      description:
        "Queues the version's thumbnail job and metadata job. The metadata job catches up on what was missing on the first read (e.g. dimensions from `preview-glb`); values already in `metadata.auto` stay.",
      request: { params: VersionParams },
      responses: { 202: json(RenditionList, "Regeneration scheduled"), ...errorResponses(404) },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      const { id: versionId } = getVersion(db, id, n);
      regenerateRenditions(db, versionId, auditContext(c), actingUser(c.get("actor")));
      return c.json(renditionStatus(db, versionId), 202);
    },
  );

  // Paths may contain `/` (e.g. `textures/hull.png`), hence a route of its own instead of createRoute.
  router.get("/assets/:id/versions/:n{[0-9]+}/files/:path{.+}", async (c) => {
    const version = getVersion(db, c.req.param("id"), Number(c.req.param("n")));
    const path = c.req.param("path");
    const file = version.files.find((f) => f.path === path);
    if (!file) throw new DomainError("not_found", `File "${path}" not found`);
    const res = await serveBlob(c, blobs, file, path.split("/").at(-1));
    // Showing in the viewer and downloading are the same route: both count as a fetch (F-75).
    if (deliversContent(c, res)) {
      access.record(auditContext(c), () => ({
        action: "file.downloaded",
        ...versionTarget(db, version.assetId, version.number),
        details: { number: version.number, path },
      }));
    }
    return res;
  });
  router.openAPIRegistry.registerPath({
    method: "get",
    path: "/assets/{id}/versions/{n}/files/{path}",
    tags,
    summary: "Download a file of a version (range, ETag); `path` may contain `/`",
    request: {
      params: VersionParams.extend({
        path: z.string().openapi({ param: { name: "path", in: "path" } }),
      }),
    },
    responses: {
      200: { description: "File with a Content-Disposition file name" },
      206: { description: "Partial content" },
      ...errorResponses(404),
    },
  });

  return router;
}
