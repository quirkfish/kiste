// Mitglieder-Endpunkte des Fake-Servers (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers (#186): nur ab
// Projekt-Admin (globale Admins überall, sonst 403 `insufficient_role`), unbekannter oder unsichtbarer Mensch 404, Agent
// 422 `invalid`, schon Mitglied 409 `already_member`, der letzte aktive Projekt-Admin 409 `last_project_admin`.
import type { Member, Project, ProjectRole, UserRef } from "@kiste/api";

const NOW = "2026-01-01T00:00:00.000Z";

const error = (status: number, code: string, message = code) =>
  Response.json({ error: { code, message } }, { status });

/** Ein Mensch als `UserRef`; `id` folgt aus dem Handle (`u-<handle>`), der Name ist der Handle mit großem Anfang. */
export function human(handle: string, fields: Partial<UserRef> = {}): UserRef {
  return {
    id: `u-${handle}`,
    handle,
    name: handle.charAt(0).toUpperCase() + handle.slice(1),
    kind: "human",
    ...fields,
  };
}

/** Mitglied mit Standardwerten: aktiv, seit `NOW`. */
export function member(user: UserRef, role: ProjectRole, fields: Partial<Member> = {}): Member {
  return { user, role, disabledAt: null, createdAt: NOW, ...fields };
}

export type MembersData = {
  /** Mitglieder je Projekt-Slug; der Fake liest sie bei jeder Anfrage neu und ändert sie nie an Ort und Stelle. */
  members: Record<string, Member[]>;
  /** Ersetzt die Mitglieder eines Projekts (eine neue Liste, die alte bleibt unverändert). */
  setMembers: (slug: string, list: Member[]) => void;
  /** Wen die angemeldete Person sieht (`GET /users`); nur diese lassen sich hinzufügen. */
  users: UserRef[];
  projects: Project[];
  me: { id: string; isAdmin: boolean };
  /**
   * Die eigene Rolle im Projekt ändert sich (`null`: nicht mehr Mitglied). So kennt der Fake sie ab der nächsten Anfrage
   * auch in `GET /projects`, wie der Server.
   */
  setOwnRole: (projectId: string, role: ProjectRole | null) => void;
};

/** Wie `assertNotLastAdmin` des Servers: der einzige aktive Projekt-Admin; Deaktivierte zählen nicht. */
const lastAdmin = (list: Member[], userId: string) => {
  const admins = list.filter((m) => m.role === "project_admin" && m.disabledAt === null);
  return admins.length === 1 && admins[0]?.user.id === userId;
};

/** `/projects/{project}/members…`; `undefined` für alle anderen Routen. */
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
    if (!user) return error(404, "not_found", "Benutzer nicht gefunden");
    if (user.kind === "agent") return error(422, "invalid");
    if (list.some((m) => m.user.id === user.id)) return error(409, "already_member");
    const created = member(user, body?.role as ProjectRole);
    data.setMembers(project.slug, [...list, created]);
    if (user.id === data.me.id) data.setOwnRole(project.id, created.role);
    return Response.json(created, { status: 201 });
  }

  const found = list.find((m) => m.user.id === userId);
  if (!found) return error(404, "not_found", "Mitglied nicht gefunden");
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
