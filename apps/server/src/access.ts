// What an actor may do (ADR 0008, ADR 0016): scopes per route from `scopes.ts`, the visibility of projects and the
// role in the project, with the same check for every actor (session or token).
import {
  DomainError,
  minRole,
  type ProjectRole,
  roleAllows,
  roleAtLeast,
  type TokenScope,
} from "@kiste/core";
import {
  type Db,
  getProject,
  listProjects,
  owningProjectId,
  type ProjectBound,
  type UserView,
} from "@kiste/core/db";
import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { matchedRoutes } from "hono/route";
import type { RouterRoute } from "hono/types";
import type { Actor, AuthVariables } from "./auth.ts";
import { ApiError, errorBody } from "./errors.ts";
import { ROUTE_ACCESS, type RouteAccess } from "./scopes.ts";

export const API_PREFIX = "/api/v1";

// biome-ignore lint/complexity/noBannedTypes: Hono handlers are arbitrary functions; only their identity matters here.
const apiMiddlewares = new WeakSet<Function>();

/**
 * Marks a middleware that runs before all API routes via `api.use("*", …)`. It is not a route of the scope table;
 * everything else under `/api/v1`, even a `router.all("/*", …)`, needs an entry.
 */
export function apiMiddleware<T extends MiddlewareHandler>(handler: T): T {
  apiMiddlewares.add(handler);
  return handler;
}

/** A registered API route (none of the marked middlewares). */
export const isApiRoute = (route: RouterRoute) =>
  route.path.startsWith(`${API_PREFIX}/`) && !apiMiddlewares.has(route.handler);

/** Key of the scope table: registered method (`ALL` for `router.all`) and path of the route. */
export const routeKey = (route: RouterRoute) => `${route.method} ${route.path}`;

/**
 * The route that answers the request: the first matching API route. Hono runs matching routes in the order of
 * registration, and none calls `next()`; this way e.g. `/assets/by-ref` wins over `/assets/{id}`.
 */
const endpointOf = (c: Context) => matchedRoutes(c).find(isApiRoute);

/** Key of the scope table for the route that answers the request; `undefined` without a matching API route. */
export function endpointKey(c: Context): string | undefined {
  const route = endpointOf(c);
  return route && routeKey(route);
}

/**
 * An agent token without project restriction (ADR 0020): stored project list empty, so `projectIds === null`
 * (`tokenReach`); it reaches every project, including a new one. May create projects.
 */
export const isUnrestrictedAgentToken = (actor: Actor) =>
  actor.kind === "token" && actor.user.kind === "agent" && actor.projectIds === null;

/** Whether the actor may see the project: with `projectIds === null` any, otherwise only the list (`[]`: none). */
export const mayAccessProject = (actor: Actor, projectId: string) =>
  actor.projectIds === null || actor.projectIds.includes(projectId);

/** The role, capped at the actor's ceiling. */
const capped = (actor: Actor, role: ProjectRole) =>
  actor.ceiling && roleAtLeast(role, actor.ceiling) ? actor.ceiling : role;

/**
 * The role without ceiling: fixed role or membership; `undefined` if the project is not visible. `null` means:
 * which project has not been determined (only with `projectIds === null`); then only the fixed role counts.
 */
function uncappedRoleOf(actor: Actor, projectId: string | null): ProjectRole | undefined {
  if (projectId === null) {
    return actor.projectIds === null ? (actor.fixedRole ?? undefined) : undefined;
  }
  if (!mayAccessProject(actor, projectId)) return undefined;
  return actor.fixedRole ?? actor.roles?.get(projectId);
}

/**
 * The actor's effective role in the project (ADR 0016): `undefined` if it is not visible, otherwise the fixed role
 * or that of the membership, at most `ceiling` (editor for every token). No query: the actor already read the roles
 * when it was built.
 */
export function roleOf(actor: Actor, projectId: string): ProjectRole | undefined {
  const role = uncappedRoleOf(actor, projectId);
  return role && capped(actor, role);
}

/**
 * The projects the actor reaches, with their effective role, by slug (for `GET /auth/me`): archived ones too; with
 * `projectIds === null` all existing ones, from one query per call, so ones created later too.
 */
