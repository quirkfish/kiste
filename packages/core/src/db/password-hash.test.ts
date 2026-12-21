// The cap on concurrent Argon2 work (issue #13).
import { describe, expect, test, vi } from "vitest";
import {
  PASSWORD_WORK_CONCURRENCY,
  PASSWORD_WORK_QUEUE,
  PasswordBusyError,
  passwordWorkAvailable,
  verifyPasswordHash,
} from "./password-hash.ts";

const argon = vi.hoisted(() => ({ running: 0, peak: 0, calls: 0 }));

vi.mock("@node-rs/argon2", async (original) => {
  const actual = await original<typeof import("@node-rs/argon2")>();
  return {
    ...actual,
    verify: async () => {
      argon.calls++;
      argon.running++;
      argon.peak = Math.max(argon.peak, argon.running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      argon.running--;
      return false;
    },
  };
});

describe("password work", () => {
  test("200 parallel checks: at most 2 run at once, a bounded queue waits, the rest is refused before any work", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 200 }, async () => verifyPasswordHash("hash", "password")),
    );
    const refused = results.filter(
      (r) => r.status === "rejected" && r.reason instanceof PasswordBusyError,
    );
    const done = results.filter((r) => r.status === "fulfilled");
    expect(done.length).toBe(PASSWORD_WORK_CONCURRENCY + PASSWORD_WORK_QUEUE);
    expect(refused.length).toBe(200 - done.length);
    expect(argon.calls).toBe(done.length);
    expect(argon.peak).toBe(PASSWORD_WORK_CONCURRENCY);
    // Everything released: the next check gets a slot at once.
    expect(passwordWorkAvailable()).toBe(true);
    expect(await verifyPasswordHash("hash", "password")).toBe(false);
  });
});
