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
const admin = { handle: "rainer", name: "Rainer", password: "geheim-genug" };

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-users-")), "data"));
});

describe("Ersteinrichtung", () => {
  test("geht genau einmal; Passwort liegt nur als Argon2id-Hash", async () => {
    expect(setupRequired(db)).toBe(true);
    const user = await createFirstAdmin(db, admin);
    expect(user).toMatchObject({ handle: "rainer", name: "Rainer", isAdmin: true });
    expect(setupRequired(db)).toBe(false);
    await expect(createFirstAdmin(db, { ...admin, handle: "zweiter" })).rejects.toMatchObject({
      code: "conflict",
    });

    const rows = db.$client.prepare("select * from users").all() as { password_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.password_hash).toMatch(/^\$argon2id\$/);
    expect(JSON.stringify(rows)).not.toContain(admin.password);
  });

  test.each(["Rainer", "a b", "-x", "x-", "a".repeat(33)])(
    "Handle „%s“ ist ungültig",
    async (h) => {
      await expect(createFirstAdmin(db, { ...admin, handle: h })).rejects.toMatchObject({
        code: "invalid",
      });
    },
  );
});

describe("Regeln für neue Konten (ADR 0017)", () => {
  test("createFirstAdmin mit dem Handle eines Agenten: `handle_taken`, Ersteinrichtung steht weiter aus", async () => {
    createAgent(db, { handle: "rainer", name: "Bot" });
    await expect(createFirstAdmin(db, admin)).rejects.toMatchObject({
      name: "DomainError",
      code: "conflict",
      reason: "handle_taken",
    });
    expect(setupRequired(db)).toBe(true);
    const humans = db.$client.prepare("select * from users where kind = 'human'").all();
    expect(humans).toHaveLength(0);
  });

  test("ein zweiter Setup bleibt `conflict` ohne `reason`, auch mit vergebenem Handle", async () => {
    await createFirstAdmin(db, admin);
    const second = createFirstAdmin(db, admin);
    await expect(second).rejects.toMatchObject({ code: "conflict" });
    await expect(second).rejects.not.toHaveProperty("reason", expect.anything());
  });

  test.each(RESERVED_HANDLES)("Handle „%s“ ist für neue Konten gesperrt", async (handle) => {
    await expect(createFirstAdmin(db, { ...admin, handle })).rejects.toMatchObject({
      code: "invalid",
      reason: "handle_reserved",
    });
    expect(() => createAgent(db, { handle, name: "X" })).toThrow(
      expect.objectContaining({ code: "invalid", reason: "handle_reserved" }),
    );
  });

  test("ein vorhandenes Konto mit gesperrtem Handle und kurzem Passwort bleibt nutzbar", async () => {
    const old = addHuman(db, "admin");
    db.update(schema.users)
      .set({ passwordHash: await hash("acht-zei") })
      .run();
    expect(await verifyPassword(db, "admin", "acht-zei")).toMatchObject({ id: old.id });
    expect(listUsers(db, ALL).map((u) => u.handle)).toContain("admin");
  });

  test("createAgent mit vergebenem Handle: `conflict` mit `handle_taken`", async () => {
    await createFirstAdmin(db, admin);
    expect(() => createAgent(db, { handle: "rainer", name: "X" })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "handle_taken" }),
    );
  });

  test("Passwortlänge: 12 bis 1000 Zeichen bei createFirstAdmin und setPassword", async () => {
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
    expect(await verifyPassword(db, "rainer", "a".repeat(12))).toBeDefined();
    await setPassword(db, id, "b".repeat(12));
    expect(await verifyPassword(db, "rainer", "b".repeat(12))).toBeDefined();
  });
});

test("verifyPassword: nur passendes Paar; unbekannter Handle wie falsches Passwort", async () => {
  const user = await createFirstAdmin(db, admin);
  expect(await verifyPassword(db, "rainer", admin.password)).toEqual(user);
  expect(await verifyPassword(db, "rainer", "falsch")).toBeUndefined();
  expect(await verifyPassword(db, "niemand", admin.password)).toBeUndefined();
});

