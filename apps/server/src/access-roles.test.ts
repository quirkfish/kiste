// Mindestrollen je Route (F-72, ADR 0016, #177): jede Route der Scope-Tabelle gegen jeden Akteur, geprüft an einem
// Orakel, das die Tabelle nicht benutzt; dazu die Ausnahmen der Leiter (Projektverwaltung, Verschieben, Moderation,
// Projekte anlegen), die Handler-Stellen mit Projekt im Body und die Wiederholung mit `Idempotency-Key`.
import { minRole, type ProjectRole, type TokenScope } from "@kiste/core";
import { getProject, owningProjectId, removeMember, schema } from "@kiste/core/db";
import { describe, expect, test } from "vitest";
import { pathObject } from "./access.ts";
import { HINTS } from "./mcp-tools.ts";
import { ROUTE_ACCESS } from "./scopes.ts";
import { requestFor, TEST_PUBLIC_URL, testApp } from "./testing.ts";

type Client = {
  // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
  request: (method: string, path: string, body?: unknown) => Promise<any>;
};
type App = ReturnType<typeof testApp>;

// ---------------------------------------------------------------- Orakel

/**
 * Das Orakel: Mindestrolle aus dem Scope als Literal (die Rollenleiter ist die Scope-Leiter) und eine kleine, bewusst
 * gepflegte Liste der Abweichungen. Es benutzt weder `minRole` noch das Feld `role` der Tabelle.
 */
const RANK = { viewer: 0, commenter: 1, editor: 2, project_admin: 3 } as const;
const SCOPE_ROLE = { read: "viewer", comment: "commenter", write: "editor" } as const;
const EXCEPTIONS: Record<string, ProjectRole> = {
  "PATCH /api/v1/projects/:project": "project_admin",
  "POST /api/v1/projects/:project/archive": "project_admin",
  "POST /api/v1/projects/:project/unarchive": "project_admin",
  // Mitglieder verwalten, auch die Liste (#186).
  "GET /api/v1/projects/:project/members": "project_admin",
  "POST /api/v1/projects/:project/members": "project_admin",
  "PATCH /api/v1/projects/:project/members/:userId": "project_admin",
  "DELETE /api/v1/projects/:project/members/:userId": "project_admin",
  // Die Quelle; im Ziel genügt Bearbeiter (Handler).
  "POST /api/v1/assets/:id/move": "project_admin",
  // Vorzeitig endgültig löschen (ADR 0024).
  "DELETE /api/v1/assets/:id": "project_admin",
  // Einen Verbraucher abmelden (ADR 0026).
  "DELETE /api/v1/projects/:project/consumers/:consumer": "project_admin",
  // Eigene ab Kommentator; ob ein fremder geht, entscheidet die Moderation im Core.
  "PATCH /api/v1/comments/:id": "commenter",
  "DELETE /api/v1/comments/:id": "commenter",
  // Die Gast-Links eines Assets: lesend, aber nur für die, die sie auch anlegen dürfen (ADR 0019).
  "GET /api/v1/assets/:id/share-links": "editor",
};
const atLeast = (role: ProjectRole, required: ProjectRole) => RANK[role] >= RANK[required];
function oracle(key: string, scopes: readonly TokenScope[]): ProjectRole {
  return (
    EXCEPTIONS[key] ??
    scopes
      .map((scope) => SCOPE_ROLE[scope])
      .reduce<ProjectRole>((max, role) => (atLeast(role, max) ? role : max), "viewer")
  );
}

/**
 * Lesend heißt hier `GET`. Bewusst gepflegte Ausnahmen (lesend über Betrachter, nicht-lesend unter Kommentator), je
 * mit Grund.
 */
const PLAUSIBLE_EXCEPTIONS: string[] = [
  // Ein POST, der nur eine Download-URL ausstellt: lesend, also Betrachter.
  "POST /api/v1/download-urls",
  // Die Mitgliederliste nennt Rolle und Deaktivierung der anderen: Verwaltung, also Projekt-Admin.
  "GET /api/v1/projects/:project/members",
  // Die Gast-Links eines Assets nennen öffentliche Zugänge: wer sie anlegen darf, also Bearbeiter (ADR 0019).
  "GET /api/v1/assets/:id/share-links",
  // Die Marke „gesehen bis“ schreibt nur den eigenen Anzeigezustand: jede Rolle ab Betrachter (ADR 0025).
  "PUT /api/v1/projects/:project/seen",
];

/** Routen mit Projektregel, die nie mit einem Token gehen (`noToken`), unabhängig von der Tabelle gepflegt. */
const NO_TOKEN_PATH = [
  "GET /api/v1/projects/:project/members",
  "POST /api/v1/projects/:project/members",
  "PATCH /api/v1/projects/:project/members/:userId",
  "DELETE /api/v1/projects/:project/members/:userId",
  // Gast-Links (ADR 0019): die Liste mit Pfadregel, Anlegen und Widerrufen mit Projekt aus Body bzw. Link-Zeile.
  "GET /api/v1/assets/:id/share-links",
  "POST /api/v1/share-links",
  "POST /api/v1/share-links/:id/revoke",
  // Papierkorb (ADR 0024): Agenten schlagen nur vor.
  "POST /api/v1/assets/:id/trash",
  "POST /api/v1/assets/:id/restore",
  "DELETE /api/v1/assets/:id",
  // Aufräumen je Zustand (ADR 0027): wie der Papierkorb.
  "POST /api/v1/projects/:project/cast/trash",
  // Einen Verbraucher abmelden (ADR 0026): Projekt-Admin per Anmeldung.
  "DELETE /api/v1/projects/:project/consumers/:consumer",
  // Marke „gesehen bis“ (ADR 0025): persönlicher Anzeigezustand, nur mit Anmeldung.
  "PUT /api/v1/projects/:project/seen",
];
/** Token-Akteure der Matrix, die nicht das Admin-Token sind; keines ist ein Agenten-Token ohne Projektbeschränkung. */
const TOKENS: readonly string[] = ["editorToken", "projectAdminToken", "agentToken"];

/**
 * Routen, die von den API-Tokens nur die von Agenten ohne Projektbeschränkung nehmen (`tokens: "unrestricted-agent"`,
 * ADR 0020), unabhängig von der Tabelle gepflegt. Sie haben kein Projekt und keine Boden-Regel: Von Sessions und
 * Admin-Token lässt die Route nur globale Admins durch (jede andere Session 403 `admin_required`).
 */
const UNRESTRICTED_AGENT_ONLY = ["POST /api/v1/projects"];

