// A flood of anonymous logins (issue #13): the overflow beyond the Argon2 slots and their queue gets 429 before any
// work, and the lock map stays bounded. That at most two checks run at once is tested in core (`password-hash.test.ts`).
import { PASSWORD_WORK_CONCURRENCY, PASSWORD_WORK_QUEUE } from "@kiste/core/db";
import { afterAll, describe, expect, test } from "vitest";
import { createPasswordGuard } from "./auth.ts";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "./testing.ts";

const t = testApp();
afterAll(() => t.db.$client.close());

const login = (handle: string, password: string) =>
  t.app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_PUBLIC_URL },
    body: JSON.stringify({ handle, password }),
  });

describe("login flood", () => {
  test("200 parallel logins: the overflow gets 429 with Retry-After; a real login works right after", async () => {
    const password = "correct horse battery";
    const setup = await t.app.request("/api/v1/setup", {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "alex", name: "Alex", password }),
    });
    expect(setup.status).toBe(201);

    const responses = await Promise.all(
      Array.from({ length: 200 }, (_, i) => login(`flood-${i}`, "wrong password")),
    );
    const checked = responses.filter((res) => res.status === 401);
    const busy = responses.filter((res) => res.status === 429);
    expect(checked.length + busy.length).toBe(200);
    // The requests arrive one after another, each body read in its own turn: some slots may already be free again
    // when a later one comes, so at least the slots and the queue are checked, and most are refused.
    expect(checked.length).toBeGreaterThanOrEqual(PASSWORD_WORK_CONCURRENCY + PASSWORD_WORK_QUEUE);
    expect(busy.length).toBeGreaterThan(100);
    const first = busy[0];
    expect(first?.headers.get("retry-after")).toBe("2");
    expect(await first?.json()).toMatchObject({ error: { code: "busy" } });
    // Refused attempts do not count toward the lock of the handle they name.
    expect(t.guard.size()).toBe(checked.length);

    expect((await login("alex", password)).status).toBe(200);
  });

  test("the lock map keeps at most its maximum of handles, dropping the oldest", async () => {
    const guard = createPasswordGuard(t.db, 5);
    for (let i = 0; i < 10; i++) await guard.check("victim", "wrong");
    expect(await guard.check("victim", "wrong")).toBe("locked");
    for (let i = 0; i < 4; i++) await guard.check(`h-${i}`, "wrong");
    expect(guard.size()).toBe(5);
    // A repeated attempt moves its handle to the end, so it is not the oldest any more.
    await guard.check("h-0", "wrong");
    await guard.check("h-4", "wrong");
    expect(guard.size()).toBe(5);
    // The oldest entry, the victim's lock, went first.
    expect(await guard.check("victim", "wrong")).toBeUndefined();
    expect(guard.size()).toBe(5);
  }, 60_000);
});
