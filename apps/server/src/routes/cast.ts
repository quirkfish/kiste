// Cast of a project and the "seen until" mark (ADR 0025, sections 1 and 2). The domain logic is in `cast`,
// `castCounts` and `setProjectSeen` (core); actor, project restriction and permissions are added here.
import { createRoute, z } from "@hono/zod-openapi";
import { cast, castCounts, type Db, setProjectSeen, trashCast } from "@kiste/core/db";
import { accessibleProject, actionableProjects, allowedProjects } from "../access.ts";
import { auditContext } from "../audit.ts";
import type { Actor } from "../auth.ts";
import { ApiError } from "../errors.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import type { PublicUrl } from "../public-url.ts";
import {
  CastCountsSchema,
  CastQuery,
  CastSchema,
  CastSeenBody,
  CastSeenSchema,
  CastTrashBody,
  CastTrashSchema,
  toCastCountsDto,
  toCastDto,
} from "../schemas.ts";

const tags = ["Cast"];

const ProjectParam = z.object({
  project: z
    .string()
    .openapi({ param: { name: "project", in: "path" }, description: "ID or slug" }),
});

/** The user whose cast it is; the admin token has none. */
function castUser(actor: Actor) {
  if (!actor.user) {
    throw new ApiError(
      403,
      "forbidden",
      "The cast only exists for users; the admin token has none",
    );
  }
  return actor.user;
}

const CAST_DESCRIPTION = `The cast of a project (ADR 0025): every asset of kind \`asset\` exactly once, with exactly one state for the caller (\`waiting\`, \`new\`, \`in_game\`, \`left_game\`, \`never\`). Candidate sets have no entries of their own, except an active set without a target that is waiting for a decision (\`kind = candidate_set\`, \`waiting\`).

Without \`state\` by the rank of the state, within a state most recent change first (in \`new\` assets in game first), paged with \`cursor\`. \`counts\` names the entries per state and follows \`type\`, not \`state\`. \`asOf\` is the value that "Mark all as seen" passes as \`until\` to \`PUT /projects/{project}/seen\`. Archived assets and assets in the trash are missing. With session or token (\`read\`); the admin token has no user and gets 403.`;

export function castRoutes(db: Db, publicUrl: PublicUrl) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}/cast",
      tags,
      summary: "Cast of the project: every asset once with its state",
      description: CAST_DESCRIPTION,
      request: { params: ProjectParam, query: CastQuery },
      responses: {
        200: json(CastSchema, "Entries of a page and the counters"),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const user = castUser(actor);
      const project = accessibleProject(db, actor, c.req.valid("param").project, "viewer");
      const result = cast(db, {
        ...c.req.valid("query"),
        userId: user.id,
        project: project.id,
        projectIds: allowedProjects(actor),
        actionableProjectIds: actionableProjects(actor),
      });
      return c.json(toCastDto(result, project.slug, publicUrl(c)), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "put",
      path: "/projects/{project}/seen",
      tags,
      summary: 'Mark all as seen: set the user\'s "seen until" mark in the project',
      description:
        "Sets the user's last pass in this project to `until` (ADR 0025), never backwards and never into the future; what arrived after it stays new. Only when signed in (an API token gets 403 `token_not_allowed`), with any role from viewer. It is personal display state and not an entry in the audit log.",
      request: { params: ProjectParam, ...jsonBody(CastSeenBody) },
      responses: {
        200: json(CastSeenSchema, "The stored mark"),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const user = castUser(actor);
      // Visibility and role before writing: `setProjectSeen` checks neither.
      const project = accessibleProject(db, actor, c.req.valid("param").project, "viewer");
      const seenAt = setProjectSeen(db, user.id, project.id, new Date(c.req.valid("json").until));
      return c.json({ seenAt: seenAt.toISOString() }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/projects/{project}/cast/trash",
      tags,
      summary: "Clean up: move one cast state to the trash",
      description:
        "Moves all assets to the trash that the caller's cast currently shows in the state `left_game` or `never` (and with `type` only of that type), with their runs (ADR 0027), in one transaction. It never hits new, waiting or in-game assets. Without a sync with the game, 409 `not_synced`. Permissions like `POST /assets/{id}/trash`: from editor, via session only.",
      request: { params: ProjectParam, ...jsonBody(CastTrashBody) },
      responses: {
        200: json(CastTrashSchema, "This many are now in the trash"),
        ...errorResponses(404, 409),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const user = castUser(actor);
      const project = accessibleProject(db, actor, c.req.valid("param").project, "editor");
      const result = trashCast(db, {
        ...c.req.valid("json"),
        userId: user.id,
        project: project.id,
        projectIds: allowedProjects(actor),
        actionableProjectIds: actionableProjects(actor),
        by: user.id,
        audit: auditContext(c),
      });
      return c.json(result, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/cast/counts",
      tags,
      summary: "Cast counts per project for the start page and sidebar",
      description:
        "How many assets the casts of the projects have in each state (`counts`, all six; the same computation as `counts` of `GET /projects/{project}/cast` without `type` and `state`) and when the project was last synced with the game (`syncedAt`, `null`: never), with the same project restriction as `GET /inbox/counts`; only visible, active projects, by name. One query for all projects so the start page does not ask per project. With session or token (`read`); the admin token has no user and gets 403.",
      responses: { 200: json(CastCountsSchema, "Counters per project"), ...errorResponses() },
    }),
    (c) => {
      const actor = c.get("actor");
      const items = castCounts(db, {
        userId: castUser(actor).id,
        projectIds: allowedProjects(actor),
        actionableProjectIds: actionableProjects(actor),
      });
      return c.json(toCastCountsDto(items), 200);
    },
  );

  return router;
}
