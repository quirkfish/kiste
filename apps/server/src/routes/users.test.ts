import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
type Client = { request: (method: string, path: string) => Promise<{ status: number; body: any }> };

/** The handles from `GET /users` (status 200 assumed). */
async function handles(client: Client, query = "") {
  const { status, body } = await client.request("GET", `/users${query}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body.items.map((u: { handle: string }) => u.handle);
}

/**
 * Projects A and B; anna in A, ben in A and B, cleo only in B, dora without membership, eva disabled in A, the global
 * admin robin without membership; two agents.
 */
async function setup() {
  const t = testApp();
  const a = (await t.api("POST", "/projects", { name: "A" })).body;
  const b = (await t.api("POST", "/projects", { name: "B" })).body;
  const anna = t.user("anna", { projects: { a: "viewer" } });
  const ben = t.user("ben", { projects: { a: "editor", b: "commenter" } });
  const cleo = t.user("cleo", { projects: { b: "project_admin" } });
  const dora = t.user("dora");
  const eva = t.user("eva", { projects: { a: "editor" } });
  t.db.$client.prepare("UPDATE users SET disabled_at = 1 WHERE id = ?").run(eva.id);
  const robin = t.user("robin", { isAdmin: true });
  const bot = t.agent("comfy-bot");
  const idle = t.agent("idle-bot");
  return { ...t, a, b, anna, ben, cleo, dora, eva, robin, bot, idle };
}

describe("GET /users", () => {
  test("agents carry `lastActiveAt` from the last token use (for admins), humans do not have the field", async () => {
    const t = testApp();
    t.agent("idle-bot");
    const bot = t.agent("comfy-bot");
    const anna = t.user("anna"); // without membership: the admin still sees her.

    const byHandle = async () => {
      const { status, body } = await t.api("GET", "/users");
      expect(status).toBe(200);
      return new Map<string, Record<string, unknown>>(
        body.items.map((u: { handle: string }) => [u.handle, u]),
      );
    };
    const before = await byHandle();
    expect(before.get("comfy-bot")).toMatchObject({ kind: "agent", lastActiveAt: null });
    expect(before.get("idle-bot")).toMatchObject({ lastActiveAt: null });

    const start = Date.now();
    expect((await t.token(bot.id).request("GET", "/projects")).status).toBe(200);
    const after = await byHandle();
    const active = after.get("comfy-bot")?.lastActiveAt;
    expect(typeof active).toBe("string");
    expect(new Date(active as string).getTime()).toBeGreaterThanOrEqual(start);
    expect(new Date(active as string).getTime()).toBeLessThanOrEqual(Date.now());
    expect(after.get("idle-bot")?.lastActiveAt).toBeNull();
    // For humans the field is missing entirely.
    expect(after.get("anna")).toEqual({ id: anna.id, handle: "anna", name: "anna", kind: "human" });
  });

  test("humans only see each other with a common project, themselves always, agents always", async () => {
    const s = await setup();
    expect(await handles(s.anna)).toEqual(["anna", "ben", "comfy-bot", "idle-bot"]);
    expect(await handles(s.cleo)).toEqual(["ben", "cleo", "comfy-bot", "idle-bot"]);
    expect(await handles(s.ben)).toEqual(["anna", "ben", "cleo", "comfy-bot", "idle-bot"]);
    // Without membership: only themselves and the agents. The disabled eva is missing everywhere.
    expect(await handles(s.dora)).toEqual(["comfy-bot", "dora", "idle-bot"]);
  });

  test("global admins (session, admin token) see all active humans and `lastActiveAt`; otherwise the field is missing", async () => {
    const s = await setup();
    const everyone = ["anna", "ben", "cleo", "comfy-bot", "dora", "idle-bot", "robin"];
    expect(await handles(s.robin)).toEqual(everyone);
    expect(await handles({ request: s.api })).toEqual(everyone);
    for (const client of [s.robin, { request: s.api }]) {
      const { body } = await client.request("GET", "/users");
      const agents = body.items.filter((u: { kind: string }) => u.kind === "agent");
      for (const agent of agents) expect(agent).toHaveProperty("lastActiveAt", null);
    }
    // A global admin's token is not an admin: members of any project plus themselves, without `lastActiveAt`.
    const adminToken = s.token(s.robin.id);
    expect(await handles(adminToken)).toEqual([
      "anna",
      "ben",
      "cleo",
      "comfy-bot",
      "idle-bot",
      "robin",
    ]);
    for (const client of [adminToken, s.anna, s.dora, s.token(s.bot.id)]) {
      const { body } = await client.request("GET", "/users");
      for (const user of body.items) expect(user).not.toHaveProperty("lastActiveAt");
    }
  });

  test("tokens: a human only projects from token and membership, an agent its project list, without a list every project", async () => {
    const s = await setup();
    // ben is in A and B; his token on B only sees the members of B.
    expect(await handles(s.token(s.ben.id, { projects: [s.b.id] }))).toEqual([
      "ben",
      "cleo",
      "comfy-bot",
      "idle-bot",
    ]);
    // anna's token on B: she is not a member there, the intersection is empty.
    expect(await handles(s.token(s.anna.id, { projects: [s.b.id] }))).toEqual([
      "anna",
      "comfy-bot",
      "idle-bot",
    ]);
    expect(await handles(s.token(s.bot.id, { projects: [s.a.id] }))).toEqual([
      "anna",
      "ben",
      "comfy-bot",
      "idle-bot",
    ]);
    expect(await handles(s.token(s.bot.id))).toEqual([
      "anna",
      "ben",
      "cleo",
      "comfy-bot",
      "idle-bot",
    ]);
  });

  test("`?project=`: only members plus agents; invisible and unknown the same 404; disabled ones are missing", async () => {
    const s = await setup();
    expect(await handles(s.ben, "?project=b")).toEqual(["ben", "cleo", "comfy-bot", "idle-bot"]);
    expect(await handles(s.ben, `?project=${s.a.id}`)).toEqual([
      "anna",
      "ben",
      "comfy-bot",
      "idle-bot",
    ]);
    // The admin is not a member of A and is missing there, also in his own request.
    expect(await handles(s.robin, "?project=a")).toEqual(["anna", "ben", "comfy-bot", "idle-bot"]);
    expect(await handles(s.token(s.bot.id), "?project=a&prefix=b")).toEqual(["ben"]);

    const hidden = await s.anna.request("GET", "/users?project=b");
    const unknown = await s.anna.request("GET", "/users?project=does-not-exist");
    expect(hidden.status).toBe(404);
    expect(hidden).toEqual(unknown);
    expect((await s.dora.request("GET", "/users?project=a")).status).toBe(404);
  });

  test('prefix: "ömer" finds "Ömer Yılmaz" (deliberately non-ASCII); handle prefix, `@` and `limit` as before', async () => {
    const t = testApp();
    t.user("oemer");
    t.db.$client.prepare("UPDATE users SET name = 'Ömer Yılmaz' WHERE handle = 'oemer'").run();
    t.user("anna");
    t.agent("comfy-bot");
    const admin = { request: t.api };
    expect(await handles(admin, `?prefix=${encodeURIComponent("ömer")}`)).toEqual(["oemer"]);
    expect(await handles(admin, `?prefix=${encodeURIComponent("@ÖMER")}`)).toEqual(["oemer"]);
    expect(await handles(admin, "?prefix=AN")).toEqual(["anna"]);
    expect(await handles(admin, `?prefix=${encodeURIComponent("@co")}`)).toEqual(["comfy-bot"]);
    expect(await handles(admin, "?limit=2")).toEqual(["anna", "comfy-bot"]);
  });
});
