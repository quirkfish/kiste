import { newId } from "@kiste/core";
import { createSession, schema } from "@kiste/core/db";
import { describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, testApp } from "../testing.ts";

type T = ReturnType<typeof testApp>;

/**
 * Mensch mit Session; mit `password` bekommt er einen Passwort-Hash, ohne den ein Admin für `last_admin` nicht zählt
 * (er könnte sich nicht anmelden).
 */
function human(
  t: T,
  handle: string,
  options: Parameters<T["user"]>[1] & { password?: boolean } = {},
) {
  const { password = true, ...rest } = options;
  const u = t.user(handle, rest);
  if (password) {
    t.db.$client.prepare("UPDATE users SET password_hash = 'x' WHERE id = ?").run(u.id);
  }
  return u;
}

const code = (res: { body: { error?: { code: string } } }) => res.body.error?.code;

describe("GET /accounts", () => {
  test("alle Menschen samt deaktivierten, keine Agenten, nach Handle, genau die Felder; lastActiveAt aus Session und Token", async () => {
    const t = testApp();
    t.agent("aa-bot");
    const zora = human(t, "zora");
    const anna = human(t, "anna", { isAdmin: true });
    // Ohne Session und Token: direkt angelegt.
    const idle = { id: newId(), handle: "mia", name: "Mia", kind: "human" as const };
    t.db.insert(schema.users).values(idle).run();
    expect((await t.api("POST", `/accounts/${zora.id}/disable`)).status).toBe(200);

    const { status, body } = await t.api("GET", "/accounts");
    expect(status).toBe(200);
    expect(body.items.map((a: { handle: string }) => a.handle)).toEqual(["anna", "mia", "zora"]);
    const byHandle = new Map(body.items.map((a: { handle: string }) => [a.handle, a]));
    expect(Object.keys(byHandle.get("anna") as object).sort()).toEqual(
      [
        "createdAt",
        "disabledAt",
        "handle",
        "id",
        "isAdmin",
        "lastActiveAt",
        "name",
        "resetLink",
      ].sort(),
    );
    expect(byHandle.get("anna")).toMatchObject({ id: anna.id, isAdmin: true, disabledAt: null });
    // Session beim Anlegen: `last_seen_at`.
    expect(typeof (byHandle.get("anna") as { lastActiveAt: unknown }).lastActiveAt).toBe("string");
    expect(byHandle.get("mia")).toMatchObject({ lastActiveAt: null, isAdmin: false });
    // Deaktiviert: Sessions gelöscht, kein Token, also `null`.
    expect(byHandle.get("zora")).toMatchObject({ lastActiveAt: null });
    expect(typeof (byHandle.get("zora") as { disabledAt: unknown }).disabledAt).toBe("string");

    // Token-Gebrauch zählt.
    const start = Date.now();
    expect((await t.token(idle.id).request("GET", "/projects")).status).toBe(200);
    const after = (await t.api("GET", "/accounts")).body.items.find(
      (a: { handle: string }) => a.handle === "mia",
    );
    expect(new Date(after.lastActiveAt).getTime()).toBeGreaterThanOrEqual(start);
  });
});

describe("Deaktivieren und Aktivieren", () => {
  test("Session sofort 401, Token 401; nach dem Aktivieren geht das Token, die Session nicht; Handle bleibt vergeben", async () => {
    const t = testApp();
    human(t, "rainer", { isAdmin: true });
    const anna = human(t, "anna");
    const token = t.token(anna.id);
    expect((await anna.request("GET", "/auth/me")).status).toBe(200);
    expect((await token.request("GET", "/projects")).status).toBe(200);

    const off = await t.api("POST", `/accounts/${anna.id}/disable`);
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ id: anna.id, handle: "anna" });
    expect(off.body.disabledAt).toEqual(expect.any(String));
    expect((await anna.request("GET", "/auth/me")).status).toBe(401);
    expect((await token.request("GET", "/projects")).status).toBe(401);
    const users = await t.api("GET", "/users");
    expect(users.body.items.map((u: { handle: string }) => u.handle)).not.toContain("anna");
    const again = await t.api("POST", `/accounts/${anna.id}/disable`);
    expect(again.status).toBe(200);
    expect(again.body.disabledAt).toBe(off.body.disabledAt);

    const taken = await t.api("POST", "/agents", { handle: "anna", name: "Bot" });
    expect(taken.status).toBe(409);
    expect(code(taken)).toBe("handle_taken");

    const on = await t.api("POST", `/accounts/${anna.id}/enable`);
    expect(on.status).toBe(200);
    expect(on.body.disabledAt).toBeNull();
    expect((await t.api("POST", `/accounts/${anna.id}/enable`)).status).toBe(200);
    expect((await token.request("GET", "/projects")).status).toBe(200);
    expect((await anna.request("GET", "/auth/me")).status).toBe(401);
  });
});

