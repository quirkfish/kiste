import { createRoute, z } from "@hono/zod-openapi";
import {
  assetUsage,
  type Db,
  getAsset,
  syncUsage,
  USAGE_MAX_ENTRIES,
  USAGE_PATH_MAX_LENGTH,
} from "@kiste/core/db";
import { auditContext } from "../audit.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";

const tags = ["Im Spiel"];

const ProjectParam = z.object({
  project: z
    .string()
    .openapi({ param: { name: "project", in: "path" }, description: "ID oder Slug" }),
});
const AssetParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });

const UsageSync = z
  .object({
    entries: z
      .array(
        z
          .object({
            asset: z.string().min(1).openapi({ description: "Slug des Assets in diesem Projekt" }),
            version: z.number().int().min(1),
            path: z.string().min(1).max(USAGE_PATH_MAX_LENGTH).openapi({
              description: "Pfad relativ zu `kiste.json`, mit `/`, ohne `..`",
              example: "assets/ui/button.png",
            }),
            modified: z
              .boolean()
              .optional()
              .openapi({ description: "Die Datei im Repo weicht von der Version ab (SHA-256)" }),
          })
          .strict(),
      )
      .max(USAGE_MAX_ENTRIES),
  })
  .strict()
  .openapi("UsageSync");

const UsageSyncResult = z
  .object({
    added: z.number().int(),
    removed: z.number().int(),
    changed: z.number().int(),
    unchanged: z.number().int(),
    syncedAt: z.string(),
  })
  .openapi("UsageSyncResult");

const UsageList = z
  .object({
    items: z.array(
      z.object({
        version: z.number().int(),
        path: z.string(),
        modified: z.boolean(),
        since: z.string(),
        until: z.string().nullable().openapi({ description: "`null`: noch im Spiel" }),
      }),
    ),
    syncedAt: z
      .string()
      .nullable()
      .openapi({ description: "Letzter `kiste sync` des Projekts; `null`: nie" }),
  })
  .openapi("UsageList");

/** „Im Spiel“ (F-15, ADR 0023): die Liste aus `kiste.json` melden und je Asset lesen. */
export function usageRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "put",
      path: "/projects/{project}/usage",
      tags,
      summary: "Liste „im Spiel“ des Projekts ersetzen (`kiste sync`)",
      description:
        "Die vollständige Liste aus `kiste.json` im Repo des Verbrauchers (ADR 0023). Sie ersetzt die bisherige: Pfade, die fehlen, sind nicht mehr im Spiel; ein Pfad mit einer anderen Version beginnt neu. Dieselbe Liste zweimal ändert nichts außer `syncedAt`. Unbekannte Assets oder Versionen (auch Kandidaten-Sets), doppelte oder ungültige Pfade ergeben 422 `invalid_usage` mit `details.entries` (`path`, `asset`, `version`, `reason`: `unknown_version`, `duplicate_path`, `invalid_path`), und nichts ändert sich.",
      request: { params: ProjectParam, ...jsonBody(UsageSync) },
      responses: { 200: json(UsageSyncResult, "Ergebnis"), ...errorResponses(404, 422) },
    }),
    (c) => {
      const result = syncUsage(db, c.req.valid("param").project, c.req.valid("json").entries, {
        audit: auditContext(c),
      });
      return c.json({ ...result, syncedAt: result.syncedAt.toISOString() }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/usage",
      tags,
      summary: "Verlauf „im Spiel“ eines Assets: offene Pfade zuerst, dann die jüngsten",
      request: { params: AssetParam },
      responses: { 200: json(UsageList, "Verlauf"), ...errorResponses(404) },
    }),
    (c) => {
      const { id } = c.req.valid("param");
      getAsset(db, id);
      const { items, syncedAt } = assetUsage(db, id);
      return c.json(
        {
          items: items.map((r) => ({
            ...r,
            since: r.since.toISOString(),
            until: r.until?.toISOString() ?? null,
          })),
          syncedAt: syncedAt?.toISOString() ?? null,
        },
        200,
      );
    },
  );

  return router;
}
