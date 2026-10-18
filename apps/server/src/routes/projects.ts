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
        200: json(z.object({ items: z.array(ProjectSchema) }), "Projekte, nach Name sortiert"),
        ...errorResponses(),
      },
    }),
    (c) => {
      const { archive } = c.req.valid("query");
      return c.json({ items: listProjects(db, { archive }).map(toProjectDto) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/projects",
      tags,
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
      request: { params: ProjectParam, ...jsonBody(ProjectUpdate) },
      responses: { 200: json(ProjectSchema, "Geändert"), ...errorResponses(404, 409, 422) },
    }),
    (c) => {
      const project = updateProject(db, c.req.valid("param").project, c.req.valid("json"));
      return c.json(toProjectDto(project), 200);
    },
  );

  for (const action of ["archive", "unarchive"] as const) {
    router.openapi(
      createRoute({
        method: "post",
        path: `/projects/{project}/${action}`,
        tags,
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
