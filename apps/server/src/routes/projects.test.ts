import { PROJECT_COLORS, PROJECT_ROLES } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

describe("/projects", () => {
  test("anlegen, lesen per ID und Slug, ändern, archivieren", async () => {
    const { api } = testApp();

    const created = await api("POST", "/projects", { name: "Space Boys", description: "Spiel" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      slug: "space-boys",
      name: "Space Boys",
      archivedAt: null,
    });
    const id = created.body.id;

    expect((await api("GET", `/projects/${id}`)).body.slug).toBe("space-boys");
    expect((await api("GET", "/projects/space-boys")).body.id).toBe(id);

    const renamed = await api("PATCH", "/projects/space-boys", { name: "Space Boys 2" });
    expect(renamed.body).toMatchObject({ name: "Space Boys 2", slug: "space-boys" });

    const archived = await api("POST", `/projects/${id}/archive`);
    expect(archived.body.archivedAt).toEqual(expect.any(String));
    expect((await api("GET", "/projects")).body.items).toEqual([]);
    expect((await api("GET", "/projects?archive=archived")).body.items).toHaveLength(1);

    const restored = await api("POST", `/projects/${id}/unarchive`);
    expect(restored.body.archivedAt).toBeNull();
    expect((await api("GET", "/projects")).body.items).toHaveLength(1);
  });

  test("Fehler: unbekannt 404, Slug vergeben 409, ungültig 400", async () => {
    const { api } = testApp();
    await api("POST", "/projects", { name: "A", slug: "a" });

    expect((await api("GET", "/projects/nix")).status).toBe(404);
    const conflict = await api("POST", "/projects", { name: "B", slug: "a" });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("conflict");
    expect((await api("POST", "/projects", { name: "" })).status).toBe(400);
    expect((await api("POST", "/projects", { name: "C", slug: "Nicht Gültig" })).status).toBe(400);
    expect((await api("PATCH", "/projects/a", { slug: "b" })).body.slug).toBe("b");
  });

  describe("role: die wirksame Rolle des Anfragenden (ADR 0016)", () => {
    test("Mitglied: seine Rolle, in jeder der vier Rollen, in Liste und Einzelabruf", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      for (const role of PROJECT_ROLES) {
        const member = t.user(`m-${role}`, { projects: { a: role } });
        const list = await member.request("GET", "/projects");
        expect(list.body.items.map((p: { role: string }) => p.role)).toEqual([role]);
        expect((await member.request("GET", "/projects/a")).body.role).toBe(role);
      }
    });

    test("globaler Admin (Session) und Admin-Token: Projekt-Admin, auch ohne Mitgliedschaft", async () => {
      const t = testApp();
      const created = await t.api("POST", "/projects", { name: "A", slug: "a" });
      expect(created.body.role).toBe("project_admin");
      expect((await t.api("GET", "/projects")).body.items[0].role).toBe("project_admin");
      expect((await t.api("GET", "/projects/a")).body.role).toBe("project_admin");
      expect((await t.api("PATCH", "/projects/a", { name: "A2" })).body.role).toBe("project_admin");
      expect((await t.api("POST", "/projects/a/archive")).body.role).toBe("project_admin");
      expect((await t.api("POST", "/projects/a/unarchive")).body.role).toBe("project_admin");

      const admin = t.user("chefin", { isAdmin: true });
      expect((await admin.request("GET", "/projects")).body.items[0].role).toBe("project_admin");
      expect((await admin.request("GET", "/projects/a")).body.role).toBe("project_admin");
    });

    test("Projekt-Admin per Session: Ändern, Archivieren und Wiederherstellen tragen seine Rolle", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      const lead = t.user("lead", { projects: { a: "project_admin" } });
      expect((await lead.request("PATCH", "/projects/a", { name: "A2" })).body.role).toBe(
        "project_admin",
      );
      expect((await lead.request("POST", "/projects/a/archive")).body.role).toBe("project_admin");
      expect((await lead.request("POST", "/projects/a/unarchive")).body.role).toBe("project_admin");
    });

    test("Agent-Token: Bearbeiter in jedem erreichbaren Projekt", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      await t.api("POST", "/projects", { name: "B", slug: "b" });
      const bot = t.token(t.agent("bot").id);
      const list = await bot.request("GET", "/projects");
      expect(list.body.items.map((p: { role: string }) => p.role)).toEqual(["editor", "editor"]);
      expect((await bot.request("GET", "/projects/b")).body.role).toBe("editor");
    });

    test("persönliches Token eines Projekt-Admins: höchstens Bearbeiter (Obergrenze), Scopes verengen nicht", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      const lead = t.user("lead", { projects: { a: "project_admin" } });
      const personal = t.token(lead.id);
      expect((await personal.request("GET", "/projects")).body.items[0].role).toBe("editor");
      expect((await personal.request("GET", "/projects/a")).body.role).toBe("editor");

      const readOnly = t.token(lead.id, { scopes: ["read"] });
      expect((await readOnly.request("GET", "/projects/a")).body.role).toBe("editor");

      // Ein Betrachter bleibt mit seinem Token Betrachter; die Obergrenze hebt nichts an.
      const viewer = t.user("viewer", { projects: { a: "viewer" } });
      expect((await t.token(viewer.id).request("GET", "/projects/a")).body.role).toBe("viewer");
    });

    test("ohne Mitgliedschaft: leere Liste und 404 am fremden Projekt, auch per Token", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      await t.api("POST", "/projects", { name: "B", slug: "b" });
      const outsider = t.user("draussen");
      expect((await outsider.request("GET", "/projects")).body.items).toEqual([]);
      const foreign = await outsider.request("GET", "/projects/a");
      expect(foreign.status).toBe(404);
      expect(foreign.body).not.toHaveProperty("role");

      const member = t.user("drinnen", { projects: { a: "viewer" } });
      expect((await member.request("GET", "/projects")).body.items).toEqual([
        expect.objectContaining({ slug: "a", role: "viewer" }),
      ]);
      expect((await member.request("GET", "/projects/b")).status).toBe(404);
      expect((await t.token(member.id).request("GET", "/projects/b")).status).toBe(404);
    });
  });

  describe("color: die Farbe des Projekts (ADR 0029)", () => {
    const colorsOf = async (t: ReturnType<typeof testApp>) =>
      (await t.api("GET", "/projects?archive=all")).body.items.map(
        (p: { slug: string; color: string }) => [p.slug, p.color],
      );

    test("ohne Angabe die nächste freie Farbe der Reihe nach, auch im zwölften Projekt; GET und Liste nennen sie", async () => {
      const t = testApp();
      const colors: string[] = [];
      for (let i = 1; i <= 12; i++) {
        // Der Body eines Clients ohne Wissen von Farben: Name, Slug, Beschreibung.
        const res = await t.api("POST", "/projects", {
          name: `P${i}`,
          slug: `p${i}`,
          description: "Spiel",
        });
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        colors.push(res.body.color);
      }
      expect(colors).toEqual([...PROJECT_COLORS, "amber", "teal"]);
      expect((await t.api("GET", "/projects/p3")).body.color).toBe("violet");
      // Die Liste kommt nach Name sortiert (`P1`, `P10`, …); verglichen wird je Slug.
      expect(Object.fromEntries(await colorsOf(t))).toEqual(
        Object.fromEntries(colors.map((color, i) => [`p${i + 1}`, color])),
      );
    });

    test("mit Angabe genau diese Farbe; die nächste ohne Angabe nimmt die erste freie", async () => {
      const t = testApp();
      const chosen = await t.api("POST", "/projects", { name: "A", color: "orchid" });
      expect([chosen.status, chosen.body.color]).toEqual([201, "orchid"]);
      expect((await t.api("GET", "/projects/a")).body.color).toBe("orchid");
      // `orchid` ist vergeben, `amber` und `teal` sind es nicht.
      const next = [];
      for (const name of ["B", "C", "D"]) {
        next.push((await t.api("POST", "/projects", { name })).body.color);
      }
      expect(next).toEqual(["amber", "teal", "violet"]);
      // Dieselbe Farbe darf zweimal vergeben werden, wenn jemand sie ausdrücklich nennt.
      expect((await t.api("POST", "/projects", { name: "E", color: "orchid" })).body.color).toBe(
        "orchid",
      );
    });

    test("archivierte Projekte zählen mit: Das nächste bekommt nicht die Farbe des archivierten", async () => {
      const t = testApp();
      const a = (await t.api("POST", "/projects", { name: "A" })).body;
      await t.api("POST", "/projects", { name: "B" });
      await t.api("POST", `/projects/${a.id}/archive`);
      expect((await t.api("POST", "/projects", { name: "C" })).body.color).toBe("violet");
      expect(await colorsOf(t)).toEqual([
        ["a", "amber"],
        ["b", "teal"],
        ["c", "violet"],
      ]);
    });

    test("eine ungültige Farbe ist eine ungültige Anfrage (400 validation_failed), nichts wird angelegt oder geändert", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      for (const color of ["pink", "AMBER", "", null, 3, ["amber"]]) {
        const created = await t.api("POST", "/projects", { name: "B", color });
        expect([created.status, created.body.error.code], JSON.stringify(color)).toEqual([
          400,
          "validation_failed",
        ]);
        const patched = await t.api("PATCH", "/projects/a", { color });
        expect([patched.status, patched.body.error.code], JSON.stringify(color)).toEqual([
          400,
          "validation_failed",
        ]);
      }
      expect(await colorsOf(t)).toEqual([["a", "amber"]]);
    });

    test("ändern: Projekt-Admin per Session und das Admin-Token; Name, Slug und Beschreibung bleiben", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a", description: "Spiel" });
      const lead = t.user("lead", { projects: { a: "project_admin" } });
      const byLead = await lead.request("PATCH", "/projects/a", { color: "rose" });
      expect(byLead.status, JSON.stringify(byLead.body)).toBe(200);
      expect(byLead.body).toMatchObject({
        slug: "a",
        name: "A",
        description: "Spiel",
        color: "rose",
        role: "project_admin",
      });
      const byAdmin = await t.api("PATCH", "/projects/a", { color: "sky", name: "A2" });
      expect(byAdmin.body).toMatchObject({ name: "A2", color: "sky" });
      expect((await t.api("GET", "/projects/a")).body.color).toBe("sky");
      // Dieselbe Farbe noch einmal ist kein Fehler.
      expect((await t.api("PATCH", "/projects/a", { color: "sky" })).status).toBe(200);
    });

    test("Betrachter, Kommentator und Bearbeiter dürfen die Farbe nicht ändern (403 insufficient_role wie beim Namen)", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      for (const role of ["viewer", "commenter", "editor"] as const) {
        const member = t.user(`m-${role}`, { projects: { a: role } });
        const denied = await member.request("PATCH", "/projects/a", { color: "sky" });
        expect([denied.status, denied.body.error.code], role).toEqual([403, "insufficient_role"]);
      }
      // Auch das Token eines Projekt-Admins wirkt höchstens als Bearbeiter.
      const lead = t.user("lead", { projects: { a: "project_admin" } });
      const viaToken = await t.token(lead.id).request("PATCH", "/projects/a", { color: "sky" });
      expect([viaToken.status, viaToken.body.error.code]).toEqual([403, "insufficient_role"]);
      expect((await t.api("GET", "/projects/a")).body.color).toBe("amber");
    });
  });

  describe("anlegen mit einem Agenten-Token ohne Projektbeschränkung (ADR 0020)", () => {
    /** `POST /projects` mit `auth` (Bearer oder Cookie) und optional einem `Idempotency-Key`. */
    async function create(
      t: ReturnType<typeof testApp>,
      auth: { token: string } | { cookie: string },
      body: unknown,
      key?: string,
    ) {
      const res = await t.app.request("/api/v1/projects", {
        method: "POST",
        headers: {
          ...("token" in auth
            ? { Authorization: `Bearer ${auth.token}` }
            : { Cookie: auth.cookie, Origin: TEST_PUBLIC_URL }),
          "Content-Type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: JSON.stringify(body),
      });
      // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
      return { status: res.status, body: (await res.json()) as any, res };
    }
    const projectCount = (t: ReturnType<typeof testApp>) =>
      (t.db.$client.prepare("SELECT count(*) AS n FROM projects").get() as { n: number }).n;

    test("legt an, wirkt darin als Bearbeiter und legt gleich ein Kandidaten-Set an; ohne Mitglieder, Admins sehen es", async () => {
      const t = testApp();
      const bot = t.agent("comfy-bot");
      const client = t.token(bot.id);
      const created = await create(t, client, {
        name: "Moon Base",
        description: "Alles für den Mond",
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body).toMatchObject({
        slug: "moon-base",
        name: "Moon Base",
        description: "Alles für den Mond",
        archivedAt: null,
        role: "editor",
      });
      const set = await client.request("POST", "/projects/moon-base/candidate-sets", {
        name: "Lauf 1",
      });
      expect([set.status, set.body.ref]).toEqual([201, "moon-base/lauf-1"]);
      expect((await client.request("GET", "/projects/moon-base")).body.role).toBe("editor");

      // Keine Mitglieder; ein globaler Admin sieht es wie jedes Projekt, ein Mensch ohne Mitgliedschaft nicht.
      expect((await t.api("GET", "/projects/moon-base/members")).body.items).toEqual([]);
      const rainer = t.user("rainer", { isAdmin: true });
      expect((await rainer.request("GET", "/projects")).body.items).toEqual([
        expect.objectContaining({ slug: "moon-base", role: "project_admin" }),
      ]);
      expect((await t.user("nora").request("GET", "/projects/moon-base")).status).toBe(404);

      // Im Audit-Log mit dem Agenten als Akteur.
      const row = t.db.$client
        .prepare("SELECT * FROM audit_events WHERE action = 'project.created'")
        .get() as Record<string, unknown>;
      expect(row).toMatchObject({
        auth: "token",
        actor_id: bot.id,
        actor_handle: "comfy-bot",
        token_id: client.id,
        project_id: created.body.id,
        target_ref: "moon-base",
      });
    });

    test("andere Tokens 403 token_not_allowed, Sessions ohne Admin-Recht 403 admin_required, ohne write insufficient_scope", async () => {
      const t = testApp();
      const a = (await t.api("POST", "/projects", { name: "A" })).body;
      const bot = t.agent("comfy-bot");
      const ed = t.user("ed", { projects: { [a.id]: "editor" } });
      const rainer = t.user("rainer", { isAdmin: true });
      const before = projectCount(t);
      for (const [label, client] of [
        ["beschränktes Agenten-Token", t.token(bot.id, { projects: [a.id] })],
        [
          "beschränktes Agenten-Token nur mit read",
          t.token(bot.id, { projects: [a.id], scopes: ["read"] }),
        ],
        ["persönliches Token eines Bearbeiters", t.token(ed.id)],
        ["persönliches Token eines globalen Admins", t.token(rainer.id)],
      ] as const) {
        const res = await create(t, client, { name: "Neu" });
        expect([res.status, res.body.error.code], label).toEqual([403, "token_not_allowed"]);
        expect(res.body.error.message, label).toContain("Agenten-Token ohne Projektbeschränkung");
      }
      for (const scopes of [["read"], ["comment"], ["read", "comment"]] as const) {
        const res = await create(t, t.token(bot.id, { scopes: [...scopes] }), { name: "Neu" });
        expect([res.status, res.body.error.code], scopes.join("+")).toEqual([
          403,
          "insufficient_scope",
        ]);
      }
      for (const session of [ed, t.user("pia", { projects: { [a.id]: "project_admin" } })]) {
        const res = await create(t, session, { name: "Neu" });
        expect([res.status, res.body.error.code]).toEqual([403, "admin_required"]);
      }
      // Agenten haben kein Passwort; eine Session eines Agenten (nur in Tests) hat keine Admin-Rechte.
      const agentSession = t.user("bot-session", { kind: "agent" });
      expect((await create(t, agentSession, { name: "Neu" })).body.error.code).toBe(
        "admin_required",
      );
      expect(projectCount(t)).toBe(before);

      // Globaler Admin per Session, Admin-Token und das unbeschränkte Agenten-Token mit write.
      expect((await create(t, rainer, { name: "Neu" })).status).toBe(201);
      expect((await create(t, { token: TEST_TOKEN }, { name: "Neu" })).status).toBe(201);
      expect(
        (await create(t, t.token(bot.id, { scopes: ["write"] }), { name: "Neu 3" })).status,
      ).toBe(201);
      expect(projectCount(t)).toBe(before + 3);
    });

    test("derselbe Idempotency-Key zweimal: dasselbe Projekt, kein zweites, eine Zeile im Audit-Log", async () => {
      const t = testApp();
      const client = t.token(t.agent("comfy-bot").id);
      const body = { name: "Moon Base", slug: "moon" };
      const first = await create(t, client, body, "projekt-1");
      expect(first.status).toBe(201);
      expect(first.res.headers.get("idempotent-replayed")).toBeNull();
      const again = await create(t, client, body, "projekt-1");
      expect([again.status, again.res.headers.get("idempotent-replayed")]).toEqual([201, "true"]);
      expect(again.body).toEqual(first.body);
      expect(projectCount(t)).toBe(1);
      const audit = t.db.$client
        .prepare("SELECT count(*) AS n FROM audit_events WHERE action = 'project.created'")
        .get() as { n: number };
      expect(audit.n).toBe(1);
      // Derselbe Schlüssel mit anderem Body: 422, nichts angelegt.
      const reused = await create(t, client, { name: "Anders" }, "projekt-1");
      expect([reused.status, reused.body.error.code]).toEqual([422, "idempotency_key_reused"]);
      // Ohne Schlüssel entsteht nichts doppelt, der Slug ist vergeben.
      expect((await create(t, client, body)).body.error.code).toBe("slug_taken");
      expect(projectCount(t)).toBe(1);

      // Auch für Sessions: Ein Admin wiederholt mit demselben Schlüssel und bekommt kein `moon-base-2`.
      const rainer = t.user("rainer", { isAdmin: true });
      const session = await create(t, rainer, { name: "Mars" }, "projekt-1");
      const replay = await create(t, rainer, { name: "Mars" }, "projekt-1");
      expect([
        session.status,
        replay.status,
        replay.res.headers.get("idempotent-replayed"),
      ]).toEqual([201, 201, "true"]);
      expect(replay.body.id).toBe(session.body.id);
      expect(projectCount(t)).toBe(2);
    });

    test("Slug vergeben: der Agent bekommt 409 slug_taken mit dem vorhandenen Projekt, eine Admin-Session einen freien Slug", async () => {
      const t = testApp();
      const existing = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
      const client = t.token(t.agent("comfy-bot").id);
      for (const body of [
        { name: "Space Boys" },
        { name: "Space Boys", description: "noch mal" },
        { name: "Ganz anders", slug: "space-boys" },
        { name: "Per ID", slug: existing.id },
      ]) {
        const res = await create(t, client, body);
        expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual([
          409,
          "slug_taken",
        ]);
        expect(res.body.error.details).toEqual({
          project: { id: existing.id, slug: "space-boys", name: "Space Boys" },
        });
      }
      expect(projectCount(t)).toBe(1);

      const rainer = t.user("rainer", { isAdmin: true });
      const free = await create(t, rainer, { name: "Space Boys" });
      expect([free.status, free.body.slug]).toEqual([201, "space-boys-2"]);
      expect((await t.api("POST", "/projects", { name: "Space Boys" })).body.slug).toBe(
        "space-boys-3",
      );
      const given = await create(t, rainer, { name: "X", slug: "space-boys" });
      expect([given.status, given.body.error.code]).toEqual([409, "conflict"]);
    });
  });
});
