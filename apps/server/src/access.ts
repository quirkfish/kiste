// Was ein Akteur darf (ADR 0008, ADR 0016): Scopes je Route aus `scopes.ts`, die Sichtbarkeit der Projekte und die
// Rolle im Projekt, für jeden Akteur (Session wie Token) mit derselben Prüfung.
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

// biome-ignore lint/complexity/noBannedTypes: Hono-Handler sind beliebige Funktionen; hier zählt nur ihre Identität.
const apiMiddlewares = new WeakSet<Function>();

/**
 * Markiert eine Middleware, die per `api.use("*", …)` vor allen API-Routen läuft. Sie ist keine Route der
 * Scope-Tabelle; alles andere unter `/api/v1`, auch ein `router.all("/*", …)`, braucht einen Eintrag.
 */
export function apiMiddleware<T extends MiddlewareHandler>(handler: T): T {
  apiMiddlewares.add(handler);
  return handler;
}

/** Eine registrierte API-Route (keine der markierten Middlewares). */
export const isApiRoute = (route: RouterRoute) =>
  route.path.startsWith(`${API_PREFIX}/`) && !apiMiddlewares.has(route.handler);

/** Schlüssel der Scope-Tabelle: registrierte Methode (`ALL` bei `router.all`) und Pfad der Route. */
export const routeKey = (route: RouterRoute) => `${route.method} ${route.path}`;

/**
 * Die Route, die den Request beantwortet: die erste passende API-Route. Hono führt passende Routen in der Reihenfolge
 * der Registrierung aus, und keine ruft `next()`; so gewinnt z. B. `/assets/by-ref` vor `/assets/{id}`.
 */
const endpointOf = (c: Context) => matchedRoutes(c).find(isApiRoute);

/** Schlüssel der Scope-Tabelle für die Route, die den Request beantwortet; `undefined` ohne passende API-Route. */
export function endpointKey(c: Context): string | undefined {
  const route = endpointOf(c);
  return route && routeKey(route);
}

/**
 * Ein Agenten-Token ohne Projektbeschränkung (ADR 0020): gespeicherte Projektliste leer, also `projectIds === null`
 * (`tokenReach`); es erreicht jedes Projekt, auch ein neues. Darf Projekte anlegen.
 */
export const isUnrestrictedAgentToken = (actor: Actor) =>
  actor.kind === "token" && actor.user.kind === "agent" && actor.projectIds === null;

/** Ob der Akteur das Projekt sehen darf: bei `projectIds === null` jedes, sonst nur die Liste (`[]`: keines). */
export const mayAccessProject = (actor: Actor, projectId: string) =>
  actor.projectIds === null || actor.projectIds.includes(projectId);

/** Die Rolle höchstens bis zur Obergrenze des Akteurs. */
const capped = (actor: Actor, role: ProjectRole) =>
  actor.ceiling && roleAtLeast(role, actor.ceiling) ? actor.ceiling : role;

/**
 * Die Rolle ohne Obergrenze: feste Rolle oder Mitgliedschaft; `undefined`, wenn das Projekt nicht sichtbar ist. `null`
 * heißt: welches Projekt, ist nicht ermittelt (nur bei `projectIds === null`); dann zählt allein die feste Rolle.
 */
function uncappedRoleOf(actor: Actor, projectId: string | null): ProjectRole | undefined {
  if (projectId === null) {
    return actor.projectIds === null ? (actor.fixedRole ?? undefined) : undefined;
  }
  if (!mayAccessProject(actor, projectId)) return undefined;
  return actor.fixedRole ?? actor.roles?.get(projectId);
}

/**
 * Die wirksame Rolle des Akteurs im Projekt (ADR 0016): `undefined`, wenn es nicht sichtbar ist, sonst die feste Rolle
 * oder die der Mitgliedschaft, höchstens `ceiling` (Bearbeiter bei jedem Token). Ohne Abfrage: Die Rollen hat der Akteur
 * schon beim Bau gelesen.
 */
export function roleOf(actor: Actor, projectId: string): ProjectRole | undefined {
  const role = uncappedRoleOf(actor, projectId);
  return role && capped(actor, role);
}

