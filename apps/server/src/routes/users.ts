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
      tags: ["Benutzer"],
      summary: "Menschen und Agenten, z. B. für die @-Vervollständigung; nach Handle sortiert",
      description:
        "Nur aktive Benutzer, die der Akteur sehen darf: Agenten sieht jeder. Globale Admins (Admin-Session, Admin-Token) sehen alle Menschen, jeder andere Akteur (auch das API-Token eines globalen Admins) nur die Mitglieder der Projekte seiner Reichweite und sich selbst. Nur globale Admins bekommen bei Agenten `lastActiveAt`: die jüngste Nutzung eines ihrer Tokens (`null` ohne Nutzung); sonst und bei Menschen fehlt das Feld.",
      request: {
        query: z.object({
          prefix: z.string().max(100).optional().openapi({
            description:
              "Handle oder Name beginnt damit (ohne Groß/klein, auch bei Umlauten); ein führendes `@` zählt nicht",
            example: "rai",
          }),
          project: z.string().optional().openapi({
            description:
              "Nur Mitglieder dieses Projekts (ID oder Slug) und die Agenten, z. B. für die @-Vervollständigung an einem Asset; auch der Akteur selbst nur, wenn er dort Mitglied ist. Ein Projekt, das der Akteur nicht sieht, ergibt 404 wie ein unbekanntes",
            example: "space-boys",
          }),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        }),
      },
      responses: {
        200: json(z.object({ items: z.array(UserListItem) }), "Benutzer"),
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
