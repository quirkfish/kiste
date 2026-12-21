// Member endpoints of the fake server (see `test-utils.tsx`), modelled on the real server: project admin and up only
// (global admins everywhere, otherwise 403 `insufficient_role`), unknown or invisible human 404, agent 422 `invalid`,
// already a member 409 `already_member`, the last active project admin 409 `last_project_admin`.
import type { Member, Project, ProjectRole, UserRef } from "@quirkfish/kiste-api";

const NOW = "2026-01-01T00:00:00.000Z";

const error = (status: number, code: string, message = code) =>
  Response.json({ error: { code, message } }, { status });

/** A human as `UserRef`; `id` derives from the handle (`u-<handle>`), the name is the capitalized handle. */
export function human(handle: string, fields: Partial<UserRef> = {}): UserRef {
  return {
    id: `u-${handle}`,
    handle,
    name: handle.charAt(0).toUpperCase() + handle.slice(1),
    kind: "human",
    ...fields,
  };
}

/** Member with defaults: active, since `NOW`. */
export function member(user: UserRef, role: ProjectRole, fields: Partial<Member> = {}): Member {
  return { user, role, disabledAt: null, createdAt: NOW, ...fields };
}

export type MembersData = {
  /** Members per project slug; the fake reads them anew on every request and never changes them in place. */
  members: Record<string, Member[]>;
  /** Replaces a project's members (a new list; the old one stays unchanged). */
  setMembers: (slug: string, list: Member[]) => void;
  /** Whom the signed-in person sees (`GET /users`); only these can be added. */
  users: UserRef[];
  projects: Project[];
  me: { id: string; isAdmin: boolean };
  /**
   * One's own role in the project changes (`null`: no longer a member). From the next request on the fake also reports
   * it in `GET /projects`, like the server.
   */
  setOwnRole: (projectId: string, role: ProjectRole | null) => void;
};

/** Like the server's `assertNotLastAdmin`: the only active project admin; disabled members do not count. */
const lastAdmin = (list: Member[], userId: string) => {
  const admins = list.filter((m) => m.role === "project_admin" && m.disabledAt === null);
  return admins.length === 1 && admins[0]?.user.id === userId;
};

/** `/projects/{project}/members…`; `undefined` for all other routes. */
export function membersApi(
  data: MembersData,
  route: string,
  body: Record<string, unknown> | undefined,
) {
  const [method, path = ""] = route.split(" ");
  const match = path.match(/^\/projects\/([^/]+)\/members(?:\/([^/]+))?$/);
  if (!match) return undefined;
  const [, ref, userId] = match;
  const project = data.projects.find((p) => p.id === ref || p.slug === ref);
  if (!project) return error(404, "not_found");
  if (!data.me.isAdmin && project.role !== "project_admin") {
    return error(403, "insufficient_role");
  }
  const list = data.members[project.slug] ?? [];

  if (!userId) {
    if (method === "GET") {
      return Response.json({
        items: [...list].sort((a, b) => a.user.handle.localeCompare(b.user.handle)),
      });
    }
    if (method !== "POST") return undefined;
    const user = data.users.find((u) => u.id === body?.userId);
    if (!user) return error(404, "not_found", "User not found");
    if (user.kind === "agent") return error(422, "invalid");
    if (list.some((m) => m.user.id === user.id)) return error(409, "already_member");
    const created = member(user, body?.role as ProjectRole);
    data.setMembers(project.slug, [...list, created]);
    if (user.id === data.me.id) data.setOwnRole(project.id, created.role);
    return Response.json(created, { status: 201 });
  }

  const found = list.find((m) => m.user.id === userId);
  if (!found) return error(404, "not_found", "Member not found");
  if (method === "PATCH") {
    const role = body?.role as ProjectRole;
    if (role === found.role) return Response.json(found);
    if (found.role === "project_admin" && lastAdmin(list, userId)) {
      return error(409, "last_project_admin");
    }
    const changed = { ...found, role };
    data.setMembers(
      project.slug,
      list.map((m) => (m === found ? changed : m)),
    );
    if (userId === data.me.id) data.setOwnRole(project.id, role);
    return Response.json(changed);
  }
  if (method === "DELETE") {
    if (found.role === "project_admin" && lastAdmin(list, userId)) {
      return error(409, "last_project_admin");
    }
    data.setMembers(
      project.slug,
      list.filter((m) => m !== found),
    );
    if (userId === data.me.id) data.setOwnRole(project.id, null);
    return new Response(null, { status: 204 });
  }
  return undefined;
}
