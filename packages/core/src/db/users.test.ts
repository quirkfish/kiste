import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash } from "@node-rs/argon2";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman, addMember } from "../../test/humans.ts";
import { queryPlans } from "../../test/query-plan.ts";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, RESERVED_HANDLES } from "../index.ts";
import {
  createAgent,
  createApiToken,
  createFirstAdmin,
  createProject,
  createSession,
  type Db,
  deleteSession,
  getAgent,
  getHuman,
  getSession,
  isUserVisible,
  listAccounts,
  listAgents,
  listUsers,
  openDb,
  renameAgent,
  renameUser,
  revokeApiToken,
  SESSION_TTL_MS,
  schema,
  setPassword,
  setUserAdmin,
  setUserDisabled,
  setupRequired,
  type UserView,
  updateAccount,
  verifyApiToken,
  verifyPassword,
} from "./index.ts";

const HOUR = 60 * 60 * 1000;
const ALL = { view: { kind: "all" } } as const;
const admin = { handle: "alex", name: "Alex", password: "secret-enough" };

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-users-")), "data"));
});

describe("Initial setup", () => {
  test("works exactly once; the password is stored only as an Argon2id hash", async () => {
    expect(setupRequired(db)).toBe(true);
    const user = await createFirstAdmin(db, admin);
    expect(user).toMatchObject({ handle: "alex", name: "Alex", isAdmin: true });
    expect(setupRequired(db)).toBe(false);
    await expect(createFirstAdmin(db, { ...admin, handle: "second" })).rejects.toMatchObject({
      code: "conflict",
    });

    const rows = db.$client.prepare("select * from users").all() as { password_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.password_hash).toMatch(/^\$argon2id\$/);
    expect(JSON.stringify(rows)).not.toContain(admin.password);
  });

  test.each(["Alex", "a b", "-x", "x-", "a".repeat(33)])('handle "%s" is invalid', async (h) => {
    await expect(createFirstAdmin(db, { ...admin, handle: h })).rejects.toMatchObject({
      code: "invalid",
    });
  });
});

describe("Rules for new accounts (ADR 0017)", () => {
  test("createFirstAdmin with an agent's handle: `handle_taken`, initial setup still pending", async () => {
    createAgent(db, { handle: "alex", name: "Bot" });
    await expect(createFirstAdmin(db, admin)).rejects.toMatchObject({
      name: "DomainError",
      code: "conflict",
      reason: "handle_taken",
    });
    expect(setupRequired(db)).toBe(true);
    const humans = db.$client.prepare("select * from users where kind = 'human'").all();
    expect(humans).toHaveLength(0);
  });

  test("a second setup stays `conflict` without `reason`, even with a taken handle", async () => {
    await createFirstAdmin(db, admin);
    const second = createFirstAdmin(db, admin);
    await expect(second).rejects.toMatchObject({ code: "conflict" });
    await expect(second).rejects.not.toHaveProperty("reason", expect.anything());
  });

  test.each(RESERVED_HANDLES)('handle "%s" is blocked for new accounts', async (handle) => {
    await expect(createFirstAdmin(db, { ...admin, handle })).rejects.toMatchObject({
      code: "invalid",
      reason: "handle_reserved",
    });
    expect(() => createAgent(db, { handle, name: "X" })).toThrow(
      expect.objectContaining({ code: "invalid", reason: "handle_reserved" }),
    );
  });

  test("an existing account with a blocked handle and a short password stays usable", async () => {
    const old = addHuman(db, "admin");
    db.update(schema.users)
      .set({ passwordHash: await hash("eight-ch") })
      .run();
    expect(await verifyPassword(db, "admin", "eight-ch")).toMatchObject({ id: old.id });
    expect(listUsers(db, ALL).map((u) => u.handle)).toContain("admin");
  });

  test("createAgent with a taken handle: `conflict` with `handle_taken`", async () => {
    await createFirstAdmin(db, admin);
    expect(() => createAgent(db, { handle: "alex", name: "X" })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "handle_taken" }),
    );
  });

  test("password length: 12 to 1000 characters for createFirstAdmin and setPassword", async () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(PASSWORD_MAX_LENGTH).toBe(1000);
    const short = "a".repeat(11);
    const long = "a".repeat(1001);
    await expect(createFirstAdmin(db, { ...admin, password: short })).rejects.toMatchObject({
      code: "invalid",
      reason: "password_too_short",
    });
    await expect(createFirstAdmin(db, { ...admin, password: long })).rejects.toMatchObject({
      code: "invalid",
      reason: "password_too_long",
    });
    expect(setupRequired(db)).toBe(true);
    const { id } = await createFirstAdmin(db, { ...admin, password: "a".repeat(12) });

    await expect(setPassword(db, id, short)).rejects.toMatchObject({
      code: "invalid",
      reason: "password_too_short",
    });
    await expect(setPassword(db, id, long)).rejects.toMatchObject({
      code: "invalid",
      reason: "password_too_long",
    });
    expect(await verifyPassword(db, "alex", "a".repeat(12))).toBeDefined();
    await setPassword(db, id, "b".repeat(12));
    expect(await verifyPassword(db, "alex", "b".repeat(12))).toBeDefined();
  });
});

