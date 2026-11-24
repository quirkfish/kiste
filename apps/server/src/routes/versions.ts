import { createRoute, z } from "@hono/zod-openapi";
import { DomainError } from "@kiste/core";
import {
  addUploadedRendition,
  type Db,
  getVersion,
  listVersions,
  makeVersionCurrent,
  updateVersion,
  versionTarget,
} from "@kiste/core/db";
import { regenerateRenditions, renditionStatus } from "@kiste/core/jobs";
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
import {
  AssetSchema,
  Json,
  ModelOrientationSchema,
  NoticeSchema,
  orNull,
  RenditionInput,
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
    .openapi({ param: { name: "n", in: "path" }, description: "Versionsnummer" }),
});
const tags = ["Versionen"];

/** Die Felder von `PATCH …/versions/{n}`, deren Fehler fachlich sind, mit Schema und Meldung des Kerns. */
const CONVENTIONS = {
  spritesheet: { shape: SpriteSheetShape, message: spriteSheetMessage },
  model: { shape: ModelOrientationShape, message: modelOrientationMessage },
} as const;

/**
 * Ein Fehler allein im Raster (`spritesheet`) oder allein in Ausrichtung und Einheit (`model`) von
 * `PATCH …/versions/{n}` ist fachlich, kein Formatfehler: 422 `invalid` wie ein ungültiges `metadata.spritesheet` bzw.
 * `metadata.model`, mit derselben Meldung. Alles andere bleibt eine ungültige Anfrage (400).
 */
const conventionHook: RequestHook = (result, c) => {
  const issues = result.success ? [] : result.error.issues;
  const field = issues[0]?.path[0];
  if (
    (field === "spritesheet" || field === "model") &&
    issues.every((issue) => issue.path[0] === field)
  ) {
    const { shape, message } = CONVENTIONS[field];
    // Die Meldung aus dem Feld selbst: Die Fehler der Union mit `null` sagen nur „ungültig“.
    const input = (result as { data?: Record<string, unknown> }).data?.[field];
    const parsed = shape.safeParse(input);
    return c.json(
      errorBody("invalid", message(parsed.success ? issues : parsed.error.issues)),
      422,
    );
  }
  return invalidRequestHook(result, c);
};

