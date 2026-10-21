// Akteur, Rolle und Berechtigung je Request (ADR 0016, #175): Bau des Akteurs für jede Art, `roleOf`, `can`,
// `canAnywhere` und `assertRole`, dazu die Rollenleiter und Rollenwechsel über echte Requests.
import { createHash } from "node:crypto";
import { PROJECT_ROLES, type ProjectRole, TOKEN_SCOPES, type TokenScope } from "@kiste/core";
import { createProject, getUser, removeMember, verifyApiToken } from "@kiste/core/db";
import { describe, expect, test } from "vitest";
import { assertRole, can, canAnywhere, roleOf } from "./access.ts";
import { type Actor, bearerActor, sessionActor, tokenActor, tokenReach } from "./auth.ts";
import { TEST_TOKEN, testApp } from "./testing.ts";

describe("tokenReach: Token-Projekte geschnitten mit der Sichtbarkeit des Menschen", () => {
  test.each([
    // gespeichert, Sichtbarkeit, Ergebnis
    [[], null, null],
    [[], ["a", "b"], ["a", "b"]],
    [[], [], []],
    [["a"], null, ["a"]],
    [["a"], ["a", "b"], ["a"]],
    [["a", "c"], ["a", "b"], ["a"]],
    // Token auf A, Mensch nur in B: nichts, nie „alle“.
    [["a"], ["b"], []],
    [["a"], [], []],
  ] as [string[], string[] | null, string[] | null][])(
    "gespeichert %j, Sichtbarkeit %j → %j",
    (stored, visibility, expected) => {
      const result = tokenReach(stored, visibility);
      expect(result).toEqual(expected);
      if (expected !== null) expect(result).not.toBeNull();
    },
  );
});

/** Zwei Projekte A und B (ein drittes C ohne Mitglieder) und Hilfen, um Akteure wie im Request zu bauen. */
async function setup() {
  const t = testApp();
  const a = (await t.api("POST", "/projects", { name: "A" })).body;
  const b = (await t.api("POST", "/projects", { name: "B" })).body;
  const c = (await t.api("POST", "/projects", { name: "C" })).body;
  const session = (id: string) => sessionActor(t.db, getUser(t.db, id));
  const tokenOf = (id: string, options: { scopes?: TokenScope[]; projects?: string[] } = {}) => {
    const { token } = t.token(id, options);
    const found = verifyApiToken(t.db, token);
    if (!found) throw new Error("Token ungültig");
    return tokenActor(t.db, found);
  };
  return { ...t, a, b, c, session, tokenOf };
}

/** Die wirksamen Rechte eines Akteurs in einem Projekt als Liste der Scopes. */
const scopesIn = (actor: Actor, projectId: string) =>
  TOKEN_SCOPES.filter((scope) => can(actor, scope, projectId));

