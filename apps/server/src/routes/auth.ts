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
import type { PublicUrl } from "../public-url.ts";
import { ProjectRole, TokenScope } from "../schemas.ts";

export const UserSchema = z
  .object({
    id: z.string(),
    handle: z.string().openapi({ example: "robin" }),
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
  .openapi({ description: "For sign-in and @mentions; lowercase, `a-z`, `0-9`, `-`" });
/** New password (setup, password change, invitation and reset link); core checks the same limits. */
export const NewPassword = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

const MeSchema = z
  .object({
    auth: z.enum(["session", "token", "admin"]).openapi({
      description:
        "How the request is authenticated: session cookie (web UI), API token or the admin token (without a user)",
    }),
    user: z.union([UserSchema, z.null()]).openapi({ description: "`null` with the admin token" }),
    isAdmin: z.boolean().openapi({
      description:
        "Admin rights of this request: admin session or admin token; an API token never, not even an admin's",
    }),
    scopes: z.array(TokenScope).openapi({ description: "All with session and admin token" }),
    allProjects: z.boolean().openapi({
      description:
        "Whether the actor reaches all projects, including ones created later (admin token, global admin, agent token without a project list)",
    }),
    projects: z.array(z.object({ id: z.string(), slug: z.string(), role: ProjectRole })).openapi({
      description:
        'The reachable projects (archived ones too) with the effective role, by slug; at most `editor` for a token. With `allProjects` all existing now. An empty list means here: no project, never "all"',
    }),
    token: z
      .object({
        id: z.string(),
        name: z.string(),
        prefix: z.string(),
        expiresAt: z.string().nullable(),
      })
      .nullable()
      .openapi({ description: "The API token used; `null` with session and admin token" }),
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

const tags = ["Sign-in"];
const userOnly = () => new ApiError(403, "forbidden", "Only when signed in, not with a token");
const locked = () =>
  new ApiError(429, "locked", "Too many failed attempts, please wait 15 minutes");

export function authRoutes(db: Db, publicUrl: PublicUrl, guard: PasswordGuard) {
  const router = createRouter();
  const cookie = sessionCookie(publicUrl);

  router.openapi(
    createRoute({
      method: "get",
      path: "/setup",
      tags,
      security: [],
      summary: "Whether the initial setup is still pending (there is no human yet)",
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
      summary: "Initial setup: create the first user as admin and sign in",
      description:
        "With the setup code from the server log (or `node src/setup.ts` in the container) or the admin token as bearer token. The setup code works here only and expires with the setup. After setup 409 `conflict`. If an agent already has the handle: 409 `handle_taken`; reserved handles (e.g. `admin`, `team`): 422 `handle_reserved`.",
      request: jsonBody(
        z.object({ handle: Handle, name: Name, password: NewPassword }).openapi("SetupInput"),
      ),
      responses: {
        201: json(UserSchema, "Created; session cookie set"),
        ...errorResponses(403, 409, 422, 429),
      },
    }),
    async (c) => {
      if (c.get("actor").kind !== "admin")
        throw new ApiError(403, "forbidden", "Setup code or admin token only");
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
      summary: "Sign in with handle and password; sets the session cookie",
      description:
        "A session cookie sent along is replaced: its session ends, also when it belongs to another user. A failed sign-in leaves it as it is.",
      request: jsonBody(
        z
          .object({
            handle: z.string().trim().toLowerCase().max(100),
            password: z.string().max(1000),
          })
          .openapi("LoginInput"),
      ),
      responses: {
        200: json(UserSchema, "Signed in"),
        ...errorResponses(403, 429),
      },
    }),
    async (c) => {
      const { handle, password } = c.req.valid("json");
      const user = await guard.check(handle, password, c.get("requestId") ?? null);
      if (user === "locked") throw locked();
      if (!user) throw new ApiError(401, "invalid_credentials", "Wrong handle or password");
      // The cookie this one replaces would otherwise live on in the database until it expires (issue #42).
      const replaced = getCookie(c, SESSION_COOKIE);
      if (replaced) deleteSession(db, replaced);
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
      summary: "Sign out: ends the session and deletes the cookie",
      responses: { 204: { description: "Signed out" }, ...errorResponses(403) },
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
      summary: "Who is asking: user, kind of authentication, admin rights, scopes and projects",
      description:
        "Works with every kind of authentication, even with an API token without a matching scope (e.g. for `kiste whoami`).",
      responses: { 200: json(MeSchema, "Actor") },
    }),
    (c) => c.json(toMe(db, c.get("actor")), 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/auth/me",
      tags,
      security: [{ cookieAuth: [] }],
      summary: "Change your own name; the handle stays fixed",
      description:
        "Only when signed in (session), even without a membership; the admin token gets 403 `forbidden`, an API token 403 `token_not_allowed`. A `handle` in the body yields 400.",
      request: jsonBody(z.object({ name: Name }).strict().openapi("MeUpdate")),
      responses: { 200: json(UserSchema, "Changed"), ...errorResponses(403) },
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
      summary: "Change your own password; ends all other sessions",
      request: jsonBody(
        z
          .object({ currentPassword: z.string().max(1000), newPassword: NewPassword })
          .openapi("PasswordChange"),
      ),
      responses: { 204: { description: "Changed" }, ...errorResponses(403, 422, 429) },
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
      if (!result) throw new ApiError(422, "wrong_password", "The current password is wrong");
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
