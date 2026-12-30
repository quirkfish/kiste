import { createRoute, z } from "@hono/zod-openapi";
import { type Db, searchAssets, setAssetTags, suggestTags } from "@kiste/core/db";
import { allowedProjects } from "../access.ts";
import { auditContext } from "../audit.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import type { PublicUrl } from "../public-url.ts";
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
      description: "Matches as HTML: hits in `<mark>`, everything else already escaped",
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
        'Search words that matched in the respective field, written as in `q` and in its order (for "matches in description and tags"); only with `q`, with more than 32 different words only the first 32 are checked',
    }),
  thumbnailSha256: z.string().nullable().openapi({
    description:
      "SHA-256 of the rendition `thumb-256` of the current version (download via /blobs/{sha256}); `null` as long as there is none",
  }),
  currentVersionCreatedAt: z.string().nullable().openapi({
    description:
      "When the current version was uploaded (ISO time), for candidate sets the newest candidate; `null` without a version or candidates. `sort=version` sorts by it, and by `createdAt` where it is `null`",
    example: "2026-10-19T08:00:00.000Z",
  }),
  spritesheet: SpriteSheetSchema.optional().openapi({
    description:
      "The grid of the current version (`metadata.spritesheet`), as stored; missing if it has none",
  }),
  creator: orNull(
    UserRef,
    "Who created the current version, for candidate sets the creator of the first candidate (like `CandidateSet.creator`, the search filter `creator` uses it too); `null` without a version or candidates or if it was created without a user (admin token)",
  ),
  counts: orNull(
    CandidateCountsSchema,
    "Candidate sets only: number of candidates and of kept ones, the same counters as `GET /candidate-sets/{id}`; otherwise `null`",
  ),
  pick: z.number().int().nullable().openapi({
    description:
      "Candidate sets only: number of the pick (ADR 0020, like `CandidateSet.pick`), `null` without a pick and for assets",
  }),
  decision: SetDecisionKind.nullable().openapi({
    description:
      "Candidate sets only: kind of decision (like `CandidateSet.decision.kind`); `null` without a decision and for assets. With `none` the version of the pick is rejected",
  }),
}).openapi("SearchHit");

export function searchRoutes(db: Db, publicUrl: PublicUrl) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "put",
      path: "/assets/{id}/tags",
      tags: ["Tags"],
      summary: "Replace the tags of an asset; hierarchical with `/`, lowercased",
      request: {
        params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) }),
        ...jsonBody(z.object({ tags: TagNames }).openapi("TagsUpdate")),
      },
      responses: { 200: json(AssetSchema, "Asset with new tags"), ...errorResponses(404, 422) },
    }),
    (c) =>
      c.json(
        toAssetDto(
          setAssetTags(db, c.req.valid("param").id, c.req.valid("json").tags, auditContext(c)),
          publicUrl(c),
        ),
        200,
      ),
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/tags",
      tags: ["Tags"],
      summary: "Suggestions while typing, most frequent first",
      request: {
        query: z.object({
          prefix: z.string().max(100).optional().openapi({ example: "style/" }),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        }),
      },
      responses: {
        200: json(
          z.object({ items: z.array(z.object({ name: z.string(), count: z.number().int() })) }),
          "Tags with the number of active assets",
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
      tags: ["Search"],
      summary:
        "Full text over name, description, tags, prompt of the current version (for candidate sets: of all candidates) and comments, with filters; `match=any` searches by need",
      request: {
        query: SearchQuery,
      },
      responses: {
        200: json(
          z
            .object({ items: z.array(SearchHit), nextCursor: z.string().optional() })
            .openapi("SearchResult"),
          "Hits",
        ),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const { from, to, openComments, deletionSuggested, ...query } = c.req.valid("query");
      // A plain date for `to` applies to the whole day.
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
            ...toAssetDto(hit, publicUrl(c)),
            highlights: hit.highlights,
            matchedTerms: hit.matchedTerms,
            thumbnailSha256: hit.thumbnailSha256,
            currentVersionCreatedAt: hit.currentVersionCreatedAt?.toISOString() ?? null,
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
