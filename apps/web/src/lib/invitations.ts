import type { Project, ProjectRole } from "@kiste/api";
import { type INVITATION_DAYS, RESET_DEFAULT_HOURS, RESET_HOURS_MAX } from "@kiste/core";

/** Wahl der Gültigkeit einer Einladung in Tagen (wie der Server, `INVITATION_DAYS`). */
export type InvitationDays = (typeof INVITATION_DAYS)[number];

/** Wahl der Gültigkeit eines Reset-Links in Stunden: eine Stunde, ein Tag, eine Woche (der Server erlaubt 1 bis 168). */
export const RESET_HOURS = [1, RESET_DEFAULT_HOURS, RESET_HOURS_MAX] as const;
export type ResetHours = (typeof RESET_HOURS)[number];

/** Eine Zeile „Projekt und Rolle“ im Einladungsdialog; `project` ist die ID. */
export type MembershipRow = { project: string; role: ProjectRole };

/** Die Rolle einer neuen Zeile: Betrachter, das kleinste Recht. */
export const DEFAULT_INVITE_ROLE: ProjectRole = "viewer";

/** Projekte, die eine Einladung anbietet: alle nicht archivierten (Admins sehen alle). */
export const invitableProjects = (projects: readonly Project[]) =>
  projects.filter((project) => !project.archivedAt);

/**
 * Was die Zeile `index` zur Wahl stellt: ihr eigenes Projekt und jedes, das keine andere Zeile schon hat. So lässt sich ein
 * Projekt höchstens einmal wählen (der Server lehnt Doppelte mit 422 ab).
 */
export function projectChoices(
  projects: readonly Project[],
  rows: readonly MembershipRow[],
  index: number,
) {
  const taken = new Set(rows.filter((_, i) => i !== index).map((row) => row.project));
  return projects.filter((project) => !taken.has(project.id));
}

/** Die nächste Zeile: das erste Projekt, das noch keine Zeile hat, mit der Standardrolle; `undefined`, wenn alle vergeben sind. */
export function nextRow(
  projects: readonly Project[],
  rows: readonly MembershipRow[],
): MembershipRow | undefined {
  const taken = new Set(rows.map((row) => row.project));
  const free = projects.find((project) => !taken.has(project.id));
  return free && { project: free.id, role: DEFAULT_INVITE_ROLE };
}

/**
 * Der Body von `POST /invitations`: Name-Vorschlag und Notiz nur, wenn sie etwas enthalten, die Gültigkeit und die
 * Mitgliedschaften immer (auch leer). Nie ein Admin-Recht: Das vergibt nur `PATCH /accounts/{id}` nach der Annahme.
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
