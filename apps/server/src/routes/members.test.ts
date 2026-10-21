// Mitglieder-API (F-72, ADR 0016, #186): wer die vier Routen darf, Tokens nie, wen ein Projekt-Admin eintragen kann,
// der Schutz des letzten Projekt-Admins und die sofortige Wirkung einer geänderten Rolle.
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

type T = ReturnType<typeof testApp>;
type Client = {
  // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
  request: (method: string, path: string, body?: unknown) => Promise<any>;
};

const code = (res: { body?: { error?: { code: string } } }) => res.body?.error?.code;

/** Die Mitgliedschaften aller Projekte, für „nichts hat sich geändert“. */
const rows = (t: T) =>
  JSON.stringify(
    t.db.$client
      .prepare("SELECT * FROM project_members ORDER BY project_id, user_id")
      .all() as unknown[],
  );

/** Rolle von `userId` in `GET …/members`, `undefined` ohne Mitgliedschaft. */
async function roleIn(t: T, project: string, userId: string) {
  const { body } = await t.api("GET", `/projects/${project}/members`);
  return body.items.find((m: { user: { id: string } }) => m.user.id === userId)?.role;
}

async function seed() {
  const t = testApp();
  const a = (await t.api("POST", "/projects", { name: "A" })).body;
  const b = (await t.api("POST", "/projects", { name: "B" })).body;
  // C: ein zweites Projekt der Projekt-Admin pia, über das sie andere Menschen in `GET /users` sieht.
  const c = (await t.api("POST", "/projects", { name: "C" })).body;
  const humans = {
    none: t.user("nora"),
    viewer: t.user("vera", { projects: { [a.id]: "viewer" } }),
    commenter: t.user("conny", { projects: { [a.id]: "commenter" } }),
    editor: t.user("ed", { projects: { [a.id]: "editor" } }),
    projectAdmin: t.user("pia", { projects: { [a.id]: "project_admin", [c.id]: "viewer" } }),
    adminB: t.user("bea", { projects: { [b.id]: "project_admin" } }),
    globalAdmin: t.user("rainer", { isAdmin: true }),
  };
  /** Ein Mensch, den pia über C sieht, der in A aber noch nicht Mitglied ist. */
  const colleague = (handle: string) => t.user(handle, { projects: { [c.id]: "editor" } });
  return { ...t, a, b, c, humans, colleague, adminToken: { request: t.api } as Client };
}

