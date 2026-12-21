// Which blobs an actor may read or attach by SHA-256 (#34, ADR 0008 amendment): those referenced from a project it can
// see and those its user uploaded. Everything else answers like an unknown blob.
import type { BlobReach } from "@kiste/core/db";
import { roleOf } from "./access.ts";
import type { Actor } from "./auth.ts";

/**
 * The actor's `BlobReach`: every project for the admin token and for actors that see all projects with a fixed role
 * (global admins, agent tokens without restriction); otherwise the projects in which it has a role.
 */
export function blobReachOf(actor: Actor): BlobReach {
  const userId = actor.user?.id ?? null;
  if (actor.kind === "admin" || (actor.projectIds === null && actor.fixedRole)) {
    return { projectIds: "all", userId };
  }
  const candidates = actor.projectIds ?? [...(actor.roles?.keys() ?? [])];
  return { projectIds: candidates.filter((id) => roleOf(actor, id) !== undefined), userId };
}
