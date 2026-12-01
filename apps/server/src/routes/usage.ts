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

const tags = ["In game"];

const ProjectParam = z.object({
  project: z
    .string()
    .openapi({ param: { name: "project", in: "path" }, description: "ID or slug" }),
});
const AssetParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
const ConsumerParam = ProjectParam.extend({
  consumer: z
    .string()
    .openapi({ param: { name: "consumer", in: "path" }, description: "Name of the consumer" }),
});

const consumerDescription = `The consumer (ADR 0026): the name from \`kiste.json\`, lowercase, \`[a-z0-9-]\`, 1 to 64 characters. Every consumer has its own list per project; without a name, \`${USAGE_DEFAULT_CONSUMER}\` applies.`;

const UsageSync = z
  .object({
    consumer: z
      .string()
      .optional()
      .openapi({
        description: `${consumerDescription} An invalid name yields 422 \`invalid\`.`,
        example: "doodle",
      }),
    entries: z
      .array(
        z
          .object({
            asset: z.string().min(1).openapi({ description: "Slug of the asset in this project" }),
            version: z.number().int().min(1),
            path: z.string().min(1).max(USAGE_PATH_MAX_LENGTH).openapi({
              description: "Path relative to `kiste.json`, with `/`, without `..`",
              example: "assets/ui/button.png",
            }),
            modified: z
              .boolean()
              .optional()
              .openapi({ description: "The file in the repo differs from the version (SHA-256)" }),
          })
          .strict(),
      )
      .max(USAGE_MAX_ENTRIES),
  })
  .strict()
  .openapi("UsageSync");

const UsageSyncResult = z
  .object({
    consumer: z.string().openapi({ description: "The consumer whose list was replaced" }),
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
        until: z.string().nullable().openapi({ description: "`null`: still in game" }),
      }),
    ),
    syncedAt: z.string().nullable().openapi({
      description: "Last `kiste sync` of the project, by any consumer; `null`: never",
    }),
  })
  .openapi("UsageList");

const UsageConsumerList = z
  .object({
    items: z.array(
      z.object({
        consumer: z.string(),
        files: z.number().int().openapi({ description: "Open rows (files in game)" }),
        since: z.string().openapi({ description: "The oldest open row" }),
      }),
    ),
  })
  .openapi("UsageConsumerList");

/** "In game" (F-15, ADR 0023): report the list from `kiste.json` and read it per asset. */
export function usageRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "put",
      path: "/projects/{project}/usage",
      tags,
      summary: 'Replace a consumer\'s "in game" list in the project (`kiste sync`)',
      description:
        "The complete list from `kiste.json` in the consumer's repo (ADR 0023). It replaces the previous list of this consumer (`consumer`, default `default`) in this project; the lists of other consumers stay (ADR 0026). Replaces means: paths that are missing are no longer in game; a path with a different version starts anew. The same list twice changes nothing except `syncedAt`. Unknown assets or versions (candidate sets too), duplicate or invalid paths yield 422 `invalid_usage` with `details.entries` (`path`, `asset`, `version`, `reason`: `unknown_version`, `duplicate_path`, `invalid_path`), and nothing changes.",
      request: { params: ProjectParam, ...jsonBody(UsageSync) },
      responses: { 200: json(UsageSyncResult, "Result"), ...errorResponses(404, 422) },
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
      summary: '"In game" history of an asset: open paths first, then the most recent',
      request: { params: AssetParam },
      responses: { 200: json(UsageList, "History"), ...errorResponses(404) },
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
      summary: "Consumers of the project with files in game",
      description:
        "Per consumer with at least one open row (ADR 0026): `files` the open rows, `since` the oldest of them; by name. From viewer.",
      request: { params: ProjectParam },
      responses: { 200: json(UsageConsumerList, "Consumers"), ...errorResponses(404) },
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
      summary: "Unregister a consumer",
      description:
        'Closes the open rows of this consumer in the project (ADR 0026, "unregister"), e.g. for a deleted repo; the lists of other consumers stay. From project admin (global admins in every project), only when signed in or with the admin token: any API token gets 403 `token_not_allowed`. A consumer without an open row is unknown: 404. No sync: the time of the last `kiste sync` stays. The rule does not protect the list: `PUT /projects/{project}/usage` with this `consumer` and an empty list (from editor, also with an API token) does the same.',
      request: { params: ConsumerParam },
      responses: { 204: { description: "Unregistered" }, ...errorResponses(404) },
    }),
    (c) => {
      const { project, consumer } = c.req.valid("param");
      removeConsumer(db, project, consumer, { audit: auditContext(c) });
      return c.body(null, 204);
    },
  );

  return router;
}
