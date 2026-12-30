import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import {
  connectAgent,
  createFirstAdmin,
  type Db,
  getSetting,
  isSetupCode,
  listAgents,
  listApiTokens,
  openDb,
  setSetting,
  setupCode,
  verifyApiToken,
} from "./index.ts";

const ADMIN = { handle: "robin", name: "Robin", password: "secret-enough" };
let db: Db;
let dataDir: string;
beforeEach(() => {
  dataDir = join(mkdtempSync(join(tmpdir(), "kiste-setup-")), "data");
  db = openDb(dataDir);
});

describe("setup code", () => {
  test("stays the same until the first human exists, also for a second process and after a restart", () => {
    const code = setupCode(db);
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
    expect(setupCode(db)).toBe(code);
    expect(setupCode(openDb(dataDir, { migrate: false }))).toBe(code);
  });

  test("accepts what people make of it when typing, nothing else", () => {
    expect(isSetupCode(db, "")).toBe(false); // none created yet
    setSetting(db, "setup_code", "0A1B-CDEF-GH23");
    for (const typed of ["0A1B-CDEF-GH23", "0a1bcdefgh23", " oaib cdef gh23 ", "OALB-CDEF-GH23"]) {
      expect(isSetupCode(db, typed), typed).toBe(true);
    }
    for (const typed of ["", "0A1B-CDEF", "0A1B-CDEF-GH24", "0A1B-CDEF-GH233"]) {
      expect(isSetupCode(db, typed), typed).toBe(false);
    }
  });

  test("is worthless and gone after the setup", async () => {
    const code = setupCode(db) ?? "";
    await createFirstAdmin(db, ADMIN);
    expect(isSetupCode(db, code)).toBe(false);
    expect(setupCode(db)).toBeUndefined();
    expect(getSetting(db, "setup_code")).toBeUndefined();
  });
});

describe("connectAgent", () => {
  const now = new Date("2026-10-20T12:00:00Z");
  const tokens = () => listApiTokens(db, listAgents(db)[0]?.id ?? "");

  test("creates the agent with a working token for all projects, valid for a year", () => {
    const token = connectAgent(db, "Claude Code", undefined, now);
    expect(listAgents(db)).toMatchObject([{ handle: "claude-code", name: "Claude Code" }]);
    expect(verifyApiToken(db, token, now)).toMatchObject({
      user: { kind: "agent", isAdmin: false },
      apiToken: { scopes: ["read", "write", "comment"], projectIds: [] },
    });
    expect(tokens()[0]?.expiresAt).toEqual(new Date("2027-10-20T12:00:00Z"));
  });

  test("again: the same agent; a token that never arrived is revoked, a used one stays", () => {
    const lost = connectAgent(db, "Claude Code");
    const used = connectAgent(db, "Claude Code");
    expect(verifyApiToken(db, lost)).toBeUndefined();
    expect(verifyApiToken(db, used)).toBeDefined();
    const second = connectAgent(db, "Claude Code");
    expect(verifyApiToken(db, used)).toBeDefined();
    expect(verifyApiToken(db, second)).toBeDefined();
    expect(listAgents(db)).toHaveLength(1);
  });

  test("refuses the name of a human and one without a username", async () => {
    await createFirstAdmin(db, ADMIN);
    expect(() => connectAgent(db, "Robin")).toThrow("already taken");
    expect(() => connectAgent(db, "Admin")).toThrow("No username");
    expect(listAgents(db)).toEqual([]);
  });
});
