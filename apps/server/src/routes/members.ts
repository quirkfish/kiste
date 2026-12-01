// Members of a project (F-72, ADR 0016): list, add, change role, remove. All four routes from project admin and never
// with an API token (`noToken` in `scopes.ts`); `authorize` checks the path rule and minimum role before validation
// and handler. Humans only; the rules (visibility, last project admin) are in core's `members.ts`.
import { createRoute, z } from "@hono/zod-openapi";
import { DomainError } from "@kiste/core";
import {
  addMember,
  changeMemberRole,
  type Db,
  getProject,
  listMembers,
  type Member,
  removeMember,
} from "@kiste/core/db";
import { userViewOf } from "../access.ts";
import { auditContext } from "../audit.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import { ProjectRole, UserRef } from "../schemas.ts";

const MemberSchema = z
  .object({
    user: UserRef,
    role: ProjectRole,
    disabledAt: z
      .string()
      .nullable()
      .openapi({ description: "Set as long as the account is disabled" }),
    createdAt: z.string().openapi({ description: "Since when the person has been a member" }),
  })
  .openapi("Member");

const toMemberDto = (m: Member): z.infer<typeof MemberSchema> => ({
  user: m.user,
  role: m.role,
  disabledAt: m.disabledAt?.toISOString() ?? null,
  createdAt: m.createdAt.toISOString(),
});

const MemberCreate = z
  .object({
    userId: z.string().openapi({ description: "ID of a human, as returned by `GET /users`" }),
    role: ProjectRole,
  })
  .strict()
  .openapi("MemberCreate");

const MemberUpdate = z.object({ role: ProjectRole }).strict().openapi("MemberUpdate");

const ProjectParam = z.object({
  project: z
    .string()
    .openapi({ param: { name: "project", in: "path" }, description: "ID or slug" }),
});
const MemberParam = ProjectParam.extend({
  userId: z
    .string()
    .openapi({ param: { name: "userId", in: "path" }, description: "ID of the member" }),
});

const tags = ["Members"];
const WHO =
  "From project admin (global admins in every project), only when signed in or with the admin token: any API token gets 403 `token_not_allowed`, even an admin's. A project the actor does not see yields 404 like an unknown one.";
const LAST_ADMIN =
  "The only active project admin cannot be demoted or removed (409 `last_project_admin`), not even by a global admin; a disabled one does not count.";

export function memberRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}/members",
      tags,
      summary: "Members of the project by handle, including disabled ones",
      description: WHO,
      request: { params: ProjectParam },
      responses: {
        200: json(z.object({ items: z.array(MemberSchema) }).openapi("MemberList"), "Members"),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const project = getProject(db, c.req.valid("param").project);
      return c.json({ items: listMembers(db, project.id).map(toMemberDto) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/projects/{project}/members",
      tags,
      summary: "Add a human with a role",
      description: `${WHO} A project admin can only add humans they see in \`GET /users\` (members of their other projects); global admins any active human. A human the actor does not see, an unknown one and a disabled one yield the same 404 "User not found"; an agent 422 \`invalid\`; someone who is already a member 409 \`already_member\`.`,
      request: { params: ProjectParam, ...jsonBody(MemberCreate) },
      responses: { 201: json(MemberSchema, "Added"), ...errorResponses(404, 409, 422) },
    }),
    (c) => {
      const project = getProject(db, c.req.valid("param").project);
      const member = addMember(
        db,
        { projectId: project.id, ...c.req.valid("json") },
        userViewOf(c.get("actor")),
        auditContext(c),
      );
      return c.json(toMemberDto(member), 201);
    },
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/projects/{project}/members/{userId}",
      tags,
      summary: "Change the role of a member, including a disabled one",
      description: `${WHO} The same role changes nothing (200). Not a member: 404 "Member not found". ${LAST_ADMIN}`,
      request: { params: MemberParam, ...jsonBody(MemberUpdate) },
      responses: { 200: json(MemberSchema, "Changed"), ...errorResponses(404, 409) },
    }),
    (c) => {
      const { project: idOrSlug, userId } = c.req.valid("param");
      const project = getProject(db, idOrSlug);
      const { member } = changeMemberRole(
        db,
        { projectId: project.id, userId, role: c.req.valid("json").role },
        auditContext(c),
      );
      return c.json(toMemberDto(member), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/projects/{project}/members/{userId}",
      tags,
      summary: "Remove a member, including a disabled one",
      description: `${WHO} Not a member: 404 "Member not found". ${LAST_ADMIN} The person's tokens stay valid but no longer reach into this project.`,
      request: { params: MemberParam },
      responses: { 204: { description: "Removed" }, ...errorResponses(404, 409) },
    }),
    (c) => {
      const { project: idOrSlug, userId } = c.req.valid("param");
      const project = getProject(db, idOrSlug);
      if (!removeMember(db, project.id, userId, auditContext(c))) {
        throw new DomainError("not_found", "Member not found");
      }
      return c.body(null, 204);
    },
  );

  return router;
}
