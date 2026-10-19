import { createRoute, z } from "@hono/zod-openapi";
import { type Db, listUsers } from "@kiste/core/db";
import { createRouter, errorResponses, json } from "../openapi.ts";
import { UserRef } from "../schemas.ts";

export function userRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/users",
      tags: ["Benutzer"],
      summary: "Menschen und Agenten, z. B. für die @-Vervollständigung; nach Handle sortiert",
      request: {
        query: z.object({
          prefix: z.string().max(100).optional().openapi({
            description:
              "Handle oder Name beginnt damit (ohne Groß/klein); ein führendes `@` zählt nicht",
            example: "rai",
          }),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        }),
      },
      responses: {
        200: json(z.object({ items: z.array(UserRef) }), "Benutzer"),
        ...errorResponses(),
      },
    }),
    (c) => c.json({ items: listUsers(db, c.req.valid("query")) }, 200),
  );

  return router;
}
