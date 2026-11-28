import { createRoute, z } from "@hono/zod-openapi";
import { USAGE_DEFAULT_CONSUMER } from "@kiste/core";
import {
  assetUsage,
  type Db,
  getAsset,
  listConsumers,
  removeConsumer,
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
const ConsumerParam = ProjectParam.extend({
  consumer: z
    .string()
    .openapi({ param: { name: "consumer", in: "path" }, description: "Name des Verbrauchers" }),
});

const consumerDescription = `Der Verbraucher (ADR 0026): der Name aus \`kiste.json\`, klein, \`[a-z0-9-]\`, 1 bis 64 Zeichen. Jeder Verbraucher hat je Projekt seine eigene Liste; ohne Namen gilt \`${USAGE_DEFAULT_CONSUMER}\`.`;

const UsageSync = z
  .object({
    consumer: z
      .string()
      .optional()
      .openapi({
        description: `${consumerDescription} Ein ungültiger Name ergibt 422 \`invalid\`.`,
        example: "kritzel",
      }),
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
    consumer: z.string().openapi({ description: "Der Verbraucher, dessen Liste ersetzt wurde" }),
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
        consumer: z.string().openapi({ description: consumerDescription }),
        version: z.number().int(),
        path: z.string(),
        modified: z.boolean(),
        since: z.string(),
        until: z.string().nullable().openapi({ description: "`null`: noch im Spiel" }),
      }),
    ),
    syncedAt: z.string().nullable().openapi({
      description: "Letzter `kiste sync` des Projekts, irgendeines Verbrauchers; `null`: nie",
    }),
  })
  .openapi("UsageList");

const UsageConsumerList = z
  .object({
    items: z.array(
      z.object({
        consumer: z.string(),
        files: z.number().int().openapi({ description: "Offene Zeilen (Dateien im Spiel)" }),
        since: z.string().openapi({ description: "Die älteste offene Zeile" }),
      }),
    ),
  })
  .openapi("UsageConsumerList");

/** „Im Spiel“ (F-15, ADR 0023): die Liste aus `kiste.json` melden und je Asset lesen. */
export function usageRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "put",
      path: "/projects/{project}/usage",
      tags,
      summary: "Liste „im Spiel“ eines Verbrauchers im Projekt ersetzen (`kiste sync`)",
      description:
        "Die vollständige Liste aus `kiste.json` im Repo des Verbrauchers (ADR 0023). Sie ersetzt die bisherige Liste dieses Verbrauchers (`consumer`, ohne Angabe `default`) in diesem Projekt; die Listen anderer Verbraucher bleiben (ADR 0026). Ersetzt heißt: Pfade, die fehlen, sind nicht mehr im Spiel; ein Pfad mit einer anderen Version beginnt neu. Dieselbe Liste zweimal ändert nichts außer `syncedAt`. Unbekannte Assets oder Versionen (auch Kandidaten-Sets), doppelte oder ungültige Pfade ergeben 422 `invalid_usage` mit `details.entries` (`path`, `asset`, `version`, `reason`: `unknown_version`, `duplicate_path`, `invalid_path`), und nichts ändert sich.",
      request: { params: ProjectParam, ...jsonBody(UsageSync) },
      responses: { 200: json(UsageSyncResult, "Ergebnis"), ...errorResponses(404, 422) },
    }),
    (c) => {
      const { entries, consumer } = c.req.valid("json");
      const result = syncUsage(db, c.req.valid("param").project, entries, {
        consumer,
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

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}/consumers",
      tags,
      summary: "Verbraucher des Projekts mit Dateien im Spiel",
      description:
        "Je Verbraucher mit mindestens einer offenen Zeile (ADR 0026): `files` die offenen Zeilen, `since` die älteste davon; nach Name. Ab Betrachter.",
      request: { params: ProjectParam },
      responses: { 200: json(UsageConsumerList, "Verbraucher"), ...errorResponses(404) },
    }),
    (c) => {
      const items = listConsumers(db, c.req.valid("param").project);
      return c.json({ items: items.map((r) => ({ ...r, since: r.since.toISOString() })) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/projects/{project}/consumers/{consumer}",
      tags,
      summary: "Verbraucher abmelden",
      description:
        "Schließt die offenen Zeilen dieses Verbrauchers im Projekt (ADR 0026, „Abmelden“), etwa für ein gelöschtes Repo; die Listen anderer Verbraucher bleiben. Ab Projekt-Admin (globale Admins in jedem Projekt), nur per Anmeldung oder Admin-Token: jedes API-Token 403 `token_not_allowed`. Ein Verbraucher ohne offene Zeile ist unbekannt: 404. Kein Abgleich: Der Zeitpunkt des letzten `kiste sync` bleibt. Die Regel ist kein Schutz der Liste: `PUT /projects/{project}/usage` mit diesem `consumer` und leerer Liste (ab Bearbeiter, auch mit einem API-Token) tut dasselbe.",
      request: { params: ConsumerParam },
      responses: { 204: { description: "Abgemeldet" }, ...errorResponses(404) },
    }),
    (c) => {
      const { project, consumer } = c.req.valid("param");
      removeConsumer(db, project, consumer, { audit: auditContext(c) });
      return c.body(null, 204);
    },
  );

  return router;
}