describe("Akteur-Bau nach der Tabelle", () => {
  test("Admin-Token: alle Projekte, Projekt-Admin überall, keine Obergrenze, ohne Abfrage", async () => {
    const { db, a } = await setup();
    const actor = bearerActor(db, createHash("sha256").update(TEST_TOKEN).digest(), TEST_TOKEN);
    expect(actor).toMatchObject({
      kind: "admin",
      isAdmin: true,
      projectIds: null,
      roles: null,
      fixedRole: "project_admin",
      ceiling: null,
    });
    if (!actor) throw new Error("kein Akteur");
    expect(roleOf(actor, a.id)).toBe("project_admin");
    expect(scopesIn(actor, a.id)).toEqual(TOKEN_SCOPES);
    expect(() => assertRole(actor, a.id, "project_admin")).not.toThrow();
  });

  test("Session eines globalen Admins: alle Projekte als Projekt-Admin, ohne Abfrage der Mitgliedschaften", async () => {
    const { user, session, a, c } = await setup();
    const rainer = user("rainer", { isAdmin: true, projects: { [a.slug]: "viewer" } });
    const actor = session(rainer.id);
    expect(actor).toMatchObject({
      kind: "session",
      isAdmin: true,
      projectIds: null,
      roles: null,
      fixedRole: "project_admin",
      ceiling: null,
    });
    // Die Mitgliedschaft als Betrachter zählt nicht, solange er Admin ist.
    expect(roleOf(actor, a.id)).toBe("project_admin");
    expect(roleOf(actor, c.id)).toBe("project_admin");
    expect(scopesIn(actor, c.id)).toEqual(TOKEN_SCOPES);
    expect(() => assertRole(actor, a.id, "project_admin")).not.toThrow();
  });

  test("Session eines Menschen mit zwei und ohne Mitgliedschaften", async () => {
    const { user, session, a, b, c } = await setup();
    const anna = session(user("anna", { projects: { [a.slug]: "editor", [b.slug]: "viewer" } }).id);
    expect(anna).toMatchObject({ isAdmin: false, fixedRole: null, ceiling: null });
    expect([...(anna.projectIds ?? [])].sort()).toEqual([a.id, b.id].sort());
    expect(roleOf(anna, a.id)).toBe("editor");
    expect(roleOf(anna, b.id)).toBe("viewer");
    expect(roleOf(anna, c.id)).toBeUndefined();

    const ben = session(user("ben").id);
    expect(ben.projectIds).toEqual([]);
    expect(roleOf(ben, a.id)).toBeUndefined();
    for (const scope of TOKEN_SCOPES) expect(canAnywhere(ben, scope)).toBe(false);
  });

  test("Token eines Menschen: Token-Projekte geschnitten mit den Mitgliedschaften; leer = alle seine", async () => {
    const { user, tokenOf, a, b, c } = await setup();
    const anna = user("anna", { projects: { [a.slug]: "editor", [b.slug]: "commenter" } });
    const all = tokenOf(anna.id);
    expect(all).toMatchObject({
      kind: "token",
      isAdmin: false,
      fixedRole: null,
      ceiling: "editor",
    });
    expect([...(all.projectIds ?? [])].sort()).toEqual([a.id, b.id].sort());
    expect(roleOf(all, c.id)).toBeUndefined();

    expect(tokenOf(anna.id, { projects: [a.id, c.id] }).projectIds).toEqual([a.id]);
    // Token auf C, Mensch nicht in C: nichts, nicht „alle“.
    const onlyC = tokenOf(anna.id, { projects: [c.id] });
    expect(onlyC.projectIds).toEqual([]);
    expect(onlyC.projectIds).not.toBeNull();
  });

  test("Token mit ausdrücklicher Liste [A], der Mensch ist nur in B: projectIds ist [], nicht null", async () => {
    const { user, tokenOf, a, b } = await setup();
    const anna = user("anna", { projects: { [b.slug]: "editor" } });
    const actor = tokenOf(anna.id, { projects: [a.id] });
    expect(actor.projectIds).toEqual([]);
    expect(roleOf(actor, a.id)).toBeUndefined();
    expect(roleOf(actor, b.id)).toBeUndefined();
    for (const scope of TOKEN_SCOPES) expect(canAnywhere(actor, scope)).toBe(false);
  });

  test("Token eines globalen Admins: alle Projekte (oder seine Token-Projekte), höchstens Bearbeiter", async () => {
    const { user, tokenOf, a, b } = await setup();
    const rainer = user("rainer", { isAdmin: true });
    const all = tokenOf(rainer.id);
    expect(all).toMatchObject({
      isAdmin: false,
      projectIds: null,
      fixedRole: "project_admin",
      ceiling: "editor",
    });
    expect(roleOf(all, a.id)).toBe("editor");
    const onlyA = tokenOf(rainer.id, { projects: [a.id] });
    expect(onlyA.projectIds).toEqual([a.id]);
    expect(roleOf(onlyA, b.id)).toBeUndefined();
  });

  test("Token eines Agenten: leer = alle, auch ein nach dem Bau angelegtes Projekt; Bearbeiter", async () => {
    const { agent, tokenOf, db, a, b } = await setup();
    const bot = agent("comfy-bot");
    const all = tokenOf(bot.id);
    expect(all).toMatchObject({
      projectIds: null,
      roles: null,
      fixedRole: "editor",
      ceiling: "editor",
    });
    const later = createProject(db, { name: "Später" });
    expect(roleOf(all, later.id)).toBe("editor");
    expect(scopesIn(all, later.id)).toEqual(TOKEN_SCOPES);

    const onlyA = tokenOf(bot.id, { projects: [a.id] });
    expect(onlyA.projectIds).toEqual([a.id]);
    expect(roleOf(onlyA, b.id)).toBeUndefined();
    // Der Scope verengt weiter.
    const read = tokenOf(bot.id, { scopes: ["read"] });
    expect(scopesIn(read, a.id)).toEqual(["read"]);
    expect(canAnywhere(read, "write")).toBe(false);
    expect(canAnywhere(read, "read")).toBe(true);
  });

  test("Session eines Agenten: keine Reichweite, kein Admin (fail closed)", async () => {
    const { user, session, a } = await setup();
    const actor = session(user("comfy-bot", { kind: "agent" }).id);
    expect(actor).toMatchObject({ isAdmin: false, projectIds: [], fixedRole: null });
    expect(roleOf(actor, a.id)).toBeUndefined();
    for (const scope of TOKEN_SCOPES) expect(canAnywhere(actor, scope)).toBe(false);
  });
});

