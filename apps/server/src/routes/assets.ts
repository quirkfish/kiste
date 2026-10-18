import { createRoute, z } from "@hono/zod-openapi";
import { ASSET_TYPES, VERSION_STATUSES } from "@kiste/core";
import {
  type Asset,
  createAsset,
  type Db,
  getAsset,
  getAssetByRef,
  listAssets,
  moveAsset,
  setAssetArchived,
  updateAsset,
} from "@kiste/core/db";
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

const AssetType = z.enum(ASSET_TYPES).openapi("AssetType");
const VersionStatus = z.enum(VERSION_STATUSES).openapi("VersionStatus");

export const AssetSchema = z
  .object({
    id: z.string(),
    ref: z
      .string()
      .openapi({ description: "Stabile Referenz `projekt/asset`", example: "space-boys/anker" }),
    projectId: z.string(),
    projectSlug: Slug,
    slug: Slug,
    name: z.string(),
    description: z.string(),
    type: AssetType,
    typeAuto: z
      .boolean()
      .openapi({ description: "Typ folgt der Hauptdatei der aktuellen Version" }),
    status: VersionStatus.nullable().openapi({ description: "Status der aktuellen Version" }),
    currentVersion: z.number().int().nullable(),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Asset");

export const toAssetDto = (a: Asset): z.infer<typeof AssetSchema> => ({
  id: a.id,
  ref: `${a.projectSlug}/${a.slug}`,
  projectId: a.projectId,
  projectSlug: a.projectSlug,
  slug: a.slug,
  name: a.name,
  description: a.description,
  type: a.type,
  typeAuto: a.typeAuto,
  status: a.status,
  currentVersion: a.currentVersion,
  archivedAt: a.archivedAt?.toISOString() ?? null,
  createdAt: a.createdAt.toISOString(),
  updatedAt: a.updatedAt.toISOString(),
});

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
      const page = listAssets(db, c.req.valid("query"));
      return c.json({ items: page.items.map(toAssetDto), nextCursor: page.nextCursor }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets",
      tags,
      request: jsonBody(AssetCreate),
      responses: { 201: json(AssetSchema, "Angelegt"), ...errorResponses(404, 409, 422) },
    }),
    (c) => c.json(toAssetDto(createAsset(db, c.req.valid("json"))), 201),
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
    (c) => c.json(toAssetDto(getAssetByRef(db, c.req.valid("query").ref)), 200),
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
    (c) =>
      c.json(toAssetDto(moveAsset(db, c.req.valid("param").id, c.req.valid("json").project)), 200),
  );

  return router;
}
