// Audit-Log für Konten, Mitglieder, Tokens, Agenten, Einladungen, Reset-Links und die Sperre der Anmeldung (#206,
// F-75, ADR 0018): je Route eine Szenario-Zeile mit Vorbereitung, Request und den erwarteten Zeilen, gelaufen mit jeder
// Anmeldung, mit der die Route gelingt. Die Sperre über mehrere Tage steht in `audit-login-lock.test.ts`.
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { AUDIT_CATALOG, type AuditAction, auditClassOf } from "@kiste/core";
import { createPasswordReset, createSession } from "@kiste/core/db";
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

/** `public`: ohne Anmeldung (Annahme eines Links, Anmelden). */
type Auth = "admin" | "session" | "public";
// biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
type Body = any;
type Reply = { status: number; body: Body; res: Response };
type Send = (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<Reply>;

/** Eine Zeile von `audit_events`, wie SQLite sie liefert (`details` geparst). */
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
const PASSWORD = "altes-passwort-1";
/**
 * Argon2id-Hash von `PASSWORD`, vorab berechnet (`@node-rs/argon2` ist keine Abhängigkeit des Servers): `last_admin`
 * zählt nur Admins mit Passwort, `t.user()` setzt keines; und der Passwortwechsel braucht ein echtes.
 */
const PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$HO7uSWCV6bZ7HM7vdvKkuQ$v9s2Oysv01OTLXHzSHvpLmabspzJHUgubh4camXoLAU";
const NEW_PASSWORD = "neues-passwort-2";

/**
 * App mit den Projekten `space-boys` und `ziel`, dem globalen Admin `rainer` (Session, Passwort `PASSWORD`), dem Menschen `anna`
 * (Bearbeiterin in `space-boys`) und dem Agenten `comfy-bot`; je ein Client für Admin-Token, Session und ohne
 * Anmeldung. Ohne Menschen (`humans: false`) für den Setup.
 */
async function fixture(options: { humans?: boolean } = {}) {
  const t = testApp();
  apps.push(t);
  const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
  const target = (await t.api("POST", "/projects", { name: "Ziel" })).body;
  const bot = t.agent("comfy-bot");
  const humans = options.humans ?? true;
  const rainer = humans ? t.user("rainer", { isAdmin: true }) : undefined;
  const anna = humans ? t.user("anna", { projects: { "space-boys": "editor" } }) : undefined;
  if (rainer) {
    t.db.$client
      .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .run(PASSWORD_HASH, rainer.id);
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
    session: send(rainer ? { Cookie: rainer.cookie, Origin: TEST_PUBLIC_URL } : {}),
    public: send({}),
  };
  /** Wer in den Zeilen stehen muss, je Anmeldung; ohne Anmeldung gibt das Szenario den Akteur an. */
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
      actor_id: rainer?.id ?? null,
      actor_handle: "rainer",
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
  /** Einladung über das Admin-Token. */
  const invite = async (memberships: { project: string; role: string }[] = []) =>
    ok(await clients.admin("POST", "/invitations", { memberships })) as {
      id: string;
      token: string;
      expiresAt: string;
    };
  /** Zehn falsche Passwörter für `handle`; liefert die Status. */
  const failLogins = async (handle: string, times = 10, headers: Record<string, string> = {}) => {
    const statuses: number[] = [];
    for (let i = 0; i < times; i++) {
      const reply = await clients.public(
        "POST",
        "/auth/login",
        { handle, password: `falsch-${i}` },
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
    rainer: rainer as NonNullable<typeof rainer>,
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

/** Erwartete Zeile: Aktion und Ziel, dazu `details` (genau, ohne Angabe `{}`) und Abweichungen beim Akteur. */
type Expected = {
  action: AuditAction;
  project_id?: string | null;
  target_ref: string;
  target_id?: string;
  details?: Record<string, unknown>;
  via?: "direct" | "account_link";
  /** Akteur, wenn nicht der Client handelt (Annahme eines Links, Sperre). */
  actor?: Partial<Row>;
};

type Scenario = {
  /** Schlüssel in `ROUTE_AUDIT`. */
  route: string;
  name: string;
  /** Anmeldungen, mit denen die Route gelingt. */
  auth: readonly Auth[];
  /** Ohne Menschen anlegen (Setup). */
  fresh?: true;
  // biome-ignore lint/suspicious/noExplicitAny: Jedes Szenario reicht seine eigene Vorbereitung an `run` und `expect`.
  setup?: (f: Fixture) => Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: siehe `setup`.
  run: (f: Fixture, send: Send, ctx: any) => Promise<Reply>;
  // biome-ignore lint/suspicious/noExplicitAny: siehe `setup`.
  expect: (f: Fixture, ctx: any, reply: Reply) => Expected[];
  /** Erwarteter Status des letzten Requests, wenn nicht 2xx (Sperre: 401 bzw. 422). */
  status?: number;
};

const ADMINS: readonly Auth[] = ["admin", "session"];

/** Prüft, dass ein Vorbereitungsschritt gelang, und liefert den Body. */
function ok(reply: Reply): Body {
  expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
  return reply.body;
}

/** Ein Asset „Anker“ mit einer Version in `space-boys` und ein Gast-Link darauf, angelegt von `anna` (Bearbeiterin). */
async function annasShareLink(f: Fixture) {
  const sha256 = await f.upload("hallo", "text/plain");
  const asset = ok(
    await f.clients.admin("POST", "/assets", {
      project: f.project.id,
      name: "Anker",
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
    name: "Ersteinrichtung",
    auth: ["admin"],
    fresh: true,
    run: (_f, send) =>
      send("POST", "/setup", { handle: "erste", name: "Erste", password: "geheim-geheim-12" }),
    expect: (_f, _ctx, reply) => [
      { action: "setup.completed", target_ref: "@erste", target_id: reply.body.id },
    ],
  },
  {
    route: "POST /api/v1/auth/login",
    name: "zehn Fehlversuche sperren einen bestehenden Handle",
    auth: ["public"],
    status: 401,
    run: async (_f, send) => {
      for (let i = 0; i < 9; i++) {
        expect(
          (await send("POST", "/auth/login", { handle: "anna", password: "falsch" })).status,
        ).toBe(401);
      }
      return send("POST", "/auth/login", { handle: "anna", password: "falsch" });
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
    name: "Passwort ändern beendet die anderen Sessions",
    auth: ["session"],
    setup: async (f) => {
      createSession(f.db, f.rainer.id);
      createSession(f.db, f.rainer.id);
    },
    run: (_f, send) =>
      send("POST", "/auth/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }),
    expect: (f) => [
      {
        action: "password.changed",
        target_ref: "@rainer",
        target_id: f.rainer.id,
        details: { endedSessions: 2 },
      },
    ],
  },
  {
    route: "POST /api/v1/auth/password",
    name: "zehn falsche aktuelle Passwörter sperren (derselbe Guard)",
    auth: ["session"],
    status: 422,
    run: async (_f, send) => {
      const change = { currentPassword: "falsch", newPassword: NEW_PASSWORD };
      for (let i = 0; i < 9; i++) {
        expect((await send("POST", "/auth/password", change)).status).toBe(422);
      }
      return send("POST", "/auth/password", change);
    },
    expect: (f) => [
      {
        action: "login.locked",
        target_ref: "@rainer",
        target_id: f.rainer.id,
        details: { lockedUntil: expect.any(String) },
        actor: systemActor,
      },
    ],
  },
  {
    route: "POST /api/v1/tokens",
    name: "eigenes Token: Akteur gleich Besitzer",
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
          ownerHandle: "rainer",
        },
      },
    ],
  },
  {
    route: "POST /api/v1/tokens/:id/revoke",
    name: "eigenes Token widerrufen",
    auth: ["session"],
    setup: async (f) =>
      ok(await f.clients.session("POST", "/tokens", { name: "Alt", scopes: ["read"] })),
    run: (_f, send, token) => send("POST", `/tokens/${token.id}/revoke`),
    expect: (f, token) => [
      {
        action: "token.revoked",
        target_ref: f.prefixOf(token.id),
        target_id: token.id,
        details: { name: "Alt", ownerHandle: "rainer" },
      },
    ],
  },
  {
    route: "POST /api/v1/agents",
    name: "Agent anlegen",
    auth: ADMINS,
    run: (_f, send) => send("POST", "/agents", { handle: "neu-bot", name: "Neu" }),
    expect: (_f, _ctx, reply) => [
      {
        action: "agent.created",
        target_ref: "@neu-bot",
        target_id: reply.body.id,
        details: { name: "Neu" },
      },
    ],
  },
  {
    route: "PATCH /api/v1/agents/:id",
    name: "Agent umbenennen",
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
    name: "Agent deaktivieren: `user.disabled` mit `kind: agent`",
    auth: ADMINS,
    run: (f, send) => send("POST", `/agents/${f.bot.id}/disable`),
    expect: (f) => [
      {
        action: "user.disabled",
        target_ref: "@comfy-bot",
        target_id: f.bot.id,
        details: { kind: "agent", endedSessions: 0, revokedLinks: 0, revokedShareLinks: 0 },
      },
    ],
  },
  {
    route: "POST /api/v1/agents/:id/enable",
    name: "Agent aktivieren",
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
    name: "Token für einen Agenten: Akteur der Admin, Besitzer der Agent",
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
    name: "Token eines Agenten widerrufen",
    auth: ADMINS,
    setup: async (f) => f.token(f.bot.id, { name: "Alt" }),
    run: (f, send, token) => send("POST", `/agents/${f.bot.id}/tokens/${token.id}/revoke`),
    expect: (f, token) => [
      {
        action: "token.revoked",
        target_ref: f.prefixOf(token.id),
        target_id: token.id,
        details: { name: "Alt", ownerHandle: "comfy-bot" },
      },
    ],
  },
  {
    route: "PATCH /api/v1/accounts/:id",
    name: "Name und Admin-Recht: zwei Zeilen",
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
    name: "Admin-Recht entziehen",
    auth: ADMINS,
    setup: async (f) => {
      const otto = f.user("otto", { isAdmin: true });
      f.db.$client
        .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
        .run(PASSWORD_HASH, otto.id);
      return otto;
    },
    run: (_f, send, otto) => send("PATCH", `/accounts/${otto.id}`, { isAdmin: false }),
    expect: (_f, otto) => [
      { action: "user.admin_revoked", target_ref: "@otto", target_id: otto.id },
    ],
  },
  {
    route: "POST /api/v1/accounts/:id/disable",
    name: "Mensch deaktivieren: Sessions, Reset-Links und je Gast-Link eine Zeile",
    auth: ADMINS,
    setup: async (f) => {
      createSession(f.db, f.anna.id);
      createPasswordReset(f.db, { userId: f.anna.id, createdBy: null });
      return annasShareLink(f);
    },
    run: (f, send) => send("POST", `/accounts/${f.anna.id}/disable`),
    expect: (f, { link }) => [
      {
        action: "share_link.revoked",
        project_id: f.project.id,
        target_ref: "space-boys/anker",
        target_id: link.id,
      },
      {
        action: "user.disabled",
        target_ref: "@anna",
        target_id: f.anna.id,
        details: { kind: "human", endedSessions: 2, revokedLinks: 1, revokedShareLinks: 1 },
      },
    ],
  },
  {
    route: "POST /api/v1/accounts/:id/enable",
    name: "Mensch aktivieren",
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
    name: "Reset-Link: widerrufene Tokens und ersetzter Link",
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
    name: "eigenen Namen ändern",
    auth: ["session"],
    run: (_f, send) => send("PATCH", "/auth/me", { name: "Rainer W." }),
    expect: (f) => [
      {
        action: "user.renamed",
        target_ref: "@rainer",
        target_id: f.rainer.id,
        details: { from: "rainer", to: "Rainer W." },
      },
    ],
  },
  {
    route: "POST /api/v1/invitations",
    name: "Einladung ausstellen",
    auth: ADMINS,
    run: (_f, send) =>
      send("POST", "/invitations", {
        note: "Notiz",
        memberships: [
          { project: "space-boys", role: "editor" },
          { project: "ziel", role: "viewer" },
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
    name: "offene Einladung widerrufen",
    auth: ADMINS,
    setup: (f) => f.invite(),
    run: (_f, send, invitation) => send("POST", `/invitations/${invitation.id}/revoke`),
    expect: (_f, invitation) => [
      { action: "invitation.revoked", target_ref: invitation.id, target_id: invitation.id },
    ],
  },
  {
    route: "POST /api/v1/share-links",
    name: "Gast-Link anlegen: Version und Ablauf, nie Token oder Etikett",
    auth: ["session"],
    setup: async (f) => {
      const sha256 = await f.upload("hallo", "text/plain");
      return ok(
        await f.clients.admin("POST", "/assets", {
          project: f.project.id,
          name: "Anker",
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
        target_ref: "space-boys/anker",
        target_id: reply.body.id,
        details: { versionNumber: 1, expiresAt: reply.body.expiresAt },
      },
    ],
  },
  {
    route: "POST /api/v1/share-links/:id/revoke",
    name: "fremden Gast-Link widerrufen (globaler Admin)",
    auth: ["session"],
    setup: (f) => annasShareLink(f),
    run: (_f, send, { link }) => send("POST", `/share-links/${link.id}/revoke`),
    expect: (f, { link }) => [
      {
        action: "share_link.revoked",
        project_id: f.project.id,
        target_ref: "space-boys/anker",
        target_id: link.id,
      },
    ],
  },
  {
    route: "POST /api/v1/account-links/redeem",
    name: "Einladung annehmen: Konto, Einladung, Mitgliedschaften",
    auth: ["public"],
    setup: (f) =>
      f.invite([
        { project: "space-boys", role: "editor" },
        { project: "ziel", role: "viewer" },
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
    name: "Reset-Link einlösen: das Konto handelt",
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
    name: "Mitglied hinzufügen",
    auth: ADMINS,
    setup: async (f) => f.user("mia", { projects: { ziel: "viewer" } }),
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
    name: "Rolle ändern",
    auth: ADMINS,
    run: (f, send) =>
      send("PATCH", `/projects/space-boys/members/${f.anna.id}`, { role: "viewer" }),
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
    name: "Mitglied entfernen",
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

/** Ein Lauf: frische Fixture, Vorbereitung, Request mit Request-ID; liefert die neuen Zeilen. */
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

describe("Szenarien je Route", () => {
  for (const scenario of SCENARIOS) {
    for (const auth of scenario.auth) {
      test(`${scenario.route} (${scenario.name}) mit ${auth}`, async () => {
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
          // Ereignisse ohne Aufbewahrungsgrenze (Standard), Zugriffe (`login.locked`) mit.
          if (auditClassOf(want.action) === "access") expect(row.expires_at).not.toBeNull();
          else expect(row.expires_at).toBeNull();
        });
        for (const row of rows) {
          expect(actionsOf(ROUTE_AUDIT.get(scenario.route)), scenario.route).toContain(row.action);
        }
      });
    }
  }

  test("zu jeder Route mit Aktionen der Klasse Sicherheit und zu `login.locked` gibt es ein Szenario", () => {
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

describe("No-ops schweigen", () => {
  test("widerrufenes Token, Zustand schon erreicht, gleicher Name, gleiche Rolle, Admin-Flag unverändert", async () => {
    const f = await fixture();
    const own = ok(await f.clients.session("POST", "/tokens", { name: "Alt", scopes: ["read"] }));
    ok(await f.clients.session("POST", `/tokens/${own.id}/revoke`));
    const botToken = f.token(f.bot.id);
    ok(await f.clients.admin("POST", `/agents/${f.bot.id}/tokens/${botToken.id}/revoke`));
    ok(await f.clients.admin("POST", `/agents/${f.bot.id}/disable`));
    ok(await f.clients.admin("POST", `/accounts/${f.anna.id}/disable`));
    const before = f.count();
    const steps: [string, () => Promise<Reply>][] = [
      ["Token nochmals widerrufen", () => f.clients.session("POST", `/tokens/${own.id}/revoke`)],
      [
        "Agenten-Token nochmals widerrufen",
        () => f.clients.admin("POST", `/agents/${f.bot.id}/tokens/${botToken.id}/revoke`),
      ],
      ["Agent schon deaktiviert", () => f.clients.admin("POST", `/agents/${f.bot.id}/disable`)],
      ["Mensch schon deaktiviert", () => f.clients.admin("POST", `/accounts/${f.anna.id}/disable`)],
      ["Mensch schon aktiv", () => f.clients.admin("POST", `/accounts/${f.rainer.id}/enable`)],
      [
        "Agent: gleicher Name",
        () => f.clients.admin("PATCH", `/agents/${f.bot.id}`, { name: "comfy-bot" }),
      ],
      ["eigener Name gleich", () => f.clients.session("PATCH", "/auth/me", { name: "rainer" })],
      [
        "Konto: gleicher Name, Admin-Flag unverändert",
        () =>
          f.clients.admin("PATCH", `/accounts/${f.rainer.id}`, { name: "rainer", isAdmin: true }),
      ],
      [
        "gleiche Rolle",
        () =>
          f.clients.admin("PATCH", `/projects/space-boys/members/${f.anna.id}`, { role: "editor" }),
      ],
    ];
    for (const [name, step] of steps) {
      const reply = await step();
      expect(reply.status, `${name}: ${JSON.stringify(reply.body)}`).toBe(200);
    }
    expect(f.count()).toBe(before);
    // Der Agent ist noch deaktiviert, also auch nach dem zweiten Aktivieren genau eine Zeile.
    ok(await f.clients.admin("POST", `/agents/${f.bot.id}/enable`));
    ok(await f.clients.admin("POST", `/agents/${f.bot.id}/enable`));
    expect(
      f
        .rows()
        .slice(before)
        .map((r) => r.action),
    ).toEqual(["user.enabled"]);
  });

  test("abgelaufene, benutzte und widerrufene Einladung widerrufen schreibt nichts", async () => {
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

describe("Sicherheit: Geheimnisse", () => {
  test("weder Token noch SHA-256, Link-Token oder Passwort stehen in einer Spalte; Präfix genau 8 Zeichen", async () => {
    const f = await fixture({ humans: false });
    const before = f.count();
    const setupPassword = "setup-passwort-123";
    const setup = await f.clients.admin("POST", "/setup", {
      handle: "erste",
      name: "Erste",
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
    const own = ok(await session("POST", "/tokens", { name: "Eigen", scopes: ["read"] }));
    const agentToken = ok(
      await f.clients.admin("POST", `/agents/${f.bot.id}/tokens`, {
        name: "Bot",
        scopes: ["read"],
      }),
    );
    const invitation = await f.invite([{ project: "space-boys", role: "viewer" }]);
    const invitePassword = "einladung-passwort-1";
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
    const resetPassword = "reset-passwort-12345";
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

describe("Sicherheit: fail closed", () => {
  /** Inhalt aller Tabellen außer Schlüsseln und Jobs, Sessions eingeschlossen. */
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

  test("POST /tokens: 500, kein Token", async () => {
    const f = await fixture();
    breakTable(f);
    const before = snapshot(f);
    const reply = await f.clients.session("POST", "/tokens", { name: "X", scopes: ["read"] });
    expect(reply.status).toBe(500);
    expect(snapshot(f)).toEqual(before);
  });

  test("Annahme einer Einladung: 500, kein Konto, keine Mitgliedschaft, der Link bleibt gültig", async () => {
    const f = await fixture();
    const invitation = await f.invite([{ project: "space-boys", role: "editor" }]);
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

  test("POST /accounts/{id}/disable: 500, aktiv, Sessions bestehen", async () => {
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

describe("Annahme einer Einladung", () => {
  test("vergebener Handle: keine Zeile, der Link bleibt gültig; danach alles in einem Request mit dem Konto als Akteur", async () => {
    const f = await fixture();
    const invitation = await f.invite([{ project: "space-boys", role: "viewer" }]);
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

describe("Sicherheit: Fehlversuche und Müll", () => {
  test("ein falsches Passwort, 403, ungültige Signatur und ungültige Links schreiben nichts", async () => {
    const f = await fixture();
    const agentToken = f.token(f.bot.id);
    const before = f.count();
    const checks: [string, () => Promise<Reply>, number][] = [
      [
        "falsches Passwort",
        () => f.clients.public("POST", "/auth/login", { handle: "anna", password: "x" }),
        401,
      ],
      [
        "Token verwaltet keine Tokens",
        () => agentToken.request("POST", "/tokens", { name: "X", scopes: ["read"] }),
        403,
      ],
      [
        "Agent ist kein Admin",
        () => agentToken.request("POST", `/accounts/${f.anna.id}/disable`),
        403,
      ],
      [
        "Bearbeiterin ist keine Projekt-Admin",
        () => f.anna.request("DELETE", `/projects/space-boys/members/${f.anna.id}`),
        403,
      ],
      ["ungültige Signatur", () => f.clients.public("GET", "/downloads/x?sig=x&exp=1"), 403],
      [
        "ungültiger Link",
        () =>
          f.clients.public("POST", "/account-links/redeem", {
            token: "inv_x",
            password: NEW_PASSWORD,
          }),
        404,
      ],
      [
        "falsches Admin-Token",
        () =>
          f.clients.public(
            "POST",
            "/agents",
            { handle: "x", name: "x" },
            { Authorization: "Bearer falsch" },
          ),
        401,
      ],
    ];
    for (const [name, check, status] of checks) {
      expect((await check()).status, name).toBe(status);
    }
    expect(f.count()).toBe(before);
  });

  test("elf Fehlversuche mit einem unbekannten Handle schreiben nichts, die Antworten bleiben 401 und dann 429", async () => {
    const f = await fixture();
    const before = f.count();
    const statuses = await f.failLogins("niemand", 11);
    expect(statuses).toEqual([...Array(10).fill(401), 429]);
    expect(f.count()).toBe(before);
  });

  test("die Sperre eines deaktivierten Menschen kommt ins Protokoll; der elfte Versuch schreibt nichts", async () => {
    const f = await fixture();
    ok(await f.clients.admin("POST", `/accounts/${f.anna.id}/disable`));
    const before = f.count();
    expect(await f.failLogins("anna", 12)).toEqual([...Array(10).fill(401), 429, 429]);
    const rows = f.rows().slice(before);
    expect(rows.map((r) => [r.action, r.target_id, r.count])).toEqual([
      ["login.locked", f.anna.id, 1],
    ]);
  });

  test("Login und Passwortwechsel zählen zum selben Guard: eine Sperre, eine Zeile", async () => {
    const f = await fixture();
    const before = f.count();
    expect(await f.failLogins("rainer", 5)).toEqual(Array(5).fill(401));
    const change = { currentPassword: "falsch", newPassword: NEW_PASSWORD };
    for (let i = 0; i < 5; i++) {
      expect((await f.clients.session("POST", "/auth/password", change)).status).toBe(422);
    }
    expect((await f.clients.session("POST", "/auth/password", change)).status).toBe(429);
    expect(await f.failLogins("rainer", 1)).toEqual([429]);
    expect(
      f
        .rows()
        .slice(before)
        .map((r) => [r.action, r.auth, r.target_id]),
    ).toEqual([["login.locked", "system", f.rainer.id]]);
  });

  test("scheitert `last_admin`, bleibt auch der Name und es entsteht keine Zeile", async () => {
    const f = await fixture();
    const before = f.count();
    const reply = await f.clients.admin("PATCH", `/accounts/${f.rainer.id}`, {
      name: "X",
      isAdmin: false,
    });
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe("last_admin");
    expect(f.count()).toBe(before);
  });

  test("schlägt das Schreiben der Sperre fehl, wird gewarnt und die Antworten bleiben", async () => {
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
        body: JSON.stringify({ handle: "lena", password: "falsch" }),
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