describe("roleOf, can, canAnywhere für jede Rolle, mit Obergrenze", () => {
  /** Was eine Rolle darf, ohne Obergrenze. */
  const ALLOWED: Record<ProjectRole, TokenScope[]> = {
    viewer: ["read"],
    commenter: ["read", "comment"],
    editor: ["read", "write", "comment"],
    project_admin: ["read", "write", "comment"],
  };

  test.each(PROJECT_ROLES)("Mitglied als %s: Session und Token", async (role) => {
    const { user, session, tokenOf, a, b } = await setup();
    const anna = user("anna", { projects: { [a.slug]: role } });
    const viaSession = session(anna.id);
    const viaToken = tokenOf(anna.id);
    expect(roleOf(viaSession, a.id)).toBe(role);
    // Das Token wirkt höchstens als Bearbeiter.
    expect(roleOf(viaToken, a.id)).toBe(role === "project_admin" ? "editor" : role);
    for (const actor of [viaSession, viaToken]) {
      expect(scopesIn(actor, a.id).sort()).toEqual([...ALLOWED[role]].sort());
      expect(scopesIn(actor, b.id)).toEqual([]);
      for (const scope of TOKEN_SCOPES) {
        expect(canAnywhere(actor, scope), `${actor.kind} ${scope}`).toBe(
          ALLOWED[role].includes(scope),
        );
      }
    }
    // Ein Token mit nur `read` darf auch als Bearbeiter nur lesen.
    const readOnly = tokenOf(anna.id, { scopes: ["read"] });
    expect(scopesIn(readOnly, a.id)).toEqual(["read"]);
  });

  test("Token eines Projekt-Admins und eines globalen Admins: Projekt-Admin nur per Session, die Meldung nennt die Obergrenze", async () => {
    const { user, session, tokenOf, a } = await setup();
    const anna = user("anna", { projects: { [a.slug]: "project_admin" } });
    const rainer = user("rainer", { isAdmin: true });
    expect(() => assertRole(session(anna.id), a.id, "project_admin")).not.toThrow();
    for (const actor of [tokenOf(anna.id), tokenOf(rainer.id)]) {
      expect(roleOf(actor, a.id)).toBe("editor");
      expect(() => assertRole(actor, a.id, "editor")).not.toThrow();
      let error: unknown;
      try {
        assertRole(actor, a.id, "project_admin");
      } catch (err) {
        error = err;
      }
      expect(error).toMatchObject({
        status: 403,
        code: "insufficient_role",
        details: { required: "project_admin", role: "editor", limitedBy: "token" },
      });
      expect((error as Error).message).toContain("Ein API-Token wirkt höchstens als Bearbeiter");
    }
    // Ein Betrachter, dem die Rolle selbst fehlt: ohne `limitedBy`.
    const ben = user("ben", { projects: { [a.slug]: "viewer" } });
    expect(() => assertRole(tokenOf(ben.id), a.id, "editor")).toThrow(
      expect.objectContaining({ details: { required: "editor", role: "viewer" } }),
    );
  });

  test("canAnywhere bei projectIds === null: die feste Rolle nach Obergrenze genügt, auch ohne Projekt", () => {
    const t = testApp();
    const bot = t.agent("comfy-bot");
    const found = verifyApiToken(t.db, t.token(bot.id).token);
    if (!found) throw new Error("Token ungültig");
    const actor = tokenActor(t.db, found);
    for (const scope of TOKEN_SCOPES) expect(canAnywhere(actor, scope)).toBe(true);
    const rainer = t.user("rainer", { isAdmin: true });
    const admin = sessionActor(t.db, getUser(t.db, rainer.id));
    for (const scope of TOKEN_SCOPES) expect(canAnywhere(admin, scope)).toBe(true);
  });
});

/**
 * Projekt A mit dem Asset Anker (eine Version), Menschen als Betrachter, Kommentator und Bearbeiter in A, jeder mit
 * Session und persönlichem Token (alle Scopes).
 */
async function ladder() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "A" });
  const sha = await t.upload("hallo", "text/plain");
  const files = [{ path: "a.txt", sha256: sha, role: "main" }];
  const anker = (
    await t.api("POST", "/assets", { project: "a", name: "Anker", version: { files } })
  ).body;
  const clients = (handle: string, role: ProjectRole) => {
    const session = t.user(handle, { projects: { a: role } });
    return { id: session.id, session, token: t.token(session.id) };
  };
  return {
    ...t,
    anker,
    viewer: clients("vera", "viewer"),
    commenter: clients("kim", "commenter"),
    editor: clients("ed", "editor"),
  };
}

// biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
type Client = { request: (method: string, path: string, body?: unknown) => Promise<any> };

