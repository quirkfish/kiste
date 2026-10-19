import { createRoute, z } from "@hono/zod-openapi";
import { SEARCH_SORTS } from "@kiste/core";
import { type Db, searchAssets, setAssetTags, suggestTags } from "@kiste/core/db";
import { allowedProjects } from "../access.ts";
import { Archive, createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import { AssetKind, AssetSchema, AssetType, toAssetDto, VersionStatus } from "../schemas.ts";

const SearchHit = AssetSchema.extend({
  highlights: z
    .object({
      name: z.string(),
      description: z.string(),
      tags: z.string(),
      prompt: z.string(),
      comments: z.string(),
    })
    .partial()
    .optional()
    .openapi({
      description: "Fundstellen als HTML: Treffer in `<mark>`, alles andere bereits escaped",
    }),
  thumbnailSha256: z.string().nullable().openapi({
    description:
      "SHA-256 der Rendition `thumb-256` der aktuellen Version (Download über /blobs/{sha256}); `null`, solange es keine gibt",
  }),
}).openapi("SearchHit");

const DateParam = z.iso.datetime({ offset: true }).or(z.iso.date());

export function searchRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "put",
      path: "/assets/{id}/tags",
      tags: ["Tags"],
      summary: "Tags eines Assets ersetzen; hierarchisch per `/`, werden kleingeschrieben",
      request: {
        params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) }),
        ...jsonBody(
          z.object({ tags: z.array(z.string().max(100)).max(100) }).openapi("TagsUpdate"),
        ),
      },
      responses: { 200: json(AssetSchema, "Asset mit neuen Tags"), ...errorResponses(404, 422) },
    }),
    (c) =>
      c.json(toAssetDto(setAssetTags(db, c.req.valid("param").id, c.req.valid("json").tags)), 200),
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/tags",
      tags: ["Tags"],
      summary: "Vorschläge beim Tippen, häufigste zuerst",
      request: {
        query: z.object({
          prefix: z.string().max(100).optional().openapi({ example: "stil/" }),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        }),
      },
      responses: {
        200: json(
          z.object({ items: z.array(z.object({ name: z.string(), count: z.number().int() })) }),
          "Tags mit Anzahl aktiver Assets",
        ),
        ...errorResponses(),
      },
    }),
    (c) => {
      const { prefix, limit } = c.req.valid("query");
      return c.json(
        { items: suggestTags(db, prefix, limit, allowedProjects(c.get("actor"))) },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/search",
      tags: ["Suche"],
      summary:
        "Volltext über Name, Beschreibung, Tags, Prompt der aktuellen Version (bei Kandidaten-Sets: aller Kandidaten) und Kommentare, mit Filtern",
      request: {
        query: z.object({
          q: z
            .string()
            .max(500)
            .optional()
            .openapi({ description: "Alle Wörter müssen vorkommen (auch als Wortanfang)" }),
          kind: AssetKind.default("asset").openapi({
            description: "Standard `asset`; `candidate_set` sucht nur Kandidaten-Sets",
          }),
          project: z.string().optional().openapi({ description: "ID oder Slug" }),
          type: AssetType.optional(),
          status: VersionStatus.optional().openapi({
            description:
              "Status der aktuellen Version; bei `kind=candidate_set` ohne Wirkung (Status hat für Sets keine Bedeutung)",
          }),
          tag: z.string().optional().openapi({ description: "`stil` trifft auch `stil/lowpoly`" }),
          creator: z.string().optional().openapi({
            description: "Ersteller der aktuellen Version: Benutzer-ID oder Handle",
          }),
          openComments: z.enum(["true", "false"]).optional().openapi({
            description: "`true`: nur Assets mit offenen Kommentaren, `false`: nur ohne",
          }),
          from: DateParam.optional().openapi({
            description: "Angelegt ab (ISO-Datum oder -Zeitpunkt)",
          }),
          to: DateParam.optional().openapi({ description: "Angelegt bis einschließlich" }),
          sort: z.enum(SEARCH_SORTS).optional().openapi({
            description: "Standard: `relevance` mit `q`, sonst `created` (neueste zuerst)",
          }),
          archive: Archive,
          cursor: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
      responses: {
        200: json(
          z
            .object({ items: z.array(SearchHit), nextCursor: z.string().optional() })
            .openapi("SearchResult"),
          "Treffer",
        ),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const { from, to, openComments, ...query } = c.req.valid("query");
      // Ein reines Datum bei `to` gilt für den ganzen Tag.
      const toDate = to ? new Date(to.length === 10 ? `${to}T23:59:59.999Z` : to) : undefined;
      const result = searchAssets(db, {
        ...query,
        projectIds: allowedProjects(c.get("actor")),
        openComments: openComments === undefined ? undefined : openComments === "true",
        from: from ? new Date(from) : undefined,
        to: toDate,
      });
      return c.json(
        {
          items: result.items.map((hit) => ({
            ...toAssetDto(hit),
            highlights: hit.highlights,
            thumbnailSha256: hit.thumbnailSha256,
          })),
          nextCursor: result.nextCursor,
        },
        200,
      );
    },
  );

  return router;
}
