import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import {
  createFirstAdmin,
  createSession,
  type Db,
  deleteSession,
  getSession,
  openDb,
  SESSION_TTL_MS,
  setPassword,
  setupRequired,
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
