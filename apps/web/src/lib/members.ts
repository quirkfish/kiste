// Reine Regeln der Mitgliederverwaltung (F-72, ADR 0016): Reihenfolge der Liste, Kandidaten fürs Hinzufügen, der letzte
// Projekt-Admin und wann eine eigene Änderung die Seite verlässt. Der Server prüft ohnehin alles (#186); das hier
// entscheidet nur, was die Oberfläche anbietet und erklärt.
import { PROJECT_ROLES, type ProjectRole } from "@kiste/core";

type MemberLike = {
  user: { id: string; name: string };
  role: ProjectRole;
  disabledAt: string | null;
};

/** Nach Rolle absteigend (Projekt-Admins zuerst), dann nach Name; gleicher Name nach ID, damit die Reihenfolge fest ist. */
export function sortMembers<M extends MemberLike>(members: readonly M[]): M[] {
  const rank = (role: ProjectRole) => PROJECT_ROLES.indexOf(role);
  return [...members].sort(
    (a, b) =>
      rank(b.role) - rank(a.role) ||
      a.user.name.localeCompare(b.user.name) ||
      (a.user.id < b.user.id ? -1 : a.user.id > b.user.id ? 1 : 0),
  );
}

/**
 * Ist `userId` der einzige aktive Projekt-Admin? Wie der Server (`assertNotLastAdmin`): Deaktivierte zählen nicht, und ein
 * deaktivierter Projekt-Admin ist nie „der letzte“.
 */
export function isLastAdmin(members: readonly MemberLike[], userId: string): boolean {
  const admins = members.filter((m) => m.role === "project_admin" && m.disabledAt === null);
  return admins.length === 1 && admins[0]?.user.id === userId;
}

/** Wen die Auswahl „Mitglied hinzufügen“ anbietet: Menschen, die noch nicht Mitglied sind; keine Agenten. */
export function memberCandidates<U extends { id: string; kind: string }>(
  users: readonly U[],
  members: readonly MemberLike[],
): U[] {
  const ids = new Set(members.map((m) => m.user.id));
  return users.filter((u) => u.kind === "human" && !ids.has(u.id));
}

/**
 * Verliert die angemeldete Person mit dieser Änderung an ihrer eigenen Zeile die Seite? Ja, wenn sie sich entfernt
 * (`role` `null`) oder unter Projekt-Admin herabstuft, außer sie ist globaler Admin: Der bleibt Projekt-Admin in jedem
 * Projekt. Dann fragt die Seite mit dem Hinweis nach und führt danach weg.
 */
export function leavesPage(
  me: { id: string; isAdmin: boolean },
  member: MemberLike,
  role: ProjectRole | null,
): boolean {
  if (me.isAdmin || member.user.id !== me.id) return false;
  return role === null || role !== "project_admin";
}
