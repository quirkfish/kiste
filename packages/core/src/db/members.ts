// Mitgliedschaft in Projekten (F-72, ADR 0016). Alles synchron und mit `Conn`, damit die Funktionen in einer Transaktion
// laufen (die Einladung trägt Mitgliedschaften atomar mit dem Konto ein, ADR 0017). Die Richtlinie dazu steht in `roles.ts`.
import { and, asc, eq, isNull } from "drizzle-orm";
import { type AuditContext, DomainError, PROJECT_ROLES, type ProjectRole } from "../index.ts";
import { recordAudit, userTarget } from "./audit.ts";
import type { Conn } from "./index.ts";
import { projectMembers, projects, users } from "./schema.ts";
import { isUserVisible, type UserRef, type UserView } from "./users.ts";

export type Member = { user: UserRef; disabledAt: Date | null; role: ProjectRole; createdAt: Date };

/** Die Rollen eines Menschen je Projekt-ID, mit einer Abfrage über den Index `project_members_user`. */
export function projectRolesOf(db: Conn, userId: string): Map<string, ProjectRole> {
  const rows = db
    .select({ projectId: projectMembers.projectId, role: projectMembers.role })
    .from(projectMembers)
    .where(eq(projectMembers.userId, userId))
    .all();
  return new Map(rows.map((r) => [r.projectId, r.role]));
}

/** Die Mitglieder eines Projekts nach Handle, auch deaktivierte Menschen. */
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

/** Ein Mitglied des Projekts, auch deaktiviert; `undefined`, wenn die Person dort kein Mitglied ist. */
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
 * Wer der einzige aktive `project_admin` eines Projekts ist, lässt sich weder herabstufen noch entfernen. Gezählt wird in der
 * Transaktion des Aufrufers und nur, wer nicht deaktiviert ist: Ein Deaktivierter zählt nicht mit und darf immer weg, und ein
 * Projekt ohne aktiven Projekt-Admin lässt jede Änderung zu.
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
      "Das Projekt braucht mindestens einen Projekt-Admin; erst jemand anderen dazu machen",
      "last_project_admin",
    );
  }
}

/**
 * Legt die Mitgliedschaft an oder ändert die Rolle (Upsert, wiederholbar) und liefert die vorherige Rolle, `null` für ein
 * neues Mitglied. Dieselbe Rolle noch einmal ändert nichts. Nur Menschen; globale Admins und Deaktivierte dürfen Zeilen haben.
 * Mit Kontext `member.added` (neue Zeile, bei einer Einladung mit `invitationId`) bzw. `member.role_changed`; dieselbe
 * Rolle schreibt nichts.
 */
export function setMember(
  db: Conn,
  input: { projectId: string; userId: string; role: ProjectRole; invitationId?: string },
  audit?: AuditContext,
): { previous: ProjectRole | null } {
  const { projectId, userId, role, invitationId } = input;
  if (!PROJECT_ROLES.includes(role)) {
    throw new DomainError("invalid", `Ungültige Rolle „${role}“`);
  }
  return db.transaction((tx) => {
    if (!tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get()) {
      throw new DomainError("not_found", "Projekt nicht gefunden");
    }
    const user = tx.select({ kind: users.kind }).from(users).where(eq(users.id, userId)).get();
    if (!user) throw new DomainError("not_found", "Benutzer nicht gefunden");
    if (user.kind === "agent") {
      throw new DomainError("invalid", "Agenten sind keine Projektmitglieder");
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
 * Entfernt die Mitgliedschaft und liefert die entfernte Rolle; war die Person kein Mitglied, `undefined` ohne Fehler.
 * Mit Kontext `member.removed`.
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
 * Fügt einen Menschen hinzu (`POST …/members`, ADR 0016). Wen `view` nicht zeigt, ebenso ein unbekannter oder
 * deaktivierter Benutzer, ergibt `not_found` „Benutzer nicht gefunden“, damit niemand Handles oder IDs durchprobiert;
 * ein Agent `invalid` (`setMember`), wer schon Mitglied ist, `conflict` `already_member`.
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
      throw new DomainError("not_found", "Benutzer nicht gefunden");
    }
    if (getMember(tx, projectId, userId)) {
      throw new DomainError(
        "conflict",
        "Die Person ist schon Mitglied dieses Projekts; ihre Rolle lässt sich ändern",
        "already_member",
      );
    }
    setMember(tx, input, audit);
    return getMember(tx, projectId, userId) as Member;
  });
}

/**
 * Ändert die Rolle eines Mitglieds, auch eines deaktivierten (`PATCH …/members/{userId}`); kein Mitglied: `not_found`
 * „Mitglied nicht gefunden“. Dieselbe Rolle ändert nichts (`previous` gleich `role`); den letzten aktiven Projekt-Admin
 * schützt `setMember`.
 */
export function changeMemberRole(
  db: Conn,
  input: { projectId: string; userId: string; role: ProjectRole },
  audit?: AuditContext,
): { previous: ProjectRole; member: Member } {
  const { projectId, userId } = input;
  return db.transaction((tx) => {
    const current = getMember(tx, projectId, userId);
    if (!current) throw new DomainError("not_found", "Mitglied nicht gefunden");
    setMember(tx, input, audit);
    return { previous: current.role, member: getMember(tx, projectId, userId) as Member };
  });
}
