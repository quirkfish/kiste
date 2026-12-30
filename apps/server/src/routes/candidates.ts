// Candidate sets (F-20–F-22, ADR 0006). A set is an asset of kind `candidate_set`; its candidates are versions,
// so the routes under /assets/{id}/versions apply to files, renditions, status and comments.
import { createRoute, z } from "@hono/zod-openapi";
import { CANDIDATES_PER_REQUEST, DomainError, OUTCOME_NOTE_MAX_LENGTH } from "@kiste/core";
import {
  createCandidateSet,
  type Db,
  findAsset,
  getCandidateSet,
  listAssetRuns,
  listCandidateSets,
  listCandidates,
  setBuilt,
} from "@kiste/core/db";
import { createdVersionWarnings } from "@kiste/core/jobs";
import { createVersions, decide, favorite, promote } from "@kiste/core/versions";
import { allowedProjects, mayAccessProject, requireScope } from "../access.ts";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { blobReachOf } from "../blob-reach.ts";
import { IdempotencyHeaders, idempotencyErrors, idempotent, replayable } from "../idempotency.ts";
import {
  AssetArchive,
  createRouter,
  Description,
  errorResponses,
  json,
  jsonBody,
  Name,
  Slug,
} from "../openapi.ts";
import type { PublicUrl } from "../public-url.ts";
import {
  AssetRunSchema,
  AssetSchema,
  CandidateSchema,
  CandidateSetCreate,
  CandidateSetSchema,
  OutcomeReason,
  SetBuiltInput,
  SetBuiltSchema,
  toAssetDto,
  toAssetRunDto,
  toCandidateDto,
  toCandidateSetDto,
  toSetBuiltDto,
  toVersionDto,
  VersionCreate,
  VersionNumber,
  VersionSchema,
} from "../schemas.ts";

const ProjectParam = z.object({
  project: z
    .string()
    .openapi({ param: { name: "project", in: "path" }, description: "ID or slug" }),
});
const SetParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID of the set" }),
});
const AssetParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID of the asset" }),
});
const tags = ["Candidate sets"];

const CandidatesCreate = z
  .object({
    candidates: z
      .array(VersionCreate)
      .min(1)
      .max(CANDIDATES_PER_REQUEST)
      .openapi({
        description: `At most ${CANDIDATES_PER_REQUEST} per request. Per candidate the main file as a blob SHA (uploaded beforehand via /blobs or /uploads), its own provenance (e.g. seed, prompt), optionally metadata and renditions.`,
      }),
  })
  .strict()
  .openapi("CandidatesCreate");

const CandidateIds = z
  .array(z.string())
  .min(1)
  .openapi({ description: "Candidate IDs (`Candidate.id`)" });

// Only a new asset (keeping, ADR 0020): a candidate only gets into an existing asset as favorite or pick. Another
// `kind` (the former `new-version`) fails validation with 400 `validation_failed`.
const PromoteTarget = z
  .object({
    kind: z.literal("new-asset"),
    name: Name,
    slug: Slug.optional(),
    description: Description.optional(),
  })
  .strict()
  .openapi("PromoteTarget", { description: "New asset in the set's project" });

const CandidatesPromote = z
  .object({
    ids: CandidateIds.max(CANDIDATES_PER_REQUEST).openapi({
      description:
        "Candidate IDs; several become versions of the new asset in this order. Each candidate can be kept only once.",
    }),
    target: PromoteTarget,
  })
  .strict()
  .openapi("CandidatesPromote");

const CandidateList = z.object({ items: z.array(CandidateSchema) }).openapi("CandidateList");

const FavoriteInput = z
  .object({
    number: VersionNumber.openapi({ description: "Number of the candidate in the set" }),
  })
  .strict()
  .openapi("SetFavoriteInput");

