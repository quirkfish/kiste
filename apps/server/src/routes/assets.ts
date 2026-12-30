import { createRoute, z } from "@hono/zod-openapi";
import {
  clearDeletionSuggestion,
  clearNeeded,
  createAsset,
  type Db,
  DELETION_REASON_MAX_LENGTH,
  getAsset,
  getAssetByRef,
  listAssets,
  moveAsset,
  restoreAsset,
  setAssetArchived,
  setNeeded,
  suggestDeletion,
  trashAsset,
  updateAsset,
} from "@kiste/core/db";
import { createdVersionWarnings } from "@kiste/core/jobs";
import type { BlobStore } from "@kiste/core/storage";
import { createVersions } from "@kiste/core/versions";
import { accessibleProject, allowedProjects, assertProjectRole } from "../access.ts";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { blobReachOf } from "../blob-reach.ts";
import { IdempotencyHeaders, idempotencyErrors, idempotent, replayable } from "../idempotency.ts";
import { AssetArchive, createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import type { PublicUrl } from "../public-url.ts";
import {
  AssetCreate,
  AssetKind,
  AssetSchema,
  AssetType,
  NeededInput,
  toAssetDto,
  VersionCreate,
  VersionStatus,
} from "../schemas.ts";
import { purgeWithBlobs } from "../trash.ts";

// Only `PUT /assets/{id}/tags` changes the tags; a `tags` on PATCH would otherwise be a silently ignored field.
const AssetUpdate = AssetCreate.omit({ project: true, tags: true })
  .partial()
  .openapi("AssetUpdate");
const AssetCreateWithVersion = AssetCreate.extend({
  version: VersionCreate.optional().openapi({
    description: "Creates the first version right away (shortcut)",
  }),
}).openapi("AssetCreateWithVersion");
const AssetParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });

const tags = ["Assets"];
const PROJECT_NOT_FOUND = "Project not found";

