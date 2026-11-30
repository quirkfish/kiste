import { createRoute, z } from "@hono/zod-openapi";
import type { ProjectRole as Role } from "@kiste/core";
import {
  createProject,
  type Db,
  getProject,
  listProjects,
  type Project,
  setProjectArchived,
  updateProject,
} from "@kiste/core/db";
import { allowedProjects, projectCreatorOnly, roleOf } from "../access.ts";
import { auditContext } from "../audit.ts";
import type { Actor } from "../auth.ts";
import { ApiError } from "../errors.ts";
import { IdempotencyHeaders, idempotencyErrors, idempotent, replayable } from "../idempotency.ts";
import {
  Archive,
  createRouter,
  Description,
  errorResponses,
  json,
  jsonBody,
  Name,
  Slug,
} from "../openapi.ts";
import { ProjectColor, ProjectRole } from "../schemas.ts";

export const ProjectSchema = z
  .object({
    id: z.string(),
    slug: Slug,
    name: z.string(),
    description: z.string(),
    color: ProjectColor,
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    role: ProjectRole,
  })
  .openapi("Project", {
    description:
      "`role` ist die wirksame Rolle des Anfragenden in diesem Projekt (ADR 0016), nie `null`: die Mitgliedschaft bei Menschen, `project_admin` bei globalen Admins und beim Admin-Token, `editor` bei Agenten; ein API-Token wirkt höchstens als `editor`. Token-Scopes verengen sie nicht.",
  });

/**
 * Die wirksame Rolle des Akteurs in einem Projekt, das er sieht. Ein sichtbares Projekt hat immer eine; fehlt sie, ist
 * die Sichtbarkeit falsch geprüft worden: ein Programmfehler (500), keine Antwort mit `role: null`.
 */
function visibleRole(actor: Actor, projectId: string): Role {
  const role = roleOf(actor, projectId);
  if (!role)
    throw new Error(`Projekt ${projectId} ist für den Akteur nicht sichtbar, hat also keine Rolle`);
  return role;
}

/** DTO eines Projekts mit der wirksamen Rolle von `actor` darin. */
export const toProjectDto = (p: Project, actor: Actor): z.infer<typeof ProjectSchema> => ({
  id: p.id,
  slug: p.slug,
  name: p.name,
  description: p.description,
  color: p.color,
  archivedAt: p.archivedAt?.toISOString() ?? null,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
  role: visibleRole(actor, p.id),
});

/** Body von `POST /projects`, auch die Eingaben des MCP-Werkzeugs `create_project`. */
export const ProjectCreate = z
  .object({
    name: Name,
    slug: Slug.optional(),
    description: Description.optional(),
    color: ProjectColor.optional(),
  })
  .openapi("ProjectCreate");
const ProjectUpdate = ProjectCreate.partial().openapi("ProjectUpdate");
const ProjectParam = z.object({
  project: z
    .string()
    .openapi({ param: { name: "project", in: "path" }, description: "ID oder Slug" }),
});

const tags = ["Projekte"];