const DecisionInput = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("picked"),
        number: VersionNumber.openapi({
          description:
            'Number of the candidate that applies; with "Looks good" that of the displayed pick, even if the agent has set another favorite in the meantime',
        }),
        version: VersionNumber.optional().openapi({
          description:
            "The version in the target the human is looking at. It is part of the approval: in a raw set the decision approves the version of the pick only if `version` is given and matches (there the agent determines with `set_built` which version belongs to the candidate); otherwise 409 `version_changed`, and nothing is written. If not given, nothing is approved there. In other sets it is optional; there it is only checked against the version of the pick",
        }),
        makeCurrent: z.boolean().default(false).openapi({
          description:
            '`true` ("Take"): the candidate\'s version in the target becomes the current one (without one it becomes a new one; in a raw set an unbuilt one only becomes the pick). `false` ("Looks good"): the current version of the target stays; the candidate must already be a version in the target (otherwise 409 `not_in_target`), except in a raw set',
        }),
      })
      .strict()
      .openapi("SetDecisionPicked", {
        description:
          '"Looks good" (`makeCurrent: false`) confirms this candidate as the pick, "Take" (`makeCurrent: true`) also makes it the current version of the target',
      }),
    z
      .object({
        kind: z.literal("none"),
        reasons: z.array(OutcomeReason).default([]).openapi({
          description:
            "Reasons from the fixed list; duplicates count once, afterwards they are in the order of the list. Empty is possible",
        }),
        note: z
          .string()
          .max(OUTCOME_NOTE_MAX_LENGTH)
          .default("")
          .openapi({
            description: `Free text, at most ${OUTCOME_NOTE_MAX_LENGTH} characters; also the reason with which the version of the pick is rejected`,
          }),
        version: VersionNumber.optional().openapi({
          description:
            "The version in the target the human is looking at. If it differs from the version that would be rejected (that of the pick; with an unbuilt pick in a raw set that of the favorite), or there is none: 409 `version_changed`, and nothing is written. If not given, nothing is checked",
        }),
      })
      .strict()
      .openapi("SetDecisionNone", { description: '"None fits"' }),
  ])
  .openapi("SetDecisionInput");

const DECIDED = "The set is already decided (`set_decided`)";

/**
 * Reference that `findAsset` never finds (at most one `/`). An asset in a project the actor does not see is like an
 * unknown one; `setBuilt` gets this reference for it instead of an error of its own from the route. This keeps order
 * and messages the same as for an unknown asset (first `agent_only`, `set_not_raw`, then `target_mismatch` or "not
 * found"), and the response does not reveal that the asset exists.
 */
const UNKNOWN_ASSET = "-/-/-";

