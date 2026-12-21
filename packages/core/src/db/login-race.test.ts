// A sign-in whose Argon2 check is still running when the password changes or the account is disabled (issue #19).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { addHuman } from "../../test/humans.ts";
import {
  createFirstAdmin,
  type Db,
  openDb,
  setPassword,
  setUserDisabled,
  verifyPassword,
} from "./index.ts";

/** While set, every `verify` waits for it after computing its result: the check is "in flight". */
const gate = vi.hoisted(() => ({ open: undefined as Promise<void> | undefined }));

vi.mock("@node-rs/argon2", async (original) => {
  const actual = await original<typeof import("@node-rs/argon2")>();
  return {
    ...actual,
    verify: async (...args: Parameters<typeof actual.verify>) => {
      const result = await actual.verify(...args);
      await gate.open;
      return result;
    },
  };
});

const password = "secret-enough";
let db: Db;
let release: () => void;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-login-race-")), "data"));
  gate.open = new Promise((resolve) => {
    release = resolve;
  });
});

describe("verifyPassword with a change in flight", () => {
  test("password changed during the check → like a wrong password", async () => {
    const { id } = await createFirstAdmin(db, { handle: "alex", name: "Alex", password });
    const inFlight = verifyPassword(db, "alex", password);
    await setPassword(db, id, "another-secret-enough");
    release();
    expect(await inFlight).toBeUndefined();
  });

  test("account disabled during the check → like a wrong password", async () => {
    await createFirstAdmin(db, { handle: "alex", name: "Alex", password });
    const robin = addHuman(db, "robin");
    gate.open = undefined;
    await setPassword(db, robin.id, password);
    gate.open = new Promise((resolve) => {
      release = resolve;
    });
    const inFlight = verifyPassword(db, "robin", password);
    setUserDisabled(db, robin.id, "human", true);
    release();
    expect(await inFlight).toBeUndefined();
  });

  test("nothing changed → the user", async () => {
    const { id } = await createFirstAdmin(db, { handle: "alex", name: "Alex", password });
    const inFlight = verifyPassword(db, "alex", password);
    release();
    expect(await inFlight).toMatchObject({ id });
  });
});
