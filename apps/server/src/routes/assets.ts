import { createRoute, z } from "@hono/zod-openapi";
import {
  createAsset,
  type Db,
  getAsset,
  getAssetByRef,
  listAssets,
  moveAsset,
  setAssetArchived,
  updateAsset,
} from "@kiste/core/db";
import { createVersions } from "@kiste/core/versions";
import { accessibleProject, allowedProjects, assertProjectRole } from "../access.ts";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { IdempotencyHeaders, idempotencyErrors, idempotent, replayable } from "../idempotency.ts";
import { Archive, createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import {
  AssetCreate,
  AssetKind,
  AssetSchema,
  AssetType,
  toAssetDto,
  VersionCreate,
  VersionStatus,
} from "../schemas.ts";

// Die Tags ändert nur `PUT /assets/{id}/tags`; ein `tags` am PATCH wäre sonst ein stillschweigend ignoriertes Feld.
const AssetUpdate = AssetCreate.omit({ project: true, tags: true })
  .partial()
  .openapi("AssetUpdate");
const AssetCreateWithVersion = AssetCreate.extend({
  version: VersionCreate.optional().openapi({
    description: "Legt gleich die erste Version an (Kurzweg)",
  }),
}).openapi("AssetCreateWithVersion");
const AssetParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });

const tags = ["Assets"];
const PROJECT_NOT_FOUND = "Projekt nicht gefunden";

export function assetRoutes(db: Db, publicUrl: string) {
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
      return c.json(
        { items: page.items.map((a) => toAssetDto(a, publicUrl)), nextCursor: page.nextCursor },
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
        "Ab Bearbeiter im Projekt. Wer nirgends Bearbeiter ist, bekommt 403 `insufficient_role` vor allem anderen; ein unsichtbares Projekt ergibt dasselbe 404 wie ein unbekanntes. Eine Wiederholung mit `Idempotency-Key` prüft die Rolle neu.",
      // Die Wiederholung prüft die Rolle im Projekt der gespeicherten Antwort, wie der Handler beim ersten Mal.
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
        201: replayable(json(AssetSchema, "Angelegt")),
        ...errorResponses(404),
        ...idempotencyErrors("Slug vergeben"),
      },
    }),
    (c) => {
      const { version, ...input } = c.req.valid("json");
      const actor = c.get("actor");
      accessibleProject(db, actor, input.project, "editor");
      const audit = auditContext(c);
      if (!version) return c.json(toAssetDto(createAsset(db, input, audit), publicUrl), 201);
      const created = createVersions(
        db,
        { kind: "asset", asset: input, version },
        actingUser(actor).userId ?? undefined,
        audit,
      );
      return c.json(toAssetDto(created.asset, publicUrl), 201);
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
      return c.json(
        toAssetDto(getAssetByRef(db, ref, allowedProjects(c.get("actor"))), publicUrl),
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
    (c) => c.json(toAssetDto(getAsset(db, c.req.valid("param").id), publicUrl), 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/assets/{id}",
      tags,
      request: { params: AssetParam, ...jsonBody(AssetUpdate) },
      responses: { 200: json(AssetSchema, "Geändert"), ...errorResponses(404, 409, 422) },
    }),
    (c) =>
      c.json(
        toAssetDto(
          updateAsset(db, c.req.valid("param").id, c.req.valid("json"), auditContext(c)),
          publicUrl,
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
          200: json(AssetSchema, action === "archive" ? "Archiviert" : "Wiederhergestellt"),
          ...errorResponses(404),
        },
      }),
      (c) =>
        c.json(
          toAssetDto(
            setAssetArchived(db, c.req.valid("param").id, action === "archive", auditContext(c)),
            publicUrl,
          ),
          200,
        ),
    );
  }

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/move",
      tags,
      description:
        "Ab Projekt-Admin im bisherigen Projekt und Bearbeiter im Zielprojekt, nur per Anmeldung oder Admin-Token (ein API-Token wirkt höchstens als Bearbeiter: 403 `insufficient_role`). Ein unsichtbares Zielprojekt ergibt dasselbe 404 wie ein unbekanntes.",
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
      // Die Quelle prüft `authorize` (Pfad, Projekt-Admin), im Ziel genügt Bearbeiter.
      const target = accessibleProject(db, c.get("actor"), c.req.valid("json").project, "editor");
      const moved = moveAsset(db, c.req.valid("param").id, target.id, auditContext(c));
      return c.json(toAssetDto(moved, publicUrl), 200);
    },
  );

  return router;
}
