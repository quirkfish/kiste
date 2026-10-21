// Für Tests der Domänenfunktionen: Menschen direkt in der Datenbank anlegen und Projekten beitreten lassen, an einem Ort.

import { type Conn, getProject, schema, setMember } from "../src/db/index.ts";
import { newId, type ProjectRole, type UserKind } from "../src/index.ts";

export type TestHuman = {
  id: string;
  handle: string;
  /** Passt auf `CommentActor` und `StatusActor`. */
  actor: { userId: string; mayModerate: boolean };
};

/**
 * Legt einen Benutzer an (Standard: Mensch, kein Admin, aktiv, Anzeigename gleich Handle). Ohne Mitgliedschaft; dafür
 * `addMember`.
 */
export function addHuman(
  db: Conn,
  handle: string,
  options: { name?: string; kind?: UserKind; isAdmin?: boolean; disabled?: boolean } = {},
): TestHuman {
  const id = newId();
  const isAdmin = options.isAdmin ?? false;
  db.insert(schema.users)
    .values({
      id,
      handle,
      name: options.name ?? handle,
      kind: options.kind ?? "human",
      isAdmin,
      disabledAt: options.disabled ? new Date() : null,
    })
    .run();
  return { id, handle, actor: { userId: id, mayModerate: isAdmin } };
}

/** Lässt `user` dem Projekt (ID oder Slug) mit `role` beitreten oder ändert die Rolle, über `setMember`. */
export function addMember(
  db: Conn,
  project: string,
  user: string | { id: string },
  role: ProjectRole,
) {
  const userId = typeof user === "string" ? user : user.id;
  return setMember(db, { projectId: getProject(db, project).id, userId, role });
}