describe("Sessions", () => {
  test("nur der SHA-256 des Tokens liegt in der Datenbank", async () => {
    const { id } = await createFirstAdmin(db, admin);
    const token = createSession(db, id);
    const stored = db.$client.prepare("select token_sha256 from sessions").all();
    expect(stored).toEqual([{ token_sha256: createHash("sha256").update(token).digest("hex") }]);
    expect(getSession(db, token)?.user.id).toBe(id);
    expect(getSession(db, "falsch")).toBeUndefined();
    deleteSession(db, token);
    expect(getSession(db, token)).toBeUndefined();
  });

  test("verlängert gleitend, schreibt aber höchstens einmal pro Stunde", async () => {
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

    // Nach 30 Tagen ohne Nutzung abgelaufen
    expect(getSession(db, token, at(HOUR + SESSION_TTL_MS))).toBeUndefined();
  });

  test("abgelaufene Sessions räumt das nächste Login weg", async () => {
    const { id } = await createFirstAdmin(db, admin);
    createSession(db, id, new Date(0));
    createSession(db, id);
    expect(db.$client.prepare("select count(*) as n from sessions").get()).toEqual({ n: 1 });
  });
});

test("setPassword beendet alle anderen Sessions", async () => {
  const { id } = await createFirstAdmin(db, admin);
  const keep = createSession(db, id);
  const other = createSession(db, id);
  await setPassword(db, id, "ganz-neues-passwort", keep);
  expect(getSession(db, keep)).toBeDefined();
  expect(getSession(db, other)).toBeUndefined();
  expect(await verifyPassword(db, "rainer", admin.password)).toBeUndefined();
  expect(await verifyPassword(db, "rainer", "ganz-neues-passwort")).toBeDefined();
});

test("setPassword ohne keepSessionToken beendet alle Sessions des Kontos und keine eines anderen", async () => {
  const { id } = await createFirstAdmin(db, admin);
  const anna = addHuman(db, "anna");
  const own = [createSession(db, id), createSession(db, id)];
  const foreign = createSession(db, anna.id);
  await setPassword(db, id, "ganz-neues-passwort");
  for (const s of own) expect(getSession(db, s)).toBeUndefined();
  expect(getSession(db, foreign)?.user.id).toBe(anna.id);
});

test("setPassword lässt Mitgliedschaften und persönliche Tokens des Kontos unberührt", async () => {
  const { id } = await createFirstAdmin(db, admin);
  const project = createProject(db, { name: "Space Boys" });
  addMember(db, project.id, id, "editor");
  const { token } = createApiToken(db, { userId: id, name: "ci", scopes: ["read"] });
  const members = () =>
    db.$client.prepare("select project_id, role from project_members where user_id = ?").all(id);
  const before = members();
  await setPassword(db, id, "ganz-neues-passwort");
  expect(members()).toEqual(before);
  expect(before).toHaveLength(1);
  expect(verifyApiToken(db, token)?.user.id).toBe(id);
});