export function versionRoutes(db: Db, blobs: BlobStore, publicUrl: string, access: AccessRecorder) {
  const router = createRouter(conventionHook);

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/versions",
      tags,
      description:
        "Die `metadata` der Versionen hat kein `auto.raw` (die rohen PNG-Textchunks, bei ComfyUI der ganze Workflow); es steht nur bei `GET /assets/{id}/versions/{n}`.",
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
      summary:
        "Neue Version aus hochgeladenen Blobs; wird zur aktuellen. Bei einem Kandidaten-Set ein neuer Kandidat",
      middleware: [idempotent(db)] as const,
      request: { params: AssetParam, ...jsonBody(VersionCreate), headers: IdempotencyHeaders },
      responses: {
        201: replayable(json(VersionSchema, "Angelegt")),
        ...errorResponses(404),
        ...idempotencyErrors(),
      },
    }),
    (c) => {
      const { version } = createVersions(
        db,
        { kind: "version", assetId: c.req.valid("param").id, version: c.req.valid("json") },
        actingUser(c.get("actor")).userId ?? undefined,
        auditContext(c),
      );
      return c.json(toVersionDto(version), 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/versions/{n}",
      tags,
      description:
        "Mit vollständiger `metadata`, auch `auto.raw` (die rohen PNG-Textchunks); die Versionsliste lässt es weg.",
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
        "Notiz oder Metadaten ändern (Dateien und Herkunft sind unveränderlich; den Status setzt `POST …/status`)",
      description:
        "Unbekannte Felder, auch `status`, lehnt die Route mit 400 ab. `metadata` ersetzt die freien Metadaten (`metadata.auto` bleibt, wenn es nicht mitkommt); `spritesheet` setzt nur `metadata.spritesheet` (mit `null`: entfernt es) und lässt die übrigen Metadaten stehen, ebenso `model` nur `metadata.model` (Ausrichtung und Einheit eines OBJ/STL). Ein ungültiges Raster bzw. eine ungültige Angabe, auch in `metadata`, ist 422 `invalid`. Bei Kandidaten-Sets ist `n` die Kandidaten-Nummer.",
      request: {
        params: VersionParams,
        ...jsonBody(
          z
            .object({
              note: Description,
              metadata: Json,
              spritesheet: orNull(
                SpriteSheetSchema,
                "Raster des Sprite-Sheets (`metadata.spritesheet`) setzen oder mit `null` entfernen; die übrigen Metadaten bleiben",
              ),
              model: orNull(
                ModelOrientationSchema,
                "Ausrichtung und Einheit eines OBJ/STL (`metadata.model`) setzen oder mit `null` entfernen; die übrigen Metadaten bleiben",
              ),
            })
            .partial()
            .strict()
            .openapi("VersionUpdate"),
        ),
      },
      responses: { 200: json(VersionSchema, "Geändert"), ...errorResponses(404, 422) },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      return c.json(
        toVersionDto(updateVersion(db, id, n, c.req.valid("json"), auditContext(c))),
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/versions/{n}/make-current",
      tags,
      summary: "Ältere Version wieder zur aktuellen machen; bei Kandidaten-Sets 422",
      request: { params: VersionParams },
      responses: {
        200: json(AssetSchema, "Asset mit neuer aktueller Version"),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      return c.json(toAssetDto(makeVersionCurrent(db, id, n, auditContext(c)), publicUrl), 200);
    },
  );

  const RenditionList = z
    .object({
      status: z.enum(["none", "pending", "done", "failed"]).openapi({
        description: "Stand der automatischen Erzeugung; `none`: nichts zu erzeugen",
      }),
      error: z.union([NoticeSchema, z.string()]).optional().openapi({
        description:
          "Bei `failed`: der Fehler als Code mit Parametern; bei Fehlern von vor den Codes deren Text (Deutsch)",
      }),
      items: z.array(RenditionSchema),
    })
    .openapi("RenditionList");

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/versions/{n}/renditions",
      tags,
      summary: "Thumbnails und andere abgeleitete Dateien; Download über /blobs/{sha256}",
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
      summary: "Mitgelieferte Rendition an eine vorhandene Version hängen",
      description:
        "Für Renditions, die es beim Anlegen der Version noch nicht gab (ADR 0022): Der Blob wird wie immer zuerst hochgeladen (`POST /uploads` bzw. MCP `upload_rendition`), diese Route verbindet ihn mit der Version. Vor allem für `thumb-256` an Audio- und Video-Versionen, denn der Server erzeugt Thumbnails nur aus Bildern — ohne eins bleibt die Kachel in jeder Liste ein Typ-Symbol.\n\nEine vorhandene Art bleibt unangetastet: Dann antwortet die Route `200` statt `201`, und nichts wurde überschrieben. Ein wiederholter Lauf ist damit harmlos, und `renditions/regenerate` fasst mitgelieferte weiter nicht an.",
      request: {
        params: VersionParams,
        body: {
          content: { "application/json": { schema: RenditionInput } },
          description: "Art und Blob der Rendition",
        },
      },
      responses: {
        200: json(RenditionList, "Die Art gab es schon; unverändert"),
        201: json(RenditionList, "Angehängt"),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      const { id: versionId } = getVersion(db, id, n);
      const { kind, sha256 } = c.req.valid("json");
      const added = addUploadedRendition(db, versionId, kind, sha256);
      return c.json(renditionStatus(db, versionId), added ? 201 : 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/versions/{n}/renditions/regenerate",
      tags,
      summary: "Erzeugte Renditions neu erzeugen; mitgelieferte bleiben",
      description:
        "Reiht den Thumbnail-Job und den Metadaten-Job der Version ein. Der Metadaten-Job holt nach, was beim ersten Auslesen fehlte (z. B. Maße aus `preview-glb`); schon ausgelesene Werte in `metadata.auto` bleiben.",
      request: { params: VersionParams },
      responses: { 202: json(RenditionList, "Neu-Erzeugung eingeplant"), ...errorResponses(404) },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      const { id: versionId } = getVersion(db, id, n);
      regenerateRenditions(db, versionId);
      return c.json(renditionStatus(db, versionId), 202);
    },
  );

  // Pfade dürfen `/` enthalten (z. B. `textures/hull.png`), daher eigene Route statt createRoute.
  router.get("/assets/:id/versions/:n{[0-9]+}/files/:path{.+}", async (c) => {
    const version = getVersion(db, c.req.param("id"), Number(c.req.param("n")));
    const path = c.req.param("path");
    const file = version.files.find((f) => f.path === path);
    if (!file) throw new DomainError("not_found", `Datei „${path}“ nicht gefunden`);
    const res = await serveBlob(c, blobs, file, path.split("/").at(-1));
    // Anzeigen im Viewer und Herunterladen sind dieselbe Route: Beides zählt als Abruf (F-75).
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