export function candidateRoutes(db: Db, publicUrl: PublicUrl) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "post",
      path: "/projects/{project}/candidate-sets",
      tags,
      summary:
        "New, empty candidate set; candidates follow via POST /candidate-sets/{id}/candidates",
      description:
        'A run that derives from an earlier one names it in `provenance.derivedFrom`: `[{ "ref": "project/set", "number": 17 }]`, a set of the same project and a candidate that exists (otherwise 422 `invalid`, the message names the valid numbers; a set of another project counts as unknown). The response returns the chain as `derivedFrom` with name and link. A "None fits" decision (`none`, `PUT /candidate-sets/{id}/decision`) on the earlier set stays open for the agent (`GET /feedback/open`) until a set with this reference is created.\n\n`target` names the target (ADR 0020): the asset that favorite and pick go into as versions. Without `target`, a set with `derivedFrom` inherits the one target of its predecessors; if they name different ones, it yields 422 `invalid`, and `target` must be given. A target that is now in another project does not count (the predecessor does not show it either).\n\n`raw: true` creates a raw set (ADR 0021): if the agent first builds the asset from the candidate (cutting, tiling, converting), Kiste never copies a candidate into the target. The agent uploads the built version to the target (provenance `sources: ["project/set#n"]`), reports it with `PUT /candidate-sets/{id}/built` (if the set has no target yet, the `asset` named there becomes the target; the first favorite creates none here) and then sets the favorite. Without `raw`, a set with `derivedFrom` inherits the flag of its predecessors if they agree (otherwise 422 `invalid` with `details: { "field": "raw" }`, then give `raw`); otherwise it is `false`. After that it no longer changes.',
      middleware: [idempotent(db)] as const,
      request: {
        params: ProjectParam,
        ...jsonBody(CandidateSetCreate),
        headers: IdempotencyHeaders,
      },
      responses: {
        201: replayable(json(CandidateSetSchema, "Created")),
        ...errorResponses(404),
        ...idempotencyErrors("Slug taken"),
      },
    }),
    (c) => {
      const body = c.req.valid("json");
      // A target from a project the actor does not see is like an unknown one.
      if (body.target !== undefined) {
        const target = findAsset(db, body.target);
        if (target && !mayAccessProject(c.get("actor"), target.projectId)) {
          throw new DomainError("invalid", "target: target asset not found");
        }
      }
      const set = createCandidateSet(
        db,
        { ...body, project: c.req.valid("param").project },
        auditContext(c),
      );
      return c.json(toCandidateSetDto(set, publicUrl(c)), 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}/candidate-sets",
      tags,
      summary:
        "Candidate sets of a project with the number of candidates and the pick, newest first",
      request: {
        params: ProjectParam,
        query: z.object({
          archive: AssetArchive,
          cursor: z
            .string()
            .optional()
            .openapi({ description: "`nextCursor` of the previous page" }),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
      responses: {
        200: json(
          z
            .object({ items: z.array(CandidateSetSchema), nextCursor: z.string().optional() })
            .openapi("CandidateSetList"),
          "Sets",
        ),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const page = listCandidateSets(db, {
        ...c.req.valid("query"),
        project: c.req.valid("param").project,
      });
      return c.json(
        {
          items: page.items.map((s) => toCandidateSetDto(s, publicUrl(c))),
          nextCursor: page.nextCursor,
        },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/runs",
      tags,
      summary:
        "Runs of an asset: the sets whose target it is, the run of the current version first",
      description:
        "The active sets in the asset's project with at least one candidate whose target (`CandidateSet.target`) is the asset (ADR 0021). The run whose pick is the current version of the asset (`current`) comes first, the others newest first; no paging. Archived and empty sets are missing, as are sets that are now in another project. For a set (`kind: candidate_set`) the list is empty.",
      request: { params: AssetParam },
      responses: {
        200: json(
          z.object({ items: z.array(AssetRunSchema) }).openapi("AssetRunList"),
          "Runs of the asset",
        ),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const runs = listAssetRuns(db, c.req.valid("param").id);
      return c.json({ items: runs.map((r) => toAssetRunDto(r, publicUrl(c))) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/candidate-sets/{id}",
      tags,
      summary: "Set with candidates by number",
      description:
        "The candidates' `metadata` has no `auto.raw` (the raw PNG text chunks, for ComfyUI the whole workflow) to keep the list small; it is in `GET /assets/{id}/versions/{n}` with the candidate number.",
      request: {
        params: SetParam,
        query: z.object({
          cursor: z.string().optional().openapi({
            description: "`nextCursor` of the previous page (number of the last candidate)",
          }),
          limit: z.coerce.number().int().min(1).max(200).default(100),
        }),
      },
      responses: {
        200: json(
          CandidateSetSchema.extend({
            candidates: z.array(CandidateSchema),
            nextCursor: z.string().optional(),
          }).openapi("CandidateSetDetail"),
          "Set with candidates",
        ),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const { id } = c.req.valid("param");
      const page = listCandidates(db, id, c.req.valid("query"));
      return c.json(
        {
          ...toCandidateSetDto(getCandidateSet(db, id), publicUrl(c)),
          candidates: page.items.map((cand) =>
            toCandidateDto(cand, allowedProjects(c.get("actor")), publicUrl(c)),
          ),
          nextCursor: page.nextCursor,
        },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/candidate-sets/{id}/candidates",
      tags,
      summary: `Create up to ${CANDIDATES_PER_REQUEST} candidates, all or none; metadata and thumbnails follow via job`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(CandidatesCreate), headers: IdempotencyHeaders },
      responses: {
        201: replayable(json(CandidateList, "Created candidates in the order of the request")),
        ...errorResponses(404),
        ...idempotencyErrors(),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const blobReach = blobReachOf(actor);
      const { candidates } = createVersions(
        db,
        {
          kind: "candidates",
          setId: c.req.valid("param").id,
          candidates: c.req.valid("json").candidates.map((input) => ({ ...input, blobReach })),
        },
        actingUser(actor).userId ?? undefined,
        auditContext(c),
      );
      const allowed = allowedProjects(c.get("actor"));
      return c.json(
        {
          items: candidates.map((cand) => ({
            ...toCandidateDto(cand, allowed, publicUrl(c)),
            warnings: createdVersionWarnings(db, cand),
          })),
        },
        201,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/candidate-sets/{id}/promote",
      tags,
      summary: "Keep candidates: as a new asset of their own (ADR 0020)",
      description:
        "Keeping creates a new asset in the set's project (`target.kind` is only `new-asset`; a candidate only gets into an existing asset as favorite or pick, `PUT …/favorite` and `PUT …/decision`). The candidates become its versions in the order of `ids`; they reference the same blobs and take over note, metadata and renditions of the candidates (no recomputation). Their provenance is that of the candidate plus `candidate: { set, number }`; the creator stays whoever created the candidate. In the response their `metadata`, as in lists, has no `auto.raw`; the new version itself has it (`GET /assets/{id}/versions/{n}`). Keeping is not a decision. 409: a candidate already kept or the set's pick (`conflict`; it is already in the target, a displaced favorite can be kept) or an archived set (`set_archived`, restore it first).",
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(CandidatesPromote), headers: IdempotencyHeaders },
      responses: {
        201: replayable(
          json(
            z
              .object({ asset: AssetSchema, versions: z.array(VersionSchema) })
              .openapi("PromoteResult"),
            "The target asset and the new versions in the order of the request",
          ),
        ),
        ...errorResponses(404),
        ...idempotencyErrors(
          "A candidate is already kept or the set's pick, or the set is archived",
        ),
      },
    }),
    (c) => {
      // `authorize` checks the set (path); the new asset is created in its project.
      const actor = { ...actingUser(c.get("actor")), audit: auditContext(c) };
      const result = promote(db, actor, c.req.valid("param").id, c.req.valid("json"));
      return c.json(
        {
          asset: toAssetDto(result.asset, publicUrl(c)),
          versions: result.versions.map(toVersionDto),
        },
        201,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "put",
      path: "/candidate-sets/{id}/favorite",
      tags,
      summary:
        "Set the agent's favorite: the candidate immediately becomes the current version of the target",
      description: `Agents only (users of kind \`agent\`, otherwise 403 \`agent_only\`, also for the admin token), ADR 0020. In one transaction:

- The candidate becomes a new, **current** version of the target (\`target\`): the same blobs, renditions, note and metadata, provenance that of the candidate plus \`candidate: { set, number }\`, creator that of the candidate, status \`draft\`; metadata and thumbnail jobs as after keeping. If the candidate was already a version in the target (an earlier favorite), that one becomes current again, without a second one.
- Without a target, a new asset is created in the set's project, named after the set without the run suffix ("Anchor, run 1" becomes "Anchor"); it becomes the target.
- Favorite and pick (\`favorite\`, \`pick\`) point to the candidate; an earlier favorite is replaced.
- In a raw set (\`raw\`, ADR 0021) Kiste never copies: only a built candidate becomes the favorite (otherwise 422 \`not_built\`; first upload the built version to the target and report it with \`PUT …/built\`), and its built version becomes the current one.

The response is the set with \`favorite\`, \`pick\` and \`target\` (ref, version, link): with \`target.ref\` the agent keeps working right away. 409 \`set_decided\`: a human has already decided, then create a follow-up set. 409 \`set_archived\`, \`target_archived\`: restore first; \`target_moved\`: the target is now in another project. 422 \`invalid\`: the set has no candidate with this number; \`not_built\`: see above.`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(FavoriteInput), headers: IdempotencyHeaders },
      responses: {
        200: replayable(json(CandidateSetSchema, "The set with favorite, pick and target")),
        ...errorResponses(404),
        ...idempotencyErrors(
          `${DECIDED}, set or target archived or moved`,
          "Unknown candidate (`invalid`) or an unbuilt one in a raw set (`not_built`)",
        ),
      },
    }),
    (c) => {
      const actor = { ...actingUser(c.get("actor")), audit: auditContext(c) };
      const { set } = favorite(db, actor, c.req.valid("param").id, c.req.valid("json").number);
      return c.json(toCandidateSetDto(set, publicUrl(c)), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "put",
      path: "/candidate-sets/{id}/built",
      tags,
      summary:
        "Report a built version: this version of the target was built from a candidate of a raw set",
      description: `Agents only (users of kind \`agent\`, otherwise 403 \`agent_only\`, also for the admin token) and only in raw sets (\`raw\`, ADR 0021; otherwise 409 \`set_not_raw\`). The agent has built a version of the target from candidate \`number\` (cut, tiled, converted) and already uploaded it; this report connects the two, nothing else:

- \`version\` (if not given, the current version of the target) becomes the candidate's version in the target (\`Candidate.targetVersion\`). A version belongs to at most one candidate: if another candidate of the same set had it, it loses it; if it belongs to a candidate of another set, 409 \`version_taken\`.
- If the set has a target, \`asset\` is missing or names it (otherwise 422 \`target_mismatch\`). If it has none, \`asset\` names one (kind \`asset\`, in the set's project, not archived; otherwise 422 \`invalid\`, an asset the actor may not see counts as unknown), and it becomes the set's target.
- Favorite, pick, decision, the current version of the target and an open thread "Picked: … Build a new version from it." stay as they are; the agent resolves the thread itself (\`POST /comments/{id}/resolve\`).

Also allowed after a decision. \`isPick\` says whether the candidate is the set's pick: \`false\` with a pick means a human has taken another one in the meantime. The usual flow: create the set with \`raw: true\`, add candidates, build the version from one and upload it to the target (provenance \`sources: ["project/set#n"]\`), \`PUT …/built\`, then \`PUT …/favorite\`. 409 \`set_archived\`, \`target_archived\`, \`target_moved\` as with \`PUT …/favorite\`. 422 \`invalid\` also for an unknown candidate, an unknown version or a target without a version.`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(SetBuiltInput), headers: IdempotencyHeaders },
      responses: {
        200: replayable(
          json(SetBuiltSchema, "The set, the candidate and its version in the target"),
        ),
        ...errorResponses(404),
        ...idempotencyErrors(
          "Set or target archived or moved, not a raw set (`set_not_raw`) or the version belongs to a candidate of another set (`version_taken`)",
          "Unknown candidate, unknown version or unknown asset (`invalid`), an asset other than the set's target (`target_mismatch`)",
        ),
      },
    }),
    (c) => {
      const input = c.req.valid("json");
      const acting = c.get("actor");
      const asset = input.asset === undefined ? undefined : findAsset(db, input.asset);
      const hidden = asset !== undefined && !mayAccessProject(acting, asset.projectId);
      const actor = { ...actingUser(acting), audit: auditContext(c) };
      const result = setBuilt(db, actor, c.req.valid("param").id, {
        ...input,
        ...(hidden ? { asset: UNKNOWN_ASSET } : {}),
      });
      return c.json(toSetBuiltDto(result, publicUrl(c)), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "put",
      path: "/candidate-sets/{id}/decision",
      tags,
      summary: 'A human\'s decision: take a candidate or "None fits"',
      description: `Closes the set (ADR 0020, ADR 0021); an earlier decision is replaced, including author and time; it cannot be taken back. Not for agents (403 \`agent_decision_forbidden\`).

- \`kind: "picked"\`, \`makeCurrent: false\` ("Looks good", the default): candidate \`number\` becomes the pick. Nothing is copied, and the current version of the target stays, even if the agent has uploaded newer ones since its favorite. The candidate must already be a version in the target (409 \`not_in_target\`: then "Take").
- \`kind: "picked"\`, \`makeCurrent: true\` ("Take"): candidate \`number\` becomes the pick, as with the favorite: a new, current version of the target or its existing one there current again, without a target a new asset. This also applies to the previous pick whose version is no longer the current one (\`target.version\` ≠ \`target.currentVersion\`).
- With both, the version of the pick in the target is approved (\`approved\`, ADR 0025), even a rejected one; one already approved stays as it is. The status history names the human. In a raw set only if the request names the version the human is looking at (\`version\`), because there the agent determines with \`set_built\` which version belongs to a candidate; if it does not match, 409 \`version_changed\` and nothing is written. Without \`version\` nothing is approved there (a rejected version becomes a draft).
- \`kind: "none"\` ("None fits") with reasons and a note: if there is a pick, its version in the target is rejected, with the note as the reason; later versions stay as they are. The pick stays stored (\`decision.pick\`). If the request names the version the human is looking at (\`version\`) and it is not the one that would be rejected (the agent has moved the pick in the meantime), 409 \`version_changed\` and nothing is written.
- In a raw set (\`raw\`, ADR 0021) Kiste never copies a candidate into the target. A built candidate (with a version in the target, \`PUT …/built\`) works as above. An unbuilt one only becomes the pick with "Take" and "Looks good": no target is created, the current version of the target stays, nothing is approved, and \`decision.pick\` has \`version: null\` and \`url: null\` (without a target also \`ref: null\`); \`not_in_target\` does not exist there. The agent will build it. "None fits" with an unbuilt pick rejects the version of the favorite in the target, if there is one.

The thread "Picked: #n instead of your favorite #m." follows from the decision: if it is \`picked\` and the pick differs from the agent's favorite or is unbuilt in a raw set, there is afterwards exactly one open thread on that candidate (version = number of the candidate, author: the human); if it is missing, it is created, and the one of an earlier pick is resolved. With an unbuilt pick it ends with "Build a new version from it." (without a favorite: "Picked: #n. Build a new version from it."). In all other cases (pick = favorite, no favorite, \`none\`) an open thread of this kind is resolved.

The agent reads the decision in the open feedback (\`FeedbackGroup.decision\`), the thread in the set's group. A decided set accepts neither favorite nor candidates (409 \`set_decided\`). Needs the scopes \`write\` and \`verdict\` (a token never has \`verdict\` by default), with \`none\` also \`comment\` (reasons and note are feedback). 409 \`set_archived\`, \`target_archived\`, \`target_moved\` as with \`PUT …/favorite\`.`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(DecisionInput), headers: IdempotencyHeaders },
      responses: {
        200: replayable(json(CandidateSetSchema, "The set with its decision")),
        ...errorResponses(404),
        ...idempotencyErrors(
          'Set or target archived or moved; with "Looks good" a candidate without a version in the target (`not_in_target`, not in raw sets)',
        ),
      },
    }),
    (c) => {
      const input = c.req.valid("json");
      const acting = c.get("actor");
      // A decision is a verdict (issue #35): a human's token needs the scope `verdict`, with `none` also `comment`.
      // Agents fail in `decide` with `agent_decision_forbidden`; a missing scope should not hide that or suggest a
      // broader token.
      if (acting.user?.kind !== "agent") {
        const all =
          input.kind === "none"
            ? (["write", "comment", "verdict"] as const)
            : (["write", "verdict"] as const);
        requireScope(c, acting, "verdict", all);
        if (input.kind === "none") requireScope(c, acting, "comment", all);
      }
      const actor = { ...actingUser(c.get("actor")), audit: auditContext(c) };
      const { set } = decide(db, actor, c.req.valid("param").id, input);
      return c.json(toCandidateSetDto(set, publicUrl(c)), 200);
    },
  );

  return router;
}
