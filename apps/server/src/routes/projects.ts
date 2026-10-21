import { createRoute, z } from "@hono/zod-openapi";
import {
  createProject,
  type Db,
  getProject,
  listProjects,
  type Project,
  setProjectArchived,
  updateProject,
} from "@kiste/core/db";
import { adminOnly, allowedProjects } from "../access.ts";
import { ApiError } from "../errors.ts";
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

export const ProjectSchema = z
  .object({
    id: z.string(),
    slug: Slug,
    name: z.string(),
    description: z.string(),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Project");

export const toProjectDto = (p: Project): z.infer<typeof ProjectSchema> => ({
  id: p.id,
  slug: p.slug,
  name: p.name,
  description: p.description,
  archivedAt: p.archivedAt?.toISOString() ?? null,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

const ProjectCreate = z
  .object({ name: Name, slug: Slug.optional(), description: Description.optional() })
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
      const items = listProjects(db, { archive, ids: allowedProjects(c.get("actor")) });
      return c.json({ items: items.map(toProjectDto) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/projects",
      tags,
      description:
        "Nur globale Admins (Admin-Anmeldung oder Admin-Token): jede andere Anmeldung 403 `admin_required`, jedes API-Token 403 `token_not_allowed`, auch das eines Admins. 409: Slug vergeben oder gleich der ID eines Projekts.",
      middleware: [adminOnly] as const,
      request: jsonBody(ProjectCreate),
      responses: { 201: json(ProjectSchema, "Angelegt"), ...errorResponses(409, 422) },
    }),
    (c) => c.json(toProjectDto(createProject(db, c.req.valid("json"))), 201),
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}",
      tags,
      request: { params: ProjectParam },
      responses: { 200: json(ProjectSchema, "Projekt"), ...errorResponses(404) },
    }),
    (c) => c.json(toProjectDto(getProject(db, c.req.valid("param").project)), 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/projects/{project}",
      tags,
      description:
        "Ab Projekt-Admin, nur per Anmeldung oder Admin-Token (ein API-Token wirkt höchstens als Bearbeiter: 403 `insufficient_role`). Den Slug ändern nur globale Admins: Ein abweichender `slug` ergibt sonst 403 `admin_required` ohne Änderung; der bisherige Slug ist erlaubt. 409: Slug vergeben oder gleich der ID eines Projekts.",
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
      return c.json(toProjectDto(updateProject(db, current.id, patch)), 200);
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
        const project = setProjectArchived(db, c.req.valid("param").project, action === "archive");
        return c.json(toProjectDto(project), 200);
      },
    );
  }

  return router;
}
