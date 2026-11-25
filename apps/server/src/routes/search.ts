import { createRoute, z } from "@hono/zod-openapi";
import { type Db, searchAssets, setAssetTags, suggestTags } from "@kiste/core/db";
import { allowedProjects } from "../access.ts";
import { auditContext } from "../audit.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import {
  AssetSchema,
  CandidateCountsSchema,
  orNull,
  SearchQuery,
  SetDecisionKind,
  SpriteSheetSchema,
  TagNames,
  toAssetDto,
  UserRef,
} from "../schemas.ts";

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
  matchedTerms: z
    .object({
      name: z.array(z.string()),
      description: z.array(z.string()),
      tags: z.array(z.string()),
      prompt: z.array(z.string()),
      comments: z.array(z.string()),
    })
    .partial()
    .optional()
    .openapi({
      description:
        "Suchwörter, die im jeweiligen Feld getroffen haben, so geschrieben wie in `q` und in deren Reihenfolge (für „Treffer in Beschreibung und Tags“); nur mit `q`, bei mehr als 32 verschiedenen Wörtern nur die ersten 32 geprüft",
    }),
  thumbnailSha256: z.string().nullable().openapi({
    description:
      "SHA-256 der Rendition `thumb-256` der aktuellen Version (Download über /blobs/{sha256}); `null`, solange es keine gibt",
  }),
  spritesheet: SpriteSheetSchema.optional().openapi({
    description:
      "Das Raster der aktuellen Version (`metadata.spritesheet`), so wie es gespeichert ist; fehlt, wenn sie keins hat",
  }),
  creator: orNull(
    UserRef,
    "Wer die aktuelle Version angelegt hat, bei Kandidaten-Sets der Ersteller des ersten Kandidaten (wie `CandidateSet.creator`, danach filtert auch `creator` der Suche); `null` ohne Version bzw. Kandidaten oder wenn sie ohne Benutzer entstand (Admin-Token)",
  ),
  counts: orNull(
    CandidateCountsSchema,
    "Nur bei Kandidaten-Sets: Anzahl der Kandidaten und der behaltenen, dieselben Zähler wie `GET /candidate-sets/{id}`; sonst `null`",
  ),
  pick: z.number().int().nullable().openapi({
    description:
      "Nur bei Kandidaten-Sets: Nummer der Wahl (ADR 0020, wie `CandidateSet.pick`), `null` ohne Wahl und bei Assets",
  }),
  decision: SetDecisionKind.nullable().openapi({
    description:
      "Nur bei Kandidaten-Sets: Art der Entscheidung (wie `CandidateSet.decision.kind`); `null` ohne Entscheidung und bei Assets. Bei `none` ist die Version der Wahl verworfen",
  }),
}).openapi("SearchHit");

export function searchRoutes(db: Db, publicUrl: string) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "put",
      path: "/assets/{id}/tags",
      tags: ["Tags"],
      summary: "Tags eines Assets ersetzen; hierarchisch per `/`, werden kleingeschrieben",
      request: {
        params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) }),
        ...jsonBody(z.object({ tags: TagNames }).openapi("TagsUpdate")),
      },
      responses: { 200: json(AssetSchema, "Asset mit neuen Tags"), ...errorResponses(404, 422) },
    }),
    (c) =>
      c.json(
        toAssetDto(
          setAssetTags(db, c.req.valid("param").id, c.req.valid("json").tags, auditContext(c)),
          publicUrl,
        ),
        200,
      ),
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
        "Volltext über Name, Beschreibung, Tags, Prompt der aktuellen Version (bei Kandidaten-Sets: aller Kandidaten) und Kommentare, mit Filtern; `match=any` sucht nach Bedarf",
      request: {
        query: SearchQuery,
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
      const { from, to, openComments, deletionSuggested, ...query } = c.req.valid("query");
      // Ein reines Datum bei `to` gilt für den ganzen Tag.
      const toDate = to ? new Date(to.length === 10 ? `${to}T23:59:59.999Z` : to) : undefined;
      const result = searchAssets(db, {
        ...query,
        projectIds: allowedProjects(c.get("actor")),
        openComments: openComments === undefined ? undefined : openComments === "true",
        deletionSuggested: deletionSuggested === "true",
        from: from ? new Date(from) : undefined,
        to: toDate,
      });
      return c.json(
        {
          items: result.items.map((hit) => ({
            ...toAssetDto(hit, publicUrl),
            highlights: hit.highlights,
            matchedTerms: hit.matchedTerms,
            thumbnailSha256: hit.thumbnailSha256,
            spritesheet: hit.spritesheet,
            creator: hit.creator,
            counts: hit.counts,
            pick: hit.pick,
            decision: hit.decision,
          })),
          nextCursor: result.nextCursor,
        },
        200,
      );
    },
  );

  return router;
}
