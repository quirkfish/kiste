// Project membership (F-72, ADR 0016). All synchronous and with `Conn`, so the functions run in a transaction (the
// invitation adds memberships atomically with the account, ADR 0017). The policy for it is in `roles.ts`.
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { type AuditContext, DomainError, PROJECT_ROLES, type ProjectRole } from "../index.ts";
import { recordAudit, userTarget } from "./audit.ts";
import type { Conn } from "./index.ts";
import { projectMembers, projects, users } from "./schema.ts";
import { isUserVisible, type UserRef, type UserView } from "./users.ts";

export type Member = { user: UserRef; disabledAt: Date | null; role: ProjectRole; createdAt: Date };

/** A human's roles per project ID, with one query via the index `project_members_user`. */
export function projectRolesOf(db: Conn, userId: string): Map<string, ProjectRole> {
  const rows = db
    .select({ projectId: projectMembers.projectId, role: projectMembers.role })
    .from(projectMembers)
    .where(eq(projectMembers.userId, userId))
    .all();
  return new Map(rows.map((r) => [r.projectId, r.role]));
}

/**
 * The role users act with in projects now, for showing who wrote something (S-15): agents as `editor` (the most an agent
 * token acts as, ADR 0016), global admins as `project_admin`, other humans with their membership; `null` for the admin
 * token, unknown users and humans who are not (or no longer) members. One query per table for all `userIds`.
 */
export function actingRoleLookup(db: Conn, userIds: (string | null)[]) {
  const unique = [...new Set(userIds.filter((id) => id !== null))];
  const people =
    unique.length === 0
      ? []
      : db
          .select({ id: users.id, kind: users.kind, isAdmin: users.isAdmin })
          .from(users)
          .where(inArray(users.id, unique))
          .all();
  const byId = new Map(people.map((u) => [u.id, u]));
  const memberships =
    unique.length === 0
      ? []
      : db
          .select({
            projectId: projectMembers.projectId,
            userId: projectMembers.userId,
            role: projectMembers.role,
          })
          .from(projectMembers)
          .where(inArray(projectMembers.userId, unique))
          .all();
  const roles = new Map(memberships.map((m) => [`${m.projectId} ${m.userId}`, m.role]));
  return (projectId: string, userId: string | null): ProjectRole | null => {
    const user = userId === null ? undefined : byId.get(userId);
    if (!user) return null;
    if (user.kind === "agent") return "editor";
    if (user.isAdmin) return "project_admin";
    return roles.get(`${projectId} ${user.id}`) ?? null;
  };
}

/** The members of a project by handle, disabled humans too. */
export function listMembers(db: Conn, projectId: string): Member[] {
  return db
    .select({
      user: { id: users.id, handle: users.handle, name: users.name, kind: users.kind },
      disabledAt: users.disabledAt,
      role: projectMembers.role,
      createdAt: projectMembers.createdAt,
    })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(eq(projectMembers.projectId, projectId))
    .orderBy(asc(users.handle))
    .all();
}

/** A member of the project, also disabled; `undefined` if the person is not a member there. */
export function getMember(db: Conn, projectId: string, userId: string): Member | undefined {
  return db
    .select({
      user: { id: users.id, handle: users.handle, name: users.name, kind: users.kind },
      disabledAt: users.disabledAt,
      role: projectMembers.role,
      createdAt: projectMembers.createdAt,
    })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
    .get();
}

/**
 * Whoever is the only active `project_admin` of a project can be neither demoted nor removed. The count happens in the
 * caller's transaction and only for those not disabled: a disabled one does not count and may always go, and a project
 * without an active project admin allows any change.
 */
function assertNotLastAdmin(tx: Conn, projectId: string, userId: string) {
  const admins = tx
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.role, "project_admin"),
        isNull(users.disabledAt),
      ),
    )
    .all();
  if (admins.length === 1 && admins[0]?.userId === userId) {
    throw new DomainError(
      "conflict",
      "The project needs at least one project admin; make someone else one first",
      "last_project_admin",
    );
  }
}

/**
 * Creates the membership or changes the role (upsert, repeatable) and returns the previous role, `null` for a new
 * member. The same role again changes nothing. Humans only; global admins and disabled users may have rows. With context
 * `member.added` (new row, for an invitation with `invitationId`) or `member.role_changed`; the same role writes
 * nothing.
 */
