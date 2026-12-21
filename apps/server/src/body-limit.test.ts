import { afterAll, describe, expect, test } from "vitest";
import { readBody } from "./body.ts";
import { JSON_BODY_LIMIT } from "./openapi.ts";
import { TEST_TOKEN, testApp } from "./testing.ts";

const t = testApp();
afterAll(() => t.db.$client.close());

const big = "x".repeat(3 * 1024 * 1024);

/** A body without `Content-Length` that never ends; `pulled()` says how many 64 KB chunks the server read. */
function endless() {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      controller.enqueue(new Uint8Array(64 * 1024).fill(0x20));
    },
  });
  return { stream, pulled: () => pulled };
}

const errorOf = async (res: Response) => [
  res.status,
  ((await res.json()) as { error: { code: string } }).error.code,
];

describe("JSON body limit by route (S-01)", () => {
  test.each([
    "application/json",
    "Application/JSON",
    "APPLICATION/JSON; charset=utf-8",
    "application/x+json",
    "application/vnd.api+json",
    "text/plain",
  ])("POST /auth/login with 3 MB as %s → 413 too_large", async (type) => {
    const res = await t.app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": type, Origin: "http://localhost:3000" },
      body: big,
    });
    expect(await errorOf(res)).toEqual([413, "too_large"]);
  });

  test("a too large Content-Length is refused before anything is read", async () => {
    const res = await t.app.request("/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/vnd.api+json",
        "Content-Length": String(JSON_BODY_LIMIT + 1),
      },
      body: "{}",
    });
    expect(await errorOf(res)).toEqual([413, "too_large"]);
  });

  test("a chunked body without Content-Length is cut off while streaming", async () => {
    const body = endless();
    const res = await t.app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "Application/JSON" },
      body: body.stream,
      duplex: "half",
    } as RequestInit);
    expect(await errorOf(res)).toEqual([413, "too_large"]);
    // 2 MB are 32 chunks; the stream may run a few ahead, never far.
    expect(body.pulled()).toBeLessThan(40);
  });

  test("text/plain with Idempotency-Key on POST /upload-intents → 413 before the key is used", async () => {
    const res = await t.app.request("/api/v1/upload-intents", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_TOKEN}`,
        "Content-Type": "text/plain",
        "Idempotency-Key": "big-one",
      },
      body: big,
    });
    expect(await errorOf(res)).toEqual([413, "too_large"]);
    const keys = t.db.$client.prepare("select count(*) as n from idempotency_keys").get();
    expect(keys).toEqual({ n: 0 });
  });

  test("raw-body routes keep their own limit: 3 MB of JSON to PUT /blobs is a file", async () => {
    const res = await t.app.request("/api/v1/blobs", {
      method: "PUT",
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" },
      body: big,
    });
    expect(res.status).toBe(201);
  });

  test("a small body in any JSON spelling still reaches the route", async () => {
    const res = await t.app.request("/api/v1/projects", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_TOKEN}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({ name: "Moonbase" }),
    });
    expect(res.status).toBe(201);
  });
});

describe("readBody", () => {
  test("a stalled body ends with timeout", async () => {
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0x7b]));
      },
    });
    const request = new Request("http://localhost/", {
      method: "POST",
      body: stalled,
      duplex: "half",
    } as RequestInit);
    expect(await readBody(request, 1024, 20)).toEqual({ state: "timeout" });
  });
});