export function reachableProjects(db: Db, actor: Actor) {
  const ids = actor.projectIds ?? undefined;
  const found = ids?.length === 0 ? [] : listProjects(db, { archive: "all", ids });
  return found
    .flatMap((project) => {
      const role = roleOf(actor, project.id);
      return role ? [{ id: project.id, slug: project.slug, role }] : [];
    })
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** Whether the actor may exercise `scope` in the project: the token has the scope (sessions have all), the role suffices. */
export function can(actor: Actor, scope: TokenScope, projectId: string): boolean {
  const role = roleOf(actor, projectId);
  return actor.scopes.includes(scope) && role !== undefined && roleAllows(role, scope);
}

/**
 * Whether the actor may exercise `scope` in at least one reachable project (basis of the floor rule). With
 * `projectIds === null` the fixed role after the ceiling suffices, even if there is no project yet.
 */
export function canAnywhere(actor: Actor, scope: TokenScope): boolean {
  if (!actor.scopes.includes(scope)) return false;
  if (actor.projectIds === null) {
    return !!actor.fixedRole && roleAllows(capped(actor, actor.fixedRole), scope);
  }
  return actor.projectIds.some((projectId) => can(actor, scope, projectId));
}

/**
 * The actor's highest role across all reachable projects, without (`uncapped`) and with the ceiling; `undefined`
 * without any. With `projectIds === null` the fixed role counts, even if there is no project yet.
 */
function bestRole(actor: Actor): { uncapped?: ProjectRole; role?: ProjectRole } {
  const roles =
    actor.projectIds === null
      ? [actor.fixedRole ?? undefined]
      : actor.projectIds.map((projectId) => uncappedRoleOf(actor, projectId));
  let uncapped: ProjectRole | undefined;
  for (const role of roles) {
    if (role && (!uncapped || roleAtLeast(role, uncapped))) uncapped = role;
  }
  return { uncapped, role: uncapped && capped(actor, uncapped) };
}

/** Name of a role for messages. */
const ROLE_NAMES: Record<ProjectRole, string> = {
  viewer: "viewer",
  commenter: "commenter",
  editor: "editor",
  project_admin: "project admin",
};

/**
 * 403 `insufficient_role` if the effective role in the project is below `required`. `details` names the required and
 * the effective role, plus `limitedBy: "token"` if only the token's ceiling pushes the human below it. Whether the
 * project is visible is checked by the caller beforehand (otherwise 404); an invisible one yields the 403 here (fail
 * closed). `projectId: null` only with `projectIds === null` when the project was not looked up (see `uncappedRoleOf`).
 */
export function assertRole(actor: Actor, projectId: string | null, required: ProjectRole) {
  const uncapped = uncappedRoleOf(actor, projectId);
  roleError(uncapped, uncapped && capped(actor, uncapped), required, "in this project");
}

/** 403 `insufficient_role` if `role` is below `required` (see `assertRole`). */
function roleError(
  uncapped: ProjectRole | undefined,
  role: ProjectRole | undefined,
  required: ProjectRole,
  where: string,
) {
  if (role !== undefined && roleAtLeast(role, required)) return;
  const limitedByToken = uncapped !== undefined && roleAtLeast(uncapped, required);
  throw new ApiError(
    403,
    "insufficient_role",
    limitedByToken
      ? `This needs the role ${ROLE_NAMES[required]}. An API token acts at most as editor; this only works when signed in`
      : `This needs at least the role ${ROLE_NAMES[required]} ${where}`,
    { required, role: role ?? null, ...(limitedByToken ? { limitedBy: "token" } : {}) },
  );
}

/**
 * Floor rule (ADR 0016): 403 `insufficient_role` if the actor has at least `required` in no reachable project. For
 * routes whose project only the body names, or that have none; `details.role` is the best role.
 */
export function assertRoleAnywhere(actor: Actor, required: ProjectRole) {
  if (actor.kind === "admin") return;
  const { uncapped, role } = bestRole(actor);
  roleError(uncapped, role, required, "in a project");
}

/**
 * Checks a project already determined (from body, target or stored response) like the path rule: unknown
 * (`undefined`) or invisible gives 404 with `notFound`, the route's message for an unknown object; then 403
 * `insufficient_role` below `minRole`. Visibility and role only come together, so no handler forgets one.
 */
export function assertProjectRole(
  actor: Actor,
  projectId: string | undefined,
  minRole: ProjectRole,
  notFound: string,
): asserts projectId is string {
  if (projectId === undefined || !mayAccessProject(actor, projectId)) {
    throw new DomainError("not_found", notFound);
  }
  assertRole(actor, projectId, minRole);
}

/**
 * Whether the actor may moderate other people's comments in the project (ADR 0016): the admin token, a session with
 * global admin rights or with the project admin role there; never a token, not even an admin's. Without `projectId`
 * (only for unrestricted actors, see `authorize`) only the fixed role counts.
 */
export function mayModerate(actor: Actor, projectId: string | undefined): boolean {
  if (actor.kind === "admin") return true;
  if (actor.kind !== "session") return false;
  if (actor.isAdmin) return true;
  return uncappedRoleOf(actor, projectId ?? null) === "project_admin";
}

/**
 * A scope a route needs only in one case (e.g. `comment` for `PUT …/decision` with `none`): 403
 * `insufficient_scope` as in `authorize`, with `WWW-Authenticate`; `all` are all scopes of this case for the header.
 * Sessions and the admin token have all scopes.
 */
export function requireScope(
  c: Context,
  actor: Actor,
  scope: TokenScope,
  all: readonly TokenScope[] = [scope],
) {
  if (actor.scopes.includes(scope)) return;
  c.header(
    "WWW-Authenticate",
    `Bearer realm="kiste", error="insufficient_scope", scope="${all.join(" ")}"`,
  );
  throw new ApiError(403, "insufficient_scope", `The token lacks the scope "${scope}"`);
}

/** Allowed project IDs for the filters of the core functions; `undefined` means: all. */
export const allowedProjects = (actor: Actor) => actor.projectIds ?? undefined;

/**
 * Projects in which the actor may act, for `candidates` in the inbox (ADR 0016): effectively at least editor, by
 * role, not by the token's scopes. `undefined` means all allowed ones (fixed role from editor with
 * `projectIds === null`), `[]` none.
 */
export function actionableProjects(actor: Actor): string[] | undefined {
  if (actor.projectIds === null) {
    const role = actor.fixedRole && capped(actor, actor.fixedRole);
    return role && roleAtLeast(role, "editor") ? undefined : [];
  }
  return actor.projectIds.filter((projectId) => {
    const role = roleOf(actor, projectId);
    return role !== undefined && roleAtLeast(role, "editor");
  });
}

/**
 * Whom the actor sees among the users (`UserView`, ADR 0016): admin token and admin session all active humans
 * including `lastActiveAt`; any other actor, even a global admin's token, the members of the projects in their reach
 * plus themselves.
 */
export const userViewOf = (actor: Actor): UserView =>
  actor.isAdmin
    ? { kind: "all" }
    : { kind: "members", projectIds: actor.projectIds, selfId: actor.user?.id ?? null };

/**
 * Project by ID or slug from body or query, if the actor may see it (otherwise 404 as for an unknown project) and
 * has at least `minRole` there (otherwise 403 `insufficient_role`). The role is mandatory: whoever only wants to read
 * says `viewer`.
 */
export function accessibleProject(db: Db, actor: Actor, idOrSlug: string, minRole: ProjectRole) {
  const project = getProject(db, idOrSlug, allowedProjects(actor));
  assertRole(actor, project.id, minRole);
  return project;
}

/**
 * Admin actions need an admin session or the admin token; a token is never admin. As the route's `middleware`, so
 * the check comes before the validation of the body.
 */
export const adminOnly = createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
  if (!c.get("actor").isAdmin) {
    throw new ApiError(403, "admin_required", "Admins only (admin sign-in or admin token)");
  }
  await next();
});

