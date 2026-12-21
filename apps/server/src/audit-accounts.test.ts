// Audit log for accounts, members, tokens, agents, invitations, reset links and the sign-in lock (F-75, ADR 0018):
// one scenario row per route with preparation, request and the expected rows, run with every kind of authentication
// with which the route succeeds. The lock over several days is in `audit-login-lock.test.ts`.
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { AUDIT_CATALOG, type AuditAction, auditClassOf } from "@kiste/core";
import { createInvitation, createPasswordReset, createSession } from "@kiste/core/db";
import { pino } from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { ROUTE_AUDIT, type RouteAudit } from "./audit-routes.ts";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "./testing.ts";

const apps: ReturnType<typeof testApp>[] = [];

afterEach(() => {
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

/** `public`: without sign-in (accepting a link, signing in). */
type Auth = "admin" | "session" | "public";
// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
type Body = any;
type Reply = { status: number; body: Body; res: Response };
type Send = (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<Reply>;

/** A row of `audit_events` as SQLite returns it (`details` parsed). */
type Row = {
  id: string;
  created_at: number;
  action: string;
  auth: string;
  actor_id: string | null;
  actor_handle: string | null;
  token_id: string | null;
  token_prefix: string | null;
  via: string;
  project_id: string | null;
  target_type: string | null;
  target_id: string | null;
  target_ref: string | null;
  details: Record<string, unknown>;
  request_id: string | null;
  count: number;
  last_at: number | null;
  expires_at: number | null;
};

const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
const PASSWORD = "old-password-1";
/**
 * Argon2id hash of `PASSWORD`, computed in advance (`@node-rs/argon2` is not a dependency of the server): `last_admin`
 * only counts admins with a password, `t.user()` sets none; and the password change needs a real one.
 */
const PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$xPRyGGI9iP812dNeUiXfeA$yddFuMq+NXCB2mC6Sl92C8DI4jDod8F7E99ahG5XeUg";
const NEW_PASSWORD = "new-password-2";

/**
 * App with the projects `moonbase` and `target`, the global admin `robin` (session, password `PASSWORD`), the human
 * `anna` (editor in `moonbase`) and the agent `comfy-bot`; one client each for admin token, session and without
 * sign-in. Without humans (`humans: false`) for the setup.
 */
async function fixture(options: { humans?: boolean } = {}) {
  const t = testApp();
  apps.push(t);
  const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
  const target = (await t.api("POST", "/projects", { name: "Target" })).body;
  const bot = t.agent("comfy-bot");
  const humans = options.humans ?? true;
  const robin = humans ? t.user("robin", { isAdmin: true }) : undefined;
  const anna = humans ? t.user("anna", { projects: { moonbase: "editor" } }) : undefined;
  if (robin) {
    t.db.$client
      .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .run(PASSWORD_HASH, robin.id);
  }

  const send =
    (auth: Record<string, string>): Send =>
    async (method, path, body, headers = {}) => {
      const res = await t.app.request(`/api/v1${path}`, {
        method,
        headers: { ...auth, "Content-Type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : undefined, res };
    };
  const clients: Record<Auth, Send> = {
    admin: send({ Authorization: `Bearer ${TEST_TOKEN}` }),
    session: send(robin ? { Cookie: robin.cookie, Origin: TEST_PUBLIC_URL } : {}),
    public: send({}),
  };
  /** Who must be in the rows, per kind of authentication; without sign-in the scenario names the actor. */
  const actors: Record<Auth, Partial<Row>> = {
    admin: {
      auth: "admin",
      actor_id: null,
      actor_handle: null,
      token_id: null,
      token_prefix: null,
    },
    session: {
      auth: "session",
      actor_id: robin?.id ?? null,
      actor_handle: "robin",
      token_id: null,
      token_prefix: null,
    },
    public: {},
  };

  const rows = (): Row[] =>
    (t.db.$client.prepare("SELECT * FROM audit_events ORDER BY id").all() as Row[]).map((r) => ({
      ...r,
      details: JSON.parse(r.details as unknown as string),
    }));
  const count = () =>
    (t.db.$client.prepare("SELECT count(*) AS n FROM audit_events").get() as { n: number }).n;
  const prefixOf = (tokenId: string) =>
    (
      t.db.$client.prepare("SELECT prefix FROM api_tokens WHERE id = ?").get(tokenId) as {
        prefix: string;
      }
    ).prefix;
  const sessionsOf = (userId: string) =>
    (
      t.db.$client.prepare("SELECT count(*) AS n FROM sessions WHERE user_id = ?").get(userId) as {
        n: number;
      }
    ).n;
  /** Invitation via the admin token. */
  const invite = async (memberships: { project: string; role: string }[] = []) =>
    ok(await clients.admin("POST", "/invitations", { memberships })) as {
      id: string;
      token: string;
      expiresAt: string;
    };
  /** Ten wrong passwords for `handle`; returns the statuses. */
  const failLogins = async (handle: string, times = 10, headers: Record<string, string> = {}) => {
    const statuses: number[] = [];
    for (let i = 0; i < times; i++) {
      const reply = await clients.public(
        "POST",
        "/auth/login",
        { handle, password: `wrong-${i}` },
        headers,
      );
      statuses.push(reply.status);
    }
    return statuses;
  };

  return {
    ...t,
    project,
    target,
    bot,
    robin: robin as NonNullable<typeof robin>,
    anna: anna as NonNullable<typeof anna>,
    clients,
    actors,
    rows,
    count,
    prefixOf,
    sessionsOf,
    invite,
    failLogins,
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Expected row: action and target, plus `details` (exact, `{}` if not given) and deviations in the actor. */
type Expected = {
  action: AuditAction;
  project_id?: string | null;
  target_ref: string;
  target_id?: string;
  details?: Record<string, unknown>;
  via?: "direct" | "account_link";
  /** Actor if the client does not act (accepting a link, lock). */
  actor?: Partial<Row>;
};

type Scenario = {
  /** Key in `ROUTE_AUDIT`. */
  route: string;
  name: string;
  /** Kinds of authentication with which the route succeeds. */
  auth: readonly Auth[];
  /** Create without humans (setup). */
  fresh?: true;
  // biome-ignore lint/suspicious/noExplicitAny: every scenario passes its own preparation to `run` and `expect`.
  setup?: (f: Fixture) => Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: see `setup`.
  run: (f: Fixture, send: Send, ctx: any) => Promise<Reply>;
  // biome-ignore lint/suspicious/noExplicitAny: see `setup`.
  expect: (f: Fixture, ctx: any, reply: Reply) => Expected[];
  /** Expected status of the last request if not 2xx (lock: 401 or 422). */
  status?: number;
};

const ADMINS: readonly Auth[] = ["admin", "session"];

/** Checks that a preparation step succeeded and returns the body. */
function ok(reply: Reply): Body {
  expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
  return reply.body;
}

/** An asset "Anchor" with one version in `moonbase` and a guest link to it, created by `anna` (editor). */
async function annasShareLink(f: Fixture) {
  const sha256 = await f.upload("hello", "text/plain");
  const asset = ok(
    await f.clients.admin("POST", "/assets", {
      project: f.project.id,
      name: "Anchor",
      version: { files: [{ path: "a.txt", sha256, role: "main" }] },
    }),
  );
  const created = await f.anna.request("POST", "/share-links", { assetId: asset.id });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { asset, link: created.body as { id: string } };
}

const systemActor: Partial<Row> = {
  auth: "system",
  actor_id: null,
  actor_handle: null,
  token_id: null,
  token_prefix: null,
};

const SCENARIOS: Scenario[] = [
  {
    route: "POST /api/v1/setup",
    name: "initial setup",
    auth: ["admin"],
    fresh: true,
    run: (_f, send) =>
      send("POST", "/setup", { handle: "first", name: "First", password: "secret-secret-12" }),
    expect: (_f, _ctx, reply) => [
      { action: "setup.completed", target_ref: "@first", target_id: reply.body.id },
    ],
  },
  {
    route: "POST /api/v1/auth/login",
    name: "ten failed attempts lock an existing handle",
    auth: ["public"],
    status: 401,
    run: async (_f, send) => {
      for (let i = 0; i < 9; i++) {
        expect(
          (await send("POST", "/auth/login", { handle: "anna", password: "wrong" })).status,
        ).toBe(401);
      }
      return send("POST", "/auth/login", { handle: "anna", password: "wrong" });
    },
    expect: (f) => [
      {
        action: "login.locked",
        target_ref: "@anna",
        target_id: f.anna.id,
        details: { lockedUntil: expect.any(String) },
        actor: systemActor,
      },
    ],
  },
  {
    route: "POST /api/v1/auth/password",
    name: "changing the password ends the other sessions and revokes an open reset link",
    auth: ["session"],
    setup: async (f) => {
      createSession(f.db, f.robin.id);
      createSession(f.db, f.robin.id);
      createPasswordReset(f.db, { userId: f.robin.id, createdBy: null });
    },
    run: (_f, send) =>
      send("POST", "/auth/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }),
    expect: (f) => [
      {
        action: "password.changed",
        target_ref: "@robin",
        target_id: f.robin.id,
        details: { endedSessions: 2, revokedLinks: 1 },
      },
    ],
  },
  {
    route: "POST /api/v1/auth/password",
    name: "ten wrong current passwords lock (the same guard)",
    auth: ["session"],
    status: 422,
    run: async (_f, send) => {
      const change = { currentPassword: "wrong", newPassword: NEW_PASSWORD };
      for (let i = 0; i < 9; i++) {
        expect((await send("POST", "/auth/password", change)).status).toBe(422);
      }
      return send("POST", "/auth/password", change);
    },
    expect: (f) => [
      {
        action: "login.locked",
        target_ref: "@robin",
        target_id: f.robin.id,
        details: { lockedUntil: expect.any(String) },
        actor: systemActor,
      },
    ],
  },
  {
    route: "POST /api/v1/tokens",
    name: "own token: actor equals owner",
    auth: ["session"],
    run: (f, send) =>
      send("POST", "/tokens", {
        name: "Laptop",
        scopes: ["read", "write"],
        projects: [f.project.slug],
      }),
    expect: (f, _ctx, reply) => [
      {
        action: "token.created",
        target_ref: f.prefixOf(reply.body.id),
        target_id: reply.body.id,
        details: {
          name: "Laptop",
          scopes: ["read", "write"],
          projectCount: 1,
          projectIds: [f.project.id],
          expiresAt: null,
          ownerHandle: "robin",
        },
      },
    ],
  },
  {
    route: "POST /api/v1/tokens/:id/revoke",
    name: "revoke own token",
    auth: ["session"],
    setup: async (f) =>
      ok(await f.clients.session("POST", "/tokens", { name: "Old", scopes: ["read"] })),
    run: (_f, send, token) => send("POST", `/tokens/${token.id}/revoke`),
    expect: (f, token) => [
      {
        action: "token.revoked",
        target_ref: f.prefixOf(token.id),
        target_id: token.id,
        details: { name: "Old", ownerHandle: "robin" },
      },
    ],
  },
  {
    route: "POST /api/v1/agents",
    name: "create an agent",
    auth: ADMINS,
    run: (_f, send) => send("POST", "/agents", { handle: "new-bot", name: "New" }),
    expect: (_f, _ctx, reply) => [
      {
        action: "agent.created",
        target_ref: "@new-bot",
        target_id: reply.body.id,
        details: { name: "New" },
      },
    ],
  },
  {
    route: "PATCH /api/v1/agents/:id",
    name: "rename an agent",
    auth: ADMINS,
    run: (f, send) => send("PATCH", `/agents/${f.bot.id}`, { name: "ComfyUI" }),
    expect: (f) => [
      {
        action: "agent.renamed",
        target_ref: "@comfy-bot",
        target_id: f.bot.id,
        details: { from: "comfy-bot", to: "ComfyUI" },
      },
    ],
  },
  {
    route: "POST /api/v1/agents/:id/disable",
    name: "disable an agent: `user.disabled` with `kind: agent`",
    auth: ADMINS,
    run: (f, send) => send("POST", `/agents/${f.bot.id}/disable`),
    expect: (f) => [
      {
        action: "user.disabled",
        target_ref: "@comfy-bot",
        target_id: f.bot.id,
        details: {
          kind: "agent",
          endedSessions: 0,
          revokedLinks: 0,
          revokedShareLinks: 0,
          revokedInvitations: 0,
        },
      },
    ],
  },
  {
    route: "POST /api/v1/agents/:id/enable",
    name: "enable an agent",
    auth: ADMINS,
    setup: async (f) => ok(await f.clients.admin("POST", `/agents/${f.bot.id}/disable`)),
    run: (f, send) => send("POST", `/agents/${f.bot.id}/enable`),
    expect: (f) => [
      {
        action: "user.enabled",
        target_ref: "@comfy-bot",
        target_id: f.bot.id,
        details: { kind: "agent" },
      },
    ],
  },
  {
    route: "POST /api/v1/agents/:id/tokens",
    name: "token for an agent: the admin is the actor, the agent the owner",
    auth: ADMINS,
    run: (f, send) =>
      send("POST", `/agents/${f.bot.id}/tokens`, {
        name: "Comfy",
        scopes: ["read"],
        expiresAt: "2099-01-01T00:00:00.000Z",
      }),
    expect: (f, _ctx, reply) => [
      {
        action: "token.created",
        target_ref: f.prefixOf(reply.body.id),
        target_id: reply.body.id,
        details: {
          name: "Comfy",
          scopes: ["read"],
          projectCount: 0,
          projectIds: [],
          expiresAt: "2099-01-01T00:00:00.000Z",
          ownerHandle: "comfy-bot",
        },
      },
    ],
  },
  {
    route: "POST /api/v1/agents/:id/tokens/:tokenId/revoke",
    name: "revoke an agent's token",
    auth: ADMINS,
    setup: async (f) => f.token(f.bot.id, { name: "Old" }),
    run: (f, send, token) => send("POST", `/agents/${f.bot.id}/tokens/${token.id}/revoke`),
    expect: (f, token) => [
      {
        action: "token.revoked",
        target_ref: f.prefixOf(token.id),
        target_id: token.id,
        details: { name: "Old", ownerHandle: "comfy-bot" },
      },
    ],
  },
  {
    route: "PATCH /api/v1/accounts/:id",
    name: "name and admin rights: two rows",
    auth: ADMINS,
    run: (f, send) => send("PATCH", `/accounts/${f.anna.id}`, { name: "Anna B.", isAdmin: true }),
    expect: (f) => [
      {
        action: "user.renamed",
        target_ref: "@anna",
        target_id: f.anna.id,
        details: { from: "anna", to: "Anna B." },
      },
      { action: "user.admin_granted", target_ref: "@anna", target_id: f.anna.id },
    ],
  },
  {
    route: "PATCH /api/v1/accounts/:id",
    name: "revoke admin rights: one row per open invitation they issued",
    auth: ADMINS,
    setup: async (f) => {
      const otto = f.user("otto", { isAdmin: true });
      f.db.$client
        .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
        .run(PASSWORD_HASH, otto.id);
      const { invitation } = createInvitation(f.db, { createdBy: otto.id });
      return { otto, invitation };
    },
    run: (_f, send, { otto }) => send("PATCH", `/accounts/${otto.id}`, { isAdmin: false }),
    expect: (_f, { otto, invitation }) => [
      { action: "invitation.revoked", target_ref: invitation.id, target_id: invitation.id },
      {
        action: "user.admin_revoked",
        target_ref: "@otto",
        target_id: otto.id,
        details: { revokedInvitations: 1 },
      },
    ],
  },
  {
    route: "POST /api/v1/accounts/:id/disable",
    name: "disable a human: sessions, reset links, one row per guest link and per invitation they issued",
    auth: ADMINS,
    setup: async (f) => {
      createSession(f.db, f.anna.id);
      createPasswordReset(f.db, { userId: f.anna.id, createdBy: null });
      const { invitation } = createInvitation(f.db, { createdBy: f.anna.id });
      return { ...(await annasShareLink(f)), invitation };
    },
    run: (f, send) => send("POST", `/accounts/${f.anna.id}/disable`),
    expect: (f, { link, invitation }) => [
      {
        action: "share_link.revoked",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: link.id,
      },
      { action: "invitation.revoked", target_ref: invitation.id, target_id: invitation.id },
      {
        action: "user.disabled",
        target_ref: "@anna",
        target_id: f.anna.id,
        details: {
          kind: "human",
          endedSessions: 2,
          revokedLinks: 1,
          revokedShareLinks: 1,
          revokedInvitations: 1,
        },
      },
    ],
  },
  {
    route: "POST /api/v1/accounts/:id/enable",
    name: "enable a human",
    auth: ADMINS,
    setup: async (f) => ok(await f.clients.admin("POST", `/accounts/${f.anna.id}/disable`)),
    run: (f, send) => send("POST", `/accounts/${f.anna.id}/enable`),
    expect: (f) => [
      {
        action: "user.enabled",
        target_ref: "@anna",
        target_id: f.anna.id,
        details: { kind: "human" },
      },
    ],
  },
  {
    route: "POST /api/v1/accounts/:id/password-reset",
    name: "reset link: revoked tokens and replaced link",
    auth: ADMINS,
    setup: async (f) => {
      f.token(f.anna.id);
      const revoked = f.token(f.anna.id);
      f.db.$client.prepare("UPDATE api_tokens SET revoked_at = 1 WHERE id = ?").run(revoked.id);
      createPasswordReset(f.db, { userId: f.anna.id, createdBy: null });
    },
    run: (f, send) =>
      send("POST", `/accounts/${f.anna.id}/password-reset`, {
        revokeTokens: true,
        expiresInHours: 2,
      }),
    expect: (f, _ctx, reply) => [
      {
        action: "reset.issued",
        target_ref: "@anna",
        target_id: f.anna.id,
        details: {
          linkId: reply.body.id,
          expiresAt: reply.body.expiresAt,
          revokeTokens: true,
          revokedTokens: 1,
          supersededLinks: 1,
        },
      },
    ],
  },
  {
    route: "PATCH /api/v1/auth/me",
    name: "change own name",
    auth: ["session"],
    run: (_f, send) => send("PATCH", "/auth/me", { name: "Robin W." }),
    expect: (f) => [
      {
        action: "user.renamed",
        target_ref: "@robin",
        target_id: f.robin.id,
        details: { from: "robin", to: "Robin W." },
      },
    ],
  },
  {
    route: "POST /api/v1/invitations",
    name: "issue an invitation",
    auth: ADMINS,
    run: (_f, send) =>
      send("POST", "/invitations", {
        note: "Note",
        memberships: [
          { project: "moonbase", role: "editor" },
          { project: "target", role: "viewer" },
        ],
      }),
    expect: (f, _ctx, reply) => [
      {
        action: "invitation.created",
        target_ref: reply.body.id,
        target_id: reply.body.id,
        details: {
          expiresAt: reply.body.expiresAt,
          memberships: [
            { projectId: f.project.id, role: "editor" },
            { projectId: f.target.id, role: "viewer" },
          ],
          membershipsCount: 2,
        },
      },
    ],
  },
  {
    route: "POST /api/v1/invitations/:id/revoke",
    name: "revoke an open invitation",
    auth: ADMINS,
    setup: (f) => f.invite(),
    run: (_f, send, invitation) => send("POST", `/invitations/${invitation.id}/revoke`),
    expect: (_f, invitation) => [
      { action: "invitation.revoked", target_ref: invitation.id, target_id: invitation.id },
    ],
  },
  {
    route: "POST /api/v1/share-links",
    name: "create a guest link: version and expiry, never token or label",
    auth: ["session"],
    setup: async (f) => {
      const sha256 = await f.upload("hello", "text/plain");
      return ok(
        await f.clients.admin("POST", "/assets", {
          project: f.project.id,
          name: "Anchor",
          version: { files: [{ path: "a.txt", sha256, role: "main" }] },
        }),
      );
    },
    run: (_f, send, asset) =>
      send("POST", "/share-links", { assetId: asset.id, label: "Studio Foo" }),
    expect: (f, _asset, reply) => [
      {
        action: "share_link.created",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: reply.body.id,
        details: { versionNumber: 1, expiresAt: reply.body.expiresAt },
      },
    ],
  },
  {
    route: "POST /api/v1/share-links/:id/revoke",
    name: "revoke someone else's guest link (global admin)",
    auth: ["session"],
    setup: (f) => annasShareLink(f),
    run: (_f, send, { link }) => send("POST", `/share-links/${link.id}/revoke`),
    expect: (f, { link }) => [
      {
        action: "share_link.revoked",
        project_id: f.project.id,
        target_ref: "moonbase/anchor",
        target_id: link.id,
      },
    ],
  },
  {
    route: "POST /api/v1/account-links/redeem",
    name: "accept an invitation: account, invitation, memberships",
    auth: ["public"],
    setup: (f) =>
      f.invite([
        { project: "moonbase", role: "editor" },
        { project: "target", role: "viewer" },
      ]),
    run: (_f, send, invitation) =>
      send("POST", "/account-links/redeem", {
        token: invitation.token,
        handle: "nina",
        name: "Nina",
        password: NEW_PASSWORD,
      }),
    expect: (f, invitation, reply) => {
      const actor: Partial<Row> = {
        auth: "session",
        actor_id: reply.body.id,
        actor_handle: "nina",
        token_id: null,
      };
      const common = { actor, via: "account_link" as const, target_id: reply.body.id };
      return [
        {
          ...common,
          action: "user.created",
          target_ref: "@nina",
          details: { invitationId: invitation.id },
        },
        {
          ...common,
          action: "invitation.redeemed",
          target_ref: invitation.id,
          target_id: invitation.id,
          details: { userId: reply.body.id, memberships: 2 },
        },
        {
          ...common,
          action: "member.added",
          project_id: f.project.id,
          target_ref: "@nina",
          details: { role: "editor", invitationId: invitation.id },
        },
        {
          ...common,
          action: "member.added",
          project_id: f.target.id,
          target_ref: "@nina",
          details: { role: "viewer", invitationId: invitation.id },
        },
      ];
    },
  },
  {
    route: "POST /api/v1/account-links/redeem",
    name: "redeem a reset link: the account acts",
    auth: ["public"],
    setup: async (f) =>
      ok(await f.clients.admin("POST", `/accounts/${f.anna.id}/password-reset`, {})),
    run: (_f, send, link) =>
      send("POST", "/account-links/redeem", { token: link.token, password: NEW_PASSWORD }),
    expect: (f, link) => [
      {
        action: "reset.redeemed",
        target_ref: "@anna",
        target_id: f.anna.id,
        via: "account_link",
        actor: { auth: "session", actor_id: f.anna.id, actor_handle: "anna", token_id: null },
        details: { linkId: link.id, endedSessions: 1 },
      },
    ],
  },
  {
    route: "POST /api/v1/projects/:project/members",
    name: "add a member",
    auth: ADMINS,
    setup: async (f) => f.user("mia", { projects: { target: "viewer" } }),
    run: (f, send, mia) =>
      send("POST", `/projects/${f.project.id}/members`, { userId: mia.id, role: "commenter" }),
    expect: (f, mia) => [
      {
        action: "member.added",
        project_id: f.project.id,
        target_ref: "@mia",
        target_id: mia.id,
        details: { role: "commenter" },
      },
    ],
  },
  {
    route: "PATCH /api/v1/projects/:project/members/:userId",
    name: "change role",
    auth: ADMINS,
    run: (f, send) => send("PATCH", `/projects/moonbase/members/${f.anna.id}`, { role: "viewer" }),
    expect: (f) => [
      {
        action: "member.role_changed",
        project_id: f.project.id,
        target_ref: "@anna",
        target_id: f.anna.id,
        details: { from: "editor", to: "viewer" },
      },
    ],
  },
  {
    route: "DELETE /api/v1/projects/:project/members/:userId",
    name: "remove a member",
    auth: ADMINS,
    run: (f, send) => send("DELETE", `/projects/${f.project.id}/members/${f.anna.id}`),
    expect: (f) => [
      {
        action: "member.removed",
        project_id: f.project.id,
        target_ref: "@anna",
        target_id: f.anna.id,
        details: { role: "editor" },
      },
    ],
  },
];

const HEADERS = { "X-Request-Id": "req-206" };

/** One run: fresh fixture, preparation, request with request ID; returns the new rows. */
async function play(scenario: Scenario, auth: Auth) {
  const f = await fixture({ humans: !scenario.fresh });
  const send: Send = (method, path, body, extra = {}) =>
    f.clients[auth](method, path, body, { ...HEADERS, ...extra });
  const ctx = await scenario.setup?.(f);
  const before = f.count();
  const reply = await scenario.run(f, send, ctx);
  if (scenario.status) expect(reply.status, JSON.stringify(reply.body)).toBe(scenario.status);
  else expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
  return { f, reply, rows: f.rows().slice(before), expected: scenario.expect(f, ctx, reply) };
}

const actionsOf = (entry: RouteAudit | undefined): readonly AuditAction[] =>
  Array.isArray(entry) ? entry : [];

describe("scenarios per route", () => {
  for (const scenario of SCENARIOS) {
    for (const auth of scenario.auth) {
      test(`${scenario.route} (${scenario.name}) with ${auth}`, async () => {
        const { f, rows, expected } = await play(scenario, auth);
        expect(rows.map((r) => r.action)).toEqual(expected.map((e) => e.action));
        rows.forEach((row, i) => {
          const want = expected[i] as Expected;
          expect(row).toMatchObject({
            ...f.actors[auth],
            ...want.actor,
            action: want.action,
            via: want.via ?? "direct",
            project_id: want.project_id ?? null,
            target_type: AUDIT_CATALOG[want.action].target,
            target_ref: want.target_ref,
            ...(want.target_id ? { target_id: want.target_id } : {}),
            request_id: "req-206",
          });
          expect(row.details).toEqual(want.details ?? {});
          // Events without a retention limit (default), accesses (`login.locked`) with one.
          if (auditClassOf(want.action) === "access") expect(row.expires_at).not.toBeNull();
          else expect(row.expires_at).toBeNull();
        });
        for (const row of rows) {
          expect(actionsOf(ROUTE_AUDIT.get(scenario.route)), scenario.route).toContain(row.action);
        }
      });
    }
  }

  test("for every route with actions of the class security and for `login.locked` there is a scenario", () => {
    const covered = new Set(SCENARIOS.map((s) => s.route));
    const routes = [...ROUTE_AUDIT]
      .filter(([, entry]) =>
        actionsOf(entry).some(
          (a) => (auditClassOf(a) === "security" && a !== "audit.pruned") || a === "login.locked",
        ),
      )
      .map(([key]) => key);
    expect(routes.length).toBeGreaterThan(20);
    expect(routes.filter((key) => !covered.has(key))).toEqual([]);
    for (const scenario of SCENARIOS) {
      expect(Array.isArray(ROUTE_AUDIT.get(scenario.route)), scenario.route).toBe(true);
    }
  });
});

describe("no-ops stay silent", () => {
  test("revoked token, state already reached, same name, same role, admin flag unchanged", async () => {
    const f = await fixture();
    const own = ok(await f.clients.session("POST", "/tokens", { name: "Old", scopes: ["read"] }));
    ok(await f.clients.session("POST", `/tokens/${own.id}/revoke`));
    const botToken = f.token(f.bot.id);
    ok(await f.clients.admin("POST", `/agents/${f.bot.id}/tokens/${botToken.id}/revoke`));
    ok(await f.clients.admin("POST", `/agents/${f.bot.id}/disable`));
    ok(await f.clients.admin("POST", `/accounts/${f.anna.id}/disable`));
    const before = f.count();
    const steps: [string, () => Promise<Reply>][] = [
      ["revoke token again", () => f.clients.session("POST", `/tokens/${own.id}/revoke`)],
      [
        "revoke agent token again",
        () => f.clients.admin("POST", `/agents/${f.bot.id}/tokens/${botToken.id}/revoke`),
      ],
      ["agent already disabled", () => f.clients.admin("POST", `/agents/${f.bot.id}/disable`)],
      ["human already disabled", () => f.clients.admin("POST", `/accounts/${f.anna.id}/disable`)],
      ["human already active", () => f.clients.admin("POST", `/accounts/${f.robin.id}/enable`)],
      [
        "agent: same name",
        () => f.clients.admin("PATCH", `/agents/${f.bot.id}`, { name: "comfy-bot" }),
      ],
      ["own name the same", () => f.clients.session("PATCH", "/auth/me", { name: "robin" })],
      [
        "account: same name, admin flag unchanged",
        () => f.clients.admin("PATCH", `/accounts/${f.robin.id}`, { name: "robin", isAdmin: true }),
      ],
      [
        "same role",
        () =>
          f.clients.admin("PATCH", `/projects/moonbase/members/${f.anna.id}`, { role: "editor" }),
      ],
    ];
    for (const [name, step] of steps) {
      const reply = await step();
      expect(reply.status, `${name}: ${JSON.stringify(reply.body)}`).toBe(200);
    }
    expect(f.count()).toBe(before);
    // The agent is still disabled, so exactly one row even after the second enabling.
    ok(await f.clients.admin("POST", `/agents/${f.bot.id}/enable`));
    ok(await f.clients.admin("POST", `/agents/${f.bot.id}/enable`));
    expect(
      f
        .rows()
        .slice(before)
        .map((r) => r.action),
    ).toEqual(["user.enabled"]);
  });

  test("revoking an expired, used or revoked invitation writes nothing", async () => {
    const f = await fixture();
    const expired = await f.invite();
    f.db.$client
      .prepare("UPDATE account_links SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 1000, expired.id);
    const used = await f.invite();
    ok(
      await f.clients.public("POST", "/account-links/redeem", {
        token: used.token,
        handle: "nina",
        name: "Nina",
        password: NEW_PASSWORD,
      }),
    );
    const revoked = await f.invite();
    ok(await f.clients.admin("POST", `/invitations/${revoked.id}/revoke`));
    const before = f.count();
    const statuses: Record<string, string> = {};
    for (const [name, invitation] of Object.entries({ expired, used, revoked })) {
      statuses[name] = ok(
        await f.clients.admin("POST", `/invitations/${invitation.id}/revoke`),
      ).status;
    }
    expect(statuses).toEqual({ expired: "expired", used: "used", revoked: "revoked" });
    expect(f.count()).toBe(before);
  });
});

describe("security: secrets", () => {
  test("neither token nor SHA-256, link token or password are in any column; prefix exactly 8 characters", async () => {
    const f = await fixture({ humans: false });
    const before = f.count();
    const setupPassword = "setup-password-123";
    const setup = await f.clients.admin("POST", "/setup", {
      handle: "first",
      name: "First",
      password: setupPassword,
    });
    expect(setup.status).toBe(201);
    const cookie = setup.res.headers.get("set-cookie")?.split(";")[0] ?? "";
    const session = (method: string, path: string, body?: unknown) =>
      f.clients.public(method, path, body, { Cookie: cookie, Origin: TEST_PUBLIC_URL });
    ok(
      await session("POST", "/auth/password", {
        currentPassword: setupPassword,
        newPassword: NEW_PASSWORD,
      }),
    );
    const own = ok(await session("POST", "/tokens", { name: "Own", scopes: ["read"] }));
    const agentToken = ok(
      await f.clients.admin("POST", `/agents/${f.bot.id}/tokens`, {
        name: "Bot",
        scopes: ["read"],
      }),
    );
    const invitation = await f.invite([{ project: "moonbase", role: "viewer" }]);
    const invitePassword = "invitation-password-1";
    const nina = ok(
      await f.clients.public("POST", "/account-links/redeem", {
        token: invitation.token,
        handle: "nina",
        name: "Nina",
        password: invitePassword,
      }),
    );
    const reset = ok(
      await f.clients.admin("POST", `/accounts/${nina.id}/password-reset`, { revokeTokens: true }),
    );
    const resetPassword = "reset-password-12345";
    ok(
      await f.clients.public("POST", "/account-links/redeem", {
        token: reset.token,
        password: resetPassword,
      }),
    );

    const rows = f.rows().slice(before);
    expect(rows.map((r) => r.action)).toEqual([
      "setup.completed",
      "password.changed",
      "token.created",
      "token.created",
      "invitation.created",
      "user.created",
      "invitation.redeemed",
      "member.added",
      "reset.issued",
      "reset.redeemed",
    ]);
    const all = JSON.stringify(f.db.$client.prepare("SELECT * FROM audit_events").all());
    const secrets = [
      setupPassword,
      NEW_PASSWORD,
      invitePassword,
      resetPassword,
      own.token,
      sha256(own.token),
      agentToken.token,
      sha256(agentToken.token),
      invitation.token,
      sha256(invitation.token),
      reset.token,
      sha256(reset.token),
      reset.url,
    ];
    for (const secret of secrets) expect(all).not.toContain(secret);
    for (const row of rows.filter((r) => r.target_type === "token")) {
      expect(row.target_ref).toHaveLength(8);
    }
    expect(rows.filter((r) => r.target_type === "token").map((r) => r.target_ref)).toEqual([
      f.prefixOf(own.id),
      f.prefixOf(agentToken.id),
    ]);
  });
});

describe("security: fail closed", () => {
  /** Content of all tables except keys and jobs, sessions included. */
  function snapshot(f: Fixture) {
    const tables = (
      f.db.$client
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[]
    )
      .map((t) => t.name)
      .filter((name) => !["idempotency_keys", "jobs"].includes(name))
      .sort();
    return Object.fromEntries(
      tables.map((name) => [
        name,
        (f.db.$client.prepare(`SELECT * FROM "${name}"`).all() as object[])
          .map((row) =>
            JSON.stringify(row, (_k, v) => (Buffer.isBuffer(v) ? v.toString("hex") : v)),
          )
          .sort(),
      ]),
    );
  }

  const breakTable = (f: Fixture) =>
    f.db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_weg");

  test("POST /tokens: 500, no token", async () => {
    const f = await fixture();
    breakTable(f);
    const before = snapshot(f);
    const reply = await f.clients.session("POST", "/tokens", { name: "X", scopes: ["read"] });
    expect(reply.status).toBe(500);
    expect(snapshot(f)).toEqual(before);
  });

  test("accepting an invitation: 500, no account, no membership, the link stays valid", async () => {
    const f = await fixture();
    const invitation = await f.invite([{ project: "moonbase", role: "editor" }]);
    breakTable(f);
    const before = snapshot(f);
    const reply = await f.clients.public("POST", "/account-links/redeem", {
      token: invitation.token,
      handle: "nina",
      name: "Nina",
      password: NEW_PASSWORD,
    });
    expect(reply.status).toBe(500);
    expect(reply.res.headers.get("set-cookie")).toBeNull();
    expect(snapshot(f)).toEqual(before);
    expect(
      (await f.clients.public("POST", "/account-links/lookup", { token: invitation.token })).status,
    ).toBe(200);
  });

  test("POST /accounts/{id}/disable: 500, active, sessions remain", async () => {
    const f = await fixture();
    createSession(f.db, f.anna.id);
    breakTable(f);
    const before = snapshot(f);
    const reply = await f.clients.admin("POST", `/accounts/${f.anna.id}/disable`);
    expect(reply.status).toBe(500);
    expect(snapshot(f)).toEqual(before);
    expect(f.sessionsOf(f.anna.id)).toBe(2);
  });
});

describe("accepting an invitation", () => {
  test("taken handle: no row, the link stays valid; afterwards everything in one request with the account as actor", async () => {
    const f = await fixture();
    const invitation = await f.invite([{ project: "moonbase", role: "viewer" }]);
    const before = f.count();
    const taken = await f.clients.public("POST", "/account-links/redeem", {
      token: invitation.token,
      handle: "anna",
      name: "Anna 2",
      password: NEW_PASSWORD,
    });
    expect(taken.status).toBe(409);
    expect(f.count()).toBe(before);
    const reply = await f.clients.public(
      "POST",
      "/account-links/redeem",
      { token: invitation.token, handle: "nina", name: "Nina", password: NEW_PASSWORD },
      { "X-Request-Id": "annahme" },
    );
    expect(reply.status).toBe(201);
    const rows = f.rows().slice(before);
    expect(rows.map((r) => [r.action, r.auth, r.actor_id, r.via, r.request_id])).toEqual(
      ["user.created", "invitation.redeemed", "member.added"].map((action) => [
        action,
        "session",
        reply.body.id,
        "account_link",
        "annahme",
      ]),
    );
  });
});

describe("security: failed attempts and garbage", () => {
  test("a wrong password, 403, invalid signature and invalid links write nothing", async () => {
    const f = await fixture();
    const agentToken = f.token(f.bot.id);
    const before = f.count();
    const checks: [string, () => Promise<Reply>, number][] = [
      [
        "wrong password",
        () => f.clients.public("POST", "/auth/login", { handle: "anna", password: "x" }),
        401,
      ],
      [
        "a token manages no tokens",
        () => agentToken.request("POST", "/tokens", { name: "X", scopes: ["read"] }),
        403,
      ],
      [
        "an agent is not an admin",
        () => agentToken.request("POST", `/accounts/${f.anna.id}/disable`),
        403,
      ],
      [
        "an editor is not a project admin",
        () => f.anna.request("DELETE", `/projects/moonbase/members/${f.anna.id}`),
        403,
      ],
      ["invalid signature", () => f.clients.public("GET", "/downloads/x?sig=x&exp=1"), 403],
      [
        "invalid link",
        () =>
          f.clients.public("POST", "/account-links/redeem", {
            token: "inv_x",
            password: NEW_PASSWORD,
          }),
        404,
      ],
      [
        "wrong admin token",
        () =>
          f.clients.public(
            "POST",
            "/agents",
            { handle: "x", name: "x" },
            { Authorization: "Bearer wrong" },
          ),
        401,
      ],
    ];
    for (const [name, check, status] of checks) {
      expect((await check()).status, name).toBe(status);
    }
    expect(f.count()).toBe(before);
  });

  test("eleven failed attempts with an unknown handle write nothing, the responses stay 401 and then 429", async () => {
    const f = await fixture();
    const before = f.count();
    const statuses = await f.failLogins("nobody", 11);
    expect(statuses).toEqual([...Array(10).fill(401), 429]);
    expect(f.count()).toBe(before);
  });

  test("the lock of a disabled human goes into the audit log; the eleventh attempt writes nothing", async () => {
    const f = await fixture();
    ok(await f.clients.admin("POST", `/accounts/${f.anna.id}/disable`));
    const before = f.count();
    expect(await f.failLogins("anna", 12)).toEqual([...Array(10).fill(401), 429, 429]);
    const rows = f.rows().slice(before);
    expect(rows.map((r) => [r.action, r.target_id, r.count])).toEqual([
      ["login.locked", f.anna.id, 1],
    ]);
  });

  test("sign-in and password change count toward the same guard: one lock, one row", async () => {
    const f = await fixture();
    const before = f.count();
    expect(await f.failLogins("robin", 5)).toEqual(Array(5).fill(401));
    const change = { currentPassword: "wrong", newPassword: NEW_PASSWORD };
    for (let i = 0; i < 5; i++) {
      expect((await f.clients.session("POST", "/auth/password", change)).status).toBe(422);
    }
    expect((await f.clients.session("POST", "/auth/password", change)).status).toBe(429);
    expect(await f.failLogins("robin", 1)).toEqual([429]);
    expect(
      f
        .rows()
        .slice(before)
        .map((r) => [r.action, r.auth, r.target_id]),
    ).toEqual([["login.locked", "system", f.robin.id]]);
  });

  test("if `last_admin` fails, the name stays too and no row is created", async () => {
    const f = await fixture();
    const before = f.count();
    const reply = await f.clients.admin("PATCH", `/accounts/${f.robin.id}`, {
      name: "X",
      isAdmin: false,
    });
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe("last_admin");
    expect(f.count()).toBe(before);
  });

  test("if writing the lock fails, a warning is logged and the responses stay", async () => {
    const lines: string[] = [];
    const t = testApp({
      logger: pino({ level: "warn" }, { write: (line: string) => lines.push(line) }),
    });
    apps.push(t);
    t.user("lena");
    t.db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_weg");
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await t.app.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Request-Id": "sperre" },
        body: JSON.stringify({ handle: "lena", password: "wrong" }),
      });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([...Array(10).fill(401), 429]);
    const warnings = lines
      .map((line) => JSON.parse(line))
      .filter((line) => line.action === "login.locked");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ level: 40, reqId: "sperre" });
  });
});