describe("wer die Routen darf", () => {
  test("globaler Admin, Admin-Token und Projekt-Admin dürfen alle vier Routen", async () => {
    const s = await seed();
    for (const [name, client] of [
      ["globalAdmin", s.humans.globalAdmin],
      ["adminToken", s.adminToken],
      ["projectAdmin", s.humans.projectAdmin],
    ] as const) {
      const target = s.colleague(`neu-${name.toLowerCase()}`);
      const base = `/projects/${s.a.slug}/members`;
      const list = await client.request("GET", base);
      expect([list.status, Array.isArray(list.body.items)], name).toEqual([200, true]);
      const added = await client.request("POST", base, { userId: target.id, role: "viewer" });
      expect([added.status, added.body.role, added.body.user.id], name).toEqual([
        201,
        "viewer",
        target.id,
      ]);
      const changed = await client.request("PATCH", `${base}/${target.id}`, { role: "editor" });
      expect([changed.status, changed.body.role], name).toEqual([200, "editor"]);
      const removed = await client.request("DELETE", `${base}/${target.id}`);
      expect([removed.status, removed.body], name).toEqual([204, undefined]);
      expect(await roleIn(s, s.a.id, target.id), name).toBeUndefined();
    }
  });

  test("Betrachter, Kommentator, Bearbeiter 403 insufficient_role; ohne Rolle und fremder Projekt-Admin 404 wie unbekannt", async () => {
    const s = await seed();
    const target = s.colleague("tom");
    s.join(target, s.a.id, "viewer");
    const requests = (project: string) =>
      [
        ["GET", `/projects/${project}/members`, undefined],
        ["POST", `/projects/${project}/members`, { userId: s.humans.none.id, role: "viewer" }],
        ["PATCH", `/projects/${project}/members/${target.id}`, { role: "editor" }],
        ["DELETE", `/projects/${project}/members/${target.id}`, undefined],
      ] as const;
    const before = rows(s);
    for (const name of ["viewer", "commenter", "editor"] as const) {
      for (const [method, path, body] of requests(s.a.slug)) {
        const res = await s.humans[name].request(method, path, body);
        expect([res.status, code(res)], `${method} ${path} als ${name}`).toEqual([
          403,
          "insufficient_role",
        ]);
        expect(res.body.error.details.required).toBe("project_admin");
      }
    }
    for (const name of ["none", "adminB"] as const) {
      const unknown = requests("gibts-nicht");
      for (const [i, [method, path, body]] of requests(s.a.slug).entries()) {
        const res = await s.humans[name].request(method, path, body);
        const [um, up, ub] = unknown[i] ?? [];
        const other = await s.humans[name].request(um as string, up as string, ub);
        expect([res.status, res.body], `${method} ${path} als ${name}`).toEqual([404, other.body]);
        expect(res.body.error.message).toBe("Projekt nicht gefunden");
      }
    }
    expect(rows(s)).toBe(before);
  });

  test("jedes API-Token 403 token_not_allowed auf allen vier Routen, ohne Änderung", async () => {
    const s = await seed();
    const target = s.colleague("tom");
    s.join(target, s.a.id, "viewer");
    const bot = s.agent("comfy-bot");
    const tokens = {
      projectAdmin: s.token(s.humans.projectAdmin.id),
      globalAdmin: s.token(s.humans.globalAdmin.id),
      editor: s.token(s.humans.editor.id),
      readOnly: s.token(s.humans.projectAdmin.id, { scopes: ["read"] }),
      agent: s.token(bot.id),
    };
    const before = rows(s);
    for (const [name, client] of Object.entries(tokens)) {
      for (const [method, path, body] of [
        ["GET", `/projects/${s.a.slug}/members`, undefined],
        ["POST", `/projects/${s.a.slug}/members`, { userId: s.humans.none.id, role: "viewer" }],
        ["PATCH", `/projects/${s.a.slug}/members/${target.id}`, { role: "project_admin" }],
        ["DELETE", `/projects/${s.a.slug}/members/${target.id}`, undefined],
      ] as const) {
        const res = await client.request(method, path, body);
        expect([res.status, code(res)], `${method} ${path} mit Token ${name}`).toEqual([
          403,
          "token_not_allowed",
        ]);
      }
    }
    expect(rows(s)).toBe(before);
  });
});

