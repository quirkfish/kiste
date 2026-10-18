import { createRoute, z } from "@hono/zod-openapi";
import { DomainError, VERSION_STATUSES } from "@kiste/core";
import {
  createVersion,
  type Db,
  getVersion,
  listVersions,
  makeVersionCurrent,
  updateVersion,
} from "@kiste/core/db";
import { applyAutoMetadata } from "@kiste/core/metadata";
import type { BlobStore } from "@kiste/core/storage";
import { serveBlob } from "../download.ts";
import { createRouter, Description, errorResponses, json, jsonBody } from "../openapi.ts";
import {
  AssetSchema,
  Json,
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
    .openapi({ param: { name: "n", in: "path" }, description: "Versionsnummer" }),
});
const tags = ["Versionen"];

export function versionRoutes(db: Db, blobs: BlobStore) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/versions",
      tags,
      request: { params: AssetParam },
      responses: {
        200: json(z.object({ items: z.array(VersionSchema) }), "Versionen, älteste zuerst"),
        ...errorResponses(404),
      },
    }),
    (c) => c.json({ items: listVersions(db, c.req.valid("param").id).map(toVersionDto) }, 200),
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/versions",
      tags,
      summary: "Neue Version aus hochgeladenen Blobs; wird zur aktuellen",
      request: { params: AssetParam, ...jsonBody(VersionCreate) },
      responses: { 201: json(VersionSchema, "Angelegt"), ...errorResponses(404, 422) },
    }),
    async (c) => {
      const assetId = c.req.valid("param").id;
      const { number } = createVersion(db, { ...c.req.valid("json"), assetId });
      // ponytail: synchron im Request; #13 verschiebt das in die Job-Queue.
      const version = await applyAutoMetadata(db, blobs, assetId, number);
      return c.json(toVersionDto(version), 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/versions/{n}",
      tags,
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
      summary: "Status, Notiz oder Metadaten ändern (Dateien und Herkunft sind unveränderlich)",
      request: {
        params: VersionParams,
        ...jsonBody(
          z
            .object({ status: z.enum(VERSION_STATUSES), note: Description, metadata: Json })
            .partial()
            .openapi("VersionUpdate"),
        ),
      },
      responses: { 200: json(VersionSchema, "Geändert"), ...errorResponses(404) },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      return c.json(toVersionDto(updateVersion(db, id, n, c.req.valid("json"))), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/versions/{n}/make-current",
      tags,
      request: { params: VersionParams },
      responses: {
        200: json(AssetSchema, "Asset mit neuer aktueller Version"),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      return c.json(toAssetDto(makeVersionCurrent(db, id, n)), 200);
    },
  );

  // Pfade dürfen `/` enthalten (z. B. `textures/hull.png`), daher eigene Route statt createRoute.
  router.get("/assets/:id/versions/:n{[0-9]+}/files/:path{.+}", async (c) => {
    const version = getVersion(db, c.req.param("id"), Number(c.req.param("n")));
    const path = c.req.param("path");
    const file = version.files.find((f) => f.path === path);
    if (!file) throw new DomainError("not_found", `Datei „${path}“ nicht gefunden`);
    return serveBlob(c, blobs, file, path.split("/").at(-1));
  });
  router.openAPIRegistry.registerPath({
    method: "get",
    path: "/assets/{id}/versions/{n}/files/{path}",
    tags,
    summary: "Datei einer Version herunterladen (Range, ETag); `path` darf `/` enthalten",
    request: {
      params: VersionParams.extend({
        path: z.string().openapi({ param: { name: "path", in: "path" } }),
      }),
    },
    responses: {
      200: { description: "Datei mit Content-Disposition-Dateinamen" },
      206: { description: "Teilbereich" },
      ...errorResponses(404),
    },
  });

  return router;
}
