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
import type { BlobStore } from "@kiste/core/storage";
import { createVersions } from "@kiste/core/versions";
import { accessibleProject, allowedProjects, assertProjectRole } from "../access.ts";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { IdempotencyHeaders, idempotencyErrors, idempotent, replayable } from "../idempotency.ts";
import { AssetArchive, createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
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

export function assetRoutes(db: Db, publicUrl: string, blobs: BlobStore) {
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
          archive: AssetArchive,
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

  // Papierkorb (ADR 0024): Ablegen und Zurückholen nur Menschen per Session ab Bearbeiter, nie ein API-Token.
  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/trash",
      tags,
      summary: "In den Papierkorb legen",
      description:
        "Archiviert das Asset mit; nach `KISTE_TRASH_DAYS` (Standard 30) löscht Kiste es endgültig. Ein Löschvorschlag ist damit erledigt. Ein Asset im Spiel (ADR 0023) ergibt 409 `in_game`. Nur per Session, nie mit einem API-Token.",
      request: { params: AssetParam },
      responses: { 200: json(AssetSchema, "Im Papierkorb"), ...errorResponses(404, 409) },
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
          publicUrl,
        ),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/restore",
      tags,
      summary: "Aus dem Papierkorb zurückholen",
      description: "Das Asset ist danach aktiv, nicht archiviert. Nur per Session.",
      request: { params: AssetParam },
      responses: { 200: json(AssetSchema, "Zurückgeholt"), ...errorResponses(404) },
    }),
    (c) =>
      c.json(
        toAssetDto(restoreAsset(db, c.req.valid("param").id, auditContext(c)), publicUrl),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/assets/{id}",
      tags,
      summary: "Endgültig löschen (vor Ablauf der Frist)",
      description:
        "Nur Assets im Papierkorb (sonst 409 `not_trashed`) und nur Projekt-Admins per Session. Löscht Versionen, Dateien, Kommentare und Verlauf; Dateien, auf die nichts mehr zeigt, verschwinden aus dem Speicher.",
      request: { params: AssetParam },
      responses: {
        200: json(z.object({ blobs: z.number().int() }), "Gelöscht; `blobs`: freigegebene Dateien"),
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
      summary: "Löschen vorschlagen",
      description:
        "Agenten und Menschen ab Bearbeiter schlagen vor, ein Asset zu löschen; löschen tut ein Mensch. Ein neuer Vorschlag ersetzt den alten. Ein Asset im Spiel ergibt 409 `in_game`, eines im Papierkorb 409 `trashed`.",
      request: {
        params: AssetParam,
        ...jsonBody(
          z
            .object({ reason: z.string().trim().min(1).max(DELETION_REASON_MAX_LENGTH) })
            .strict()
            .openapi("DeletionSuggestionInput"),
        ),
      },
      responses: { 200: json(AssetSchema, "Vorgeschlagen"), ...errorResponses(404, 409, 422) },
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
          publicUrl,
        ),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/assets/{id}/deletion-suggestion",
      tags,
      summary: "Löschvorschlag verwerfen",
      request: { params: AssetParam },
      responses: { 200: json(AssetSchema, "Verworfen"), ...errorResponses(404) },
    }),
    (c) =>
      c.json(
        toAssetDto(
          clearDeletionSuggestion(db, c.req.valid("param").id, auditContext(c)),
          publicUrl,
        ),
        200,
      ),
  );

  // „Gebraucht für“ (ADR 0028): auch Agenten per Token; die Markierung schützt nur.
  router.openapi(
    createRoute({
      method: "put",
      path: "/assets/{id}/needed",
      tags,
      summary: "Als gebraucht markieren",
      description:
        "Markiert ein Asset als außerhalb des Spiels gebraucht (Website, itch, Social Media …) oder ersetzt den Zweck. Solange die Markierung steht, lässt es sich weder in den Papierkorb legen noch zum Löschen vorschlagen (409 `needed`), und die Projektseite zeigt es unter „Gebraucht“. Nur Assets, keine Kandidaten-Sets (422); im Papierkorb 409 `trashed`; ein leerer Zweck 400. Ab Bearbeiter, auch per Token.",
      request: { params: AssetParam, ...jsonBody(NeededInput) },
      responses: { 200: json(AssetSchema, "Markiert"), ...errorResponses(400, 404, 409, 422) },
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
          publicUrl,
        ),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/assets/{id}/needed",
      tags,
      summary: "Nicht mehr gebraucht",
      request: { params: AssetParam },
      responses: { 200: json(AssetSchema, "Markierung entfernt"), ...errorResponses(404) },
    }),
    (c) =>
      c.json(toAssetDto(clearNeeded(db, c.req.valid("param").id, auditContext(c)), publicUrl), 200),
  );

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
