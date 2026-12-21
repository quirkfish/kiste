import { describe, expect, test } from "vitest";
import { testApp } from "./testing.ts";

const { app } = testApp();

describe("API", () => {
  test("GET /api/v1/health", async () => {
    const res = await app.request("/api/v1/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", version: expect.any(String) });
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  test("GET /api/v1/openapi.json", async () => {
    const res = await app.request("/api/v1/openapi.json");
    expect(res.status).toBe(200);
    const doc = (await res.json()) as {
      openapi: string;
      servers: unknown;
      paths: Record<string, { get?: unknown }>;
    };
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.servers).toEqual([{ url: "/api/v1" }]);
    expect(doc.paths["/health"]?.get).toBeDefined();
    // Built once and served from the cache: the same bytes again.
    const again = await app.request("/api/v1/openapi.json");
    expect(again.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await again.text()).toBe(JSON.stringify(doc));
  });

  test("unknown path returns the error format", async () => {
    const res = await app.request("/api/v1/does-not-exist", {
      headers: { Authorization: "Bearer test-token-0123456789" },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
  });
});
