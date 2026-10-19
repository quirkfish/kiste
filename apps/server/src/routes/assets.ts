import { createRoute, z } from "@hono/zod-openapi";
import {
  createAsset,
  createAssetWithVersion,
  type Db,
  getAsset,
  getAssetByRef,
  listAssets,
  moveAsset,
  setAssetArchived,
  updateAsset,
} from "@kiste/core/db";
import { enqueueVersionJobs } from "@kiste/core/jobs";
import { accessibleProject, allowedProjects } from "../access.ts";
import { actingUser } from "../auth.ts";
import {
  Archive,
  createRouter,
  Description,
  errorResponses,
  json,
  jsonBody,
  Name,
  Slug,
} from "../openapi.ts";
import {
  AssetKind,
  AssetSchema,
  AssetType,
  toAssetDto,
  VersionCreate,
  VersionStatus,
} from "../schemas.ts";

const AssetCreate = z
  .object({
    project: z.string().openapi({ description: "ID oder Slug des Projekts" }),
    name: Name,
    slug: Slug.optional(),
    description: Description.optional(),
    type: AssetType.optional().openapi({ description: "Ohne Angabe folgt der Typ der Hauptdatei" }),
  })
  .openapi("AssetCreate");
const AssetUpdate = AssetCreate.omit({ project: true }).partial().openapi("AssetUpdate");
const AssetCreateWithVersion = AssetCreate.extend({
  version: VersionCreate.optional().openapi({
    description: "Legt gleich die erste Version an (Kurzweg)",
  }),
}).openapi("AssetCreateWithVersion");
const AssetParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });

const tags = ["Assets"];

export function assetRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets",
      tags,
      request: {
        query: z.object({
          project: z.string().optional().openapi({ description: "ID oder Slug" }),
          kind: AssetKind.default("asset").openapi({
            description: "Standard `asset`; Kandidaten-Sets nur mit `candidate_set`",
          }),
          type: AssetType.optional(),
          status: VersionStatus.optional(),
          archive: Archive,
          cursor: z.string().optional().openapi({ description: "`nextCursor` der vorigen Seite" }),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
      responses: {
        200: json(
          z.object({ items: z.array(AssetSchema), nextCursor: z.string().optional() }),
          "Assets, neueste zuerst",
        ),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const projectIds = allowedProjects(c.get("actor"));
      const page = listAssets(db, { ...c.req.valid("query"), projectIds });
      return c.json({ items: page.items.map(toAssetDto), nextCursor: page.nextCursor }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets",
      tags,
      request: jsonBody(AssetCreateWithVersion),
      responses: { 201: json(AssetSchema, "Angelegt"), ...errorResponses(404, 409, 422) },
    }),
    (c) => {
      const { version, ...input } = c.req.valid("json");
      const actor = c.get("actor");
      accessibleProject(db, actor, input.project);
      if (!version) return c.json(toAssetDto(createAsset(db, input)), 201);
      const created = createAssetWithVersion(db, input, {
        ...version,
        createdBy: actingUser(actor).userId ?? undefined,
      });
      enqueueVersionJobs(db, created.version.id);
      return c.json(toAssetDto(created.asset), 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/by-ref",
      tags,
      request: {
        query: z.object({ ref: z.string().openapi({ example: "space-boys/anker" }) }),
      },
      responses: { 200: json(AssetSchema, "Asset"), ...errorResponses(404) },
    }),
    (c) => {
      const { ref } = c.req.valid("query");
      return c.json(toAssetDto(getAssetByRef(db, ref, allowedProjects(c.get("actor")))), 200);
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
    (c) => c.json(toAssetDto(getAsset(db, c.req.valid("param").id)), 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/assets/{id}",
      tags,
      request: { params: AssetParam, ...jsonBody(AssetUpdate) },
      responses: { 200: json(AssetSchema, "Geändert"), ...errorResponses(404, 409, 422) },
    }),
    (c) => c.json(toAssetDto(updateAsset(db, c.req.valid("param").id, c.req.valid("json"))), 200),
  );

  for (const action of ["archive", "unarchive"] as const) {
    router.openapi(
      createRoute({
        method: "post",
        path: `/assets/{id}/${action}`,
        tags,
        request: { params: AssetParam },
        responses: {
          200: json(AssetSchema, action === "archive" ? "Archiviert" : "Wiederhergestellt"),
          ...errorResponses(404),
        },
      }),
      (c) =>
        c.json(
          toAssetDto(setAssetArchived(db, c.req.valid("param").id, action === "archive")),
          200,
        ),
    );
  }

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/move",
      tags,
      request: {
        params: AssetParam,
        ...jsonBody(
          z.object({
            project: z.string().openapi({ description: "ID oder Slug des Zielprojekts" }),
          }),
        ),
      },
      responses: { 200: json(AssetSchema, "Verschoben"), ...errorResponses(404) },
    }),
    (c) => {
      // Die Quelle prüft `authorize` (Pfad), das Ziel gilt bei einem beschränkten Token nur, wenn es seins ist.
      const target = accessibleProject(db, c.get("actor"), c.req.valid("json").project);
      return c.json(toAssetDto(moveAsset(db, c.req.valid("param").id, target.id)), 200);
    },
  );

  return router;
}