export function projectRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects",
      tags,
      request: { query: z.object({ archive: Archive }) },
      responses: {
        200: json(
          z.object({ items: z.array(ProjectSchema) }),
          "Projekte, nach Name sortiert; bei einem beschränkten Token nur seine",
        ),
        ...errorResponses(),
      },
    }),
    (c) => {
      const { archive } = c.req.valid("query");
      const actor = c.get("actor");
      const items = listProjects(db, { archive, ids: allowedProjects(actor) });
      return c.json({ items: items.map((p) => toProjectDto(p, actor)) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/projects",
      tags,
      description:
        "Globale Admins (Admin-Anmeldung oder Admin-Token) und Agenten-Tokens ohne Projektbeschränkung (gespeicherte Projektliste leer) mit Scope `write` (ADR 0020). Jede andere Anmeldung bekommt 403 `admin_required`, jedes andere API-Token 403 `token_not_allowed`: ein auf Projekte beschränktes Agenten-Token und jedes persönliche Token, auch das eines Admins. Das neue Projekt hat keine Mitglieder; globale Admins sehen es wie jedes Projekt, ein Agenten-Token ohne Projektbeschränkung erreicht es sofort als Bearbeiter. Slug vergeben (angegeben oder aus dem Namen; auch gleich der ID eines Projekts): Ein Agent bekommt 409 `slug_taken`, `error.details.project` nennt das vorhandene Projekt (`id`, `slug`, `name`). Eine Anmeldung und das Admin-Token bekommen bei einem Slug aus dem Namen den ersten freien mit angehängter Zahl (`space-boys-2`), bei einem angegebenen 409 `conflict`. Ohne `color` bekommt das Projekt die nächste freie Farbe der Palette (`ProjectColor`).",
      middleware: [projectCreatorOnly, idempotent(db)] as const,
      request: { ...jsonBody(ProjectCreate), headers: IdempotencyHeaders },
      responses: {
        201: replayable(json(ProjectSchema, "Angelegt")),
        ...errorResponses(),
        ...idempotencyErrors(
          "Slug vergeben oder gleich der ID eines Projekts (`conflict`, bei Agenten `slug_taken` mit dem vorhandenen Projekt in `error.details.project`)",
        ),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const project = createProject(db, c.req.valid("json"), auditContext(c), {
        // Ein Agent erkennt am 409, dass es sein Projekt schon gibt (ADR 0020); die Web-UI hängt eine Zahl an.
        takenSlug: actor.user?.kind === "agent" ? "fail" : "suffix",
      });
      return c.json(toProjectDto(project, actor), 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}",
      tags,
      request: { params: ProjectParam },
      responses: { 200: json(ProjectSchema, "Projekt"), ...errorResponses(404) },
    }),
    (c) => c.json(toProjectDto(getProject(db, c.req.valid("param").project), c.get("actor")), 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/projects/{project}",
      tags,
      description:
        "Ab Projekt-Admin, nur per Anmeldung oder Admin-Token (ein API-Token wirkt höchstens als Bearbeiter: 403 `insufficient_role`). Name, Beschreibung und Farbe (`color`) ändert jeder Projekt-Admin. Den Slug ändern nur globale Admins: Ein abweichender `slug` ergibt sonst 403 `admin_required` ohne Änderung; der bisherige Slug ist erlaubt. 409: Slug vergeben oder gleich der ID eines Projekts.",
      request: { params: ProjectParam, ...jsonBody(ProjectUpdate) },
      responses: { 200: json(ProjectSchema, "Geändert"), ...errorResponses(404, 409, 422) },
    }),
    (c) => {
      const patch = c.req.valid("json");
      const current = getProject(db, c.req.valid("param").project);
      // Der Slug ist die Adresse jedes Assets; seine Kollisionsantwort verriete fremde Projekte (ADR 0016).
      if (patch.slug !== undefined && patch.slug !== current.slug && !c.get("actor").isAdmin) {
        throw new ApiError(
          403,
          "admin_required",
          "Den Slug eines Projekts ändern nur Admins (Admin-Anmeldung oder Admin-Token)",
        );
      }
      const updated = updateProject(db, current.id, patch, auditContext(c));
      return c.json(toProjectDto(updated, c.get("actor")), 200);
    },
  );

  for (const action of ["archive", "unarchive"] as const) {
    router.openapi(
      createRoute({
        method: "post",
        path: `/projects/{project}/${action}`,
        tags,
        description:
          "Ab Projekt-Admin, nur per Anmeldung oder Admin-Token (ein API-Token wirkt höchstens als Bearbeiter: 403 `insufficient_role`).",
        request: { params: ProjectParam },
        responses: {
          200: json(ProjectSchema, action === "archive" ? "Archiviert" : "Wiederhergestellt"),
          ...errorResponses(404),
        },
      }),
      (c) => {
        const project = setProjectArchived(
          db,
          c.req.valid("param").project,
          action === "archive",
          auditContext(c),
        );
        return c.json(toProjectDto(project, c.get("actor")), 200);
      },
    );
  }

  return router;
}
