import { createRoute, z } from "@hono/zod-openapi";
import { type Db, listUsers } from "@kiste/core/db";
import { accessibleProject, userViewOf } from "../access.ts";
import { createRouter, errorResponses, json } from "../openapi.ts";
import { toUserListItemDto, UserListItem } from "../schemas.ts";

export function userRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/users",
      tags: ["Users"],
      summary: "Humans and agents, e.g. for @ completion; sorted by handle",
      description:
        "Only active users the actor may see: everyone sees agents. Global admins (admin session, admin token) see all humans, any other actor (even a global admin's API token) only the members of the projects in their reach and themselves. Only global admins get `lastActiveAt` for agents: the most recent use of one of their tokens (`null` if never used); otherwise and for humans the field is missing.",
      request: {
        query: z.object({
          prefix: z.string().max(100).optional().openapi({
            description:
              "Handle or name starts with it (case-insensitive, also with umlauts); a leading `@` does not count",
            example: "rai",
          }),
          project: z.string().optional().openapi({
            description:
              "Only members of this project (ID or slug) and the agents, e.g. for @ completion on an asset; the actor themselves only if they are a member there. A project the actor does not see yields 404 like an unknown one",
            example: "moonbase",
          }),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        }),
      },
      responses: {
        200: json(z.object({ items: z.array(UserListItem) }), "Users"),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const { project, ...query } = c.req.valid("query");
      const projectId =
        project === undefined ? undefined : accessibleProject(db, actor, project, "viewer").id;
      const items = listUsers(db, { ...query, projectId, view: userViewOf(actor) });
      return c.json({ items: items.map(toUserListItemDto) }, 200);
    },
  );

  return router;
}