/**
 * Die Projekte, die der Akteur erreicht, mit seiner wirksamen Rolle, nach Slug (für `GET /auth/me`): auch archivierte;
 * bei `projectIds === null` alle vorhandenen, aus einer Abfrage je Aufruf, also auch später angelegte.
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

/** Ob der Akteur `scope` im Projekt ausüben darf: Das Token hat den Scope (Sessions haben alle), die Rolle reicht. */
export function can(actor: Actor, scope: TokenScope, projectId: string): boolean {
  const role = roleOf(actor, projectId);
  return actor.scopes.includes(scope) && role !== undefined && roleAllows(role, scope);
}

/**
 * Ob der Akteur `scope` in mindestens einem erreichbaren Projekt ausüben darf (Grundlage der Boden-Regel, #177). Bei
 * `projectIds === null` genügt die feste Rolle nach der Obergrenze, auch wenn es noch kein Projekt gibt.
 */
export function canAnywhere(actor: Actor, scope: TokenScope): boolean {
  if (!actor.scopes.includes(scope)) return false;
  if (actor.projectIds === null) {
    return !!actor.fixedRole && roleAllows(capped(actor, actor.fixedRole), scope);
  }
  return actor.projectIds.some((projectId) => can(actor, scope, projectId));
}

/**
 * Die höchste Rolle des Akteurs über alle erreichbaren Projekte, ohne (`uncapped`) und mit Obergrenze; `undefined`
 * ohne jede. Bei `projectIds === null` zählt die feste Rolle, auch wenn es noch kein Projekt gibt.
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

/** Deutscher Name einer Rolle für Meldungen. */
const ROLE_NAMES: Record<ProjectRole, string> = {
  viewer: "Betrachter",
  commenter: "Kommentator",
  editor: "Bearbeiter",
  project_admin: "Projekt-Admin",
};

/**
 * 403 `insufficient_role`, wenn die wirksame Rolle im Projekt unter `required` liegt. `details` nennt die nötige und die
 * wirksame Rolle, dazu `limitedBy: "token"`, wenn erst die Obergrenze des Tokens den Menschen darunter drückt. Ob das
 * Projekt sichtbar ist, prüft der Aufrufer vorher (sonst 404); ein unsichtbares ergibt hier fail closed das 403.
 * `projectId: null` nur bei `projectIds === null`, wenn das Projekt nicht gesucht wurde (siehe `uncappedRoleOf`).
 */
export function assertRole(actor: Actor, projectId: string | null, required: ProjectRole) {
  const uncapped = uncappedRoleOf(actor, projectId);
  roleError(uncapped, uncapped && capped(actor, uncapped), required, "in diesem Projekt");
}

/** 403 `insufficient_role`, wenn `role` unter `required` liegt (siehe `assertRole`). */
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
      ? `Dafür braucht es die Rolle ${ROLE_NAMES[required]}. Ein API-Token wirkt höchstens als Bearbeiter; das geht nur mit Anmeldung`
      : `Dafür braucht es ${where} mindestens die Rolle ${ROLE_NAMES[required]}`,
    { required, role: role ?? null, ...(limitedByToken ? { limitedBy: "token" } : {}) },
  );
}

/**
 * Boden-Regel (ADR 0016): 403 `insufficient_role`, wenn der Akteur in keinem erreichbaren Projekt mindestens `required`
 * hat. Für Routen, deren Projekt erst der Body nennt oder die keines haben; `details.role` ist die beste Rolle.
 */
export function assertRoleAnywhere(actor: Actor, required: ProjectRole) {
  if (actor.kind === "admin") return;
  const { uncapped, role } = bestRole(actor);
  roleError(uncapped, role, required, "in einem Projekt");
}

/**
 * Prüft ein schon ermitteltes Projekt (aus Body, Ziel oder gespeicherter Antwort) wie die Pfadregel: unbekannt
 * (`undefined`) oder unsichtbar 404 mit `notFound`, der Meldung der Route für ein unbekanntes Objekt; dann 403
 * `insufficient_role` unter `minRole`. Sichtbarkeit und Rolle gibt es nur zusammen, damit kein Handler eine vergisst.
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
 * Ob der Akteur im Projekt fremde Kommentare moderieren darf (ADR 0016): das Admin-Token, eine Session mit globalem
 * Admin-Recht oder mit der Rolle Projekt-Admin dort; nie ein Token, auch nicht das eines Admins. Ohne `projectId` (nur
 * bei unbeschränkten Akteuren, siehe `authorize`) zählt allein die feste Rolle.
 */