describe("POST: hinzufügen", () => {
  test("legt an, GET zeigt es; zweimal 409; Agent 422; unbekannt, unsichtbar und deaktiviert dieselbe 404", async () => {
    const s = await seed();
    const tom = s.colleague("tom");
    const base = `/projects/${s.a.slug}/members`;
    const pia = s.humans.projectAdmin;

    const added = await pia.request("POST", base, { userId: tom.id, role: "commenter" });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      user: { id: tom.id, handle: "tom", name: "tom", kind: "human" },
      role: "commenter",
      disabledAt: null,
    });
    expect(Object.keys(added.body).sort()).toEqual(["createdAt", "disabledAt", "role", "user"]);
    const listed = (await pia.request("GET", base)).body.items;
    expect(listed.map((m: { user: { handle: string } }) => m.user.handle)).toEqual([
      "conny",
      "ed",
      "pia",
      "tom",
      "vera",
    ]);
    expect(listed.find((m: { user: { id: string } }) => m.user.id === tom.id)).toEqual(added.body);

    const again = await pia.request("POST", base, { userId: tom.id, role: "editor" });
    expect([again.status, code(again)]).toEqual([409, "already_member"]);
    expect(await roleIn(s, s.a.id, tom.id)).toBe("commenter");

    const bot = s.agent("comfy-bot");
    for (const client of [pia, s.humans.globalAdmin]) {
      const agent = await client.request("POST", base, { userId: bot.id, role: "editor" });
      expect([agent.status, code(agent)]).toEqual([422, "invalid"]);
    }

    // Deaktiviert: Mitglied in C (für pia also eigentlich sichtbar), aber nicht aktiv.
    const gone = s.colleague("gone");
    expect((await s.api("POST", `/accounts/${gone.id}/disable`)).status).toBe(200);
    const stranger = s.user("zed");
    const before = rows(s);
    const notFound = { error: { code: "not_found", message: "Benutzer nicht gefunden" } };
    for (const userId of ["gibts-nicht", stranger.id, gone.id]) {
      const res = await pia.request("POST", base, { userId, role: "viewer" });
      expect([res.status, res.body], `pia: ${userId}`).toEqual([404, notFound]);
    }
    for (const userId of ["gibts-nicht", gone.id]) {
      const res = await s.humans.globalAdmin.request("POST", base, { userId, role: "viewer" });
      expect([res.status, res.body], `Admin: ${userId}`).toEqual([404, notFound]);
    }
    expect(rows(s)).toBe(before);
    // Das deaktivierte Mitglied zeigt GET mit `disabledAt`.
    s.join(gone, s.a.id, "viewer");
    const member = (await pia.request("GET", base)).body.items.find(
      (m: { user: { id: string } }) => m.user.id === gone.id,
    );
    expect(typeof member.disabledAt).toBe("string");
  });

  test("ein Projekt-Admin trägt nur ein, wen er in GET /users sieht; ein globaler Admin jeden aktiven Menschen", async () => {
    const s = await seed();
    const pia = s.humans.projectAdmin;
    const tom = s.colleague("tom");
    const zed = s.user("zed");
    const seen = (await pia.request("GET", "/users")).body.items.map(
      (u: { handle: string }) => u.handle,
    );
    expect(seen).toContain("tom");
    expect(seen).not.toContain("zed");

    const base = `/projects/${s.a.slug}/members`;
    expect((await pia.request("POST", base, { userId: tom.id, role: "editor" })).status).toBe(201);
    const hidden = await pia.request("POST", base, { userId: zed.id, role: "editor" });
    expect([hidden.status, hidden.body.error.message]).toEqual([404, "Benutzer nicht gefunden"]);
    const byAdmin = await s.humans.globalAdmin.request("POST", base, {
      userId: zed.id,
      role: "project_admin",
    });
    expect([byAdmin.status, byAdmin.body.role]).toEqual([201, "project_admin"]);
    // Ein Projekt-Admin vergibt jede Rolle bis Projekt-Admin.
    const ann = s.colleague("ann");
    const res = await pia.request("POST", base, { userId: ann.id, role: "project_admin" });
    expect([res.status, res.body.role]).toEqual([201, "project_admin"]);
  });
});