/**
 * Creating projects (ADR 0020): admin sign-in, admin token and agent tokens without project restriction; any other
 * session gets 403 `admin_required`. `authorize` already rejects other tokens (`tokens: "unrestricted-agent"`), here
 * fail closed once more. As the route's `middleware`, before `idempotent` and the validation of the body.
 */
export const projectCreatorOnly = createMiddleware<{ Variables: AuthVariables }>(
  async (c, next) => {
    const actor = c.get("actor");
    if (!actor.isAdmin && !isUnrestrictedAgentToken(actor)) {
      throw new ApiError(
        403,
        "admin_required",
        "Projects are created only by admins (admin sign-in or admin token) and agent tokens without project restriction",
      );
    }
    await next();
  },
);

/**
 * Objects a path names directly, in second place after `/api/v1`, with the message their route gives for an unknown
 * object: for a restricted token, someone else's looks exactly like one that does not exist.
 */
const PATH_OBJECTS: Record<string, { kind: ProjectBound; notFound: string }> = {
  projects: { kind: "project", notFound: "Project not found" },
  assets: { kind: "asset", notFound: "Asset not found" },
  "candidate-sets": { kind: "candidate_set", notFound: "Candidate set not found" },
  comments: { kind: "comment", notFound: "Comment not found" },
};