export function setMember(
  db: Conn,
  input: { projectId: string; userId: string; role: ProjectRole; invitationId?: string },
  audit?: AuditContext,
): { previous: ProjectRole | null } {
  const { projectId, userId, role, invitationId } = input;
  if (!PROJECT_ROLES.includes(role)) {
    throw new DomainError("invalid", `Invalid role "${role}"`);
  }
  return db.transaction((tx) => {
    if (!tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get()) {
      throw new DomainError("not_found", "Project not found");
    }
    const user = tx.select({ kind: users.kind }).from(users).where(eq(users.id, userId)).get();
    if (!user) throw new DomainError("not_found", "User not found");
    if (user.kind === "agent") {
      throw new DomainError("invalid", "Agents are not project members");
    }
    const previous = tx
      .select({ role: projectMembers.role })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
      .get()?.role;
    if (previous === role) return { previous };
    if (previous === "project_admin") assertNotLastAdmin(tx, projectId, userId);
    tx.insert(projectMembers)
      .values({ projectId, userId, role })
      .onConflictDoUpdate({
        target: [projectMembers.projectId, projectMembers.userId],
        set: { role },
      })
      .run();
    recordAudit(tx, audit, () =>
      previous === undefined
        ? {
            action: "member.added",
            projectId,
            target: userTarget(tx, userId),
            details: invitationId === undefined ? { role } : { role, invitationId },
          }
        : {
            action: "member.role_changed",
            projectId,
            target: userTarget(tx, userId),
            details: { from: previous, to: role },
          },
    );
    return { previous: previous ?? null };
  });
}

/**
 * Removes the membership and returns the removed role; if the person was not a member, `undefined` without an error.
 * With context `member.removed`.
 */
export function removeMember(
  db: Conn,
  projectId: string,
  userId: string,
  audit?: AuditContext,
): { role: ProjectRole } | undefined {
  return db.transaction((tx) => {
    const where = and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId));
    const row = tx.select({ role: projectMembers.role }).from(projectMembers).where(where).get();
    if (!row) return undefined;
    if (row.role === "project_admin") assertNotLastAdmin(tx, projectId, userId);
    tx.delete(projectMembers).where(where).run();
    recordAudit(tx, audit, () => ({
      action: "member.removed",
      projectId,
      target: userTarget(tx, userId),
      details: { role: row.role },
    }));
    return { role: row.role };
  });
}

/**
 * Adds a human (`POST …/members`, ADR 0016). Whoever `view` does not show, as well as an unknown or disabled user, gives
 * `not_found` "User not found", so nobody can probe handles or IDs; an agent gives `invalid` (`setMember`), an existing
 * member `conflict` `already_member`.
 */
export function addMember(
  db: Conn,
  input: { projectId: string; userId: string; role: ProjectRole },
  view: UserView,
  audit?: AuditContext,
): Member {
  const { projectId, userId } = input;
  return db.transaction((tx) => {
    if (!isUserVisible(tx, view, userId)) {
      throw new DomainError("not_found", "User not found");
    }
    if (getMember(tx, projectId, userId)) {
      throw new DomainError(
        "conflict",
        "The person is already a member of this project; their role can be changed",
        "already_member",
      );
    }
    setMember(tx, input, audit);
    return getMember(tx, projectId, userId) as Member;
  });
}

/**
 * Changes a member's role, also a disabled one's (`PATCH …/members/{userId}`); not a member: `not_found` "Member not
 * found". The same role changes nothing (`previous` equals `role`); `setMember` protects the last active project admin.
 */
export function changeMemberRole(
  db: Conn,
  input: { projectId: string; userId: string; role: ProjectRole },
  audit?: AuditContext,
): { previous: ProjectRole; member: Member } {
  const { projectId, userId } = input;
  return db.transaction((tx) => {
    const current = getMember(tx, projectId, userId);
    if (!current) throw new DomainError("not_found", "Member not found");
    setMember(tx, input, audit);
    return { previous: current.role, member: getMember(tx, projectId, userId) as Member };
  });
}