describe("PATCH: Rolle ändern", () => {
  test("ändert; unbekannte Rolle und Felder 400; Nicht-Mitglied 404; dieselbe Rolle 200 ohne Änderung", async () => {
    const s = await seed();
    const pia = s.humans.projectAdmin;
    const ed = s.humans.editor;
    const path = `/projects/${s.a.slug}/members/${ed.id}`;

    const changed = await pia.request("PATCH", path, { role: "commenter" });
    expect([changed.status, changed.body.role, changed.body.user.id]).toEqual([
      200,
      "commenter",
      ed.id,
    ]);
    expect(await roleIn(s, s.a.id, ed.id)).toBe("commenter");

    const before = rows(s);
    for (const body of [
      { role: "owner" },
      { role: "editor", userId: ed.id },
      { role: "editor", extra: 1 },
      {},
    ]) {
      const res = await pia.request("PATCH", path, body);
      expect([res.status, code(res)], JSON.stringify(body)).toEqual([400, "validation_failed"]);
    }
    for (const userId of [s.humans.none.id, "gibts-nicht"]) {
      const res = await pia.request("PATCH", `/projects/${s.a.slug}/members/${userId}`, {
        role: "editor",
      });
      expect([res.status, res.body.error.message]).toEqual([404, "Mitglied nicht gefunden"]);
    }
    const same = await pia.request("PATCH", path, { role: "commenter" });
    expect([same.status, same.body.role]).toEqual([200, "commenter"]);
    expect(rows(s)).toBe(before);
  });

  test("PATCH und DELETE wirken auch auf Deaktivierte", async () => {
    const s = await seed();
    const tom = s.colleague("tom");
    s.join(tom, s.a.id, "project_admin");
    expect((await s.api("POST", `/accounts/${tom.id}/disable`)).status).toBe(200);
    const path = `/projects/${s.a.slug}/members/${tom.id}`;
    const changed = await s.humans.projectAdmin.request("PATCH", path, { role: "viewer" });
    expect([changed.status, changed.body.role]).toEqual([200, "viewer"]);
    expect(typeof changed.body.disabledAt).toBe("string");
    expect((await s.humans.projectAdmin.request("DELETE", path)).status).toBe(204);
    expect(await roleIn(s, s.a.id, tom.id)).toBeUndefined();
  });
});

describe("der letzte Projekt-Admin", () => {
  test("weder herabstufen noch entfernen, auch nicht als globaler Admin; mit einem zweiten geht beides", async () => {
    const s = await seed();
    const pia = s.humans.projectAdmin;
    const path = `/projects/${s.a.slug}/members/${pia.id}`;
    const before = rows(s);
    for (const client of [pia, s.humans.globalAdmin, s.adminToken]) {
      const patched = await client.request("PATCH", path, { role: "editor" });
      expect([patched.status, code(patched)]).toEqual([409, "last_project_admin"]);
      const deleted = await client.request("DELETE", path);
      expect([deleted.status, code(deleted)]).toEqual([409, "last_project_admin"]);
    }
    expect(rows(s)).toBe(before);

    // Ein deaktivierter zweiter Projekt-Admin zählt nicht mit.
    const old = s.colleague("old");
    s.join(old, s.a.id, "project_admin");
    expect((await s.api("POST", `/accounts/${old.id}/disable`)).status).toBe(200);
    expect(code(await pia.request("DELETE", path))).toBe("last_project_admin");
    expect((await pia.request("DELETE", `/projects/${s.a.slug}/members/${old.id}`)).status).toBe(
      204,
    );

    // Mit einem zweiten aktiven: Der Projekt-Admin stuft sich selbst herab, danach ist der zweite der letzte.
    const pat = s.colleague("pat");
    s.join(pat, s.a.id, "project_admin");
    const self = await pia.request("PATCH", path, { role: "editor" });
    expect([self.status, self.body.role]).toEqual([200, "editor"]);
    expect(code(await pia.request("GET", `/projects/${s.a.slug}/members`))).toBe(
      "insufficient_role",
    );
    const patPath = `/projects/${s.a.slug}/members/${pat.id}`;
    expect(code(await pat.request("DELETE", patPath))).toBe("last_project_admin");
    expect((await pat.request("PATCH", path, { role: "project_admin" })).status).toBe(200);
    // Wieder zwei: Entfernen geht, auch sich selbst.
    expect((await pat.request("DELETE", patPath)).status).toBe(204);
    expect(await roleIn(s, s.a.id, pat.id)).toBeUndefined();
    expect(await roleIn(s, s.a.id, pia.id)).toBe("project_admin");
  });

  test("ein Projekt ohne Mitglieder verwalten nur globale Admins; einer setzt den ersten Projekt-Admin", async () => {
    const s = await seed();
    const d = (await s.api("POST", "/projects", { name: "D" })).body;
    const base = `/projects/${d.slug}/members`;
    expect((await s.humans.globalAdmin.request("GET", base)).body).toEqual({ items: [] });
    for (const name of ["projectAdmin", "adminB", "none"] as const) {
      const res = await s.humans[name].request("GET", base);
      expect([res.status, res.body.error.message], name).toEqual([404, "Projekt nicht gefunden"]);
    }
    const pia = s.humans.projectAdmin;
    const first = await s.humans.globalAdmin.request("POST", base, {
      userId: pia.id,
      role: "project_admin",
    });
    expect([first.status, first.body.role]).toEqual([201, "project_admin"]);
    const listed = await pia.request("GET", base);
    expect([listed.status, listed.body.items.length]).toEqual([200, 1]);
  });
});

