import { pino } from "pino";
import { describe, expect, test } from "vitest";
import { createApp } from "./app.ts";

const app = createApp(pino({ level: "silent" }));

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
  });

  test("unbekannter Pfad liefert Fehlerformat", async () => {
    const res = await app.request("/api/v1/gibt-es-nicht");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Nicht gefunden" } });
  });
});
