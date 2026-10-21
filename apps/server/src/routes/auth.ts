import { createRoute, z } from "@hono/zod-openapi";
import {
  HANDLE_MAX_LENGTH,
  HANDLE_PATTERN,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USER_KINDS,
} from "@kiste/core";
import {
  createFirstAdmin,
  createSession,
  type Db,
  deleteSession,
  getApiToken,
  getUser,
  renameUser,
  setPassword,
  setupRequired,
} from "@kiste/core/db";
import { getCookie } from "hono/cookie";
import { reachableProjects } from "../access.ts";
import { auditContext } from "../audit.ts";
import { type Actor, type PasswordGuard, SESSION_COOKIE, sessionCookie } from "../auth.ts";
import { ApiError } from "../errors.ts";
import { createRouter, errorResponses, json, jsonBody, Name } from "../openapi.ts";
import { ProjectRole, TokenScope } from "../schemas.ts";

export const UserSchema = z
  .object({
    id: z.string(),
    handle: z.string().openapi({ example: "rainer" }),
    name: z.string(),
    kind: z.enum(USER_KINDS),
    isAdmin: z.boolean(),
  })
  .openapi("User");

export const Handle = z
  .string()
  .trim()
  .toLowerCase()
  .max(HANDLE_MAX_LENGTH)
  .regex(HANDLE_PATTERN)
  .openapi({ description: "Für Login und @Erwähnungen; klein, `a-z`, `0-9`, `-`" });
/** Neues Passwort (Setup, Passwortwechsel, später Einladung und Reset-Link); der Core prüft dieselben Grenzen. */
export const NewPassword = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

const MeSchema = z
  .object({
    auth: z.enum(["session", "token", "admin"]).openapi({
      description:
        "Wie der Request angemeldet ist: Session-Cookie (Web-UI), API-Token oder das Admin-Token (ohne Benutzer)",
    }),
    user: z.union([UserSchema, z.null()]).openapi({ description: "`null` beim Admin-Token" }),
    isAdmin: z.boolean().openapi({
      description:
        "Admin-Rechte dieses Requests: Admin-Session oder Admin-Token; ein API-Token nie, auch nicht das eines Admins",
    }),
    scopes: z.array(TokenScope).openapi({ description: "Bei Session und Admin-Token alle" }),
    allProjects: z.boolean().openapi({
      description:
        "Ob der Akteur alle Projekte erreicht, auch später angelegte (Admin-Token, globaler Admin, Agenten-Token ohne Projektliste)",
    }),
    projects: z.array(z.object({ id: z.string(), slug: z.string(), role: ProjectRole })).openapi({
      description:
        "Die erreichbaren Projekte (auch archivierte) mit der wirksamen Rolle, nach Slug; bei einem Token höchstens `editor`. Bei `allProjects` alle jetzt vorhandenen. Eine leere Liste heißt hier: kein Projekt, nie „alle“",
    }),
    token: z
      .object({
        id: z.string(),
        name: z.string(),
        prefix: z.string(),
        expiresAt: z.string().nullable(),
      })
      .nullable()
      .openapi({ description: "Das benutzte API-Token; `null` bei Session und Admin-Token" }),
  })
  .openapi("Me");

function toMe(db: Db, actor: Actor): z.infer<typeof MeSchema> {
  const token = actor.kind === "token" ? getApiToken(db, actor.tokenId) : undefined;
  return {
    auth: actor.kind,
    user: actor.user,
    isAdmin: actor.isAdmin,
    scopes: [...actor.scopes],
    allProjects: actor.projectIds === null,
    projects: reachableProjects(db, actor),
    token: token
      ? {
          id: token.id,
          name: token.name,
          prefix: token.prefix,
          expiresAt: token.expiresAt?.toISOString() ?? null,
        }
      : null,
  };
}

const tags = ["Anmeldung"];
const userOnly = () => new ApiError(403, "forbidden", "Nur mit Anmeldung, nicht mit einem Token");
const locked = () => new ApiError(429, "locked", "Zu viele Fehlversuche, bitte 15 Minuten warten");