describe("Letzter Admin", () => {
  test("einziger aktiver Admin: Herabstufen und Deaktivieren mit dem Admin-Token 409; mit zwei geht es, danach wieder 409", async () => {
    const t = testApp();
    const a = human(t, "a", { isAdmin: true });
    for (const [method, path, body] of [
      ["PATCH", `/accounts/${a.id}`, { isAdmin: false }],
      ["POST", `/accounts/${a.id}/disable`, undefined],
    ] as const) {
      const res = await t.api(method, path, body);
      expect(res.status, path).toBe(409);
      expect(code(res)).toBe("last_admin");
    }
    expect((await t.api("GET", "/accounts")).body.items[0]).toMatchObject({
      isAdmin: true,
      disabledAt: null,
    });

    const b = human(t, "b", { isAdmin: true });
    expect((await t.api("PATCH", `/accounts/${a.id}`, { isAdmin: false })).body.isAdmin).toBe(
      false,
    );
    expect(code(await t.api("PATCH", `/accounts/${b.id}`, { isAdmin: false }))).toBe("last_admin");
    expect(code(await t.api("POST", `/accounts/${b.id}/disable`))).toBe("last_admin");
  });

  test("ein deaktivierter Admin zählt nicht mit", async () => {
    const t = testApp();
    const a = human(t, "a", { isAdmin: true });
    const b = human(t, "b", { isAdmin: true });
    expect((await t.api("POST", `/accounts/${b.id}/disable`)).status).toBe(200);
    const res = await t.api("PATCH", `/accounts/${a.id}`, { isAdmin: false });
    expect(res.status).toBe(409);
    expect(code(res)).toBe("last_admin");
  });

  test("scheitert `isAdmin`, bleibt auch der Name unverändert", async () => {
    const t = testApp();
    const a = human(t, "a", { isAdmin: true });
    const res = await t.api("PATCH", `/accounts/${a.id}`, { name: "Anders", isAdmin: false });
    expect(code(res)).toBe("last_admin");
    expect((await t.api("GET", "/accounts")).body.items[0]).toMatchObject({
      name: "a",
      isAdmin: true,
    });
  });
});

