import { createRoute, z } from "@hono/zod-openapi";
import type { ProjectRole as Role } from "@kiste/core";
import {
  createProject,
  type Db,
  getProject,
  listProjects,
  type Project,
  projectDeletionPreview,
  setProjectArchived,
  updateProject,
} from "@kiste/core/db";
import type { BlobStore } from "@kiste/core/storage";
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
import { deleteProjectWithBlobs } from "../trash.ts";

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
      "`role` is the requester's effective role in this project (ADR 0016), never `null`: the membership for humans, `project_admin` for global admins and the admin token, `editor` for agents; an API token acts at most as `editor`. Token scopes do not narrow it.",
  });

/**
 * The actor's effective role in a project it sees. A visible project always has one; if it is missing, the visibility
 * was checked wrongly: a bug (500), not a response with `role: null`.
 */
function visibleRole(actor: Actor, projectId: string): Role {
  const role = roleOf(actor, projectId);
  if (!role) throw new Error(`Project ${projectId} is not visible to the actor, so it has no role`);
  return role;
}

/** DTO of a project with the effective role of `actor` in it. */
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

/** Body of `POST /projects`, also the inputs of the MCP tool `create_project`. */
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
    .openapi({ param: { name: "project", in: "path" }, description: "ID or slug" }),
});

const NamedAsset = z.object({ slug: z.string(), name: z.string() });

export const ProjectDeletionPreviewSchema = z
  .object({
    assets: z.number().int(),
    candidateSets: z.number().int(),
    versions: z.number().int(),
    comments: z.number().int(),
    guestLinks: z.number().int(),
    members: z.number().int(),
    inGame: z.object({ count: z.number().int(), assets: z.array(NamedAsset) }),
    needed: z.object({
      count: z.number().int(),
      assets: z.array(NamedAsset.extend({ purpose: z.string() })),
    }),
    files: z.number().int(),
    bytes: z.number().int(),
  })
  .openapi("ProjectDeletionPreview", {
    description:
      "What deleting the project takes with it (ADR 0035). `assets` counts normal assets (trash included), `comments` replies too. `inGame` and `needed` name at most 20 assets; the counts name all. `files` and `bytes`: files only this project references (no version of another project), which go with it; approximate.",
  });

const ProjectDeletion = z
  .object({ confirm: z.string().max(100) })
  .strict()
  .openapi("ProjectDeletion", {
    description: "`confirm`: the project's slug, as typed by the human",
  });

const tags = ["Projects"];

export function projectRoutes(db: Db, blobs: BlobStore) {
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
          "Projects, sorted by name; for a restricted token only its own",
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
        "Global admins (admin sign-in or admin token) and agent tokens without project restriction (stored project list empty) with scope `write` (ADR 0020). Any other sign-in gets 403 `admin_required`, any other API token 403 `token_not_allowed`: an agent token restricted to projects and every personal token, even an admin's. The new project has no members; global admins see it like every project, an agent token without project restriction reaches it right away as editor. Slug taken (given or derived from the name; also equal to the ID of a project): an agent gets 409 `slug_taken`, `error.details.project` names the existing project (`id`, `slug`, `name`). A sign-in and the admin token get the first free slug with an appended number (`moonbase-2`) for a slug derived from the name, 409 `conflict` for a given one. Without `color` the project gets the next free color of the palette (`ProjectColor`).",
      middleware: [projectCreatorOnly, idempotent(db)] as const,
      request: { ...jsonBody(ProjectCreate), headers: IdempotencyHeaders },
      responses: {
        201: replayable(json(ProjectSchema, "Created")),
        ...errorResponses(),
        ...idempotencyErrors(
          "Slug taken or equal to the ID of a project (`conflict`, for agents `slug_taken` with the existing project in `error.details.project`)",
        ),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const project = createProject(db, c.req.valid("json"), auditContext(c), {
        // An agent recognizes from the 409 that its project already exists (ADR 0020); the web UI appends a number.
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
      responses: { 200: json(ProjectSchema, "Project"), ...errorResponses(404) },
    }),
    (c) => c.json(toProjectDto(getProject(db, c.req.valid("param").project), c.get("actor")), 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/projects/{project}",
      tags,
      description:
        "From project admin, only when signed in or with the admin token (an API token acts at most as editor: 403 `insufficient_role`). Any project admin changes name, description and color (`color`). Only global admins change the slug: a different `slug` otherwise yields 403 `admin_required` without a change; the current slug is allowed. 409: slug taken or equal to the ID of a project.",
      request: { params: ProjectParam, ...jsonBody(ProjectUpdate) },
      responses: { 200: json(ProjectSchema, "Changed"), ...errorResponses(404, 409, 422) },
    }),
    (c) => {
      const patch = c.req.valid("json");
      const current = getProject(db, c.req.valid("param").project);
      // The slug is the address of every asset; its collision response would reveal other projects (ADR 0016).
      if (patch.slug !== undefined && patch.slug !== current.slug && !c.get("actor").isAdmin) {
        throw new ApiError(
          403,
          "admin_required",
          "Only admins (admin sign-in or admin token) change the slug of a project",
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
          "From project admin, only when signed in or with the admin token (an API token acts at most as editor: 403 `insufficient_role`).",
        request: { params: ProjectParam },
        responses: {
          200: json(ProjectSchema, action === "archive" ? "Archived" : "Restored"),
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

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}/deletion-preview",
      tags,
      summary: "What deleting the project would take with it",
      description:
        "From project admin, only when signed in or with the admin token (an API token gets 403 `token_not_allowed`). Any project, archived or not; the numbers the web UI's confirmation dialog shows (ADR 0035).",
      request: { params: ProjectParam },
      responses: { 200: json(ProjectDeletionPreviewSchema, "Preview"), ...errorResponses(404) },
    }),
    (c) => c.json(projectDeletionPreview(db, c.req.valid("param").project), 200),
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/projects/{project}",
      tags,
      summary: "Delete an archived project for good",
      description:
        'From project admin, only when signed in or with the admin token (an API token gets 403 `token_not_allowed`; agents never delete projects). Only an archived project (otherwise 409 `project_not_archived`), and only if `confirm` is its slug (otherwise 422 `confirm_mismatch`). Deletes at once, without a trash period, everything of the project: assets and candidate sets (the trash included) with versions, comments, guest links, history and "in game" lists, the members, the project in pending invitations and in token project lists (a token restricted to only this project is revoked). Assets in game or needed do not block. Files nothing references anymore disappear from the store; files another project references stay. The slug is free again afterwards. Returns the preview\'s numbers as they were, `blobs`: freed files, `tokensRevoked`: revoked tokens.',
      request: { params: ProjectParam, ...jsonBody(ProjectDeletion) },
      responses: {
        200: json(
          ProjectDeletionPreviewSchema.extend({
            blobs: z.number().int(),
            tokensRevoked: z.number().int(),
          }).openapi("ProjectDeleted"),
          "Deleted",
        ),
        ...errorResponses(404, 409, 422),
      },
    }),
    async (c) =>
      c.json(
        await deleteProjectWithBlobs(
          db,
          blobs,
          c.req.valid("param").project,
          c.req.valid("json").confirm,
          auditContext(c),
        ),
        200,
      ),
  );

  return router;
}