/** Position of the object in the path: `["", "api", "v1", "assets", ":id", …]`. */
const OBJECT_SEGMENT = 4;

/**
 * What a path of rule `path` names, e.g. `/api/v1/assets/:id/…` an asset. A route whose path names nothing this way
 * is an error in the table (the test catches it; at runtime it becomes a 500, never a pass).
 */
export function pathObject(routePath: string) {
  const parts = routePath.split("/");
  const object = PATH_OBJECTS[parts[OBJECT_SEGMENT - 1] ?? ""];
  if (!object || !/^:(id|project)$/.test(parts[OBJECT_SEGMENT] ?? "")) {
    throw new Error(
      `Route ${routePath}: project in the path according to the scope table, but not found there`,
    );
  }
  return object;
}

const decode = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/**
 * Checks every actor the same way after authentication (ADR 0016), in this order: a route without an entry in
 * `table` is blocked (fail closed; token `token_not_allowed`, session `route_not_registered`), `no-token` and
 * `noToken` block tokens, `tokens` all except the named ones, then the scope (tokens only, sessions have all), the
 * floor rule (`floor`), with rule `path` 404 for an unknown or invisible object and then 403 `insufficient_role`
 * below the minimum role (`role`, otherwise `minRole(scopes)`). Only the admin token passes right after the route
 * lookup. `table` differs only for tests.
 */
export function authorize(db: Db, table: ReadonlyMap<string, RouteAccess> = ROUTE_ACCESS) {
  return apiMiddleware(
    createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
      const actor = c.get("actor");
      // Public route without sign-in: the route checks what applies there.
      if (!actor) return next();
      const route = endpointOf(c);
      // Not an API route: 404 as for everyone.
      if (!route) return next();
      if (actor.kind === "admin") return next();

      const access = table.get(routeKey(route));
      if (access === "public" || access === "any") return next();
      if (access === undefined && actor.kind === "session") {
        throw new ApiError(
          403,
          "route_not_registered",
          "This route is not in the access table and is therefore blocked",
        );
      }
      const tokenNotAllowed = (
        message = "Not allowed with an API token, only when signed in or with the admin token",
      ) => c.json(errorBody("token_not_allowed", message), 403);
      if (access === undefined || access === "no-token") {
        // With `no-token`, the route checks sessions itself.
        if (actor.kind === "session") return next();
        return tokenNotAllowed();
      }
      if (access.noToken && actor.kind === "token") return tokenNotAllowed();
      if (
        access.tokens === "unrestricted-agent" &&
        actor.kind === "token" &&
        !isUnrestrictedAgentToken(actor)
      ) {
        return tokenNotAllowed(
          "Not allowed with this API token, only when signed in, with the admin token or an agent token without project restriction",
        );
      }
      const missing = access.scopes.filter((scope) => !actor.scopes.includes(scope));
      if (missing.length > 0) {
        // The header names all required scopes (RFC 6750), the message only what is missing.
        c.header(
          "WWW-Authenticate",
          `Bearer realm="kiste", error="insufficient_scope", scope="${access.scopes.join(" ")}"`,
        );
        return c.json(
          errorBody(
            "insufficient_scope",
            missing.length === 1
              ? `The token lacks the scope "${missing[0]}"`
              : `The token lacks the scopes "${missing.join('" and "')}"`,
          ),
          403,
        );
      }
      const required = access.role ?? minRole(access.scopes);
      // Before `idempotent` and validation: whoever has the role nowhere gets no stored response either.
      if (access.floor) assertRoleAnywhere(actor, required);
      if (access.project === "path") {
        const object = pathObject(route.path);
        // With `projectIds === null` there is nothing to hide: no lookup, the handler reports an unknown object.
        // The role still applies, the fixed one in every project (an unrestricted agent token stays editor).
        let projectId: string | null = null;
        if (actor.projectIds !== null) {
          const value = decode(c.req.path.split("/")[OBJECT_SEGMENT] ?? "");
          const owning = owningProjectId(db, object.kind, value);
          if (owning === undefined || !mayAccessProject(actor, owning)) {
            throw new DomainError("not_found", object.notFound);
          }
          projectId = owning;
          c.set("projectId", projectId);
        }
        assertRole(actor, projectId, required);
      }
      return next();
    }),
  );
}
