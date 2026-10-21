import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash } from "@node-rs/argon2";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, RESERVED_HANDLES } from "../index.ts";
import {
  createAgent,
  createApiToken,
  createFirstAdmin,
  createSession,
  type Db,
  deleteSession,
  getAgent,
  getSession,
  listAgents,
  listUsers,
  openDb,
  renameAgent,
  revokeApiToken,
  SESSION_TTL_MS,
  schema,
  setAgentDisabled,
  setPassword,
  setupRequired,
  verifyApiToken,
  verifyPassword,
} from "./index.ts";

const HOUR = 60 * 60 * 1000;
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
    expect(listUsers(db).map((u) => u.handle)).toContain("admin");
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

    const disabled = setAgentDisabled(db, bot.id, true);
    expect(disabled.disabledAt).toBeInstanceOf(Date);
    expect(setAgentDisabled(db, bot.id, true).disabledAt).toEqual(disabled.disabledAt);
    expect(verifyApiToken(db, token)).toBeUndefined();
    expect(getSession(db, session)).toBeUndefined();
    expect(db.$client.prepare("select count(*) as n from sessions").get()).toEqual({ n: 0 });
    expect(listUsers(db).map((u) => u.handle)).toEqual([]);
    expect(listAgents(db).map((a) => a.handle)).toEqual(["comfy-bot"]);

    expect(setAgentDisabled(db, bot.id, false).disabledAt).toBeNull();
    expect(verifyApiToken(db, token)?.user.handle).toBe("comfy-bot");
    expect(listUsers(db).map((u) => u.handle)).toEqual(["comfy-bot"]);
  });

  test("listUsers: Agenten tragen `lastActiveAt` aus der jüngsten Nutzung ihrer Tokens, Menschen das Feld nicht", () => {
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    createAgent(db, { handle: "idle-bot", name: "Idle" });
    const human = { id: "h1", handle: "anna", name: "Anna", kind: "human" as const };
    db.insert(schema.users).values(human).run();
    const byHandle = () => new Map(listUsers(db).map((u) => [u.handle, u]));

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