test("verifyPassword: only a matching pair; an unknown handle like a wrong password", async () => {
  const user = await createFirstAdmin(db, admin);
  expect(await verifyPassword(db, "alex", admin.password)).toEqual(user);
  expect(await verifyPassword(db, "alex", "wrong")).toBeUndefined();
  expect(await verifyPassword(db, "nobody", admin.password)).toBeUndefined();
});

describe("Sessions", () => {
  test("only the token's SHA-256 is in the database", async () => {
    const { id } = await createFirstAdmin(db, admin);
    const token = createSession(db, id);
    const stored = db.$client.prepare("select token_sha256 from sessions").all();
    expect(stored).toEqual([{ token_sha256: createHash("sha256").update(token).digest("hex") }]);
    expect(getSession(db, token)?.user.id).toBe(id);
    expect(getSession(db, "wrong")).toBeUndefined();
    deleteSession(db, token);
    expect(getSession(db, token)).toBeUndefined();
  });

  test("extends sliding, but writes at most once per hour", async () => {
    const { id } = await createFirstAdmin(db, admin);
    const t0 = new Date("2026-01-01T00:00:00Z");
    const at = (ms: number) => new Date(t0.getTime() + ms);
    const expiresAt = () =>
      (db.$client.prepare("select expires_at from sessions").get() as { expires_at: number })
        .expires_at;
    const token = createSession(db, id, t0);

    expect(getSession(db, token, at(HOUR - 1))?.renewed).toBe(false);
    expect(expiresAt()).toBe(at(SESSION_TTL_MS).getTime());
    expect(getSession(db, token, at(HOUR))?.renewed).toBe(true);
    expect(expiresAt()).toBe(at(HOUR + SESSION_TTL_MS).getTime());

    // Expired after 30 days without use
    expect(getSession(db, token, at(HOUR + SESSION_TTL_MS))).toBeUndefined();
  });

  test("the next login clears expired sessions", async () => {
    const { id } = await createFirstAdmin(db, admin);
    createSession(db, id, new Date(0));
    createSession(db, id);
    expect(db.$client.prepare("select count(*) as n from sessions").get()).toEqual({ n: 1 });
  });
});

test("setPassword ends all other sessions", async () => {
  const { id } = await createFirstAdmin(db, admin);
  const keep = createSession(db, id);
  const other = createSession(db, id);
  await setPassword(db, id, "a-whole-new-password", keep);
  expect(getSession(db, keep)).toBeDefined();
  expect(getSession(db, other)).toBeUndefined();
  expect(await verifyPassword(db, "alex", admin.password)).toBeUndefined();
  expect(await verifyPassword(db, "alex", "a-whole-new-password")).toBeDefined();
});

test("setPassword without keepSessionToken ends all sessions of the account and none of another", async () => {
  const { id } = await createFirstAdmin(db, admin);
  const anna = addHuman(db, "anna");
  const own = [createSession(db, id), createSession(db, id)];
  const foreign = createSession(db, anna.id);
  await setPassword(db, id, "a-whole-new-password");
  for (const s of own) expect(getSession(db, s)).toBeUndefined();
  expect(getSession(db, foreign)?.user.id).toBe(anna.id);
});

