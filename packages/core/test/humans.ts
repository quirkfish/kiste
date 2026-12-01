// For tests of the domain functions: create humans directly in the database and add them to projects, in one place.

import { type Conn, getProject, schema, setMember } from "../src/db/index.ts";
import { newId, type ProjectRole, type UserKind } from "../src/index.ts";

export type TestHuman = {
  id: string;
  handle: string;
  /** Fits `CommentActor` and `StatusActor`. */
  actor: { userId: string; mayModerate: boolean };
};

/**
 * Creates a user (default: human, not an admin, active, display name equal to the handle). Without a membership; use
 * `addMember` for that.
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

/** Adds `user` to the project (ID or slug) with `role`, or changes the role, via `setMember`. */
export function addMember(
  db: Conn,
  project: string,
  user: string | { id: string },
  role: ProjectRole,
) {
  const userId = typeof user === "string" ? user : user.id;
  return setMember(db, { projectId: getProject(db, project).id, userId, role });
}