export function mayModerate(actor: Actor, projectId: string | undefined): boolean {
  if (actor.kind === "admin") return true;
  if (actor.kind !== "session") return false;
  if (actor.isAdmin) return true;
  return uncappedRoleOf(actor, projectId ?? null) === "project_admin";
}

/**
 * Ein Scope, den eine Route nur in einem Fall braucht (etwa `comment` bei `PUT …/decision` mit `none`): 403
 * `insufficient_scope` wie bei `authorize`, mit `WWW-Authenticate`; `all` sind alle Scopes dieses Falls für den Header.
 * Sessions und das Admin-Token haben alle Scopes.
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
  throw new ApiError(403, "insufficient_scope", `Dem Token fehlt der Scope „${scope}“`);
}

/** Erlaubte Projekt-IDs für die Filter der Core-Funktionen; `undefined` heißt: alle. */
export const allowedProjects = (actor: Actor) => actor.projectIds ?? undefined;

/**
 * Projekte, in denen der Akteur handeln darf, für `review` und `candidates` im Eingang (ADR 0016): wirksam mindestens
 * Bearbeiter, nach Rolle, nicht nach den Scopes des Tokens. `undefined` heißt alle erlaubten (feste Rolle ab Bearbeiter
 * bei `projectIds === null`), `[]` keines.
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
 * Wen der Akteur unter den Benutzern sieht (`UserView`, ADR 0016): Admin-Token und Admin-Session alle aktiven Menschen
 * samt `lastActiveAt`; jeder andere Akteur, auch das Token eines globalen Admins, die Mitglieder der Projekte seiner
 * Reichweite plus sich selbst.
 */
export const userViewOf = (actor: Actor): UserView =>
  actor.isAdmin
    ? { kind: "all" }
    : { kind: "members", projectIds: actor.projectIds, selfId: actor.user?.id ?? null };

/**
 * Projekt per ID oder Slug aus Body oder Query, wenn der Akteur es sehen darf (sonst 404 wie bei einem unbekannten
 * Projekt) und dort mindestens `minRole` hat (sonst 403 `insufficient_role`). Die Rolle ist Pflicht: Wer nur lesen
 * will, sagt `viewer`.
 */
export function accessibleProject(db: Db, actor: Actor, idOrSlug: string, minRole: ProjectRole) {
  const project = getProject(db, idOrSlug, allowedProjects(actor));
  assertRole(actor, project.id, minRole);
  return project;
}

/**
 * Admin-Aktionen brauchen eine Admin-Session oder das Admin-Token; ein Token ist nie Admin. Als `middleware` einer
 * Route, damit die Prüfung vor der Validierung des Bodys kommt.
 */
export const adminOnly = createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
  if (!c.get("actor").isAdmin) {
    throw new ApiError(403, "admin_required", "Nur für Admins (Admin-Anmeldung oder Admin-Token)");
  }
  await next();
});

/**
 * Projekte anlegen (ADR 0020): Admin-Anmeldung, Admin-Token und Agenten-Tokens ohne Projektbeschränkung; jede andere
 * Session 403 `admin_required`. Andere Tokens weist schon `authorize` ab (`tokens: "unrestricted-agent"`), hier fail
 * closed noch einmal. Als `middleware` der Route, vor `idempotent` und der Validierung des Bodys.
 */
export const projectCreatorOnly = createMiddleware<{ Variables: AuthVariables }>(
  async (c, next) => {
    const actor = c.get("actor");
    if (!actor.isAdmin && !isUnrestrictedAgentToken(actor)) {
      throw new ApiError(
        403,
        "admin_required",
        "Projekte legen nur Admins (Admin-Anmeldung oder Admin-Token) und Agenten-Tokens ohne Projektbeschränkung an",
      );
    }
    await next();
  },
);

/**
 * Objekte, die ein Pfad direkt nennt, an zweiter Stelle nach `/api/v1`, mit der Meldung, die ihre Route für ein
 * unbekanntes Objekt gibt: Ein fremdes sieht für ein beschränktes Token genauso aus wie eines, das es nicht gibt.
 */
const PATH_OBJECTS: Record<string, { kind: ProjectBound; notFound: string }> = {
  projects: { kind: "project", notFound: "Projekt nicht gefunden" },
  assets: { kind: "asset", notFound: "Asset nicht gefunden" },
  "candidate-sets": { kind: "candidate_set", notFound: "Kandidaten-Set nicht gefunden" },
  comments: { kind: "comment", notFound: "Kommentar nicht gefunden" },
};