describe("Agenten", () => {
  test("anlegen: ohne Passwort, nie Admin, Handle eindeutig auch gegenüber Menschen", async () => {
    await createFirstAdmin(db, admin);
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    expect(bot).toMatchObject({ handle: "comfy-bot", name: "Comfy", disabledAt: null });
    const row = db.$client.prepare("select * from users where id = ?").get(bot.id);
    expect(row).toMatchObject({ kind: "agent", password_hash: null, is_admin: 0 });

    for (const handle of ["comfy-bot", "rainer"]) {
      expect(() => createAgent(db, { handle, name: "X" })).toThrow(
        expect.objectContaining({ code: "conflict" }),
      );
    }
    expect(() => createAgent(db, { handle: "Comfy Bot", name: "X" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(() => createAgent(db, { handle: "leer", name: "  " })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    // Ein Agent ist kein Mensch: Die Ersteinrichtung steht weiter aus, solange es keinen Menschen gibt.
    const fresh = openDb(join(mkdtempSync(join(tmpdir(), "kiste-users-")), "data"));
    createAgent(fresh, { handle: "bot", name: "Bot" });
    expect(setupRequired(fresh)).toBe(true);
  });

  test("umbenennen ändert nur den Namen; Menschen sind keine Agenten", async () => {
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

  test("deaktivieren: Tokens gelten nicht, Sessions enden, fehlt in listUsers; aktivieren stellt Tokens wieder her", () => {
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

  test("setUserDisabled mit der Art `agent` lehnt Menschen ab und umgekehrt", async () => {
    const human = await createFirstAdmin(db, admin);
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    expect(() => setUserDisabled(db, human.id, "agent", true)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => setUserDisabled(db, bot.id, "human", true)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => setUserDisabled(db, "gibt-es-nicht", "human", true)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("listUsers: Agenten tragen `lastActiveAt` aus der jüngsten Nutzung ihrer Tokens, Menschen das Feld nicht", () => {
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    createAgent(db, { handle: "idle-bot", name: "Idle" });
    const human = { id: "h1", handle: "anna", name: "Anna", kind: "human" as const };
    db.insert(schema.users).values(human).run();
    const byHandle = () => new Map(listUsers(db, ALL).map((u) => [u.handle, u]));

    // Ohne Token oder ohne Nutzung: `null`.
    createApiToken(db, { userId: bot.id, name: "unbenutzt", scopes: ["read"] });
    expect(byHandle().get("comfy-bot")).toMatchObject({ kind: "agent", lastActiveAt: null });
    expect(byHandle().get("idle-bot")).toMatchObject({ lastActiveAt: null });

    // Die jüngste Nutzung über alle Tokens, auch eines widerrufenen.
    const first = createApiToken(db, { userId: bot.id, name: "a", scopes: ["read"] });
    const second = createApiToken(db, { userId: bot.id, name: "b", scopes: ["read"] });
    verifyApiToken(db, first.token, new Date(1000));
    verifyApiToken(db, second.token, new Date(5000));
    expect(byHandle().get("comfy-bot")?.lastActiveAt).toEqual(new Date(5000));
    revokeApiToken(db, bot.id, second.apiToken.id);
    expect(byHandle().get("comfy-bot")?.lastActiveAt).toEqual(new Date(5000));
    // Dieselbe Zeit steht in der Verwaltung der Agenten (`listAgents`, `getAgent`).
    expect(listAgents(db).map((a) => [a.handle, a.lastActiveAt])).toEqual([
      ["comfy-bot", new Date(5000)],
      ["idle-bot", null],
    ]);
    expect(getAgent(db, bot.id).lastActiveAt).toEqual(new Date(5000));

    // Bei Menschen fehlt das Feld ganz.
    expect(byHandle().get("anna")).toEqual({
      id: "h1",
      handle: "anna",
      name: "Anna",
      kind: "human",
    });
  });
});

test("deaktivierte Menschen: kein Login, keine Session, wie ein falsches Passwort", async () => {
  const user = await createFirstAdmin(db, admin);
  const session = createSession(db, user.id);
  db.update(schema.users).set({ disabledAt: new Date() }).run();
  expect(await verifyPassword(db, "rainer", admin.password)).toBeUndefined();
  expect(getSession(db, session)).toBeUndefined();
});

describe("Konten der Menschen (ADR 0017)", () => {
  /** Mensch mit Passwort-Hash: Nur so zählt ein Admin für `last_admin`. */
  function human(handle: string, options: { isAdmin?: boolean; disabled?: boolean } = {}) {
    const h = addHuman(db, handle, options);
    db.$client.prepare("update users set password_hash = 'x' where id = ?").run(h.id);
    return h;
  }

  test("ohne setUserDisabled: Wird `disabled_at` direkt gesetzt und wieder geleert, gilt die alte Session erneut", () => {
    const anna = human("anna");
    const session = createSession(db, anna.id);
    db.$client.prepare("update users set disabled_at = ? where id = ?").run(Date.now(), anna.id);
    expect(getSession(db, session)).toBeUndefined();
    db.$client.prepare("update users set disabled_at = null where id = ?").run(anna.id);
    // Das Wiederaufleben: Genau das verhindert setUserDisabled, indem es beim Deaktivieren die Sessions löscht.
    expect(getSession(db, session)?.user.id).toBe(anna.id);
  });

  test("setUserDisabled löscht alle Sessions des Menschen; nach dem Aktivieren gelten sie nicht wieder", () => {
    human("rainer", { isAdmin: true });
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

  test("getHuman und listAccounts: nur Menschen, auch deaktivierte, nach Handle; Agenten sind `not_found`", () => {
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
      expect.objectContaining({ code: "not_found", message: "Konto nicht gefunden" }),
    );
  });

  test("lastActiveAt: jüngster Wert aus Session und Token, `null` ohne beides", () => {
    const anna = human("anna");
    expect(getHuman(db, anna.id).lastActiveAt).toBeNull();
    createApiToken(db, { userId: anna.id, name: "unbenutzt", scopes: ["read"] });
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

  test("letzter Admin: Herabstufen und Deaktivieren scheitern; ein deaktivierter oder passwortloser Admin zählt nicht", () => {
    const a = human("a", { isAdmin: true });
    const b = human("b", { isAdmin: true });
    // Admin-Token: ohne handelnden Benutzer.
    setUserAdmin(db, a.id, false);
    expect(() => setUserAdmin(db, b.id, false)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "last_admin" }),
    );
    expect(() => setUserDisabled(db, b.id, "human", true)).toThrow(
      expect.objectContaining({ reason: "last_admin" }),
    );
    expect(getHuman(db, b.id)).toMatchObject({ isAdmin: true, disabledAt: null });

    // Ein deaktivierter Admin zählt nicht mit.
    human("c", { isAdmin: true, disabled: true });
    expect(() => setUserAdmin(db, b.id, false)).toThrow(
      expect.objectContaining({ reason: "last_admin" }),
    );
    // Ein Admin ohne Passwort (kann sich nicht anmelden) auch nicht.
    addHuman(db, "ohne-passwort", { isAdmin: true });
    expect(() => setUserAdmin(db, b.id, false)).toThrow(
      expect.objectContaining({ reason: "last_admin" }),
    );
    // Scheitern löscht keine Sessions.
    const session = createSession(db, b.id);
    expect(() => setUserDisabled(db, b.id, "human", true)).toThrow();
    expect(getSession(db, session)?.user.id).toBe(b.id);
  });

  test("Selbständerung: eigenes Deaktivieren und Herabstufen `self_change`, vor `last_admin`; Name und Beförderung gehen", () => {
    const a = human("a", { isAdmin: true });
    const b = human("b", { isAdmin: true });
    expect(() => setUserAdmin(db, a.id, false, a.id)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "self_change" }),
    );
    expect(() => setUserDisabled(db, a.id, "human", true, a.id)).toThrow(
      expect.objectContaining({ reason: "self_change" }),
    );
    setUserAdmin(db, b.id, false, a.id);
    // a ist jetzt der einzige Admin und sieht bei sich trotzdem `self_change`.
    expect(() => setUserAdmin(db, a.id, false, a.id)).toThrow(
      expect.objectContaining({ reason: "self_change" }),
    );
    setUserAdmin(db, a.id, true, a.id);
    expect(updateAccount(db, a.id, { name: "Neu" }, a.id)).toMatchObject({
      name: "Neu",
      isAdmin: true,
    });
  });

  test("zwei Admins stufen sich gleichzeitig gegenseitig herab: genau eine Änderung gelingt", async () => {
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

  test("updateAccount: scheitert `isAdmin`, bleibt auch der Name unverändert", () => {
    const a = human("a", { isAdmin: true });
    human("b");
    expect(() => updateAccount(db, a.id, { name: "Anders", isAdmin: false })).toThrow(
      expect.objectContaining({ reason: "last_admin" }),
    );
    expect(() => updateAccount(db, a.id, { name: "Anders", isAdmin: false }, a.id)).toThrow(
      expect.objectContaining({ reason: "self_change" }),
    );
    expect(getHuman(db, a.id)).toMatchObject({ name: "a", isAdmin: true });
  });

  test("Agenten sind nie Ziel: setUserAdmin, renameUser und updateAccount ergeben `not_found`", () => {
    human("rainer", { isAdmin: true });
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

describe("listUsers: Sicht des Akteurs (ADR 0016, #184)", () => {
  /**
   * Projekte A, B, C; anna in A (Betrachterin), ben in A und B, cleo nur in B, dora ohne Mitgliedschaft, eva deaktiviert
   * in A, der Admin rainer ohne Mitgliedschaft; zwei Agenten.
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
    const rainer = addHuman(db, "rainer", { isAdmin: true });
    addMember(db, a.id, anna, "viewer");
    addMember(db, a.id, ben, "editor");
    addMember(db, b.id, ben, "commenter");
    addMember(db, b.id, cleo, "project_admin");
    addMember(db, a.id, eva, "editor");
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    createAgent(db, { handle: "zz-bot", name: "Zett" });
    const { token } = createApiToken(db, { userId: bot.id, name: "t", scopes: ["read"] });
    verifyApiToken(db, token, new Date(4000));
    return { a, b, c, anna, ben, cleo, dora, eva, rainer, bot };
  }
  const handles = (view: UserView, extra: { projectId?: string; prefix?: string } = {}) =>
    listUsers(db, { view, ...extra }).map((u) => u.handle);
  const member = (projectIds: readonly string[] | null, selfId: string | null): UserView => ({
    kind: "members",
    projectIds,
    selfId,
  });

  test("ohne gemeinsames Projekt unsichtbar, mit gemeinsamem sichtbar; jeder sieht sich selbst und die Agenten", () => {
    const s = seed();
    // anna (A) und cleo (B) haben kein gemeinsames Projekt; ben teilt A mit anna und B mit cleo.
    expect(handles(member([s.a.id], s.anna.id))).toEqual(["anna", "ben", "comfy-bot", "zz-bot"]);
    expect(handles(member([s.b.id], s.cleo.id))).toEqual(["ben", "cleo", "comfy-bot", "zz-bot"]);
    expect(handles(member([s.a.id, s.b.id], s.ben.id))).toEqual([
      "anna",
      "ben",
      "cleo",
      "comfy-bot",
      "zz-bot",
    ]);
    // Ohne Mitgliedschaft: nur sich und die Agenten. Deaktivierte (eva) fehlen überall.
    expect(handles(member([], s.dora.id))).toEqual(["comfy-bot", "dora", "zz-bot"]);
    expect(isUserVisible(db, member([s.a.id], s.anna.id), s.cleo.id)).toBe(false);
    expect(isUserVisible(db, member([s.a.id], s.anna.id), s.ben.id)).toBe(true);
    expect(isUserVisible(db, member([s.a.id], s.anna.id), s.anna.id)).toBe(true);
    expect(isUserVisible(db, member([s.a.id], s.anna.id), s.eva.id)).toBe(false);
    expect(isUserVisible(db, member([], s.dora.id), s.bot.id)).toBe(true);
    expect(isUserVisible(db, member([s.a.id], s.anna.id), "gibts-nicht")).toBe(false);
  });

  test("globale Admins sehen alle aktiven Menschen und `lastActiveAt`; alle anderen nie das Feld", () => {
    const s = seed();
    const all = listUsers(db, ALL);
    expect(all.map((u) => u.handle)).toEqual([
      "anna",
      "ben",
      "cleo",
      "comfy-bot",
      "dora",
      "rainer",
      "zz-bot",
    ]);
    expect(all.find((u) => u.handle === "comfy-bot")?.lastActiveAt).toEqual(new Date(4000));
    expect(all.find((u) => u.handle === "zz-bot")).toHaveProperty("lastActiveAt", null);
    expect(isUserVisible(db, { kind: "all" }, s.dora.id)).toBe(true);
    expect(isUserVisible(db, { kind: "all" }, s.eva.id)).toBe(false);
    // Die Sicht `members`, auch mit `null` (Token eines globalen Admins oder Agenten): kein `lastActiveAt`, auch nicht `null`.
    for (const view of [member(null, s.rainer.id), member([s.a.id], s.anna.id)]) {
      for (const user of listUsers(db, { view })) expect(user).not.toHaveProperty("lastActiveAt");
    }
  });

  test("Reichweite `null` (Agenten-Token, Token eines Admins): Mitglieder irgendeines Projekts, dazu der Akteur", () => {
    const s = seed();
    expect(handles(member(null, s.bot.id))).toEqual(["anna", "ben", "cleo", "comfy-bot", "zz-bot"]);
    expect(handles(member(null, s.rainer.id))).toEqual([
      "anna",
      "ben",
      "cleo",
      "comfy-bot",
      "rainer",
      "zz-bot",
    ]);
    // Eine Projektliste (Agenten-Token auf B): nur die Mitglieder von B.
    expect(handles(member([s.b.id], s.bot.id))).toEqual(["ben", "cleo", "comfy-bot", "zz-bot"]);
  });

  test("`projectId`: nur Mitglieder dieses Projekts plus Agenten, auch der Akteur nur als Mitglied", () => {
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
    // Der Admin ist nicht Mitglied von C und fehlt dort; Deaktivierte fehlen auch.
    expect(handles({ kind: "all" }, { projectId: s.c.id })).toEqual(["comfy-bot", "zz-bot"]);
  });

  test("Präfix „ömer“ findet „Ömer Yılmaz“; Handle-Präfix, `@` und `limit` wie bisher", () => {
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

  test("EXPLAIN QUERY PLAN: die Mitglieder-Abfrage nutzt den Primärschlüssel von `project_members`, keinen Scan", () => {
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