describe("Rollenleiter über die Routen (Mindestrolle der Scopes)", () => {
  const read = (c: Client, id: string) => c.request("GET", `/assets/${id}`);
  const comment = (c: Client, id: string) =>
    c.request("POST", `/assets/${id}/comments`, { body: "Hallo" });
  const rename = (c: Client, id: string) => c.request("PATCH", `/assets/${id}`, { name: "Neu" });
  const status = (c: Client, id: string) =>
    c.request("POST", `/assets/${id}/versions/1/status`, { status: "review" });

  // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
  const denied = (res: { status: number; body: any }, required: ProjectRole, role: ProjectRole) => {
    expect([res.status, res.body.error.code]).toEqual([403, "insufficient_role"]);
    expect(res.body.error.details).toEqual({ required, role });
  };

  test.each(["session", "token"] as const)("per %s", async (via) => {
    const t = await ladder();
    const id = t.anker.id;
    const viewer = t.viewer[via];
    const commenter = t.commenter[via];
    const editor = t.editor[via];

    expect((await read(viewer, id)).status).toBe(200);
    denied(await comment(viewer, id), "commenter", "viewer");
    denied(await rename(viewer, id), "editor", "viewer");
    denied(await status(viewer, id), "editor", "viewer");

    expect((await read(commenter, id)).status).toBe(200);
    expect((await comment(commenter, id)).status).toBe(201);
    denied(await rename(commenter, id), "editor", "commenter");
    denied(await status(commenter, id), "editor", "commenter");

    // Keine Nebenwirkung unter insufficient_role: Name, Status und Kommentare wie vorher.
    const asset = (await t.api("GET", `/assets/${id}`)).body;
    expect(asset.name).toBe("Anker");
    expect((await t.api("GET", `/assets/${id}/versions/1`)).body.status).toBe("draft");
    expect((await t.api("GET", `/assets/${id}/comments`)).body.items).toHaveLength(1);

    expect((await comment(editor, id)).status).toBe(201);
    expect((await rename(editor, id)).status).toBe(200);
    expect((await status(editor, id)).status).toBe(200);
  });
});

describe("Rollenwechsel gelten mit dem nächsten Request (kein Cache)", () => {
  test("Rolle entzogen: 404, Session und Token bleiben gültig; zurückgesetzt geht es wieder", async () => {
    const t = await ladder();
    const projectId = t.anker.projectId;
    const { session, token } = t.editor;
    for (const client of [session, token]) {
      expect((await client.request("GET", `/assets/${t.anker.id}`)).status).toBe(200);
    }
    removeMember(t.db, projectId, t.editor.id);
    const unknown = await t.api("GET", "/assets/gibts-nicht");
    for (const client of [session, token]) {
      const res = await client.request("GET", `/assets/${t.anker.id}`);
      expect([res.status, res.body]).toEqual([404, unknown.body]);
      expect((await client.request("GET", "/auth/me")).status).toBe(200);
      expect((await client.request("GET", "/projects")).body.items).toEqual([]);
    }
    t.join(t.editor.id, projectId, "editor");
    for (const client of [session, token]) {
      expect((await client.request("GET", `/assets/${t.anker.id}`)).status).toBe(200);
    }
  });

  test("Rolle gesenkt: Bearbeiter wird Kommentator, Schreiben 403 insufficient_role, Kommentieren geht", async () => {
    const t = await ladder();
    const { session, token } = t.editor;
    t.join(t.editor.id, t.anker.projectId, "commenter");
    for (const client of [session, token]) {
      const res = await client.request("PATCH", `/assets/${t.anker.id}`, { name: "Neu" });
      expect([res.status, res.body.error.code]).toEqual([403, "insufficient_role"]);
      const written = await client.request("POST", `/assets/${t.anker.id}/comments`, {
        body: "Hallo",
      });
      expect(written.status).toBe(201);
    }
  });

  test("globaler Admin herabgestuft: Session und Token haben nur noch ihre Mitgliedschaften (ohne: nichts)", async () => {
    const t = await ladder();
    await t.api("POST", "/projects", { name: "B" });
    const rainer = t.user("rainer", { isAdmin: true, projects: { a: "viewer" } });
    const max = t.user("max", { isAdmin: true });
    const clients = [rainer, t.token(rainer.id), max, t.token(max.id)];
    const slugs = async (client: Client) =>
      (await client.request("GET", "/projects")).body.items.map((p: { slug: string }) => p.slug);
    for (const client of clients) expect(await slugs(client)).toEqual(["a", "b"]);

    t.db.$client.prepare("UPDATE users SET is_admin = 0").run();
    for (const client of clients.slice(0, 2)) {
      expect(await slugs(client)).toEqual(["a"]);
      const res = await client.request("PATCH", `/assets/${t.anker.id}`, { name: "Neu" });
      expect([res.status, res.body.error.code]).toEqual([403, "insufficient_role"]);
    }
    for (const client of clients.slice(2)) {
      expect(await slugs(client)).toEqual([]);
      expect((await client.request("GET", `/assets/${t.anker.id}`)).status).toBe(404);
    }
  });
});