/**
 * Routen ohne Projekt im Pfad, die keine Boden-Regel tragen, mit Grund. `ANY_ACTOR`: dauerhaft; was ein Akteur sieht,
 * bestimmt die Domänenlogik (#184), abgewiesen wird keiner.
 */
const ANY_ACTOR = ["GET /api/v1/users"];

/**
 * Wer durch eine `no-token`-Route kommt: `admin` (globaler Admin per Session und Admin-Token; jede andere Session 403
 * `admin_required`), `session` (jede Session, auch ohne Mitgliedschaft; das Admin-Token 403 `forbidden`), `admin-token`
 * (nur das Admin-Token; jede Session 403 `forbidden`). Sitzt die Prüfung im Handler (`session`, `admin-token`), also
 * nach der Validierung, trägt der Eintrag einen minimal gültigen Body.
 */
const NO_TOKEN_WHO: Record<string, { who: "admin" | "session" | "admin-token"; body?: unknown }> = {
  "POST /api/v1/setup": {
    who: "admin-token",
    body: { handle: "erste", name: "Erste", password: "ein-langes-passwort-123" },
  },
  "POST /api/v1/auth/password": {
    who: "session",
    body: { currentPassword: "falsch", newPassword: "ein-langes-passwort-123" },
  },
  "GET /api/v1/tokens": { who: "session" },
  "POST /api/v1/tokens": { who: "session", body: { name: "Laptop", scopes: ["read"] } },
  "POST /api/v1/tokens/:id/revoke": { who: "session" },
  "GET /api/v1/agents": { who: "admin" },
  "POST /api/v1/agents": { who: "admin" },
  "PATCH /api/v1/agents/:id": { who: "admin" },
  "POST /api/v1/agents/:id/disable": { who: "admin" },
  "POST /api/v1/agents/:id/enable": { who: "admin" },
  "GET /api/v1/agents/:id/tokens": { who: "admin" },
  "POST /api/v1/agents/:id/tokens": { who: "admin" },
  "POST /api/v1/agents/:id/tokens/:tokenId/revoke": { who: "admin" },
  "GET /api/v1/audit": { who: "admin" },
  "GET /api/v1/accounts": { who: "admin" },
  "PATCH /api/v1/accounts/:id": { who: "admin" },
  "POST /api/v1/accounts/:id/disable": { who: "admin" },
  "POST /api/v1/accounts/:id/enable": { who: "admin" },
  "POST /api/v1/accounts/:id/password-reset": { who: "admin" },
  "PATCH /api/v1/auth/me": { who: "session", body: { name: "Neuer Name" } },
  "GET /api/v1/invitations": { who: "admin" },
  "POST /api/v1/invitations": { who: "admin" },
  "POST /api/v1/invitations/:id/revoke": { who: "admin" },
};

const entries = [...ROUTE_ACCESS].flatMap(([key, access]) =>
  typeof access === "object" ? [{ key, access }] : [],
);
const noTokenRoutes = [...ROUTE_ACCESS].filter(([, a]) => a === "no-token").map(([key]) => key);
const isReading = (key: string) => key.startsWith("GET ");

describe("Tabelle und Orakel", () => {
  test("jede Zeile der Tabelle hat die Mindestrolle des Orakels", () => {
    const differ = entries
      .map(({ key, access }) => ({
        key,
        table: access.role ?? minRole(access.scopes),
        oracle: oracle(key, access.scopes),
      }))
      .filter((row) => row.table !== row.oracle);
    expect(
      differ,
      "Eintrag in ROUTE_ACCESS falsch gesetzt oder EXCEPTIONS in access-roles.test.ts nicht nachgezogen",
    ).toEqual([]);
    // Jede Abweichung des Orakels gibt es als Route.
    for (const key of Object.keys(EXCEPTIONS)) expect(ROUTE_ACCESS.has(key), key).toBe(true);
  });

  test("plausibel: kein nicht-lesender Eintrag unter Kommentator, kein lesender über Betrachter", () => {
    const odd = entries
      .filter(({ key, access }) => {
        const role = access.role ?? minRole(access.scopes);
        return isReading(key) ? role !== "viewer" : !atLeast(role, "commenter");
      })
      .map(({ key }) => key);
    expect(odd.sort()).toEqual([...PLAUSIBLE_EXCEPTIONS].sort());
  });

  test("Routen ohne Projekt: jede steht in ANY_ACTOR oder trägt `floor`, und umgekehrt", () => {
    const none = entries.filter(({ access }) => access.project === "none");
    const unlisted = none
      .filter(
        ({ key, access }) =>
          !access.floor && !ANY_ACTOR.includes(key) && !UNRESTRICTED_AGENT_ONLY.includes(key),
      )
      .map(({ key }) => key);
    expect(
      unlisted,
      "Neue Route mit Projektregel `none`: `floor: true` setzen oder mit Grund in ANY_ACTOR (access-roles.test.ts) eintragen",
    ).toEqual([]);
    for (const key of UNRESTRICTED_AGENT_ONLY) {
      const access = ROUTE_ACCESS.get(key);
      expect(typeof access === "object" && access.project === "none" && !access.floor, key).toBe(
        true,
      );
    }
    for (const key of ANY_ACTOR) {
      const access = ROUTE_ACCESS.get(key);
      expect(typeof access === "object" && access.project === "none" && !access.floor, key).toBe(
        true,
      );
    }
    // Die Boden-Regel tragen die Routen mit Projekt im Body oder in der Link-Zeile und die Dateien und Uploads ohne
    // Projekt (#178).
    expect(
      entries
        .filter(({ access }) => access.floor)
        .map(({ key }) => key)
        .sort(),
    ).toEqual(
      [
        "POST /api/v1/assets",
        "POST /api/v1/upload-intents",
        "POST /api/v1/share-links",
        "POST /api/v1/share-links/:id/revoke",
        "GET /api/v1/blobs/:sha256",
        "PUT /api/v1/blobs",
        "ALL /api/v1/uploads",
        "ALL /api/v1/uploads/*",
      ].sort(),
    );
  });

  test("`tokens: unrestricted-agent` steht genau an den Routen in UNRESTRICTED_AGENT_ONLY", () => {
    expect(
      entries
        .filter(({ access }) => access.tokens === "unrestricted-agent")
        .map(({ key }) => key)
        .sort(),
      "Neue Route mit `tokens`: in UNRESTRICTED_AGENT_ONLY (access-roles.test.ts) eintragen",
    ).toEqual([...UNRESTRICTED_AGENT_ONLY].sort());
  });

  test("`noToken` steht genau an den Routen in NO_TOKEN_PATH", () => {
    expect(
      entries
        .filter(({ access }) => access.noToken)
        .map(({ key }) => key)
        .sort(),
      "Neue Route mit `noToken`: in NO_TOKEN_PATH (access-roles.test.ts) eintragen",
    ).toEqual([...NO_TOKEN_PATH].sort());
  });

  test("jede `no-token`-Route steht in NO_TOKEN_WHO und umgekehrt", () => {
    expect(
      noTokenRoutes.filter((key) => !(key in NO_TOKEN_WHO)),
      "Neue `no-token`-Route: in NO_TOKEN_WHO (access-roles.test.ts) mit `admin`, `session` oder `admin-token` eintragen, bei einer Prüfung im Handler mit minimal gültigem Body",
    ).toEqual([]);
    expect(Object.keys(NO_TOKEN_WHO).filter((key) => !noTokenRoutes.includes(key))).toEqual([]);
  });
});