/** Stelle des Objekts im Pfad: `["", "api", "v1", "assets", ":id", …]`. */
const OBJECT_SEGMENT = 4;

/**
 * Was ein Pfad der Regel `path` nennt, z. B. `/api/v1/assets/:id/…` ein Asset. Eine Route, deren Pfad so nichts
 * nennt, ist ein Fehler der Tabelle (der Test fängt ihn ab, zur Laufzeit wird daraus ein 500, kein Durchlassen).
 */
export function pathObject(routePath: string) {
  const parts = routePath.split("/");
  const object = PATH_OBJECTS[parts[OBJECT_SEGMENT - 1] ?? ""];
  if (!object || !/^:(id|project)$/.test(parts[OBJECT_SEGMENT] ?? "")) {
    throw new Error(
      `Route ${routePath}: Projekt laut Scope-Tabelle im Pfad, dort aber nicht zu finden`,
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
 * Prüft nach der Anmeldung jeden Akteur gleich (ADR 0016), in dieser Reihenfolge: Eine Route ohne Eintrag in `table`
 * ist gesperrt (fail closed; Token `token_not_allowed`, Session `route_not_registered`), `no-token` und `noToken`
 * sperren Tokens, `tokens` alle außer den genannten, dann der Scope (nur Tokens, Sessions haben alle), die Boden-Regel
 * (`floor`), bei der Regel `path` 404 für ein unbekanntes oder unsichtbares Objekt und danach 403 `insufficient_role`
 * unter der Mindestrolle (`role`, sonst `minRole(scopes)`). Nur das Admin-Token geht nach der Routensuche sofort durch.
 * `table` nur für Tests anders.
 */
export function authorize(db: Db, table: ReadonlyMap<string, RouteAccess> = ROUTE_ACCESS) {
  return apiMiddleware(
    createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
      const actor = c.get("actor");
      // Öffentliche Route ohne Anmeldung: Was dort gilt, prüft die Route.
      if (!actor) return next();
      const route = endpointOf(c);
      // Keine API-Route: 404 wie für alle.
      if (!route) return next();
      if (actor.kind === "admin") return next();

      const access = table.get(routeKey(route));
      if (access === "public" || access === "any") return next();
      if (access === undefined && actor.kind === "session") {
        throw new ApiError(
          403,
          "route_not_registered",
          "Diese Route steht nicht in der Zugriffstabelle und ist deshalb gesperrt",
        );
      }
      const tokenNotAllowed = (
        message = "Mit einem API-Token nicht erlaubt, nur mit Anmeldung oder Admin-Token",
      ) => c.json(errorBody("token_not_allowed", message), 403);
      if (access === undefined || access === "no-token") {
        // Sessions prüft bei `no-token` die Route selbst.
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
          "Mit diesem API-Token nicht erlaubt, nur mit Anmeldung, Admin-Token oder einem Agenten-Token ohne Projektbeschränkung",
        );
      }
      const missing = access.scopes.filter((scope) => !actor.scopes.includes(scope));
      if (missing.length > 0) {
        // Der Header nennt alle nötigen Scopes (RFC 6750), die Meldung nur, was fehlt.
        c.header(
          "WWW-Authenticate",
          `Bearer realm="kiste", error="insufficient_scope", scope="${access.scopes.join(" ")}"`,
        );
        return c.json(
          errorBody(
            "insufficient_scope",
            missing.length === 1
              ? `Dem Token fehlt der Scope „${missing[0]}“`
              : `Dem Token fehlen die Scopes „${missing.join("“ und „")}“`,
          ),
          403,
        );
      }
      const required = access.role ?? minRole(access.scopes);
      // Vor `idempotent` und der Validierung: Wer nirgends die Rolle hat, bekommt auch keine gespeicherte Antwort.
      if (access.floor) assertRoleAnywhere(actor, required);
      if (access.project === "path") {
        const object = pathObject(route.path);
        // Bei `projectIds === null` gibt es nichts zu verbergen: keine Suche, ein unbekanntes Objekt meldet der Handler.
        // Die Rolle gilt trotzdem, die feste in jedem Projekt (ein unbeschränktes Agenten-Token bleibt Bearbeiter).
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