describe("Wirkung und Reihenfolge", () => {
  test("gesenkte Rolle gilt mit der nächsten Anfrage (Session und Token), entfernt 404; Tokens bleiben gültig", async () => {
    const s = await seed();
    const sha = await s.upload("hallo", "text/plain");
    const asset = (
      await s.api("POST", "/assets", {
        project: s.a.slug,
        name: "Held",
        version: { files: [{ path: "a.txt", sha256: sha, role: "main" }] },
      })
    ).body;
    const ed = s.humans.editor;
    const edToken = s.token(ed.id);
    const rename = (client: Client, name: string) =>
      client.request("PATCH", `/assets/${asset.id}`, { name });
    expect((await rename(ed, "Eins")).status).toBe(200);
    expect((await rename(edToken, "Zwei")).status).toBe(200);

    const path = `/projects/${s.a.slug}/members/${ed.id}`;
    expect((await s.humans.projectAdmin.request("PATCH", path, { role: "commenter" })).status).toBe(
      200,
    );
    for (const client of [ed, edToken]) {
      const res = await rename(client, "Drei");
      expect([res.status, code(res)]).toEqual([403, "insufficient_role"]);
    }

    expect((await s.humans.projectAdmin.request("DELETE", path)).status).toBe(204);
    for (const client of [ed, edToken]) {
      const res = await rename(client, "Vier");
      expect([res.status, res.body.error.message]).toEqual([404, "Asset nicht gefunden"]);
    }
    // Das Token gilt weiter, es reicht nur nicht mehr in A.
    const me = await edToken.request("GET", "/auth/me");
    expect([me.status, me.body.projects]).toEqual([200, []]);
  });

  test("Rolle vor Validierung: ungültiger Body als Betrachter 403, als Projekt-Admin 400; Token: token_not_allowed vor insufficient_scope", async () => {
    const s = await seed();
    const base = `/projects/${s.a.slug}/members`;
    for (const [method, path] of [
      ["POST", base],
      ["PATCH", `${base}/${s.humans.editor.id}`],
    ] as const) {
      const viewer = await s.humans.viewer.request(method, path, { role: "owner", x: 1 });
      expect([viewer.status, code(viewer)]).toEqual([403, "insufficient_role"]);
      const admin = await s.humans.projectAdmin.request(method, path, { role: "owner", x: 1 });
      expect([admin.status, code(admin)]).toEqual([400, "validation_failed"]);
    }
    // Ein Token nur mit `comment` hätte für jede Route den falschen Scope; trotzdem kommt `token_not_allowed` zuerst.
    const token = s.token(s.humans.projectAdmin.id, { scopes: ["comment"] });
    for (const [method, path] of [
      ["GET", base],
      ["POST", base],
    ] as const) {
      const res = await token.request(method, path, method === "GET" ? undefined : {});
      expect([res.status, code(res)]).toEqual([403, "token_not_allowed"]);
    }
  });
});