export function assetRoutes(db: Db, publicUrl: PublicUrl, blobs: BlobStore) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets",
      tags,
      request: {
        query: z.object({
          project: z.string().optional().openapi({ description: "ID or slug" }),
          kind: AssetKind.default("asset").openapi({
            description: "Default `asset`; candidate sets only with `candidate_set`",
          }),
          type: AssetType.optional(),
          status: VersionStatus.optional(),
          archive: AssetArchive,
          cursor: z
            .string()
            .optional()
            .openapi({ description: "`nextCursor` of the previous page" }),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
      responses: {
        200: json(
          z.object({ items: z.array(AssetSchema), nextCursor: z.string().optional() }),
          "Assets, newest first",
        ),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const projectIds = allowedProjects(c.get("actor"));
      const page = listAssets(db, { ...c.req.valid("query"), projectIds });
      return c.json(
        { items: page.items.map((a) => toAssetDto(a, publicUrl(c))), nextCursor: page.nextCursor },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets",
      tags,
      description:
        "From editor in the project. Whoever is editor nowhere gets 403 `insufficient_role` before anything else; an invisible project yields the same 404 as an unknown one. A repetition with `Idempotency-Key` checks the role again.",
      // The repetition checks the role in the project of the stored response, as the handler did the first time.
      middleware: [
        idempotent(db, {
          replayed: (stored, actor) => {
            const { projectId } = stored as { projectId: string };
            assertProjectRole(actor, projectId, "editor", PROJECT_NOT_FOUND);
            return stored;
          },
        }),
      ] as const,
      request: { ...jsonBody(AssetCreateWithVersion), headers: IdempotencyHeaders },
      responses: {
        201: replayable(json(AssetSchema, "Created")),
        ...errorResponses(404),
        ...idempotencyErrors("Slug taken"),
      },
    }),
    (c) => {
      const { version, ...input } = c.req.valid("json");
      const actor = c.get("actor");
      accessibleProject(db, actor, input.project, "editor");
      const audit = auditContext(c);
      if (!version) return c.json(toAssetDto(createAsset(db, input, audit), publicUrl(c)), 201);
      const created = createVersions(
        db,
        { kind: "asset", asset: input, version: { ...version, blobReach: blobReachOf(actor) } },
        actingUser(actor).userId ?? undefined,
        audit,
      );
      return c.json(
        {
          ...toAssetDto(created.asset, publicUrl(c)),
          warnings: createdVersionWarnings(db, created.version),
        },
        201,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/by-ref",
      tags,
      request: {
        query: z.object({ ref: z.string().openapi({ example: "moonbase/anchor" }) }),
      },
      responses: { 200: json(AssetSchema, "Asset"), ...errorResponses(404) },
    }),
    (c) => {
      const { ref } = c.req.valid("query");
      return c.json(
        toAssetDto(getAssetByRef(db, ref, allowedProjects(c.get("actor"))), publicUrl(c)),
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}",
      tags,
      request: { params: AssetParam },
      responses: { 200: json(AssetSchema, "Asset"), ...errorResponses(404) },
    }),
    (c) => c.json(toAssetDto(getAsset(db, c.req.valid("param").id), publicUrl(c)), 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/assets/{id}",
      tags,
      request: { params: AssetParam, ...jsonBody(AssetUpdate) },
      responses: { 200: json(AssetSchema, "Changed"), ...errorResponses(404, 409, 422) },
    }),
    (c) =>
      c.json(
        toAssetDto(
          updateAsset(db, c.req.valid("param").id, c.req.valid("json"), auditContext(c)),
          publicUrl(c),
        ),
        200,
      ),
  );

  for (const action of ["archive", "unarchive"] as const) {
    router.openapi(
      createRoute({
        method: "post",
        path: `/assets/{id}/${action}`,
        tags,
        request: { params: AssetParam },
        responses: {
          200: json(AssetSchema, action === "archive" ? "Archived" : "Restored"),
          ...errorResponses(404),
        },
      }),
      (c) =>
        c.json(
          toAssetDto(
            setAssetArchived(db, c.req.valid("param").id, action === "archive", auditContext(c)),
            publicUrl(c),
          ),
          200,
        ),
    );
  }

  // Trash (ADR 0024): only humans via session from editor move to and restore from the trash, never an API token.
  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/trash",
      tags,
      summary: "Move to the trash",
      description:
        "Archives the asset as well; after `KISTE_TRASH_DAYS` (default 30) Kiste deletes it permanently. A deletion suggestion is thereby resolved. An asset in game (ADR 0023) yields 409 `in_game`. Only via session, never with an API token.",
      request: { params: AssetParam },
      responses: { 200: json(AssetSchema, "In the trash"), ...errorResponses(404, 409) },
    }),
    (c) =>
      c.json(
        toAssetDto(
          trashAsset(
            db,
            c.req.valid("param").id,
            actingUser(c.get("actor")).userId,
            auditContext(c),
          ),
          publicUrl(c),
        ),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/restore",
      tags,
      summary: "Restore from the trash",
      description: "The asset is active afterwards, not archived. Only via session.",
      request: { params: AssetParam },
      responses: { 200: json(AssetSchema, "Restored"), ...errorResponses(404) },
    }),
    (c) =>
      c.json(
        toAssetDto(restoreAsset(db, c.req.valid("param").id, auditContext(c)), publicUrl(c)),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/assets/{id}",
      tags,
      summary: "Delete permanently (before the period ends)",
      description:
        "Only assets in the trash (otherwise 409 `not_trashed`) and only project admins via session. Deletes versions, files, comments and history; files nothing points to anymore disappear from the store.",
      request: { params: AssetParam },
      responses: {
        200: json(z.object({ blobs: z.number().int() }), "Deleted; `blobs`: freed files"),
        ...errorResponses(404, 409),
      },
    }),
    async (c) =>
      c.json(
        await purgeWithBlobs(db, blobs, c.req.valid("param").id, "admin", auditContext(c)),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "put",
      path: "/assets/{id}/deletion-suggestion",
      tags,
      summary: "Suggest deletion",
      description:
        "Agents and humans from editor suggest deleting an asset; a human does the deleting. A new suggestion replaces the old one. An asset in game yields 409 `in_game`, one in the trash 409 `trashed`.",
      request: {
        params: AssetParam,
        ...jsonBody(
          z
            .object({ reason: z.string().trim().min(1).max(DELETION_REASON_MAX_LENGTH) })
            .strict()
            .openapi("DeletionSuggestionInput"),
        ),
      },
      responses: { 200: json(AssetSchema, "Suggested"), ...errorResponses(404, 409, 422) },
    }),
    (c) =>
      c.json(
        toAssetDto(
          suggestDeletion(
            db,
            c.req.valid("param").id,
            { reason: c.req.valid("json").reason, by: actingUser(c.get("actor")).userId },
            auditContext(c),
          ),
          publicUrl(c),
        ),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/assets/{id}/deletion-suggestion",
      tags,
      summary: "Dismiss a deletion suggestion",
      request: { params: AssetParam },
      responses: { 200: json(AssetSchema, "Dismissed"), ...errorResponses(404) },
    }),
    (c) =>
      c.json(
        toAssetDto(
          clearDeletionSuggestion(db, c.req.valid("param").id, auditContext(c)),
          publicUrl(c),
        ),
        200,
      ),
  );

  // "Needed for" (ADR 0028): agents via token too; the mark only protects.
  router.openapi(
    createRoute({
      method: "put",
      path: "/assets/{id}/needed",
      tags,
      summary: "Mark as needed",
      description:
        'Marks an asset as needed outside the game (website, itch, social media …) or replaces the purpose. As long as the mark stands, it can neither be moved to the trash nor suggested for deletion (409 `needed`), and the project page shows it under "Needed". Assets only, no candidate sets (422); in the trash 409 `trashed`; an empty purpose 400. From editor, via token too.',
      request: { params: AssetParam, ...jsonBody(NeededInput) },
      responses: { 200: json(AssetSchema, "Marked"), ...errorResponses(400, 404, 409, 422) },
    }),
    (c) =>
      c.json(
        toAssetDto(
          setNeeded(
            db,
            c.req.valid("param").id,
            { purpose: c.req.valid("json").purpose, by: actingUser(c.get("actor")).userId },
            auditContext(c),
          ),
          publicUrl(c),
        ),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/assets/{id}/needed",
      tags,
      summary: "No longer needed",
      request: { params: AssetParam },
      responses: { 200: json(AssetSchema, "Mark removed"), ...errorResponses(404) },
    }),
    (c) =>
      c.json(
        toAssetDto(clearNeeded(db, c.req.valid("param").id, auditContext(c)), publicUrl(c)),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/move",
      tags,
      description:
        "From project admin in the current project and editor in the target project, only when signed in or with the admin token (an API token acts at most as editor: 403 `insufficient_role`). An invisible target project yields the same 404 as an unknown one.",
      request: {
        params: AssetParam,
        ...jsonBody(
          z.object({
            project: z.string().openapi({ description: "ID or slug of the target project" }),
          }),
        ),
      },
      responses: { 200: json(AssetSchema, "Moved"), ...errorResponses(404) },
    }),
    (c) => {
      // `authorize` checks the source (path, project admin); editor suffices in the target.
      const target = accessibleProject(db, c.get("actor"), c.req.valid("json").project, "editor");
      const moved = moveAsset(db, c.req.valid("param").id, target.id, auditContext(c));
      return c.json(toAssetDto(moved, publicUrl(c)), 200);
    },
  );

  return router;
}