test("setPassword leaves memberships and personal tokens of the account untouched", async () => {
  const { id } = await createFirstAdmin(db, admin);
  const project = createProject(db, { name: "Moonbase" });
  addMember(db, project.id, id, "editor");
  const { token } = createApiToken(db, { userId: id, name: "ci", scopes: ["read"] });
  const members = () =>
    db.$client.prepare("select project_id, role from project_members where user_id = ?").all(id);
  const before = members();
  await setPassword(db, id, "a-whole-new-password");
  expect(members()).toEqual(before);
  expect(before).toHaveLength(1);
  expect(verifyApiToken(db, token)?.user.id).toBe(id);
});

describe("Agents", () => {
  test("create: without a password, never admin, handle unique also against humans", async () => {
    await createFirstAdmin(db, admin);
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    expect(bot).toMatchObject({ handle: "comfy-bot", name: "Comfy", disabledAt: null });
    const row = db.$client.prepare("select * from users where id = ?").get(bot.id);
    expect(row).toMatchObject({ kind: "agent", password_hash: null, is_admin: 0 });

    for (const handle of ["comfy-bot", "alex"]) {
      expect(() => createAgent(db, { handle, name: "X" })).toThrow(
        expect.objectContaining({ code: "conflict" }),
      );
    }
    expect(() => createAgent(db, { handle: "Comfy Bot", name: "X" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(() => createAgent(db, { handle: "empty", name: "  " })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    // An agent is not a human: the initial setup stays pending as long as there is no human.
    const fresh = openDb(join(mkdtempSync(join(tmpdir(), "kiste-users-")), "data"));
    createAgent(fresh, { handle: "bot", name: "Bot" });
    expect(setupRequired(fresh)).toBe(true);
  });

  test("renaming changes only the name; humans are not agents", async () => {
    const human = await createFirstAdmin(db, admin);
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    expect(renameAgent(db, bot.id, "ComfyUI-Bot")).toMatchObject({
      handle: "comfy-bot",
      name: "ComfyUI-Bot",
    });
    expect(() => renameAgent(db, human.id, "X")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => getAgent(db, human.id)).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(listAgents(db).map((a) => a.handle)).toEqual(["comfy-bot"]);
  });

  test("disabling: tokens are invalid, sessions end, missing from listUsers; enabling restores tokens", () => {
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const { token } = createApiToken(db, { userId: bot.id, name: "ci", scopes: ["read"] });
    const session = createSession(db, bot.id);
    expect(verifyApiToken(db, token)).toBeDefined();

    setUserDisabled(db, bot.id, "agent", true);
    const disabled = getAgent(db, bot.id);
    expect(disabled.disabledAt).toBeInstanceOf(Date);
    setUserDisabled(db, bot.id, "agent", true);
    expect(getAgent(db, bot.id).disabledAt).toEqual(disabled.disabledAt);
    expect(verifyApiToken(db, token)).toBeUndefined();
    expect(getSession(db, session)).toBeUndefined();
    expect(db.$client.prepare("select count(*) as n from sessions").get()).toEqual({ n: 0 });
    expect(listUsers(db, ALL).map((u) => u.handle)).toEqual([]);
    expect(listAgents(db).map((a) => a.handle)).toEqual(["comfy-bot"]);

    setUserDisabled(db, bot.id, "agent", false);
    expect(getAgent(db, bot.id).disabledAt).toBeNull();
    expect(verifyApiToken(db, token)?.user.handle).toBe("comfy-bot");
    expect(listUsers(db, ALL).map((u) => u.handle)).toEqual(["comfy-bot"]);
  });

  test("setUserDisabled with kind `agent` refuses humans and vice versa", async () => {
    const human = await createFirstAdmin(db, admin);
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    expect(() => setUserDisabled(db, human.id, "agent", true)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => setUserDisabled(db, bot.id, "human", true)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => setUserDisabled(db, "does-not-exist", "human", true)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("listUsers: agents carry `lastActiveAt` from the latest use of their tokens, humans do not have the field", () => {
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    createAgent(db, { handle: "idle-bot", name: "Idle" });
    const human = { id: "h1", handle: "anna", name: "Anna", kind: "human" as const };
    db.insert(schema.users).values(human).run();
    const byHandle = () => new Map(listUsers(db, ALL).map((u) => [u.handle, u]));

    // Without a token or without use: `null`.
    createApiToken(db, { userId: bot.id, name: "unused", scopes: ["read"] });
    expect(byHandle().get("comfy-bot")).toMatchObject({ kind: "agent", lastActiveAt: null });
    expect(byHandle().get("idle-bot")).toMatchObject({ lastActiveAt: null });

    // The latest use across all tokens, a revoked one too.
    const first = createApiToken(db, { userId: bot.id, name: "a", scopes: ["read"] });
    const second = createApiToken(db, { userId: bot.id, name: "b", scopes: ["read"] });
    verifyApiToken(db, first.token, new Date(1000));
    verifyApiToken(db, second.token, new Date(5000));
    expect(byHandle().get("comfy-bot")?.lastActiveAt).toEqual(new Date(5000));
    revokeApiToken(db, bot.id, second.apiToken.id);
    expect(byHandle().get("comfy-bot")?.lastActiveAt).toEqual(new Date(5000));
    // The same time is in agent administration (`listAgents`, `getAgent`).
    expect(listAgents(db).map((a) => [a.handle, a.lastActiveAt])).toEqual([
      ["comfy-bot", new Date(5000)],
      ["idle-bot", null],
    ]);
    expect(getAgent(db, bot.id).lastActiveAt).toEqual(new Date(5000));

    // For humans the field is missing entirely.
    expect(byHandle().get("anna")).toEqual({
      id: "h1",
      handle: "anna",
      name: "Anna",
      kind: "human",
    });
  });
});

test("disabled humans: no login, no session, like a wrong password", async () => {
  const user = await createFirstAdmin(db, admin);
  const session = createSession(db, user.id);
  db.update(schema.users).set({ disabledAt: new Date() }).run();
  expect(await verifyPassword(db, "alex", admin.password)).toBeUndefined();
  expect(getSession(db, session)).toBeUndefined();
});

describe("Human accounts (ADR 0017)", () => {
  /** Human with a password hash: only then does an admin count for `last_admin`. */
  function human(handle: string, options: { isAdmin?: boolean; disabled?: boolean } = {}) {
    const h = addHuman(db, handle, options);
    db.$client.prepare("update users set password_hash = 'x' where id = ?").run(h.id);
    return h;
  }

  test("without setUserDisabled: if `disabled_at` is set directly and cleared again, the old session is valid again", () => {
    const anna = human("anna");
    const session = createSession(db, anna.id);
    db.$client.prepare("update users set disabled_at = ? where id = ?").run(Date.now(), anna.id);
    expect(getSession(db, session)).toBeUndefined();
    db.$client.prepare("update users set disabled_at = null where id = ?").run(anna.id);
    // The revival: setUserDisabled prevents exactly that by deleting the sessions when disabling.
    expect(getSession(db, session)?.user.id).toBe(anna.id);
  });

  test("setUserDisabled deletes all sessions of the human; they are not valid again after enabling", () => {
    human("alex", { isAdmin: true });
    const anna = human("anna");
    const sessions = [createSession(db, anna.id), createSession(db, anna.id)];
    const { token } = createApiToken(db, { userId: anna.id, name: "ci", scopes: ["read"] });

    setUserDisabled(db, anna.id, "human", true);
    const count = db.$client.prepare("select count(*) as n from sessions where user_id = ?");
    expect(count.get(anna.id)).toEqual({ n: 0 });
    expect(verifyApiToken(db, token)).toBeUndefined();
    expect(getHuman(db, anna.id).disabledAt).toBeInstanceOf(Date);

    setUserDisabled(db, anna.id, "human", false);
    for (const s of sessions) expect(getSession(db, s)).toBeUndefined();
    expect(verifyApiToken(db, token)?.user.id).toBe(anna.id);
    expect(getHuman(db, anna.id).disabledAt).toBeNull();
  });

  test("getHuman and listAccounts: only humans, disabled ones too, by handle; agents are `not_found`", () => {
    const bot = createAgent(db, { handle: "a-bot", name: "Bot" });
    human("zora", { disabled: true });
    const anna = human("anna", { isAdmin: true });
    expect(listAccounts(db).map((a) => [a.handle, a.isAdmin, a.disabledAt !== null])).toEqual([
      ["anna", true, false],
      ["zora", false, true],
    ]);
    expect(Object.keys(getHuman(db, anna.id)).sort()).toEqual(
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
    expect(() => getHuman(db, bot.id)).toThrow(
      expect.objectContaining({ code: "not_found", message: "Account not found" }),
    );
  });

  test("lastActiveAt: latest value from session and token, `null` without either", () => {
    const anna = human("anna");
    expect(getHuman(db, anna.id).lastActiveAt).toBeNull();
    createApiToken(db, { userId: anna.id, name: "unused", scopes: ["read"] });
    expect(getHuman(db, anna.id).lastActiveAt).toBeNull();

    createSession(db, anna.id, new Date(1_000_000));
    expect(getHuman(db, anna.id).lastActiveAt).toEqual(new Date(1_000_000));
    const { apiToken } = createApiToken(db, { userId: anna.id, name: "b", scopes: ["read"] });
    db.$client
      .prepare("update api_tokens set last_used_at = ? where id = ?")
      .run(2_000_000, apiToken.id);
    expect(getHuman(db, anna.id).lastActiveAt).toEqual(new Date(2_000_000));
    createSession(db, anna.id, new Date(3_000_000));
    expect(listAccounts(db)[0]?.lastActiveAt).toEqual(new Date(3_000_000));
  });

  test("last admin: demoting and disabling fail; a disabled admin or one without a password does not count", () => {
    const a = human("a", { isAdmin: true });
    const b = human("b", { isAdmin: true });
    // Admin token: without an acting user.
    setUserAdmin(db, a.id, false);
    expect(() => setUserAdmin(db, b.id, false)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "last_admin" }),
    );
    expect(() => setUserDisabled(db, b.id, "human", true)).toThrow(
      expect.objectContaining({ reason: "last_admin" }),
    );
    expect(getHuman(db, b.id)).toMatchObject({ isAdmin: true, disabledAt: null });

    // A disabled admin does not count.
    human("c", { isAdmin: true, disabled: true });
    expect(() => setUserAdmin(db, b.id, false)).toThrow(
      expect.objectContaining({ reason: "last_admin" }),
    );
    // Nor does an admin without a password (cannot sign in).
    addHuman(db, "no-password", { isAdmin: true });
    expect(() => setUserAdmin(db, b.id, false)).toThrow(
      expect.objectContaining({ reason: "last_admin" }),
    );
    // Failing deletes no sessions.
    const session = createSession(db, b.id);
    expect(() => setUserDisabled(db, b.id, "human", true)).toThrow();
    expect(getSession(db, session)?.user.id).toBe(b.id);
  });

  test("self-change: disabling and demoting oneself `self_change`, before `last_admin`; name and promotion work", () => {
    const a = human("a", { isAdmin: true });
    const b = human("b", { isAdmin: true });
    expect(() => setUserAdmin(db, a.id, false, a.id)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "self_change" }),
    );
    expect(() => setUserDisabled(db, a.id, "human", true, a.id)).toThrow(
      expect.objectContaining({ reason: "self_change" }),
    );
    setUserAdmin(db, b.id, false, a.id);
    // a is now the only admin and still sees `self_change` for themselves.
    expect(() => setUserAdmin(db, a.id, false, a.id)).toThrow(
      expect.objectContaining({ reason: "self_change" }),
    );
    setUserAdmin(db, a.id, true, a.id);
    expect(updateAccount(db, a.id, { name: "New" }, a.id)).toMatchObject({
      name: "New",
      isAdmin: true,
    });
  });

  test("two admins demote each other at the same time: exactly one change succeeds", async () => {
    const a = human("a", { isAdmin: true });
    const b = human("b", { isAdmin: true });
    const results = await Promise.allSettled([
      Promise.resolve().then(() => setUserAdmin(db, b.id, false, a.id)),
      Promise.resolve().then(() => setUserAdmin(db, a.id, false, b.id)),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.filter((r) => r.status === "rejected");
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason).toMatchObject({ reason: "last_admin" });
    expect(listAccounts(db).filter((x) => x.isAdmin)).toHaveLength(1);
  });

  test("updateAccount: if `isAdmin` fails, the name stays unchanged too", () => {
    const a = human("a", { isAdmin: true });
    human("b");
    expect(() => updateAccount(db, a.id, { name: "Other", isAdmin: false })).toThrow(
      expect.objectContaining({ reason: "last_admin" }),
    );
    expect(() => updateAccount(db, a.id, { name: "Other", isAdmin: false }, a.id)).toThrow(
      expect.objectContaining({ reason: "self_change" }),
    );
    expect(getHuman(db, a.id)).toMatchObject({ name: "a", isAdmin: true });
  });

  test("agents are never a target: setUserAdmin, renameUser and updateAccount give `not_found`", () => {
    human("alex", { isAdmin: true });
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    for (const call of [
      () => setUserAdmin(db, bot.id, true),
      () => renameUser(db, bot.id, "X"),
      () => updateAccount(db, bot.id, { name: "X" }),
    ]) {
      expect(call).toThrow(expect.objectContaining({ code: "not_found" }));
    }
    expect(getAgent(db, bot.id).name).toBe("Comfy");
    expect(db.$client.prepare("select is_admin from users where id = ?").get(bot.id)).toEqual({
      is_admin: 0,
    });
  });
});

describe("listUsers: the actor's view (ADR 0016)", () => {
  /**
   * Projects A, B, C; anna in A (viewer), ben in A and B, cleo only in B, dora without membership, eva disabled in A, the
   * admin alex without membership; two agents.
   */
  function seed() {
    const a = createProject(db, { name: "A" });
    const b = createProject(db, { name: "B" });
    const c = createProject(db, { name: "C" });
    const anna = addHuman(db, "anna");
    const ben = addHuman(db, "ben");
    const cleo = addHuman(db, "cleo");
    const dora = addHuman(db, "dora");
    const eva = addHuman(db, "eva", { disabled: true });
    const alex = addHuman(db, "alex", { isAdmin: true });
    addMember(db, a.id, anna, "viewer");
    addMember(db, a.id, ben, "editor");
    addMember(db, b.id, ben, "commenter");
    addMember(db, b.id, cleo, "project_admin");
    addMember(db, a.id, eva, "editor");
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    createAgent(db, { handle: "zz-bot", name: "Zed" });
    const { token } = createApiToken(db, { userId: bot.id, name: "t", scopes: ["read"] });
    verifyApiToken(db, token, new Date(4000));
    return { a, b, c, anna, ben, cleo, dora, eva, alex, bot };
  }
  const handles = (view: UserView, extra: { projectId?: string; prefix?: string } = {}) =>
    listUsers(db, { view, ...extra }).map((u) => u.handle);
  const member = (projectIds: readonly string[] | null, selfId: string | null): UserView => ({
    kind: "members",
    projectIds,
    selfId,
  });

  test("invisible without a shared project, visible with one; everyone sees themselves and the agents", () => {
    const s = seed();
    // anna (A) and cleo (B) share no project; ben shares A with anna and B with cleo.
    expect(handles(member([s.a.id], s.anna.id))).toEqual(["anna", "ben", "comfy-bot", "zz-bot"]);
    expect(handles(member([s.b.id], s.cleo.id))).toEqual(["ben", "cleo", "comfy-bot", "zz-bot"]);
    expect(handles(member([s.a.id, s.b.id], s.ben.id))).toEqual([
      "anna",
      "ben",
      "cleo",
      "comfy-bot",
      "zz-bot",
    ]);
    // Without membership: only themselves and the agents. Disabled users (eva) are missing everywhere.
    expect(handles(member([], s.dora.id))).toEqual(["comfy-bot", "dora", "zz-bot"]);
    expect(isUserVisible(db, member([s.a.id], s.anna.id), s.cleo.id)).toBe(false);
    expect(isUserVisible(db, member([s.a.id], s.anna.id), s.ben.id)).toBe(true);
    expect(isUserVisible(db, member([s.a.id], s.anna.id), s.anna.id)).toBe(true);
    expect(isUserVisible(db, member([s.a.id], s.anna.id), s.eva.id)).toBe(false);
    expect(isUserVisible(db, member([], s.dora.id), s.bot.id)).toBe(true);
    expect(isUserVisible(db, member([s.a.id], s.anna.id), "does-not-exist")).toBe(false);
  });

  test("global admins see all active humans and `lastActiveAt`; all others never the field", () => {
    const s = seed();
    const all = listUsers(db, ALL);
    expect(all.map((u) => u.handle)).toEqual([
      "alex",
      "anna",
      "ben",
      "cleo",
      "comfy-bot",
      "dora",
      "zz-bot",
    ]);
    expect(all.find((u) => u.handle === "comfy-bot")?.lastActiveAt).toEqual(new Date(4000));
    expect(all.find((u) => u.handle === "zz-bot")).toHaveProperty("lastActiveAt", null);
    expect(isUserVisible(db, { kind: "all" }, s.dora.id)).toBe(true);
    expect(isUserVisible(db, { kind: "all" }, s.eva.id)).toBe(false);
    // The view `members`, also with `null` (token of a global admin or agent): no `lastActiveAt`, not even `null`.
    for (const view of [member(null, s.alex.id), member([s.a.id], s.anna.id)]) {
      for (const user of listUsers(db, { view })) expect(user).not.toHaveProperty("lastActiveAt");
    }
  });

  test("reach `null` (agent token, an admin's token): members of any project, plus the actor", () => {
    const s = seed();
    expect(handles(member(null, s.bot.id))).toEqual(["anna", "ben", "cleo", "comfy-bot", "zz-bot"]);
    expect(handles(member(null, s.alex.id))).toEqual([
      "alex",
      "anna",
      "ben",
      "cleo",
      "comfy-bot",
      "zz-bot",
    ]);
    // A project list (agent token on B): only the members of B.
    expect(handles(member([s.b.id], s.bot.id))).toEqual(["ben", "cleo", "comfy-bot", "zz-bot"]);
  });

  test("`projectId`: only members of this project plus agents, the actor too only as a member", () => {
    const s = seed();
    expect(handles(member([s.a.id, s.b.id], s.ben.id), { projectId: s.b.id })).toEqual([
      "ben",
      "cleo",
      "comfy-bot",
      "zz-bot",
    ]);
    expect(handles({ kind: "all" }, { projectId: s.a.id })).toEqual([
      "anna",
      "ben",
      "comfy-bot",
      "zz-bot",
    ]);
    // The admin is not a member of C and is missing there; disabled users are missing too.
    expect(handles({ kind: "all" }, { projectId: s.c.id })).toEqual(["comfy-bot", "zz-bot"]);
  });

  test('prefix "ömer" finds "Ömer Yılmaz" (non-ASCII case folding); handle prefix, `@` and `limit` as before', () => {
    addHuman(db, "oemer", { name: "Ömer Yılmaz" });
    addHuman(db, "anna", { name: "Anna" });
    createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const view: UserView = { kind: "all" };
    expect(handles(view, { prefix: "ömer" })).toEqual(["oemer"]);
    expect(handles(view, { prefix: "ÖMER Y" })).toEqual(["oemer"]);
    expect(handles(view, { prefix: "@oe" })).toEqual(["oemer"]);
    expect(handles(view, { prefix: "  @AN " })).toEqual(["anna"]);
    expect(handles(view, { prefix: "_" })).toEqual([]);
    expect(listUsers(db, { view, limit: 2 }).map((u) => u.handle)).toEqual(["anna", "comfy-bot"]);
    expect(listUsers(db, { view, prefix: "o", limit: 1 }).map((u) => u.handle)).toEqual(["oemer"]);
  });

  test("EXPLAIN QUERY PLAN: the members query uses the primary key of `project_members`, no scan", () => {
    const s = seed();
    const plans = queryPlans(db, /project_members/, () => {
      listUsers(db, { view: member([s.a.id, s.b.id], s.ben.id) });
      listUsers(db, { view: { kind: "all" }, projectId: s.a.id });
      isUserVisible(db, member([s.a.id], s.anna.id), s.ben.id);
    });
    expect(plans).toHaveLength(3);
    for (const plan of plans) {
      expect(plan).toMatch(/sqlite_autoindex_project_members_1/);
      expect(plan).not.toMatch(/SCAN m\b|SCAN project_members/);
    }
  });
});
