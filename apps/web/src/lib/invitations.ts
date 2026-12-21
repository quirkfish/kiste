import { type INVITATION_DAYS, RESET_DEFAULT_HOURS, RESET_HOURS_MAX } from "@kiste/core";
import type { Project, ProjectRole } from "@quirkfish/kiste-api";

/** Choice of an invitation's validity in days (as on the server, `INVITATION_DAYS`). */
export type InvitationDays = (typeof INVITATION_DAYS)[number];

/** Choice of a reset link's validity in hours: an hour, a day, a week (the server allows 1 to 168). */
export const RESET_HOURS = [1, RESET_DEFAULT_HOURS, RESET_HOURS_MAX] as const;
export type ResetHours = (typeof RESET_HOURS)[number];

/** A "project and role" row in the invitation dialog; `project` is the ID. */
export type MembershipRow = { project: string; role: ProjectRole };

/** The role of a new row: viewer, the lowest permission. */
export const DEFAULT_INVITE_ROLE: ProjectRole = "viewer";

/** Projects an invitation offers: all non-archived ones (admins see all). */
export const invitableProjects = (projects: readonly Project[]) =>
  projects.filter((project) => !project.archivedAt);

/**
 * What row `index` offers: its own project and every one no other row has yet. That way a project can be chosen at most
 * once (the server rejects duplicates with 422).
 */
export function projectChoices(
  projects: readonly Project[],
  rows: readonly MembershipRow[],
  index: number,
) {
  const taken = new Set(rows.filter((_, i) => i !== index).map((row) => row.project));
  return projects.filter((project) => !taken.has(project.id));
}

/** The next row: the first project that has no row yet, with the default role; `undefined` when all are taken. */
export function nextRow(
  projects: readonly Project[],
  rows: readonly MembershipRow[],
): MembershipRow | undefined {
  const taken = new Set(rows.map((row) => row.project));
  const free = projects.find((project) => !taken.has(project.id));
  return free && { project: free.id, role: DEFAULT_INVITE_ROLE };
}

/**
 * The body of `POST /invitations`: suggested name and note only if they contain something, validity and memberships
 * always (even empty). Never an admin permission: only `PATCH /accounts/{id}` grants that after acceptance.
 */
export function invitationBody(input: {
  suggestedName: string;
  note: string;
  expiresInDays: InvitationDays;
  memberships: readonly MembershipRow[];
}) {
  const suggestedName = input.suggestedName.trim();
  const note = input.note.trim();
  return {
    ...(note ? { note } : {}),
    ...(suggestedName ? { suggestedName } : {}),
    expiresInDays: input.expiresInDays,
    memberships: input.memberships.map(({ project, role }) => ({ project, role })),
  };
}