export function authRoutes(db: Db, publicUrl: string, guard: PasswordGuard) {
  const router = createRouter();
  const cookie = sessionCookie(publicUrl);

  router.openapi(
    createRoute({
      method: "get",
      path: "/setup",
      tags,
      security: [],
      summary: "Ob die Ersteinrichtung noch aussteht (es gibt noch keinen Menschen)",
      responses: {
        200: json(z.object({ required: z.boolean() }).openapi("SetupStatus"), "Status"),
      },
    }),
    (c) => c.json({ required: setupRequired(db) }, 200),
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/setup",
      tags,
      security: [{ bearerAuth: [] }],
      summary:
        "Ersteinrichtung: ersten Benutzer als Admin anlegen und anmelden (nur mit Admin-Token)",
      description:
        "Nach der Einrichtung 409 `conflict`. Trägt schon ein Agent den Handle: 409 `handle_taken`; reservierte Handles (z. B. `admin`, `team`): 422 `handle_reserved`.",
      request: jsonBody(
        z.object({ handle: Handle, name: Name, password: NewPassword }).openapi("SetupInput"),
      ),
      responses: {
        201: json(UserSchema, "Angelegt; Session-Cookie gesetzt"),
        ...errorResponses(403, 409, 422),
      },
    }),
    async (c) => {
      if (c.get("actor").kind !== "admin")
        throw new ApiError(403, "forbidden", "Nur mit Admin-Token");
      const user = await createFirstAdmin(db, c.req.valid("json"), auditContext(c));
      cookie.set(c, createSession(db, user.id));
      return c.json(user, 201);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/auth/login",
      tags,
      security: [],
      summary: "Mit Handle und Passwort anmelden; setzt das Session-Cookie",
      request: jsonBody(
        z
          .object({
            handle: z.string().trim().toLowerCase().max(100),
            password: z.string().max(1000),
          })
          .openapi("LoginInput"),
      ),
      responses: {
        200: json(UserSchema, "Angemeldet"),
        ...errorResponses(403, 429),
      },
    }),
    async (c) => {
      const { handle, password } = c.req.valid("json");
      const user = await guard.check(handle, password, c.get("requestId") ?? null);
      if (user === "locked") throw locked();
      if (!user) throw new ApiError(401, "invalid_credentials", "Handle oder Passwort falsch");
      cookie.set(c, createSession(db, user.id));
      return c.json(user, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/auth/logout",
      tags,
      security: [],
      summary: "Abmelden: beendet die Session und löscht das Cookie",
      responses: { 204: { description: "Abgemeldet" }, ...errorResponses(403) },
    }),
    (c) => {
      const token = getCookie(c, SESSION_COOKIE);
      if (token) deleteSession(db, token);
      cookie.clear(c);
      return c.body(null, 204);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/auth/me",
      tags,
      summary: "Wer anfragt: Benutzer, Art der Anmeldung, Admin-Rechte, Scopes und Projekte",
      description:
        "Geht mit jeder Anmeldung, auch mit einem API-Token ohne passenden Scope (z. B. für `kiste whoami`).",
      responses: { 200: json(MeSchema, "Akteur") },
    }),
    (c) => c.json(toMe(db, c.get("actor")), 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/auth/me",
      tags,
      security: [{ cookieAuth: [] }],
      summary: "Eigenen Namen ändern; der Handle bleibt fest",
      description:
        "Nur mit Anmeldung (Session), auch ohne Mitgliedschaft; das Admin-Token bekommt 403 `forbidden`, ein API-Token 403 `token_not_allowed`. Ein `handle` im Body ergibt 400.",
      request: jsonBody(z.object({ name: Name }).strict().openapi("MeUpdate")),
      responses: { 200: json(UserSchema, "Geändert"), ...errorResponses(403) },
    }),
    (c) => {
      const actor = c.get("actor");
      if (actor.kind !== "session") throw userOnly();
      renameUser(db, actor.user.id, c.req.valid("json").name, auditContext(c));
      return c.json(getUser(db, actor.user.id), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/auth/password",
      tags,
      security: [{ cookieAuth: [] }],
      summary: "Eigenes Passwort ändern; beendet alle anderen Sessions",
      request: jsonBody(
        z
          .object({ currentPassword: z.string().max(1000), newPassword: NewPassword })
          .openapi("PasswordChange"),
      ),
      responses: { 204: { description: "Geändert" }, ...errorResponses(403, 422, 429) },
    }),
    async (c) => {
      const actor = c.get("actor");
      if (actor.kind !== "session") throw userOnly();
      const { currentPassword, newPassword } = c.req.valid("json");
      const result = await guard.check(
        getUser(db, actor.user.id).handle,
        currentPassword,
        c.get("requestId") ?? null,
      );
      if (result === "locked") throw locked();
      if (!result) throw new ApiError(422, "wrong_password", "Aktuelles Passwort ist falsch");
      await setPassword(
        db,
        actor.user.id,
        newPassword,
        getCookie(c, SESSION_COOKIE),
        auditContext(c),
      );
      return c.body(null, 204);
    },
  );

  return router;
}