// ---------------------------------------------------------------- Akteure

const ACTORS = [
  "none",
  "viewer",
  "commenter",
  "editor",
  "projectAdmin",
  "adminB",
  "globalAdmin",
  "adminToken",
  "editorToken",
  "projectAdminToken",
  "agentToken",
] as const;
type ActorName = (typeof ACTORS)[number];

/**
 * Was ein Akteur in A ist (die Erwartung, ohne Tabelle): unsichtbar, alles, oder eine wirksame Rolle samt der Rolle
 * vor der Obergrenze eines Tokens. Ein Token wirkt höchstens als Bearbeiter.
 */
const IN_A: Record<ActorName, "invisible" | "all" | { role: ProjectRole; uncapped: ProjectRole }> =
  {
    none: "invisible",
    viewer: { role: "viewer", uncapped: "viewer" },
    commenter: { role: "commenter", uncapped: "commenter" },
    editor: { role: "editor", uncapped: "editor" },
    projectAdmin: { role: "project_admin", uncapped: "project_admin" },
    adminB: "invisible",
    globalAdmin: "all",
    adminToken: "all",
    editorToken: { role: "editor", uncapped: "editor" },
    projectAdminToken: { role: "editor", uncapped: "project_admin" },
    agentToken: { role: "editor", uncapped: "editor" },
  };
/**
 * Die beste Rolle eines Akteurs über alle Projekte (Boden-Regel, nicht je Projekt): keine, alles, oder die wirksame
 * Rolle samt der vor der Obergrenze eines Tokens. `adminB` ist nur in B etwas.
 */
const ANYWHERE: Record<ActorName, "none" | "all" | { role: ProjectRole; uncapped: ProjectRole }> = {
  none: "none",
  viewer: { role: "viewer", uncapped: "viewer" },
  commenter: { role: "commenter", uncapped: "commenter" },
  editor: { role: "editor", uncapped: "editor" },
  projectAdmin: { role: "project_admin", uncapped: "project_admin" },
  adminB: { role: "project_admin", uncapped: "project_admin" },
  globalAdmin: "all",
  adminToken: "all",
  editorToken: { role: "editor", uncapped: "editor" },
  projectAdminToken: { role: "editor", uncapped: "project_admin" },
  agentToken: { role: "editor", uncapped: "editor" },
};

const DENIED = [
  "insufficient_scope",
  "token_not_allowed",
  "insufficient_role",
  "route_not_registered",
];

async function seed() {
  const t = testApp();
  const a = (await t.api("POST", "/projects", { name: "A" })).body;
  const b = (await t.api("POST", "/projects", { name: "B" })).body;
  const sha = await t.upload("hallo", "text/plain");
  const files = [{ path: "a.txt", sha256: sha, role: "main" }];
  const humans = {
    none: t.user("nora"),
    viewer: t.user("vera", { projects: { [a.id]: "viewer" } }),
    commenter: t.user("conny", { projects: { [a.id]: "commenter" } }),
    editor: t.user("ed", { projects: { [a.id]: "editor" } }),
    projectAdmin: t.user("pia", { projects: { [a.id]: "project_admin" } }),
    adminB: t.user("bea", { projects: { [b.id]: "project_admin" } }),
    globalAdmin: t.user("rainer", { isAdmin: true }),
  };
  const bot = t.agent("comfy-bot");
  const actors: Record<ActorName, Client> = {
    ...humans,
    adminToken: { request: t.api },
    editorToken: t.token(humans.editor.id),
    projectAdminToken: t.token(humans.projectAdmin.id),
    agentToken: t.token(bot.id, { projects: [a.id] }),
  };
  let n = 0;
  /** Neue Objekte in A; ein Kommentar von `author`, wenn er kommentieren darf, sonst vom Admin-Token. */
  async function objects(author: Client = actors.adminToken) {
    n++;
    const asset = (
      await t.api("POST", "/assets", { project: a.slug, name: `Asset ${n}`, version: { files } })
    ).body;
    const set = (await t.api("POST", `/projects/${a.slug}/candidate-sets`, { name: `Lauf ${n}` }))
      .body;
    await t.api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: [{ files }] });
    const comment = (
      await author.request("POST", `/assets/${asset.id}/comments`, { body: `Hallo ${n}` })
    ).body;
    if (!comment?.id) throw new Error(`Kommentar nicht angelegt: ${JSON.stringify(comment)}`);
    return {
      project: a.slug,
      asset: asset.id,
      candidate_set: set.id,
      comment: comment.id,
    } as Record<string, string>;
  }
  return { ...t, a, b, files, humans, actors, objects };
}

/** Alle Tabellen außer denen, die jede Anfrage berührt (Sessions verlängern sich, Tokens merken die letzte Nutzung). */
function snapshot(t: App) {
  const tables = t.db.$client
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('sessions', 'api_tokens') ORDER BY name",
    )
    .all() as { name: string }[];
  return JSON.stringify(
    tables.map(({ name }) => [name, t.db.$client.prepare(`SELECT * FROM "${name}"`).all()]),
  );
}

// ---------------------------------------------------------------- Matrix