describe("Selbständerung", () => {
  test("eigenes Deaktivieren oder Herabstufen 409 `self_change`, auch mit weiteren Admins und vor `last_admin`", async () => {
    const t = testApp();
    const a = human(t, "a", { isAdmin: true });
    // Allein: `self_change` statt `last_admin`.
    expect(code(await a.request("PATCH", `/accounts/${a.id}`, { isAdmin: false }))).toBe(
      "self_change",
    );
    expect(code(await a.request("POST", `/accounts/${a.id}/disable`))).toBe("self_change");
    human(t, "b", { isAdmin: true });
    for (const [method, path, body] of [
      ["PATCH", `/accounts/${a.id}`, { isAdmin: false }],
      ["PATCH", `/accounts/${a.id}`, { name: "Anders", isAdmin: false }],
      ["POST", `/accounts/${a.id}/disable`, undefined],
    ] as const) {
      const res = await a.request(method, path, body);
      expect(res.status, path).toBe(409);
      expect(code(res)).toBe("self_change");
    }
    // Name und Beförderung des eigenen Kontos gehen.
    const ok = await a.request("PATCH", `/accounts/${a.id}`, { name: " Anna ", isAdmin: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ name: "Anna", isAdmin: true, disabledAt: null });
  });

  test("ein anderer Admin darf; das Admin-Token unterliegt nur `last_admin`", async () => {
    const t = testApp();
    const a = human(t, "a", { isAdmin: true });
    const b = human(t, "b", { isAdmin: true });
    expect((await b.request("PATCH", `/accounts/${a.id}`, { isAdmin: false })).status).toBe(200);
    expect((await t.api("PATCH", `/accounts/${a.id}`, { isAdmin: true })).status).toBe(200);
    expect((await t.api("POST", `/accounts/${b.id}/disable`)).status).toBe(200);
  });

  test("ein herabgestufter Admin bekommt mit seiner bestehenden Session sofort 403 `admin_required`", async () => {
    const t = testApp();
    const a = human(t, "a", { isAdmin: true });
    human(t, "b", { isAdmin: true });
    expect((await a.request("GET", "/accounts")).status).toBe(200);
    expect((await t.api("PATCH", `/accounts/${a.id}`, { isAdmin: false })).status).toBe(200);
    const res = await a.request("GET", "/accounts");
    expect(res.status).toBe(403);
    expect(code(res)).toBe("admin_required");
    expect((await a.request("GET", "/agents")).status).toBe(403);
  });
});

