import { createRoute, z } from "@hono/zod-openapi";
import { VERSION_STATUSES } from "@kiste/core";
import {
  createVersion,
  type Db,
  getVersion,
  listVersions,
  makeVersionCurrent,
  updateVersion,
} from "@kiste/core/db";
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

export function versionRoutes(db: Db) {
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
    (c) => {
      const version = createVersion(db, {
        ...c.req.valid("json"),
        assetId: c.req.valid("param").id,
      });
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

  return router;
}