describe("Matrix: Route mal Akteur", () => {
  const pathRoutes = entries.filter(({ access }) => access.project === "path");

  test.each(pathRoutes.map(({ key }) => [key]))("%s", async (key) => {
    const access = ROUTE_ACCESS.get(key);
    if (typeof access !== "object") throw new Error(key);
    const required = oracle(key, access.scopes);
    const { kind, notFound } = pathObject(key.split(" ")[1] ?? "");
    const s = await seed();
    const shared = await s.objects();
    const passed: Partial<Record<ActorName, boolean>> = {};

    for (const name of ACTORS) {
      const expected = IN_A[name];
      const client = s.actors[name];
      const label = `${key} als ${name}`;
      if (expected === "invisible") {
        // Dieselbe Antwort wie für ein unbekanntes Objekt.
        const probe = requestFor(key, shared[kind]);
        const unknown = requestFor(key, "gibts-nicht");
        const res = await client.request(probe.method, probe.path, probe.body);
        const other = await client.request(unknown.method, unknown.path, unknown.body);
        expect([res.status, res.body], label).toEqual([404, other.body]);
        expect(res.body.error.message, label).toBe(notFound);
        passed[name] = false;
        continue;
      }
      if (NO_TOKEN_PATH.includes(key) && TOKENS.includes(name)) {
        // Nie mit einem Token: 403 vor Scope und Rolle, ohne Nebenwirkung.
        const probe = requestFor(key, shared[kind]);
        const before = snapshot(s);
        const res = await client.request(probe.method, probe.path, probe.body);
        expect([res.status, res.body?.error?.code], label).toEqual([403, "token_not_allowed"]);
        expect(snapshot(s), `${label}: Nebenwirkung trotz 403`).toBe(before);
        passed[name] = false;
        continue;
      }
      if (expected !== "all" && !atLeast(expected.role, required)) {
        // Unter der Mindestrolle: 403 ohne Nebenwirkung, mit der nötigen Rolle (und der Obergrenze eines Tokens).
        const probe = requestFor(key, shared[kind]);
        const before = snapshot(s);
        const res = await client.request(probe.method, probe.path, probe.body);
        expect([res.status, res.body?.error?.code], label).toEqual([403, "insufficient_role"]);
        expect(res.body.error.details, label).toEqual({
          required,
          role: expected.role,
          ...(atLeast(expected.uncapped, required) ? { limitedBy: "token" } : {}),
        });
        expect(snapshot(s), `${label}: Nebenwirkung trotz 403`).toBe(before);
        passed[name] = false;
        continue;
      }
      // Mindestrolle oder mehr: keine Abweisung, mit eigenen Objekten (ein eigener Kommentar, wo er kommentieren darf).
      const author = expected === "all" || atLeast(expected.role, "commenter") ? client : undefined;
      const own = await s.objects(author);
      const probe = requestFor(key, own[kind]);
      const res = await client.request(probe.method, probe.path, probe.body);
      expect(DENIED, `${label}: ${JSON.stringify(res.body)}`).not.toContain(res.body?.error?.code);
      expect(res.body?.error?.message, label).not.toBe(notFound);
      passed[name] = true;
    }

    // Monotonie: Besteht eine Rolle, bestehen alle höheren.
    const ladder = (["viewer", "commenter", "editor", "projectAdmin"] as const).map(
      (name) => passed[name],
    );
    expect(ladder.indexOf(true) === -1 || ladder.slice(ladder.indexOf(true)).every(Boolean)).toBe(
      true,
    );
    // Ein Token mit allen Scopes verhält sich wie die Session derselben Rolle bis Bearbeiter, darüber nicht; an
    // `noToken`-Routen kommt es nie durch.
    const tokenPasses = NO_TOKEN_PATH.includes(key) ? false : passed.editor;
    expect(passed.editorToken).toBe(tokenPasses);
    expect(passed.projectAdminToken).toBe(tokenPasses);
  });

  test("Routen ohne Projekt im Pfad: die Boden-Regel, wo sie steht; sonst weist niemand ab", async () => {
    const s = await seed();
    const others = entries.filter(({ access }) => access.project !== "path");
    for (const { key, access } of others) {
      const required = oracle(key, access.scopes);
      const probe = requestFor(key);
      for (const name of ACTORS) {
        const res = await s.actors[name].request(probe.method, probe.path, probe.body);
        const code = res.body?.error?.code;
        const label = `${key} als ${name}`;
        const best = ANYWHERE[name];
        const below = best === "none" || (best !== "all" && !atLeast(best.role, required));
        if (NO_TOKEN_PATH.includes(key) && TOKENS.includes(name)) {
          // Nie mit einem Token: 403 vor Scope und Boden-Regel (Gast-Links, ADR 0019).
          expect([res.status, code], label).toEqual([403, "token_not_allowed"]);
        } else if (UNRESTRICTED_AGENT_ONLY.includes(key)) {
          // Kein Token der Matrix reicht in alle Projekte: 403 vor dem Scope. Von den Sessions nur globale Admins.
          const want = TOKENS.includes(name)
            ? "token_not_allowed"
            : name === "globalAdmin" || name === "adminToken"
              ? "durch"
              : "admin_required";
          expect(res.status === 403 ? code : "durch", label).toBe(want);
        } else if (access.floor && below) {
          expect([res.status, code], label).toEqual([403, "insufficient_role"]);
          expect(res.body.error.details, label).toEqual({
            required,
            role: best === "none" ? null : best.role,
            ...(best !== "none" && atLeast(best.uncapped, required) ? { limitedBy: "token" } : {}),
          });
        } else {
          expect(DENIED, `${label}: ${JSON.stringify(res.body)}`).not.toContain(code);
        }
      }
    }
  });

  test("no-token-Routen: wer durchkommt, nach NO_TOKEN_WHO; kein Token kommt durch", async () => {
    const s = await seed();
    const rainerToken = s.token(s.humans.globalAdmin.id);
    for (const key of noTokenRoutes) {
      const { who, body } = NO_TOKEN_WHO[key] ?? { who: "admin" };
      const probe = requestFor(key);
      const send = (client: Client) =>
        client.request(probe.method, probe.path, probe.method === "GET" ? undefined : (body ?? {}));
      const code = async (client: Client) => {
        const res = await send(client);
        return res.status === 403 ? res.body.error.code : "durch";
      };
      for (const token of [
        s.actors.editorToken,
        s.actors.projectAdminToken,
        s.actors.agentToken,
        rainerToken,
      ]) {
        expect(await code(token), `${key} mit Token`).toBe("token_not_allowed");
      }
      const expected: Record<string, string> = {
        viewer: who === "admin" ? "admin_required" : who === "admin-token" ? "forbidden" : "durch",
        projectAdmin:
          who === "admin" ? "admin_required" : who === "admin-token" ? "forbidden" : "durch",
        globalAdmin: who === "admin-token" ? "forbidden" : "durch",
        adminToken: who === "session" ? "forbidden" : "durch",
      };
      for (const [name, want] of Object.entries(expected)) {
        expect(await code(s.actors[name as ActorName]), `${key} als ${name}`).toBe(want);
      }
    }
  });
});

