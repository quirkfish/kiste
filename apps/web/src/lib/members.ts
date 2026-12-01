// Pure rules of member management (F-72, ADR 0016): order of the list, candidates for adding, the last project admin,
// and when a change of one's own leaves the page. The server checks everything anyway; this only decides what the UI
// offers and explains.
import { PROJECT_ROLES, type ProjectRole } from "@kiste/core";

type MemberLike = {
  user: { id: string; name: string };
  role: ProjectRole;
  disabledAt: string | null;
};

/** By role descending (project admins first), then by name; equal names by ID so the order is stable. */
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
 * Is `userId` the only active project admin? As on the server (`assertNotLastAdmin`): deactivated ones do not count, and a
 * deactivated project admin is never "the last one".
 */
export function isLastAdmin(members: readonly MemberLike[], userId: string): boolean {
  const admins = members.filter((m) => m.role === "project_admin" && m.disabledAt === null);
  return admins.length === 1 && admins[0]?.user.id === userId;
}

/** Whom the "Add member" picker offers: people who are not members yet; no agents. */
export function memberCandidates<U extends { id: string; kind: string }>(
  users: readonly U[],
  members: readonly MemberLike[],
): U[] {
  const ids = new Set(members.map((m) => m.user.id));
  return users.filter((u) => u.kind === "human" && !ids.has(u.id));
}

/**
 * Does the signed-in person lose the page with this change to their own row? Yes if they remove themselves (`role`
 * `null`) or demote themselves below project admin, unless they are a global admin: they remain project admin in every
 * project. Then the page asks with the hint and navigates away afterwards.
 */
export function leavesPage(
  me: { id: string; isAdmin: boolean },
  member: MemberLike,
  role: ProjectRole | null,
): boolean {
  if (me.isAdmin || member.user.id !== me.id) return false;
  return role === null || role !== "project_admin";
}
