import { PROJECT_COLORS, PROJECT_ROLES } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

describe("/projects", () => {
  test("create, read by ID and slug, change, archive", async () => {
    const { api } = testApp();

    const created = await api("POST", "/projects", { name: "Moonbase", description: "Game" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      slug: "moonbase",
      name: "Moonbase",
      archivedAt: null,
    });
    const id = created.body.id;

    expect((await api("GET", `/projects/${id}`)).body.slug).toBe("moonbase");
    expect((await api("GET", "/projects/moonbase")).body.id).toBe(id);

    const renamed = await api("PATCH", "/projects/moonbase", { name: "Moonbase 2" });
    expect(renamed.body).toMatchObject({ name: "Moonbase 2", slug: "moonbase" });

    const archived = await api("POST", `/projects/${id}/archive`);
    expect(archived.body.archivedAt).toEqual(expect.any(String));
    expect((await api("GET", "/projects")).body.items).toEqual([]);
    expect((await api("GET", "/projects?archive=archived")).body.items).toHaveLength(1);

    const restored = await api("POST", `/projects/${id}/unarchive`);
    expect(restored.body.archivedAt).toBeNull();
    expect((await api("GET", "/projects")).body.items).toHaveLength(1);
  });

  test("errors: unknown 404, slug taken 409, invalid 400", async () => {
    const { api } = testApp();
    await api("POST", "/projects", { name: "A", slug: "a" });

    expect((await api("GET", "/projects/nix")).status).toBe(404);
    const conflict = await api("POST", "/projects", { name: "B", slug: "a" });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("conflict");
    expect((await api("POST", "/projects", { name: "" })).status).toBe(400);
    expect((await api("POST", "/projects", { name: "C", slug: "Not Valid" })).status).toBe(400);
    expect((await api("PATCH", "/projects/a", { slug: "b" })).body.slug).toBe("b");
  });

  describe("role: the requester's effective role (ADR 0016)", () => {
    test("member: their role, in each of the four roles, in list and single fetch", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      for (const role of PROJECT_ROLES) {
        const member = t.user(`m-${role}`, { projects: { a: role } });
        const list = await member.request("GET", "/projects");
        expect(list.body.items.map((p: { role: string }) => p.role)).toEqual([role]);
        expect((await member.request("GET", "/projects/a")).body.role).toBe(role);
      }
    });

    test("global admin (session) and admin token: project admin, even without membership", async () => {
      const t = testApp();
      const created = await t.api("POST", "/projects", { name: "A", slug: "a" });
      expect(created.body.role).toBe("project_admin");
      expect((await t.api("GET", "/projects")).body.items[0].role).toBe("project_admin");
      expect((await t.api("GET", "/projects/a")).body.role).toBe("project_admin");
      expect((await t.api("PATCH", "/projects/a", { name: "A2" })).body.role).toBe("project_admin");
      expect((await t.api("POST", "/projects/a/archive")).body.role).toBe("project_admin");
      expect((await t.api("POST", "/projects/a/unarchive")).body.role).toBe("project_admin");

      const admin = t.user("boss", { isAdmin: true });
      expect((await admin.request("GET", "/projects")).body.items[0].role).toBe("project_admin");
      expect((await admin.request("GET", "/projects/a")).body.role).toBe("project_admin");
    });

    test("project admin via session: change, archive and restore carry their role", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      const lead = t.user("lead", { projects: { a: "project_admin" } });
      expect((await lead.request("PATCH", "/projects/a", { name: "A2" })).body.role).toBe(
        "project_admin",
      );
      expect((await lead.request("POST", "/projects/a/archive")).body.role).toBe("project_admin");
      expect((await lead.request("POST", "/projects/a/unarchive")).body.role).toBe("project_admin");
    });

    test("agent token: editor in every reachable project", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      await t.api("POST", "/projects", { name: "B", slug: "b" });
      const bot = t.token(t.agent("bot").id);
      const list = await bot.request("GET", "/projects");
      expect(list.body.items.map((p: { role: string }) => p.role)).toEqual(["editor", "editor"]);
      expect((await bot.request("GET", "/projects/b")).body.role).toBe("editor");
    });

    test("a project admin's personal token: at most editor (ceiling), scopes do not narrow", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      const lead = t.user("lead", { projects: { a: "project_admin" } });
      const personal = t.token(lead.id);
      expect((await personal.request("GET", "/projects")).body.items[0].role).toBe("editor");
      expect((await personal.request("GET", "/projects/a")).body.role).toBe("editor");

      const readOnly = t.token(lead.id, { scopes: ["read"] });
      expect((await readOnly.request("GET", "/projects/a")).body.role).toBe("editor");

      // A viewer stays viewer with their token; the ceiling raises nothing.
      const viewer = t.user("viewer", { projects: { a: "viewer" } });
      expect((await t.token(viewer.id).request("GET", "/projects/a")).body.role).toBe("viewer");
    });

    test("without membership: empty list and 404 on another project, via token too", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      await t.api("POST", "/projects", { name: "B", slug: "b" });
      const outsider = t.user("outside");
      expect((await outsider.request("GET", "/projects")).body.items).toEqual([]);
      const foreign = await outsider.request("GET", "/projects/a");
      expect(foreign.status).toBe(404);
      expect(foreign.body).not.toHaveProperty("role");

      const member = t.user("inside", { projects: { a: "viewer" } });
      expect((await member.request("GET", "/projects")).body.items).toEqual([
        expect.objectContaining({ slug: "a", role: "viewer" }),
      ]);
      expect((await member.request("GET", "/projects/b")).status).toBe(404);
      expect((await t.token(member.id).request("GET", "/projects/b")).status).toBe(404);
    });
  });

  describe("color: the project's color (ADR 0029)", () => {
    const colorsOf = async (t: ReturnType<typeof testApp>) =>
      (await t.api("GET", "/projects?archive=all")).body.items.map(
        (p: { slug: string; color: string }) => [p.slug, p.color],
      );

    test("without a value the next free color in order, even in the twelfth project; GET and list name it", async () => {
      const t = testApp();
      const colors: string[] = [];
      for (let i = 1; i <= 12; i++) {
        // The body of a client that knows nothing about colors: name, slug, description.
        const res = await t.api("POST", "/projects", {
          name: `P${i}`,
          slug: `p${i}`,
          description: "Game",
        });
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        colors.push(res.body.color);
      }
      expect(colors).toEqual([...PROJECT_COLORS, "amber", "teal"]);
      expect((await t.api("GET", "/projects/p3")).body.color).toBe("violet");
      // The list comes sorted by name (`P1`, `P10`, …); comparison is per slug.
      expect(Object.fromEntries(await colorsOf(t))).toEqual(
        Object.fromEntries(colors.map((color, i) => [`p${i + 1}`, color])),
      );
    });

    test("with a value exactly this color; the next one without a value takes the first free one", async () => {
      const t = testApp();
      const chosen = await t.api("POST", "/projects", { name: "A", color: "orchid" });
      expect([chosen.status, chosen.body.color]).toEqual([201, "orchid"]);
      expect((await t.api("GET", "/projects/a")).body.color).toBe("orchid");
      // `orchid` is taken, `amber` and `teal` are not.
      const next = [];
      for (const name of ["B", "C", "D"]) {
        next.push((await t.api("POST", "/projects", { name })).body.color);
      }
      expect(next).toEqual(["amber", "teal", "violet"]);
      // The same color may be assigned twice if someone names it explicitly.
      expect((await t.api("POST", "/projects", { name: "E", color: "orchid" })).body.color).toBe(
        "orchid",
      );
    });

    test("archived projects count too: the next one does not get the archived one's color", async () => {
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

    test("an invalid color is an invalid request (400 validation_failed), nothing is created or changed", async () => {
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

    test("change: project admin via session and the admin token; name, slug and description stay", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a", description: "Game" });
      const lead = t.user("lead", { projects: { a: "project_admin" } });
      const byLead = await lead.request("PATCH", "/projects/a", { color: "rose" });
      expect(byLead.status, JSON.stringify(byLead.body)).toBe(200);
      expect(byLead.body).toMatchObject({
        slug: "a",
        name: "A",
        description: "Game",
        color: "rose",
        role: "project_admin",
      });
      const byAdmin = await t.api("PATCH", "/projects/a", { color: "sky", name: "A2" });
      expect(byAdmin.body).toMatchObject({ name: "A2", color: "sky" });
      expect((await t.api("GET", "/projects/a")).body.color).toBe("sky");
      // The same color again is not an error.
      expect((await t.api("PATCH", "/projects/a", { color: "sky" })).status).toBe(200);
    });

    test("viewer, commenter and editor may not change the color (403 insufficient_role as for the name)", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      for (const role of ["viewer", "commenter", "editor"] as const) {
        const member = t.user(`m-${role}`, { projects: { a: role } });
        const denied = await member.request("PATCH", "/projects/a", { color: "sky" });
        expect([denied.status, denied.body.error.code], role).toEqual([403, "insufficient_role"]);
      }
      // A project admin's token also acts at most as editor.
      const lead = t.user("lead", { projects: { a: "project_admin" } });
      const viaToken = await t.token(lead.id).request("PATCH", "/projects/a", { color: "sky" });
      expect([viaToken.status, viaToken.body.error.code]).toEqual([403, "insufficient_role"]);
      expect((await t.api("GET", "/projects/a")).body.color).toBe("amber");
    });
  });

  describe("creating with an agent token without project restriction (ADR 0020)", () => {
    /** `POST /projects` with `auth` (bearer or cookie) and optionally an `Idempotency-Key`. */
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
      // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
      return { status: res.status, body: (await res.json()) as any, res };
    }
    const projectCount = (t: ReturnType<typeof testApp>) =>
      (t.db.$client.prepare("SELECT count(*) AS n FROM projects").get() as { n: number }).n;

    test("creates, acts as editor in it and creates a candidate set right away; without members, admins see it", async () => {
      const t = testApp();
      const bot = t.agent("comfy-bot");
      const client = t.token(bot.id);
      const created = await create(t, client, {
        name: "Moon Base",
        description: "Everything for the moon",
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body).toMatchObject({
        slug: "moon-base",
        name: "Moon Base",
        description: "Everything for the moon",
        archivedAt: null,
        role: "editor",
      });
      const set = await client.request("POST", "/projects/moon-base/candidate-sets", {
        name: "Run 1",
      });
      expect([set.status, set.body.ref]).toEqual([201, "moon-base/run-1"]);
      expect((await client.request("GET", "/projects/moon-base")).body.role).toBe("editor");

      // No members; a global admin sees it like every project, a human without membership does not.
      expect((await t.api("GET", "/projects/moon-base/members")).body.items).toEqual([]);
      const robin = t.user("robin", { isAdmin: true });
      expect((await robin.request("GET", "/projects")).body.items).toEqual([
        expect.objectContaining({ slug: "moon-base", role: "project_admin" }),
      ]);
      expect((await t.user("nora").request("GET", "/projects/moon-base")).status).toBe(404);

      // In the audit log with the agent as the actor.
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

    test("other tokens 403 token_not_allowed, sessions without admin rights 403 admin_required, without write insufficient_scope", async () => {
      const t = testApp();
      const a = (await t.api("POST", "/projects", { name: "A" })).body;
      const bot = t.agent("comfy-bot");
      const ed = t.user("ed", { projects: { [a.id]: "editor" } });
      const robin = t.user("robin", { isAdmin: true });
      const before = projectCount(t);
      for (const [label, client] of [
        ["restricted agent token", t.token(bot.id, { projects: [a.id] })],
        [
          "restricted agent token with read only",
          t.token(bot.id, { projects: [a.id], scopes: ["read"] }),
        ],
        ["personal token of an editor", t.token(ed.id)],
        ["personal token of a global admin", t.token(robin.id)],
      ] as const) {
        const res = await create(t, client, { name: "New" });
        expect([res.status, res.body.error.code], label).toEqual([403, "token_not_allowed"]);
        expect(res.body.error.message, label).toContain("agent token without project restriction");
      }
      for (const scopes of [["read"], ["comment"], ["read", "comment"]] as const) {
        const res = await create(t, t.token(bot.id, { scopes: [...scopes] }), { name: "New" });
        expect([res.status, res.body.error.code], scopes.join("+")).toEqual([
          403,
          "insufficient_scope",
        ]);
      }
      for (const session of [ed, t.user("pia", { projects: { [a.id]: "project_admin" } })]) {
        const res = await create(t, session, { name: "New" });
        expect([res.status, res.body.error.code]).toEqual([403, "admin_required"]);
      }
      // Agents have no password; an agent's session (only in tests) has no admin rights.
      const agentSession = t.user("bot-session", { kind: "agent" });
      expect((await create(t, agentSession, { name: "New" })).body.error.code).toBe(
        "admin_required",
      );
      expect(projectCount(t)).toBe(before);

      // Global admin via session, admin token and the unrestricted agent token with write.
      expect((await create(t, robin, { name: "New" })).status).toBe(201);
      expect((await create(t, { token: TEST_TOKEN }, { name: "New" })).status).toBe(201);
      expect(
        (await create(t, t.token(bot.id, { scopes: ["write"] }), { name: "New 3" })).status,
      ).toBe(201);
      expect(projectCount(t)).toBe(before + 3);
    });

    test("the same Idempotency-Key twice: the same project, no second one, one row in the audit log", async () => {
      const t = testApp();
      const client = t.token(t.agent("comfy-bot").id);
      const body = { name: "Moon Base", slug: "moon" };
      const first = await create(t, client, body, "project-1");
      expect(first.status).toBe(201);
      expect(first.res.headers.get("idempotent-replayed")).toBeNull();
      const again = await create(t, client, body, "project-1");
      expect([again.status, again.res.headers.get("idempotent-replayed")]).toEqual([201, "true"]);
      expect(again.body).toEqual(first.body);
      expect(projectCount(t)).toBe(1);
      const audit = t.db.$client
        .prepare("SELECT count(*) AS n FROM audit_events WHERE action = 'project.created'")
        .get() as { n: number };
      expect(audit.n).toBe(1);
      // The same key with a different body: 422, nothing created.
      const reused = await create(t, client, { name: "Different" }, "project-1");
      expect([reused.status, reused.body.error.code]).toEqual([422, "idempotency_key_reused"]);
      // Without a key nothing is created twice, the slug is taken.
      expect((await create(t, client, body)).body.error.code).toBe("slug_taken");
      expect(projectCount(t)).toBe(1);

      // For sessions too: an admin repeats with the same key and gets no `moon-base-2`.
      const robin = t.user("robin", { isAdmin: true });
      const session = await create(t, robin, { name: "Mars" }, "project-1");
      const replay = await create(t, robin, { name: "Mars" }, "project-1");
      expect([
        session.status,
        replay.status,
        replay.res.headers.get("idempotent-replayed"),
      ]).toEqual([201, 201, "true"]);
      expect(replay.body.id).toBe(session.body.id);
      expect(projectCount(t)).toBe(2);
    });

    test("slug taken: the agent gets 409 slug_taken with the existing project, an admin session a free slug", async () => {
      const t = testApp();
      const existing = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
      const client = t.token(t.agent("comfy-bot").id);
      for (const body of [
        { name: "Moonbase" },
        { name: "Moonbase", description: "once more" },
        { name: "Something else", slug: "moonbase" },
        { name: "Per ID", slug: existing.id },
      ]) {
        const res = await create(t, client, body);
        expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual([
          409,
          "slug_taken",
        ]);
        expect(res.body.error.details).toEqual({
          project: { id: existing.id, slug: "moonbase", name: "Moonbase" },
        });
      }
      expect(projectCount(t)).toBe(1);

      const robin = t.user("robin", { isAdmin: true });
      const free = await create(t, robin, { name: "Moonbase" });
      expect([free.status, free.body.slug]).toEqual([201, "moonbase-2"]);
      expect((await t.api("POST", "/projects", { name: "Moonbase" })).body.slug).toBe("moonbase-3");
      const given = await create(t, robin, { name: "X", slug: "moonbase" });
      expect([given.status, given.body.error.code]).toEqual([409, "conflict"]);
    });
  });
});