// ---------------------------------------------------------------- Ausnahmen der Leiter

/** Ein Request mit `Idempotency-Key`, als Session (Cookie) oder mit Bearer-Token; liefert auch die Header. */
async function keyed(
  t: App,
  who: { cookie: string } | { token: string },
  method: string,
  path: string,
  body: unknown,
  key: string,
) {
  const auth: Record<string, string> =
    "cookie" in who
      ? { Cookie: who.cookie, Origin: TEST_PUBLIC_URL }
      : { Authorization: `Bearer ${who.token}` };
  const res = await t.app.request(`/api/v1${path}`, {
    method,
    headers: { ...auth, "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
    body: (await res.json()) as any,
    replayed: res.headers.get("idempotent-replayed"),
  };
}

const count = (t: App, table: string) =>
  (t.db.$client.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n;

describe("Entscheidungen ab Bearbeiter (E1)", () => {
  test("Status, Entscheidung über ein Set und Behalten: Bearbeiter und höher ja, Kommentator 403, Agent nur draft und review", async () => {
    const s = await seed();
    const decide = async (client: Client) => {
      const own = await s.objects();
      // Behalten geht an jedem Kandidaten außer der Wahl (ADR 0020): Nummer 1 wird die Wahl, Nummer 2 wird behalten.
      const candidate = (
        await s.api("POST", `/candidate-sets/${own.candidate_set}/candidates`, {
          candidates: [{ files: s.files }],
        })
      ).body.items[0];
      const results = [];
      for (const status of ["draft", "review", "approved", "rejected"]) {
        results.push(
          await client.request("POST", `/assets/${own.asset}/versions/1/status`, { status }),
        );
      }
      const set = `/candidate-sets/${own.candidate_set}`;
      results.push(
        await client.request("PUT", `${set}/decision`, {
          kind: "picked",
          number: 1,
          makeCurrent: true,
        }),
      );
      results.push(await client.request("PUT", `${set}/decision`, { kind: "none" }));
      results.push(
        await client.request("POST", `${set}/promote`, {
          ids: [candidate.id],
          target: { kind: "new-asset", name: `Behalten ${Math.random()}` },
        }),
      );
      return results.map((r) => [r.status, r.body?.error?.code ?? null]);
    };
    const allowed = [
      [200, null],
      [200, null],
      [200, null],
      [200, null],
      [200, null],
      [200, null],
      [201, null],
    ];
    for (const name of ["editor", "projectAdmin", "globalAdmin"] as const) {
      expect(await decide(s.actors[name]), name).toEqual(allowed);
    }
    expect(await decide(s.actors.commenter)).toEqual(allowed.map(() => [403, "insufficient_role"]));
    const agent = await decide(s.actors.agentToken);
    expect(agent.slice(0, 6)).toEqual([
      [200, null],
      [200, null],
      [403, "agent_status_forbidden"],
      [403, "agent_status_forbidden"],
      // Agenten entscheiden nie über ein Set (ADR 0020); sie setzen ihren Favoriten.
      [403, "agent_decision_forbidden"],
      [403, "agent_decision_forbidden"],
    ]);
  });
});

describe("Projekte ändern, archivieren, anlegen", () => {
  test("ändern, archivieren, wiederherstellen: ab Projekt-Admin per Session oder Admin-Token, nie per Token", async () => {
    const s = await seed();
    const calls = (slug: string) =>
      [
        ["PATCH", `/projects/${slug}`, { name: "A neu" }],
        ["POST", `/projects/${slug}/archive`, undefined],
        ["POST", `/projects/${slug}/unarchive`, undefined],
      ] as const;
    for (const [method, path, body] of calls(s.a.slug)) {
      const editor = await s.actors.editor.request(method, path, body);
      expect([editor.status, editor.body.error.code], path).toEqual([403, "insufficient_role"]);
      const foreign = await s.actors.adminB.request(method, path, body);
      expect([foreign.status, foreign.body.error.code], path).toEqual([404, "not_found"]);
      for (const name of ["projectAdmin", "globalAdmin", "adminToken"] as const) {
        expect((await s.actors[name].request(method, path, body)).status, `${path} ${name}`).toBe(
          200,
        );
      }
      for (const token of [s.actors.projectAdminToken, s.token(s.humans.globalAdmin.id)]) {
        const res = await token.request(method, path, body);
        expect([res.status, res.body.error.code], path).toEqual([403, "insufficient_role"]);
        expect(res.body.error.details.limitedBy).toBe("token");
      }
    }
  });

  test("Slug: Projekt-Admins ändern Name und Beschreibung, den Slug nur globale Admins", async () => {
    const s = await seed();
    const pia = s.actors.projectAdmin;
    const named = await pia.request("PATCH", `/projects/${s.a.slug}`, {
      name: "Neu",
      description: "D",
    });
    expect([named.status, named.body.name, named.body.description]).toEqual([200, "Neu", "D"]);
    const slugged = await pia.request("PATCH", `/projects/${s.a.slug}`, {
      name: "X",
      slug: "anders",
    });
    expect([slugged.status, slugged.body.error.code]).toEqual([403, "admin_required"]);
    expect((await s.api("GET", `/projects/${s.a.id}`)).body).toMatchObject({
      slug: "a",
      name: "Neu",
    });
    // Derselbe Slug wie bisher ist ein No-op: Ein Formular darf das Objekt zurückschicken.
    const same = await pia.request("PATCH", `/projects/${s.a.slug}`, { name: "Neu 2", slug: "a" });
    expect([same.status, same.body.slug, same.body.name]).toEqual([200, "a", "Neu 2"]);
    expect(
      (await s.actors.globalAdmin.request("PATCH", "/projects/a", { slug: "a2" })).body.slug,
    ).toBe("a2");
    expect((await s.api("PATCH", "/projects/a2", { slug: "a3" })).body.slug).toBe("a3");
  });

  test("Slug gleich der ID eines Projekts ist vergeben; eine ID gewinnt gegen einen Slug", async () => {
    const s = await seed();
    const created = await s.api("POST", "/projects", { name: "X", slug: s.b.id });
    expect([created.status, created.body.error.code]).toEqual([409, "conflict"]);
    const patched = await s.api("PATCH", `/projects/${s.a.slug}`, { slug: s.b.id });
    expect([patched.status, patched.body.error.code]).toEqual([409, "conflict"]);
    // Früher möglich: ein Projekt, dessen Slug die ID von A ist (direkt eingefügt). A gewinnt überall.
    s.db.insert(schema.projects).values({ id: "c-id", slug: s.a.id, name: "C" }).run();
    expect(getProject(s.db, s.a.id).id).toBe(s.a.id);
    expect(owningProjectId(s.db, "project", s.a.id)).toBe(s.a.id);
    // Wer nur in C ist, trifft mit der ID von A in `authorize` und im Handler dasselbe Projekt: A, also unsichtbar.
    const cara = s.user("cara", { projects: { "c-id": "project_admin" } });
    const unknown = await cara.request("PATCH", "/projects/gibts-nicht", { name: "Y" });
    const res = await cara.request("PATCH", `/projects/${s.a.id}`, { name: "Y" });
    expect([res.status, res.body]).toEqual([404, unknown.body]);
    expect((await s.api("GET", `/projects/${s.a.id}`)).body.name).toBe("A");
  });

  test("POST /projects: globale Admins und Agenten-Tokens ohne Projektbeschränkung, kein anderes Token (ADR 0020)", async () => {
    const s = await seed();
    for (const name of ["viewer", "projectAdmin", "adminB"] as const) {
      const res = await s.actors[name].request("POST", "/projects", { name: "Neu" });
      expect([res.status, res.body.error.code], name).toEqual([403, "admin_required"]);
    }
    for (const token of [
      s.actors.editorToken,
      s.actors.projectAdminToken,
      s.actors.agentToken,
      s.token(s.humans.globalAdmin.id),
    ]) {
      const res = await token.request("POST", "/projects", { name: "Neu" });
      expect([res.status, res.body.error.code]).toEqual([403, "token_not_allowed"]);
    }
    expect(count(s, "projects")).toBe(2);
    const bot = s.agent("unbeschraenkt");
    const byAgent = await s.token(bot.id).request("POST", "/projects", { name: "Vom Agenten" });
    expect([byAgent.status, byAgent.body.role]).toEqual([201, "editor"]);
    expect((await s.actors.globalAdmin.request("POST", "/projects", { name: "Neu" })).status).toBe(
      201,
    );
    expect((await s.api("POST", "/projects", { name: "Neu" })).status).toBe(201);
    expect(count(s, "projects")).toBe(5);
  });
});

describe("Verschieben", () => {
  test("Projekt-Admin der Quelle und Bearbeiter im Ziel; sonst 403 oder 404, und das Asset bleibt", async () => {
    const s = await seed();
    const own = await s.objects();
    const move = (client: Client, project: string) =>
      client.request("POST", `/assets/${own.asset}/move`, { project });
    const where = async () => (await s.api("GET", `/assets/${own.asset}`)).body.projectId;

    // Bearbeiter in der Quelle, auch wenn er im Ziel Bearbeiter ist.
    s.join(s.humans.editor.id, s.b.id, "editor");
    expect((await move(s.actors.editor, s.b.slug)).body.error.code).toBe("insufficient_role");
    // Projekt-Admin der Quelle mit zu kleiner Rolle im Ziel.
    for (const role of ["viewer", "commenter"] as const) {
      s.join(s.humans.projectAdmin.id, s.b.id, role);
      const res = await move(s.actors.projectAdmin, s.b.slug);
      expect([res.status, res.body.error.code], role).toEqual([403, "insufficient_role"]);
    }
    // Ziel ohne Rolle oder unbekannt: dieselbe 404-Antwort.
    removeMember(s.db, s.b.id, s.humans.projectAdmin.id);
    const invisible = await move(s.actors.projectAdmin, s.b.slug);
    const unknown = await move(s.actors.projectAdmin, "gibts-nicht");
    expect([invisible.status, invisible.body]).toEqual([
      404,
      { error: { code: "not_found", message: "Projekt nicht gefunden" } },
    ]);
    expect(unknown.body).toEqual(invisible.body);
    // Ein Token nie, auch nicht das eines Projekt-Admins.
    s.join(s.humans.projectAdmin.id, s.b.id, "editor");
    expect((await move(s.actors.projectAdminToken, s.b.slug)).status).toBe(403);
    expect(await where()).toBe(s.a.id);

    expect((await move(s.actors.projectAdmin, s.b.slug)).status).toBe(200);
    expect(await where()).toBe(s.b.id);
    expect((await move(s.actors.globalAdmin, s.a.slug)).status).toBe(200);
    expect(await where()).toBe(s.a.id);
  });
});

describe("Handler-Stellen mit Projekt im Body", () => {
  test("POST /assets: ab Bearbeiter; Fremdes wie Unbekanntes; Boden-Regel vor der Validierung", async () => {
    const s = await seed();
    const create = (client: Client, project: string) =>
      client.request("POST", "/assets", { project, name: "Neu" });
    // Betrachter und Kommentator in A, die in B Bearbeiter sind: Die Boden-Regel lässt sie durch, A nicht.
    for (const name of ["viewer", "commenter"] as const) {
      s.join(s.humans[name].id, s.b.id, "editor");
      const res = await create(s.actors[name], s.a.slug);
      expect([res.status, res.body.error.code], name).toEqual([403, "insufficient_role"]);
      expect(res.body.error.details).toEqual({ required: "editor", role: name });
      // Ungültiger Body: 400 für jede Rolle.
      expect((await s.actors[name].request("POST", "/assets", {})).status, name).toBe(400);
    }
    expect((await create(s.actors.editor, s.a.slug)).status).toBe(201);
    const foreign = await create(s.actors.editor, s.b.slug);
    const unknown = await create(s.actors.editor, "gibts-nicht");
    expect([foreign.status, foreign.body]).toEqual([404, unknown.body]);
    // Nirgends Bearbeiter: 403 auch bei ungültigem Body.
    const nobody = s.user("nils", { projects: { [s.a.id]: "commenter" } });
    for (const body of [{}, { project: s.a.slug, name: "X" }]) {
      const res = await nobody.request("POST", "/assets", body);
      expect([res.status, res.body.error.code]).toEqual([403, "insufficient_role"]);
    }
  });

  test("POST /upload-intents für alle drei Ziele: ab Bearbeiter, sonst keine Absicht; Unsichtbares wie Unbekanntes", async () => {
    const s = await seed();
    const own = await s.objects();
    const c = (await s.api("POST", "/projects", { name: "C" })).body;
    const hidden = (await s.api("POST", "/assets", { project: c.slug, name: "Versteckt" })).body;
    const hiddenSet = (await s.api("POST", `/projects/${c.slug}/candidate-sets`, { name: "L" }))
      .body;
    const targets = [
      {
        own: { kind: "asset", project: s.a.slug, name: "Neu" },
        hidden: { kind: "asset", project: c.slug, name: "Neu" },
        unknown: { kind: "asset", project: "gibts-nicht", name: "Neu" },
      },
      {
        own: { kind: "version", assetId: own.asset },
        hidden: { kind: "version", assetId: hidden.id },
        unknown: { kind: "version", assetId: "gibts-nicht" },
      },
      {
        own: { kind: "candidate", setId: own.candidate_set },
        hidden: { kind: "candidate", setId: hiddenSet.id },
        unknown: { kind: "candidate", setId: "gibts-nicht" },
      },
    ];
    const intent = (client: Client, target: unknown) =>
      client.request("POST", "/upload-intents", { target, path: "b.txt" });
    for (const name of ["viewer", "commenter"] as const)
      s.join(s.humans[name].id, s.b.id, "editor");
    for (const target of targets) {
      for (const name of ["viewer", "commenter"] as const) {
        const res = await intent(s.actors[name], target.own);
        expect([res.status, res.body.error.code], `${target.own.kind} ${name}`).toEqual([
          403,
          "insufficient_role",
        ]);
      }
      expect(count(s, "upload_intents"), target.own.kind).toBe(0);
      const invisible = await intent(s.actors.editor, target.hidden);
      const unknown = await intent(s.actors.editor, target.unknown);
      expect([invisible.status, invisible.body], target.own.kind).toEqual([404, unknown.body]);
    }
    for (const target of targets) {
      expect((await intent(s.actors.editor, target.own)).status, target.own.kind).toBe(201);
    }
    expect(count(s, "upload_intents")).toBe(3);
  });

  test("Rolle als zweite Achse: Betrachter, Kommentator, Bearbeiter an jeder Handler-Stelle", async () => {
    const s = await seed();
    const own = await s.objects();
    // Alle drei sind in B Bearbeiter (Boden-Regel erfüllt) und dort Projekt-Admin der Quelle beim Verschieben.
    const probes: [
      string,
      (o: Record<string, string>) => [string, string, unknown],
      ProjectRole,
    ][] = [
      ["POST /assets", () => ["POST", "/assets", { project: s.a.slug, name: "Neu" }], "editor"],
      [
        "Absicht asset",
        () => [
          "POST",
          "/upload-intents",
          { target: { kind: "asset", project: s.a.slug, name: "N" }, path: "b.txt" },
        ],
        "editor",
      ],
      [
        "Absicht version",
        (o) => [
          "POST",
          "/upload-intents",
          { target: { kind: "version", assetId: o.asset }, path: "b.txt" },
        ],
        "editor",
      ],
      [
        "Absicht candidate",
        (o) => [
          "POST",
          "/upload-intents",
          { target: { kind: "candidate", setId: o.candidate_set }, path: "b.txt" },
        ],
        "editor",
      ],
      [
        "move ins Ziel A",
        (o) => ["POST", `/assets/${o.moveable}/move`, { project: s.a.slug }],
        "editor",
      ],
      [
        "POST /download-urls",
        (o) => ["POST", "/download-urls", { assetId: o.asset, version: 1, path: "a.txt" }],
        "viewer",
      ],
    ];
    for (const role of ["viewer", "commenter", "editor"] as const) {
      const human = s.user(`h-${role}`, {
        projects: { [s.a.id]: role, [s.b.id]: "project_admin" },
      });
      for (const [label, build, required] of probes) {
        const moveable = (
          await s.api("POST", "/assets", { project: s.b.slug, name: `M ${role} ${label}` })
        ).body.id;
        const res = await human.request(...build({ ...own, moveable }));
        if (atLeast(role, required)) {
          expect(res.status, `${label} als ${role}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
        } else {
          expect([res.status, res.body.error.code], `${label} als ${role}`).toEqual([
            403,
            "insufficient_role",
          ]);
        }
      }
    }
  });
});

describe("Wiederholung mit Idempotency-Key prüft die Rolle neu", () => {
  test("Pfadroute: Rolle gesenkt 403, Mitgliedschaft entzogen 404", async () => {
    const s = await seed();
    const own = await s.objects();
    const ed = s.humans.editor;
    const send = () =>
      keyed(s, ed, "POST", `/assets/${own.asset}/versions`, { files: s.files }, "k-version");
    expect((await send()).status).toBe(201);
    expect((await send()).replayed).toBe("true");
    s.join(ed.id, s.a.id, "commenter");
    const lowered = await send();
    expect([lowered.status, lowered.body.error.code]).toEqual([403, "insufficient_role"]);
    removeMember(s.db, s.a.id, ed.id);
    expect((await send()).status).toBe(404);
  });

  test("Handler-Routen, nirgends mehr Bearbeiter: 403 vor der gespeicherten Antwort", async () => {
    const s = await seed();
    const own = await s.objects();
    const ed = s.humans.editor;
    const asset = () => keyed(s, ed, "POST", "/assets", { project: s.a.slug, name: "Neu" }, "k-a");
    const intent = () =>
      keyed(
        s,
        ed,
        "POST",
        "/upload-intents",
        { target: { kind: "version", assetId: own.asset }, path: "b.txt" },
        "k-i",
      );
    expect((await asset()).status).toBe(201);
    expect((await intent()).status).toBe(201);
    s.join(ed.id, s.a.id, "viewer");
    for (const res of [await asset(), await intent()]) {
      expect([res.status, res.body.error.code, res.replayed]).toEqual([
        403,
        "insufficient_role",
        null,
      ]);
    }
  });

  test("Rolle nur in diesem Projekt verloren: 404 oder 403 statt der gespeicherten Antwort, mit Rolle wieder sie", async () => {
    const s = await seed();
    const ed = s.humans.editor;
    s.join(ed.id, s.b.id, "editor");
    const c = (await s.api("POST", "/projects", { name: "C" })).body;
    const own = await s.objects();
    const moved = await s.objects();
    const sends = {
      asset: () => keyed(s, ed, "POST", "/assets", { project: s.a.slug, name: "Neu" }, "k-asset"),
      version: () =>
        keyed(
          s,
          ed,
          "POST",
          "/upload-intents",
          { target: { kind: "version", assetId: own.asset }, path: "b.txt" },
          "k-version",
        ),
      candidate: () =>
        keyed(
          s,
          ed,
          "POST",
          "/upload-intents",
          { target: { kind: "candidate", setId: own.candidate_set }, path: "b.txt" },
          "k-candidate",
        ),
      moved: () =>
        keyed(
          s,
          ed,
          "POST",
          "/upload-intents",
          { target: { kind: "version", assetId: moved.asset }, path: "b.txt" },
          "k-moved",
        ),
    };
    for (const [name, send] of Object.entries(sends)) expect((await send()).status, name).toBe(201);
    const totals = () => [count(s, "assets"), count(s, "upload_intents")];
    const before = totals();

    // Das Asset zieht in ein Projekt ohne Rolle: Die Absicht dorthin wiederholt sich nicht mehr.
    await s.api("POST", `/assets/${moved.asset}/move`, { project: c.slug });
    const gone = await sends.moved();
    expect([gone.status, gone.body.error.code]).toEqual([404, "not_found"]);

    s.join(ed.id, s.a.id, "commenter");
    for (const name of ["asset", "version", "candidate"] as const) {
      const res = await sends[name]();
      expect([res.status, res.body.error.code, res.replayed], `${name} mit Kommentator`).toEqual([
        403,
        "insufficient_role",
        null,
      ]);
    }
    removeMember(s.db, s.a.id, ed.id);
    for (const name of ["asset", "version", "candidate"] as const) {
      const res = await sends[name]();
      expect([res.status, res.body.error.code], `${name} ohne Mitgliedschaft`).toEqual([
        404,
        "not_found",
      ]);
    }
    expect(totals()).toEqual(before);

    s.join(ed.id, s.a.id, "editor");
    for (const name of ["asset", "version", "candidate"] as const) {
      const res = await sends[name]();
      expect([res.status, res.replayed], name).toEqual([201, "true"]);
    }
    expect(totals()).toEqual(before);
  });
});

describe("Moderation je Projekt", () => {
  async function thread() {
    const s = await seed();
    const own = await s.objects();
    const comment = async (client: Client, body: string, parentId?: string) =>
      (await client.request("POST", `/assets/${own.asset}/comments`, { body, parentId })).body;
    return { ...s, own, comment };
  }

  test("Projekt-Admin moderiert im eigenen Projekt; Bearbeiter, fremde Projekt-Admins und Tokens nicht", async () => {
    const s = await thread();
    const foreign = await s.comment(s.actors.commenter, "Von Conny");
    const path = `/comments/${foreign.id}`;
    // Bearbeiter: fremd ist fremd.
    expect((await s.actors.editor.request("PATCH", path, { body: "X" })).body.error.code).toBe(
      "forbidden",
    );
    expect((await s.actors.editor.request("DELETE", path)).body.error.code).toBe("forbidden");
    // Projekt-Admin nur in B: unsichtbar.
    expect((await s.actors.adminB.request("DELETE", path)).status).toBe(404);
    // Das Token eines Projekt-Admins moderiert nie.
    expect(
      (await s.actors.projectAdminToken.request("PATCH", path, { body: "X" })).body.error.code,
    ).toBe("forbidden");
    // Wer in B Projekt-Admin und in A Bearbeiter ist, moderiert in A nicht.
    const mixed = s.user("mia", { projects: { [s.a.id]: "editor", [s.b.id]: "project_admin" } });
    expect((await mixed.request("DELETE", path)).body.error.code).toBe("forbidden");

    expect((await s.actors.projectAdmin.request("PATCH", path, { body: "Moderiert" })).status).toBe(
      200,
    );
    expect((await s.actors.projectAdmin.request("DELETE", path)).status).toBe(204);
    for (const name of ["globalAdmin", "adminToken"] as const) {
      const other = await s.comment(s.actors.commenter, `Für ${name}`);
      expect(
        (await s.actors[name].request("PATCH", `/comments/${other.id}`, { body: "M" })).status,
      ).toBe(200);
      expect((await s.actors[name].request("DELETE", `/comments/${other.id}`)).status, name).toBe(
        204,
      );
    }
  });

  test("eine Wurzel mit Antworten anderer löscht nur, wer moderiert", async () => {
    const s = await thread();
    const root = await s.comment(s.actors.editor, "Wurzel");
    await s.comment(s.actors.commenter, "Antwort", root.id);
    const denied = await s.actors.editor.request("DELETE", `/comments/${root.id}`);
    expect([denied.status, denied.body.error.code]).toEqual([409, "conflict"]);
    expect((await s.actors.projectAdmin.request("DELETE", `/comments/${root.id}`)).status).toBe(
      204,
    );
  });

  test("eigener Kommentar nach Verlust der Rolle Kommentator: lesbar, aber nicht mehr änderbar; erledigen darf jeder Kommentator", async () => {
    const s = await thread();
    const mine = await s.comment(s.actors.commenter, "Meins");
    s.join(s.humans.commenter.id, s.a.id, "viewer");
    expect((await s.actors.commenter.request("GET", `/comments/${mine.id}`)).status).toBe(200);
    for (const [method, body] of [
      ["PATCH", { body: "X" }],
      ["DELETE", undefined],
    ] as const) {
      const res = await s.actors.commenter.request(method, `/comments/${mine.id}`, body);
      expect([res.status, res.body.error.code], method).toEqual([403, "insufficient_role"]);
    }
    // Erledigen und wieder öffnen: jeder Kommentator an jedem Thread (F-51).
    const other = s.user("kim", { projects: { [s.a.id]: "commenter" } });
    expect((await s.actors.editor.request("POST", `/comments/${mine.id}/resolve`, {})).status).toBe(
      200,
    );
    expect((await other.request("POST", `/comments/${mine.id}/reopen`, {})).status).toBe(200);
  });
});

describe("Fehlertexte", () => {
  test("die OpenAPI-Beschreibung nennt insufficient_role und Unsichtbares, die MCP-Hinweise die neuen Fälle", async () => {
    const { api } = testApp();
    const doc = JSON.stringify((await api("GET", "/openapi.json")).body);
    expect(doc).toContain("insufficient_role");
    expect(doc).toContain("in einem Projekt, das der Akteur nicht sehen darf");
    expect(HINTS.insufficient_role).toContain("required");
    // Projekte anlegen geht mit einem Agenten-Token für alle Projekte (ADR 0020); der Hinweis sagt, mit welchem.
    expect(HINTS.token_not_allowed).toContain("create_project");
    expect(HINTS.token_not_allowed).toContain("agent token without a project list");
    expect(HINTS.slug_taken).toContain("error.details.project");
  });
});