describe("Agenten sind keine Konten", () => {
  test("/accounts/{agentId} 404; /agents/{humanId}/disable 404; Agenten deaktivieren wie bisher", async () => {
    const t = testApp();
    const rainer = human(t, "rainer", { isAdmin: true });
    const bot = t.agent("comfy-bot");
    for (const [method, path, body] of [
      ["PATCH", `/accounts/${bot.id}`, { name: "X" }],
      ["PATCH", `/accounts/${bot.id}`, { isAdmin: true }],
      ["POST", `/accounts/${bot.id}/disable`, undefined],
      ["POST", `/accounts/${bot.id}/enable`, undefined],
    ] as const) {
      const res = await t.api(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(code(res)).toBe("not_found");
    }
    expect((await t.api("POST", `/agents/${rainer.id}/disable`)).status).toBe(404);
    expect((await t.api("GET", "/accounts")).body.items.map((a: { id: string }) => a.id)).toEqual([
      rainer.id,
    ]);

    // Agent deaktivieren: Sessions gelöscht, Tokens gelten nicht, fehlt in GET /users.
    const token = t.token(bot.id);
    createSession(t.db, bot.id);
    const off = await t.api("POST", `/agents/${bot.id}/disable`);
    expect(off.status).toBe(200);
    expect(off.body.disabledAt).toEqual(expect.any(String));
    expect(
      t.db.$client.prepare("SELECT count(*) AS n FROM sessions WHERE user_id = ?").get(bot.id),
    ).toEqual({ n: 0 });
    expect((await token.request("GET", "/projects")).status).toBe(401);
    const users = await t.api("GET", "/users");
    expect(users.body.items.map((u: { handle: string }) => u.handle)).not.toContain("comfy-bot");
    expect((await t.api("POST", `/agents/${bot.id}/enable`)).body.disabledAt).toBeNull();
    expect((await token.request("GET", "/projects")).status).toBe(200);
  });
});

describe("PATCH /accounts/{id}: Body", () => {
  test("`handle`, `email` und leerer Body 400; `name` getrimmt, 1 bis 200 Zeichen", async () => {
    const t = testApp();
    human(t, "rainer", { isAdmin: true });
    const anna = human(t, "anna");
    for (const body of [
      {},
      { handle: "neu" },
      { name: "Anna", handle: "neu" },
      { email: "a@example.org" },
      { name: "   " },
      { name: "x".repeat(201) },
      { isAdmin: "ja" },
    ]) {
      const res = await t.api("PATCH", `/accounts/${anna.id}`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const ok = await t.api("PATCH", `/accounts/${anna.id}`, { name: `  ${"x".repeat(200)}  ` });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ handle: "anna", name: "x".repeat(200) });
    const promoted = await t.api("PATCH", `/accounts/${anna.id}`, { isAdmin: true });
    expect(promoted.body.isAdmin).toBe(true);
  });
});

describe("Nur für Admins", () => {
  test("Nicht-Admin-Session (Betrachter, Projekt-Admin) 403 `admin_required`, API-Token 403 `token_not_allowed`", async () => {
    const t = testApp();
    const rainer = human(t, "rainer", { isAdmin: true });
    const target = human(t, "anna");
    await t.api("POST", "/projects", { name: "A" });
    const viewer = human(t, "betrachter", { projects: { a: "viewer" } });
    const projectAdmin = human(t, "chefin", { projects: { a: "project_admin" } });
    const routes = [
      ["GET", "/accounts", undefined],
      ["PATCH", `/accounts/${target.id}`, { name: "X" }],
      ["POST", `/accounts/${target.id}/disable`, undefined],
      ["POST", `/accounts/${target.id}/enable`, undefined],
    ] as const;
    for (const [method, path, body] of routes) {
      for (const who of [viewer, projectAdmin]) {
        const res = await who.request(method, path, body);
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(code(res)).toBe("admin_required");
      }
      for (const token of [t.token(rainer.id), t.token(viewer.id)]) {
        const res = await token.request(method, path, body);
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(code(res)).toBe("token_not_allowed");
      }
    }
    expect((await t.api("GET", "/accounts")).body.items[0]).toMatchObject({
      handle: "anna",
      name: "anna",
      disabledAt: null,
    });
  });
});

describe("PATCH /auth/me", () => {
  test("ändert den eigenen Namen, sichtbar in /auth/me und als Autor, auch ohne Mitgliedschaft", async () => {
    const t = testApp();
    await t.api("POST", "/projects", { name: "A" });
    const anna = human(t, "anna", { projects: { a: "editor" } });
    const asset = await t.api("POST", "/assets", { project: "a", name: "Anker" });
    const files = [{ path: "a.txt", sha256: await t.upload("hallo"), role: "main" }];
    expect(
      (await anna.request("POST", `/assets/${asset.body.id}/versions`, { files })).status,
    ).toBe(201);

    const res = await anna.request("PATCH", "/auth/me", { name: "  Anna Schmidt  " });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: anna.id,
      handle: "anna",
      name: "Anna Schmidt",
      kind: "human",
      isAdmin: false,
    });
    expect((await anna.request("GET", "/auth/me")).body.user.name).toBe("Anna Schmidt");
    const versions = await t.api("GET", `/assets/${asset.body.id}/versions`);
    expect(versions.body.items[0].creator).toMatchObject({ handle: "anna", name: "Anna Schmidt" });

    const loner = human(t, "ohne");
    expect((await loner.request("PATCH", "/auth/me", { name: "Ohne Projekt" })).status).toBe(200);
  });

  test("`handle` im Body 400, ohne Anmeldung 401, fremder Origin 403, API-Token 403 `token_not_allowed`, Admin-Token 403 `forbidden`", async () => {
    const t = testApp();
    const anna = human(t, "anna");
    expect((await anna.request("PATCH", "/auth/me", { name: "A", handle: "b" })).status).toBe(400);
    expect((await anna.request("PATCH", "/auth/me", {})).status).toBe(400);

    const send = (headers: Record<string, string>) =>
      t.app.request("/api/v1/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ name: "Neu" }),
      });
    expect((await send({})).status).toBe(401);
    const foreign = await send({ Cookie: anna.cookie, Origin: "https://boese.example" });
    expect(foreign.status).toBe(403);
    expect((await send({ Cookie: anna.cookie, Origin: TEST_PUBLIC_URL })).status).toBe(200);

    const viaToken = await t.token(anna.id).request("PATCH", "/auth/me", { name: "Neu" });
    expect(viaToken.status).toBe(403);
    expect(code(viaToken)).toBe("token_not_allowed");
    const admin = await t.api("PATCH", "/auth/me", { name: "Neu" });
    expect(admin.status).toBe(403);
    expect(code(admin)).toBe("forbidden");
  });
});
